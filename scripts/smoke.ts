// Smoke test of the production build in a real, headless Chrome: what the unit tests cannot see
// (service worker, Web Workers, WebGL2, the page as a whole).
//
//   npm run build && npm run smoke
//
// Uses its own `next start` and a throwaway Chrome profile. CHROME_PATH overrides where Chrome is;
// SMOKE_SHOTS=<dir> saves a screenshot per check. The night trips need the real AMBA feed.
//
// The checks of our own basemap need the files Worker running, and the same NEXT_PUBLIC_FILES_URL
// for the build and for this script (see "Archivos en Cloudflare R2" in the README).

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EntrancesFile } from "../src/lib/entrances/entrances";
import { BASEMAP_THEMES, DEFAULT_BASEMAP } from "../src/lib/map/basemap-themes";
import { decodeNetwork, type NetworkFile } from "../src/lib/model/network-file";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
];
const SHOTS = process.env.SMOKE_SHOTS;
const FILES_URL = process.env.NEXT_PUBLIC_FILES_URL?.replace(/\/+$/, "");
/** Wednesday noon in Buenos Aires: night services and "mañana" depend on the day of the week. */
const FAKE_NOW = Date.parse("2026-12-09T15:00:00Z");
const TIMEOUT_MS = 20_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`no pasó en ${TIMEOUT_MS / 1000} s: ${what}`);
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await gone;
}

async function startApp(port: number): Promise<ChildProcess> {
  const next = join("node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [next, "start", "-p", String(port)], { stdio: "ignore" });
  await until("la app responde", async () => {
    check(child.exitCode === null, "next start terminó solo: ¿corriste npm run build?");
    return fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false);
  });
  return child;
}

type CdpMessage = { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };

class Browser {
  /** Uncaught exceptions and console errors, of the page and of its workers. */
  readonly errors: string[] = [];
  /** Every request of the page and its workers since the last clear. */
  readonly requests: string[] = [];
  /** Workers of the page, the service worker included. */
  private readonly workers = new Set<string>();
  private nextId = 0;
  private readonly pending = new Map<number, (m: CdpMessage) => void>();

  private constructor(private readonly socket: WebSocket, private readonly chrome: ChildProcess, private readonly profile: string) {
    socket.onmessage = (event) => this.receive(JSON.parse(String(event.data)) as CdpMessage);
  }

  static async launch(flags: string[]): Promise<Browser> {
    const path = CHROME_CANDIDATES.find((p) => p && existsSync(p));
    check(path !== undefined, "no encuentro Chrome: definí CHROME_PATH");
    const profile = mkdtempSync(join(tmpdir(), "transito-smoke-"));
    const port = await freePort();
    const chrome = spawn(
      path,
      ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--no-first-run", "--window-size=1200,1400", ...flags, "about:blank"],
      { stdio: "ignore" },
    );
    const target = await until("Chrome abre", async () => {
      const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>, () => []);
      return targets.find((t) => t.type === "page");
    });
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.onopen = resolve;
      socket.onerror = reject;
    });
    const browser = new Browser(socket, chrome, profile);
    await browser.send("Runtime.enable");
    await browser.send("Page.enable");
    await browser.send("Network.enable");
    await browser.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    await browser.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `{ const Real = Date, shift = ${FAKE_NOW} - Real.now();
        globalThis.Date = class extends Real {
          constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
          static now() { return Real.now() + shift; }
        }; }`,
    });
    return browser;
  }

  private receive(message: CdpMessage) {
    if (message.id !== undefined) {
      this.pending.get(message.id)?.(message);
      this.pending.delete(message.id);
      return;
    }
    const params = message.params as never;
    if (message.method === "Target.attachedToTarget") {
      const { sessionId } = params as { sessionId: string };
      this.workers.add(sessionId);
      void this.send("Runtime.enable", {}, sessionId);
    } else if (message.method === "Target.detachedFromTarget") {
      this.workers.delete((params as { sessionId: string }).sessionId);
    } else if (message.method === "Runtime.exceptionThrown") {
      const { exceptionDetails: d } = params as { exceptionDetails: { text: string; exception?: { description?: string } } };
      this.errors.push(d.exception?.description ?? d.text);
    } else if (message.method === "Runtime.consoleAPICalled") {
      const { type, args } = params as { type: string; args: { value?: unknown; description?: string }[] };
      if (type === "error") this.errors.push(args.map((a) => a.description ?? String(a.value)).join(" "));
    } else if (message.method === "Network.requestWillBeSent") {
      this.requests.push((params as { request: { url: string } }).request.url);
    }
  }

  send(method: string, params: object = {}, sessionId?: string): Promise<unknown> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async eval<T>(expression: string): Promise<T> {
    const { result } = (await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as { result: { value: T } };
    return result.value;
  }

  text(): Promise<string> {
    return this.eval<string>(`document.body.innerText.replace(/\\s+/g, " ")`);
  }

  async open(url: string) {
    await this.send("Page.navigate", { url });
    await until("la página carga", () => this.eval<boolean>(`document.readyState === "complete" && !!document.querySelector("input[role=combobox]")`));
  }

  /** A phone 390 px wide; without arguments, back to the desktop window. */
  async phone(on = true, height = 844) {
    if (on) await this.send("Emulation.setDeviceMetricsOverride", { width: 390, height, deviceScaleFactor: 2, mobile: true });
    else await this.send("Emulation.clearDeviceMetricsOverride");
  }

  /** Cuts the connection of the page and its workers. */
  async offline() {
    const cut = { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
    for (const session of [undefined, ...this.workers]) {
      // A worker without network of its own does not know the command.
      await this.send("Network.enable", {}, session).catch(() => {});
      await this.send("Network.emulateNetworkConditions", cut, session).catch(() => {});
    }
  }

  async screenshot(name: string) {
    if (!SHOTS) return;
    mkdirSync(SHOTS, { recursive: true });
    const { data } = (await this.send("Page.captureScreenshot")) as { data: string };
    writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(data, "base64"));
  }

  async close() {
    this.socket.close();
    await stop(this.chrome);
    rmSync(this.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const js = JSON.stringify;

/** Types in the search box and returns the options once one matches. */
async function search(browser: Browser, query: string, match: RegExp): Promise<string[]> {
  await browser.eval(`document.querySelector('[aria-label="Borrar búsqueda"]')?.click()`);
  await browser.eval(`document.querySelector("input[role=combobox]").focus()`);
  await browser.send("Input.insertText", { text: query });
  return until(`la búsqueda de "${query}" da ${match}`, async () => {
    const options = await browser.eval<string[]>(`[...document.querySelectorAll("[role=option]")].map((o) => o.innerText.replace(/\\s+/g, " ").trim())`);
    return options.some((o) => match.test(o)) && options;
  });
}

async function click(browser: Browser, label: string) {
  await until(`aparece el botón "${label}"`, () =>
    browser.eval<boolean>(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === ${js(label)}); b?.click(); return !!b; })()`),
  );
}

async function pickStop(browser: Browser, query: string, match: RegExp, end: "Salir de acá" | "Llegar acá") {
  const index = (await search(browser, query, match)).findIndex((o) => match.test(o));
  await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
  await click(browser, end);
}

const LA_PLATA = /^La Plata Líneas:.*Roca/i;
const CONSTITUCION = /^Constitución Líneas:.*Roca/i;
const TRIP_DRAWN = "El viaje elegido está dibujado en el mapa";
const RETIRO_C = /^Retiro Líneas: C\b/i;

async function planTrip(browser: Browser, to: string, toMatch: RegExp) {
  await pickStop(browser, "La Plata", LA_PLATA, "Salir de acá");
  await pickStop(browser, to, toMatch, "Llegar acá");
  await journeys(browser);
}

/** The journey cards, once the planner has settled. */
async function journeys(browser: Browser): Promise<string[]> {
  let previous = "";
  return until("el planificador da viajes", async () => {
    const cards = await browser.eval<string[]>(`[...document.querySelectorAll("li.rounded-xl")].map((c) => c.innerText.replace(/\\s+/g, " "))`);
    // Results stay on screen while a new request is computed: wait for two equal readings.
    const reading = js(cards);
    const settled = cards.length > 0 && reading === previous && !(await browser.text()).includes("Calculando…");
    previous = reading;
    if (!settled) await sleep(700);
    return settled && cards;
  });
}

async function leaveAt(browser: Browser, day: "today" | "tomorrow", time: string) {
  const set = (selector: string, type: string, value: string, event: string) =>
    browser.eval(`{ const e = document.querySelector(${js(selector)});
      Object.getOwnPropertyDescriptor(${type}.prototype, "value").set.call(e, ${js(value)});
      e.dispatchEvent(new Event(${js(event)}, { bubbles: true })); }`);
  await set("select:has(option[value=tomorrow])", "HTMLSelectElement", day, "change");
  await until("aparece la hora", () => browser.eval<boolean>(`!!document.querySelector("input[type=time]")`));
  await set("input[type=time]", "HTMLInputElement", time, "input");
  await sleep(1500);
}

/** Presses the planner's own mode buttons (the map's tabs carry the same labels). */
async function toggleModes(browser: Browser, labels: RegExp) {
  const pressed = await browser.eval<number>(`(() => { const all = [...document.querySelectorAll('[aria-label="Medios para este viaje"] button')].filter((b) => ${labels}.test(b.innerText)); all.forEach((b) => b.click()); return all.length; })()`);
  check(pressed > 0, "no están los botones de medios del viaje");
}

const REAL_FEED = !(JSON.parse(readFileSync(join("public", "data", "amba", "network.json"), "utf8")) as { sample?: boolean }).sample;
/** A bus branch with the real feed; the samples have no branches. */
const LINE = REAL_FEED
  ? { query: "152A", option: /^Línea 152 · ramal A /, name: "Línea 152 · ramal A", more: true }
  : { query: "subte C", option: /^Subte C /, name: "Subte C", more: false };
const NO_WEBGL2 = ["--disable-3d-apis"];
const SOFTWARE_WEBGL2 = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];

const failures: string[] = [];

async function step(browser: Browser, name: string, run: () => Promise<string | void>) {
  browser.errors.length = 0;
  try {
    const detail = await run();
    check(browser.errors.length === 0, `errores en la consola: ${browser.errors.join(" | ").slice(0, 400)}`);
    console.log(`  PASS  ${name}${detail ? `\n        ${detail}` : ""}`);
  } catch (error) {
    failures.push(name);
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : String(error)}`);
  }
  await browser.screenshot(name.replace(/[^\p{L}\p{N}]+/gu, "-")).catch(() => {});
}

async function serviceWorkerChecks(url: string, stopApp: () => Promise<void>) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const controlled = () => browser.eval<boolean>(`!!navigator.serviceWorker.controller`);
  try {
    await step(browser, "primera visita: mapa, búsqueda y viaje", async () => {
      await browser.open(url);
      await planTrip(browser, "Constitución", CONSTITUCION);
      await until("aparece el mapa", () => browser.eval<boolean>(`!!document.querySelector(".maplibregl-canvas")`));
      await until("el service worker toma la página", controlled);
    });
    await step(browser, "el viaje elegido se dibuja en el mapa y se borra al cerrar", async () => {
      await click(browser, "Ver en el mapa");
      await until("se dibuja", async () => (await browser.text()).includes(TRIP_DRAWN));
      await sleep(SHOTS ? 3000 : 0);
      await browser.screenshot("viaje-en-el-mapa-escritorio");
      await browser.eval(`document.querySelector('section [aria-label="Cerrar"]').click()`);
      await until("se borra", async () => !(await browser.text()).includes(TRIP_DRAWN));
    });
    await step(browser, "pestañas del mapa: solo los medios que tiene la región", async () => {
      const tabs = () => browser.eval<string>(`[...document.querySelectorAll('[aria-label="Modos de transporte"] button')].map((b) => b.innerText.trim() + (b.ariaPressed === "true" ? "*" : "")).join()`);
      const region = (id: string) =>
        browser.eval(`{ const e = document.querySelector('[aria-label="Región"]');
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(e, ${js(id)});
          e.dispatchEvent(new Event("change", { bubbles: true })); }`);
      const amba = await tabs();
      check(REAL_FEED ? amba === "Subte,Tren,Colectivo" : /Subte/.test(amba), `AMBA muestra ${amba}`);
      await region("laplata");
      const laPlata = await until("cargan las de La Plata", async () => { const t = await tabs(); return t.includes("Interurbano") && !t.includes("Subte") && t; });
      await click(browser, "Interurbano");
      await region("amba");
      // The tab chosen in La Plata must not go on filtering here.
      await until("vuelven las de AMBA, sin ninguna elegida", async () => (await tabs()) === amba);
      return `AMBA: ${amba} | La Plata: ${laPlata}`;
    });
    await step(browser, "panel de línea: nombre, paradas en orden por sentido y horarios de una", async () => {
      await search(browser, LINE.query, LINE.option);
      await browser.eval(`[...document.querySelectorAll("[role=option]")].find((o) => ${LINE.option}.test(o.innerText.replace(/\\s+/g, " ").trim())).click()`);
      const stops = () => browser.eval<string[]>(`[...document.querySelectorAll("section ol button")].map((b) => b.innerText.trim())`);
      const first = await until("aparecen las paradas", async () => (await stops()).length > 0 && stops());
      check((await browser.text()).includes(LINE.name), `falta el nombre "${LINE.name}"`);
      check(!/J[NPM][A-Z]{4}\d/.test(await browser.text()), "se ve el código del feed");
      if (LINE.more) {
        await browser.screenshot("panel-de-linea-escritorio");
        await browser.eval(`[...document.querySelectorAll("section button")].find((b) => /^Ver \\d+ paradas más/.test(b.innerText)).click()`);
        await until("aparecen más", async () => (await stops()).length > first.length);
      }
      await browser.eval(`document.querySelector('[aria-label="Sentido"] button[aria-pressed=false]').click()`);
      await until("cambia el sentido", async () => (await stops())[0] !== first[0]);
      await browser.eval(`document.querySelector("section ol button").click()`);
      await until("se abren los horarios de la parada", async () => (await browser.text()).includes("PRÓXIMAS SALIDAS") && !(await browser.text()).includes("Cargando…"));
      check(!(await browser.text()).includes("No se pudieron cargar los horarios"), "la parada no cargó sus horarios");
      const escape = () => browser.eval(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      await click(browser, "Salir de acá");
      await escape();
      await until("Escape cierra la parada y deja el planificador", async () => { const t = await browser.text(); return !t.includes("PRÓXIMAS SALIDAS") && t.includes("Cómo llegar"); });
      await escape();
      await until("Escape cierra el planificador", async () => !(await browser.text()).includes("Cómo llegar"));
      if (SHOTS) {
        await browser.phone();
        await search(browser, LINE.query, LINE.option);
        await browser.eval(`[...document.querySelectorAll("[role=option]")].find((o) => ${LINE.option}.test(o.innerText.replace(/\\s+/g, " ").trim())).click()`);
        await sleep(3000);
        await browser.screenshot("panel-de-linea-390");
        await browser.phone(false);
      }
      return first.slice(0, 3).join(" → ");
    });
    await step(browser, "en el celular, el viaje elegido deja lugar al mapa", async () => {
      await browser.phone();
      await planTrip(browser, "Constitución", CONSTITUCION);
      await click(browser, "Ver en el mapa");
      await until("se dibuja", async () => (await browser.text()).includes(TRIP_DRAWN));
      const bottom = await browser.eval<number>(`Math.max(...[...document.querySelectorAll("section")].map((s) => s.getBoundingClientRect().bottom))`);
      check(bottom < 844 * 0.6, `la tarjeta llega hasta ${Math.round(bottom)} px de 844`);
      await sleep(SHOTS ? 3000 : 0);
      await browser.screenshot("viaje-en-el-mapa-390");
      await click(browser, "Ver las otras opciones");
      await browser.phone(false);
    });
    await step(browser, "en el celular, un panel largo no tapa los botones ni los créditos del mapa", async () => {
      await browser.phone();
      await planTrip(browser, "Constitución", CONSTITUCION);
      await search(browser, "La Plata", LA_PLATA);
      await browser.eval(`[...document.querySelectorAll("[role=option]")].find((o) => ${LA_PLATA}.test(o.innerText.replace(/\\s+/g, " ").trim())).click()`);
      await until("se abre la parada", async () => (await browser.text()).includes("PRÓXIMAS SALIDAS"));
      // The credits are longest with the entrances on, and push the buttons up.
      const entrancesSwitch = `[...document.querySelectorAll(".maplibregl-ctrl button")].find((b) => b.textContent === "Bocas de subte").click()`;
      await browser.eval(entrancesSwitch);
      await sleep(1500);
      await browser.eval(`document.querySelector('[aria-label="Acercar"]').click()`);
      await until("aparece el crédito de las bocas", () => browser.eval<boolean>(`document.querySelector(".maplibregl-ctrl-attrib").textContent.includes("Bocas de subte")`));
      for (const height of [844, 667]) {
        await browser.phone(true, height);
        await sleep(500);
        const { covered, seen, long } = await browser.eval<{ covered: string[]; seen: number; long: boolean }>(`(() => {
          const controls = [...document.querySelectorAll(".maplibregl-control-container :is(button, a, summary)")].filter((c) => c.getClientRects().length);
          const covered = controls.filter((c) => { const r = c.getClientRects()[0]; return !c.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
          const panel = document.querySelector("[data-map-cover] > .overflow-y-auto");
          return { seen: controls.length, covered: covered.map((c) => c.ariaLabel || c.textContent), long: panel.scrollHeight > panel.clientHeight };
        })()`);
        check(long, `a ${height} px el panel entra entero: la prueba no prueba nada`);
        check(seen >= 3, "no están los botones del mapa");
        check(covered.length === 0, `a ${height} px quedan tapados: ${covered.join(", ")}`);
      }
      await browser.screenshot("panel-largo-390");
      await browser.eval(entrancesSwitch);
      await browser.phone(false);
    });
    // Both workers must be in the cache before the visits that read from it.
    for (const visit of ["segunda", "tercera"]) {
      await step(browser, `${visit} visita, con service worker`, async () => {
        await browser.open(url);
        check(await controlled(), "el service worker no controla la página");
        await planTrip(browser, "Constitución", CONSTITUCION);
      });
    }
    await stopApp();
    await step(browser, "sin servidor: abre desde el caché, con búsqueda y viaje", async () => {
      await browser.open(url);
      await planTrip(browser, "Constitución", CONSTITUCION);
      // The browser itself logs the requests that fail; only the app's own errors matter here.
      browser.errors.splice(0, Infinity, ...browser.errors.filter((e) => !/Failed to fetch|NetworkError|AJAXError/.test(e)));
    });
  } finally {
    await browser.close();
  }
}

/** Pixels from one place to another on the map at zoom 15. */
function pixelsAtZoom15(from: { lon: number; lat: number }, to: { lon: number; lat: number }) {
  const world = 512 * 2 ** 15;
  const x = (lon: number) => ((lon + 180) / 360) * world;
  const y = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world;
  return { x: x(to.lon) - x(from.lon), y: y(to.lat) - y(from.lat) };
}

/** The subway entrances: the list of a station, with the keyboard alone, and the switch of the map. */
async function entranceChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const asked = () => browser.requests.filter((r) => r.includes("/bocas/")).length;
  const credit = async () => (await browser.eval<string>(`document.querySelector(".maplibregl-ctrl-attrib")?.textContent ?? ""`)).includes("Bocas de subte: Ciudad de Buenos Aires");
  const FAILED = "No se pudieron cargar las bocas de subte";
  const HINT = "Acercá el mapa para ver las bocas de subte";
  const SWITCH = `[...document.querySelectorAll(".maplibregl-ctrl button")].find((b) => b.textContent === "Bocas de subte")`;
  const pressed = () => browser.eval<string | null>(`${SWITCH}?.getAttribute("aria-pressed") ?? null`);
  const panel = () => browser.eval<string>(`[...document.querySelectorAll("section")].map((s) => s.innerText.replace(/\\s+/g, " ")).find((t) => t.startsWith("Boca de ")) ?? ""`);
  const focused = () => browser.eval<string>(`document.activeElement.innerText?.replace(/\\s+/g, " ").trim() ?? ""`);
  const press = async (key: "Tab" | "Enter" | "Escape") => {
    const code = { Tab: 9, Enter: 13, Escape: 27 }[key];
    await browser.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" && { text: "\r" }) });
    await browser.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
  };
  const tabTo = (what: RegExp) =>
    until(`el foco llega con Tab a ${what}`, async () => {
      await press("Tab");
      return what.test(await focused());
    });
  const openStation = async () => {
    const match = /^Lavalle Líneas: C\b/i;
    const index = (await search(browser, "Lavalle", match)).findIndex((o) => match.test(o));
    await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
  };
  const { stops } = decodeNetwork(JSON.parse(readFileSync(join("public", "data", "amba", "network.json"), "utf8")) as NetworkFile);
  const station = stops.find((s) => s.name === "Lavalle" && s.modes.includes("subte"));
  const { entrances } = JSON.parse(readFileSync(join("public", "bocas", "subte.json"), "utf8")) as EntrancesFile;
  const entrance = entrances.find((e) => e.line === "C" && e.station === "Lavalle");
  try {
    // Blocked URLs do not reach a service worker.
    await browser.send("Network.setBypassServiceWorker", { bypass: true });
    await browser.send("Network.setBlockedURLs", { urls: ["*/bocas/*"] });
    await step(browser, "bocas de subte: no se piden al abrir; si la estación no las puede traer, avisa y deja reintentar", async () => {
      check(station !== undefined && entrance !== undefined, "no está Lavalle, de la línea C");
      await browser.open(url);
      await until("el botón arranca apagado", async () => (await pressed()) === "false");
      await sleep(3000);
      check(asked() === 0, "las pidió al abrir");
      await openStation();
      await until("avisa que fallaron", async () => (await browser.text()).includes("No se pudieron cargar las bocas."));
      browser.errors.splice(0, Infinity, ...browser.errors.filter((e) => !/Failed to fetch/.test(e)));
      await browser.send("Network.setBlockedURLs", { urls: [] });
      await click(browser, "Reintentar");
      await until("las lista", async () => (await browser.text()).includes("bocas de entrada") || (await browser.text()).includes("Ninguna boca de entrada"));
    });
    await step(browser, "bocas de subte: con el teclado solo, de la estación a una boca y de vuelta", async () => {
      await tabTo(new RegExp(`^${entrance!.address}`));
      await press("Enter");
      const text = await until("se abre el panel", panel);
      check(text.startsWith("Boca de Lavalle") && text.includes("Subte línea C") && text.includes(entrance!.address), `el panel dice: ${text}`);
      for (const kind of ["Ascensor", "Escalera mecánica", "Rampa"]) check(new RegExp(`${kind}: (sí|no)`).test(text), `falta "${kind}": ${text}`);
      check((await focused()) === "Boca de Lavalle", `el foco quedó en "${await focused()}"`);
      await until("se ve en el mapa con el botón apagado", credit);
      check((await pressed()) === "false", "prendió el botón");
      await tabTo(/^Ver la estación/);
      await press("Enter");
      await until("vuelve a la estación", async () => (await browser.text()).includes("PRÓXIMAS SALIDAS") && (await focused()) === "Lavalle");
      await press("Escape");
      await until("Escape la cierra", async () => !(await browser.text()).includes("PRÓXIMAS SALIDAS"));
      await until("la boca se va del mapa", async () => !(await credit()));
      return text;
    });
    await step(browser, "bocas de subte: el botón las muestra, pide acercarse, y recuerda la elección", async () => {
      await browser.open(url);
      await until("el botón está apagado", async () => (await pressed()) === "false");
      await tabTo(/^Bocas de subte$/);
      await press("Enter");
      await until("queda prendido y pide acercarse", async () => (await pressed()) === "true" && (await browser.text()).includes(HINT));
      await browser.send("Network.setBlockedURLs", { urls: ["*/bocas/*"] });
      await browser.open(url);
      await until("sigue prendido al volver", async () => (await pressed()) === "true");
      await openStation();
      // Longer than the flight to the station, which ends at zoom 14.
      await sleep(2000);
      await browser.eval(`document.querySelector('section [aria-label="Cerrar"]').click()`);
      await browser.eval(`document.querySelector('[aria-label="Acercar"]').click()`);
      await until("avisa que fallaron", async () => (await browser.text()).includes(FAILED));
      check(!(await credit()), "muestra el crédito de una capa que no está");
      browser.errors.splice(0, Infinity, ...browser.errors.filter((e) => !/Failed to fetch/.test(e)));
      await browser.send("Network.setBlockedURLs", { urls: [] });
      await click(browser, "Reintentar");
      await until("aparece el crédito", credit);
      const text = await browser.text();
      check(!text.includes(FAILED) && !text.includes(HINT), "sigue algún aviso");
    });
    await step(browser, "bocas de subte: tocar una en el mapa abre su panel", async () => {
      const middle = await browser.eval<{ x: number; y: number }>(`(() => { const r = document.querySelector(".maplibregl-canvas").getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      const away = pixelsAtZoom15(station!, entrance!);
      const at = { x: middle.x + away.x, y: middle.y + away.y, button: "left", clickCount: 1 };
      const text = await until("se abre el panel", async () => {
        await browser.send("Input.dispatchMouseEvent", { ...at, type: "mousePressed" });
        await browser.send("Input.dispatchMouseEvent", { ...at, type: "mouseReleased" });
        await sleep(300);
        return panel();
      });
      check(text.includes(entrance!.address), `no es la boca que se tocó: ${text}`);
      await press("Escape");
      await until("Escape lo cierra", async () => !(await panel()));
    });
    await step(browser, "bocas de subte: sin la pestaña Subte no se ven, ni el botón", async () => {
      const offered = () => browser.eval<boolean>(`${SWITCH}.getClientRects().length > 0`);
      await click(browser, "Tren");
      await until("se van", async () => !(await credit()) && !(await offered()));
      await click(browser, "Tren");
      await until("vuelven", async () => (await credit()) && (await offered()));
    });
  } finally {
    await browser.close();
  }
}

async function plannerChecks(url: string) {
  const browser = await Browser.launch(NO_WEBGL2);
  try {
    await step(browser, "sin WebGL2: aviso, búsqueda y viaje", async () => {
      await browser.open(url);
      await until("aparece el aviso", async () => (await browser.text()).includes("Tu navegador no puede mostrar el mapa"));
      await planTrip(browser, "Constitución", CONSTITUCION);
    });
    if (!REAL_FEED) {
      console.log("  SKIP  viajes nocturnos y ramales: necesitan los feeds reales de AMBA");
      return;
    }
    await step(browser, "búsqueda: ramales agrupados por línea", async () => {
      check((await search(browser, "707", /^Línea 707 \d+ ramales/)).length > 0, "falta la línea 707");
      const groups = (await search(browser, "506", /^Línea 506 \d+ ramales/)).filter((o) => /^Línea 506 /.test(o));
      check(groups.length === 2, `506 tenía que dar dos grupos: ${groups.join(" | ")}`);
      check(!/\bJ[NPM][A-Z]{4}/.test(await browser.text()), "se ve el código del feed en la búsqueda");
      return groups.join(" | ");
    });
    await step(browser, "00:30, todos los medios: sin dos caminatas seguidas", async () => {
      await planTrip(browser, "Retiro", RETIRO_C);
      await leaveAt(browser, "tomorrow", "00:30");
      const cards = await journeys(browser);
      const legs = await browser.eval<boolean[][]>(`[...document.querySelectorAll("li.rounded-xl ol")].map((ol) => [...ol.children].map((li) => li.innerText.trim().startsWith("Caminar a")))`);
      check(!legs.some((walks) => walks.some((walk, i) => walk && walks[i + 1])), "hay dos caminatas seguidas");
      check(!/combinaciónes|\b1 combinaciones/.test(cards.join()), "plural mal escrito");
      return cards.map((c) => c.slice(0, 60)).join(" | ");
    });
    await step(browser, "22:00, todos los medios: llega esa noche, sin avisos", async () => {
      await leaveAt(browser, "today", "22:00");
      const cards = await journeys(browser);
      check(!/No quedan más viajes|El viaje (sigue|empieza)/.test(await browser.text()), "no tenía que haber avisos de mañana");
      return cards.map((c) => c.slice(0, 60)).join(" | ");
    });
    await step(browser, "22:00, trenes y subte: el que espera la noche y el que sale temprano", async () => {
      await toggleModes(browser, /Colectivo|Interurbano/);
      await leaveAt(browser, "today", "22:00");
      const cards = await journeys(browser);
      check(cards.length === 2, `tenían que ser dos viajes: ${cards.join(" | ")}`);
      check(/El viaje sigue mañana, .*el subte C sale/.test(cards[0]), `falta "El viaje sigue mañana": ${cards[0]}`);
      check(/El viaje empieza mañana, .*el tren Roca sale/.test(cards[1]), `falta "El viaje empieza mañana": ${cards[1]}`);
      check(!(await browser.text()).includes("No quedan más viajes"), "no tenía que salir el aviso general");
      return cards.join(" | ");
    });
    await step(browser, "sin ningún medio elegido: lo pide", async () => {
      await toggleModes(browser, /Subte|Tren/);
      await until("aparece el pedido", async () => (await browser.text()).includes("Elegí al menos un medio de transporte."));
    });
    await step(browser, "23:30, trenes y subte: aviso general de mañana", async () => {
      await toggleModes(browser, /Subte|Tren/);
      await pickStop(browser, "Constitución", CONSTITUCION, "Llegar acá");
      await leaveAt(browser, "today", "23:30");
      const cards = await journeys(browser);
      check(/No quedan más viajes hoy\. Estos son los primeros de mañana/.test(await browser.text()), "falta el aviso general");
      check(!cards.some((c) => c.includes("El viaje ")), "las tarjetas no tenían que llevar nota");
      return cards.join(" | ");
    });
  } finally {
    await browser.close();
  }
}

/** Our own basemap, read from the files Worker, and what happens without it. */
async function basemapChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const asked = (what: string) => browser.requests.filter((r) => r.startsWith(what)).length;
  const settled = async () => {
    for (let seen = -1; seen !== browser.requests.length; ) {
      seen = browser.requests.length;
      await sleep(1500);
    }
  };
  const PUBLIC_MAP = "https://tiles.openfreemap.org/";
  // The browser logs the requests this check blocks; the app must have no other error.
  const ignoreBlocked = () => browser.errors.splice(0, Infinity, ...browser.errors.filter((e) => !/Failed to fetch|AJAXError/.test(e)));
  const chooseTrip = async () => {
    await planTrip(browser, "Constitución", CONSTITUCION);
    await click(browser, "Ver en el mapa");
    await until("se dibuja el viaje", async () => (await browser.text()).includes(TRIP_DRAWN));
  };
  try {
    // A service worker would answer some requests on its own, and blocked URLs do not reach it.
    await browser.send("Network.setBypassServiceWorker", { bypass: true });
    await step(browser, "mapa propio: se dibuja sin el mapa público, con el crédito", async () => {
      await browser.open(url);
      await until("pide el mapa", async () => asked(`${FILES_URL}/maps/`) > 1);
      await settled();
      const opening = asked(FILES_URL!);
      check((await browser.eval<string>(`document.querySelector(".maplibregl-ctrl-attrib").textContent`)).includes("OpenStreetMap"), "falta el crédito a OpenStreetMap");
      await chooseTrip();
      await settled();
      check(asked(PUBLIC_MAP) === 0, "le pidió algo al mapa público");
      return `pedidos al Worker: ${opening} al abrir, ${asked(FILES_URL!)} después de elegir un viaje`;
    });
    await step(browser, "botón Normal/Noche: arranca en Noche, cambia y lo recuerda", async () => {
      await browser.open(url);
      const label = () => browser.eval<string>(`document.querySelector('[aria-label^="Cambiar al mapa"]')?.textContent ?? ""`);
      const press = () => browser.eval(`document.querySelector('[aria-label^="Cambiar al mapa"]').click()`);
      await until("aparece el botón", async () => (await label()) !== "");
      check((await label()) === "Normal", `al abrir ofrece "${await label()}", y tenía que ofrecer "Normal"`);
      check(await browser.eval<boolean>(`(() => { const b = document.querySelector('[aria-label^="Cambiar al mapa"]'); return b.scrollWidth <= b.clientWidth; })()`), "el texto del botón sale cortado");
      await press();
      await until("pasa a Normal y ofrece Noche", async () => (await label()) === "Noche");
      await browser.open(url);
      await until("recuerda el Normal al volver", async () => (await label()) === "Noche");
      await press();
      await until("vuelve a Noche", async () => (await label()) === "Normal");
      return "arranca en Noche; la elección queda guardada en el dispositivo";
    });
    await step(browser, "?estilo=: cambia el mapa propio, y un nombre desconocido deja el de siempre", async () => {
      // The colour of the open river, in the corner of the map that no panel covers.
      const water = async (query: string) => {
        await browser.open(`${url}${query}`);
        await until("aparece el mapa", () => browser.eval<boolean>(`!!document.querySelector(".maplibregl-canvas")`));
        await settled();
        const clip = { x: 1150, y: 40, width: 1, height: 1, scale: 1 };
        const { data } = (await browser.send("Page.captureScreenshot", { format: "png", clip })) as { data: string };
        await browser.screenshot(`estilo-${query.replace(/\W+/g, "") || "por-defecto"}`);
        return data;
      };
      const usual = await water("");
      check((await water("?estilo=cualquiera")) === usual, "un nombre desconocido cambió el mapa");
      const seen = new Set([usual]);
      for (const name of Object.keys(BASEMAP_THEMES)) if (name !== DEFAULT_BASEMAP) seen.add(await water(`?estilo=${name}`));
      check(seen.size === Object.keys(BASEMAP_THEMES).length, `solo se ven ${seen.size} estilos distintos`);
      check(asked(PUBLIC_MAP) === 0, "le pidió algo al mapa público");
      await browser.open(url);
    });
    if (!process.env.NEXT_PUBLIC_DEPARTURES_BASE_URL) {
      await step(browser, "horarios desde el Worker: una parada con salidas y una sin archivo", async () => {
        const openStop = async (query: string, match: RegExp) => {
          const index = (await search(browser, query, match)).findIndex((o) => match.test(o));
          await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
          await until("se abre la parada", async () => { const t = await browser.text(); return t.includes("PRÓXIMAS SALIDAS") && !t.includes("Cargando…"); });
          return browser.text();
        };
        check(!(await openStop("La Plata", LA_PLATA)).includes("No se pudieron cargar"), "no cargó los horarios");
        check(asked(`${FILES_URL}/data/amba/departures/`) > 0, "no le pidió los horarios al Worker");
        check(!browser.requests.some((r) => r.startsWith(url) && r.includes("/departures/")), "le pidió los horarios a la app");
        if (REAL_FEED) check((await openStop("somellera 533", /^SOMELLERA 533/i)).includes("es el final del recorrido"), "una parada sin archivo no lo dice");
      });
    }
    await step(browser, "mapa propio cortado a mitad de uso: sigue el público, con el viaje dibujado", async () => {
      browser.requests.length = 0;
      await browser.send("Network.setBlockedURLs", { urls: [`${FILES_URL}/*`] });
      await browser.eval(`{ const s = document.querySelector('[aria-label="Región"]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, "cordoba");
        s.dispatchEvent(new Event("change", { bubbles: true })); }`);
      await until("pide el mapa público", async () => asked(PUBLIC_MAP) > 1);
      await settled();
      check(!(await browser.text()).includes("Mapa base no disponible"), "avisa que no hay mapa base");
      ignoreBlocked();
    });
    await step(browser, "mapa propio caído al abrir: usa el público", async () => {
      browser.requests.length = 0;
      await browser.open(url);
      await until("pide el mapa público", async () => asked(PUBLIC_MAP) > 1);
      await chooseTrip();
      await settled();
      check(!(await browser.text()).includes("Mapa base no disponible"), "avisa que no hay mapa base");
      ignoreBlocked();
    });
    await step(browser, "sin ninguno de los dos mapas: avisa y dibuja el viaje igual", async () => {
      await browser.send("Network.setBlockedURLs", { urls: [`${FILES_URL}/*`, `${PUBLIC_MAP}*`] });
      await browser.open(url);
      await until("avisa", async () => (await browser.text()).includes("Mapa base no disponible"));
      await chooseTrip();
      ignoreBlocked();
    });
  } finally {
    await browser.close();
  }
}

/** The parts of our own basemap already seen, without a connection. */
async function offlineMapChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const kept = () => browser.eval<number>(`caches.open("map-v2").then((c) => c.keys()).then((k) => k.length)`);
  const settled = () =>
    until("deja de guardar pedazos", async () => {
      const before = await kept();
      await sleep(1500);
      return before > 3 && (await kept()) === before;
    });
  try {
    await step(browser, "mapa propio sin conexión: queda lo ya visto", async () => {
      await browser.open(url);
      await until("el service worker toma la página", () => browser.eval<boolean>(`!!navigator.serviceWorker.controller`));
      // The first visit may have loaded the map before the service worker was there.
      await browser.open(url);
      await settled();
      await browser.offline();
      await browser.open(url);
      check(!(await browser.eval<boolean>("navigator.onLine")), "el navegador cree que hay conexión");
      await sleep(3000);
      const text = await browser.text();
      check(text.includes("Sin conexión"), "no avisa que no hay conexión");
      check(!text.includes("Mapa base no disponible"), "perdió el mapa base");
      browser.errors.splice(0, Infinity, ...browser.errors.filter((e) => !/Failed to fetch|AJAXError|NetworkError/.test(e)));
      return `${await kept()} pedazos guardados`;
    });
  } finally {
    await browser.close();
  }
}

async function main() {
  if (FILES_URL) check(await fetch(FILES_URL).then((r) => r.status === 404, () => false), `no responde el Worker en ${FILES_URL}`);
  const [portA, portB] = [await freePort(), await freePort()];
  const apps = await Promise.all([startApp(portA), startApp(portB)]);
  try {
    // Separate servers and profiles: one check stops its server to go offline.
    await Promise.all([
      serviceWorkerChecks(`http://localhost:${portA}/`, () => stop(apps[0])),
      plannerChecks(`http://localhost:${portB}/`),
      entranceChecks(`http://localhost:${portB}/`),
      FILES_URL && offlineMapChecks(`http://localhost:${portB}/`),
      FILES_URL ? basemapChecks(`http://localhost:${portB}/`) : console.log("  SKIP  mapa propio: necesita NEXT_PUBLIC_FILES_URL"),
    ]);
  } finally {
    await Promise.all(apps.map(stop));
  }
  console.log(failures.length === 0 ? "Smoke test: todo ok." : `Smoke test: ${failures.length} fallas.`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
