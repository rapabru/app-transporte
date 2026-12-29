import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Browser, check, NO_WEBGL2, sleep, SOFTWARE_WEBGL2, until } from "./browser";
import { click, CONSTITUCION, js, LA_PLATA, LINE, pickStop, planTrip, RETIRO_C, search, step, TRIP_DRAWN } from "./steps";

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
const OPTIONS = {
  runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"],
  // Off in axe unless asked for by name.
  rules: { "target-size": { enabled: true } },
  resultTypes: ["violations"],
};
/** A desktop, a phone, the narrowest one, and a 1280 x 1024 screen zoomed to 400 %. */
const SIZES = [[1280, 900], [390, 844], [320, 640], [320, 256]] as const;

/** The screens that axe went through, for the summary. */
const audited: string[] = [];

/** Fails with whatever axe finds on the page as it is now, in every size. */
async function audit(browser: Browser, screen: string) {
  if (!(await browser.eval<boolean>("!!window.axe"))) await browser.send("Runtime.evaluate", { expression: AXE });
  const found: string[] = [];
  for (const [width, height] of SIZES) {
    await browser.size(width, height);
    // The colours of a button that has just been pressed take a moment to settle.
    await sleep(400);
    const problems = await browser.eval<string[]>(`axe.run(document, ${js(OPTIONS)}).then((r) => [
      ...r.violations.map((v) => v.id + " en " + v.nodes.slice(0, 3).map((n) => n.html.slice(0, 160)).join(" y ")),
      ...(document.documentElement.scrollWidth > innerWidth ? ["se desborda a lo ancho"] : []),
    ])`);
    found.push(...problems.map((p) => `${width}x${height}: ${p}`));
  }
  await browser.phone(false);
  audited.push(screen);
  check(found.length === 0, `${screen}: ${found.join(" | ")}`);
}

const ignoreFailed = (browser: Browser) => browser.errors.splice(0, Infinity, ...browser.errors.filter((e) => !/Failed to fetch|AJAXError|NetworkError/.test(e)));

const choose = async (browser: Browser, query: string, match: RegExp) => {
  const index = (await search(browser, query, match)).findIndex((o) => match.test(o));
  await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
};

const REPORT = { id: "1", region: "amba", stopId: "x", kind: "demora", note: "Andén cerrado", createdAt: "2026-12-08T15:00:00Z" };

/** Community reports without a database: one is listed, and sending fails the first time. */
function reportAnswers() {
  let sent = 0;
  return (method: string) => {
    if (method === "GET") return { status: 200, body: { reports: [REPORT], enabled: true } };
    return sent++ === 0 ? { status: 502, body: {} } : { status: 201, body: { ok: true } };
  };
}

async function openAdmin(browser: Browser, url: string) {
  await browser.send("Page.navigate", { url: `${url}admin/reports` });
  await until("abre la moderación", () => browser.eval<boolean>(`document.readyState === "complete" && !!document.querySelector("input[type=password]")`));
  await sleep(500);
}

async function axeChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const text = () => browser.text();
  try {
    // Blocked URLs do not reach a service worker, nor do the canned answers.
    await browser.send("Network.setBypassServiceWorker", { bypass: true });
    await step(browser, "accesibilidad: axe en la búsqueda, la parada y los reportes", async () => {
      await browser.answer("*/api/reports*", reportAnswers());
      await browser.open(url);
      await until("aparece el mapa", () => browser.eval<boolean>(`!!document.querySelector(".maplibregl-ctrl-attrib a")`));
      await audit(browser, "inicio");
      await search(browser, LINE.query, LINE.option);
      await browser.press("ArrowDown");
      await audit(browser, "resultados");
      await browser.send("Input.insertText", { text: "zzzz" });
      await until("no hay resultados", async () => (await text()).includes("Sin resultados"));
      await audit(browser, "sin resultados");
      await choose(browser, "La Plata", LA_PLATA);
      await until("carga la parada", async () => (await text()).includes("Andén cerrado") && !(await text()).includes("Cargando…"));
      await audit(browser, "parada");
      await click(browser, "Reportar");
      await audit(browser, "formulario de reporte");
      await click(browser, "Enviar reporte");
      await until("falla el envío", async () => (await text()).includes("No se pudo enviar el reporte"));
      await audit(browser, "reporte que falla");
      await click(browser, "Enviar reporte");
      await until("se envía", async () => (await text()).includes("Gracias."));
      await audit(browser, "reporte enviado");
      return audited.join(", ");
    });
    await step(browser, "accesibilidad: axe en el planificador, la línea y la boca", async () => {
      audited.length = 0;
      await browser.open(url);
      await browser.locate(null);
      await click(browser, "Paradas cerca de mí");
      await until("avisa que no hay permiso", async () => (await text()).includes("no tiene permiso para usar tu ubicación"));
      await audit(browser, "ubicación sin permiso");
      await browser.locate({ lat: -34.6276, lon: -58.3815, accuracy: 900 });
      await click(browser, "Reintentar");
      await until("lista las paradas cercanas", () => browser.eval<boolean>(`!!document.querySelector("section li button")`));
      await audit(browser, "paradas cerca de mí");
      await browser.press("Escape");
      await pickStop(browser, "La Plata", LA_PLATA, "Salir de acá");
      await audit(browser, "planificador sin destino");
      await planTrip(browser, "Constitución", CONSTITUCION);
      await audit(browser, "viajes");
      await click(browser, "Ver en el mapa");
      await until("se dibuja", async () => (await text()).includes(TRIP_DRAWN));
      await audit(browser, "viaje elegido");
      await browser.eval(`document.querySelector('section [aria-label="Cerrar"]').click()`);
      await choose(browser, LINE.query, LINE.option);
      await until("aparecen las paradas", () => browser.eval<boolean>(`!!document.querySelector("section ol button")`));
      await audit(browser, "línea");
      await choose(browser, "Lavalle", /^Lavalle Líneas: C\b/i);
      await until("aparecen las bocas", () => browser.eval<boolean>(`!!document.querySelector("section li button")`));
      await audit(browser, "estación con bocas");
      await browser.eval(`document.querySelector("section li button").click()`);
      await until("se abre la boca", async () => (await text()).includes("Boca de Lavalle"));
      await audit(browser, "boca");
      return audited.join(", ");
    });
    await step(browser, "accesibilidad: axe en los avisos de error y sin conexión", async () => {
      audited.length = 0;
      // What the browser kept from the steps before would answer in place of the blocked files.
      await browser.send("Network.setCacheDisabled", { cacheDisabled: true });
      await browser.send("Network.setBlockedURLs", { urls: ["*/departures/*", "*/bocas/*", "*/lines/*", "*/shapes.json*"] });
      await browser.open(url);
      await choose(browser, "Lavalle", /^Lavalle Líneas: C\b/i);
      await until("avisa que faltan los horarios y las bocas", async () => (await text()).includes("No se pudieron cargar los horarios") && (await text()).includes("No se pudieron cargar las bocas"));
      await audit(browser, "parada con errores");
      // The planner's file is asked for by a worker, which blocked URLs do not reach.
      await browser.eval(`window.Worker = class { postMessage() { setTimeout(() => this.onmessage({ data: { type: "error" } })); } terminate() {} }; 0`);
      await click(browser, "Salir de acá");
      await pickStop(browser, "La Plata", LA_PLATA, "Llegar acá");
      await until("avisa que falta el ruteo", async () => (await text()).includes("No se pudieron cargar los datos de ruteo"));
      await audit(browser, "planificador con error");
      await choose(browser, LINE.query, LINE.option);
      await until("avisa que faltan las paradas", async () => (await text()).includes("No se pudieron cargar las paradas"));
      await audit(browser, "línea con error");
      await browser.offline();
      await until("avisa que no hay conexión", async () => (await text()).includes("Sin conexión"));
      await audit(browser, "sin conexión");
      await browser.online();
      await browser.send("Network.setBlockedURLs", { urls: ["*/network.json"] });
      await browser.open(url);
      await until("avisa que falta la red", async () => (await text()).includes("No se pudo cargar la red"));
      await audit(browser, "sin red de transporte");
      await browser.send("Network.setBlockedURLs", { urls: [] });
      ignoreFailed(browser);
      return audited.join(", ");
    });
    await step(browser, "accesibilidad: axe en la moderación de reportes", async () => {
      audited.length = 0;
      let allowed = false;
      await browser.answer("*/api/admin/reports*", () => (allowed ? { status: 200, body: { reports: [REPORT] } } : { status: 401, body: {} }));
      await openAdmin(browser, url);
      await audit(browser, "ingreso");
      const enter = async () => {
        await browser.eval(`document.querySelector("input[type=password]").focus()`);
        await browser.send("Input.insertText", { text: "x" });
        await click(browser, "Entrar");
      };
      await enter();
      await until("lo rechaza", async () => (await text()).includes("Token incorrecto"));
      await audit(browser, "token incorrecto");
      allowed = true;
      await enter();
      await until("lista", async () => (await text()).includes("Andén cerrado"));
      await audit(browser, "reportes pendientes");
      return audited.join(", ");
    });
  } finally {
    await browser.close();
  }
}

async function axeWithoutMap(url: string) {
  const browser = await Browser.launch(NO_WEBGL2);
  try {
    await step(browser, "accesibilidad: axe sin WebGL2", async () => {
      await browser.open(url);
      await until("aparece el aviso", async () => (await browser.text()).includes("Tu navegador no puede mostrar el mapa"));
      await audit(browser, "sin mapa");
    });
  } finally {
    await browser.close();
  }
}

/** The whole app with real key presses and nothing else. */
async function keyboardChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const text = () => browser.text();
  const SEARCH = /^Buscar línea o estación$/;
  const focusIs = (what: RegExp, when: string) =>
    until(`${when}, el foco va a ${what}`, async () => what.test(await browser.focused())).catch(async (e: Error) => {
      throw new Error(`${e.message}; quedó en "${await browser.focused()}"`);
    });
  /** Types and goes down the list to the option, the way a person without a mouse does. */
  const find = async (query: string, match: RegExp) => {
    await browser.send("Input.insertText", { text: query });
    await until(`la búsqueda de "${query}" da ${match}`, () => browser.eval<boolean>(`[...document.querySelectorAll("[role=option]")].some((o) => ${match}.test(o.innerText.replace(/\\s+/g, " ").trim()))`));
    for (let i = 0; i < 30; i++) {
      await browser.press("ArrowDown");
      if (await browser.eval<boolean>(`(() => { const o = document.getElementById(document.activeElement.getAttribute("aria-activedescendant")); return !!o && ${match}.test(o.innerText.replace(/\\s+/g, " ").trim()); })()`)) break;
    }
    await browser.press("Enter");
  };
  try {
    await browser.send("Network.setBypassServiceWorker", { bypass: true });
    await browser.answer("*/api/reports*", reportAnswers());
    await step(browser, "con el teclado solo: buscar, planear un viaje y verlo en el mapa", async () => {
      await browser.open(url);
      await browser.tabTo(SEARCH);
      await find("La Plata", LA_PLATA);
      await focusIs(/^La Plata$/, "al elegir una parada");
      await browser.tabTo(/^Salir de acá$/);
      await browser.press("Enter");
      await until("pide el destino", async () => (await text()).includes("Cómo llegar. Elegí el destino"));
      await browser.press("Escape");
      await focusIs(SEARCH, "al cerrar la parada con Escape");
      await find("Constitución", CONSTITUCION);
      await focusIs(/^Constitución$/, "al elegir el destino");
      await browser.tabTo(/^Llegar acá$/);
      await browser.press("Enter");
      const announced = await until("anuncia los viajes", async () => /\d+ viajes? de La Plata a Constitución\./.exec(await text())?.[0]);
      await browser.tabTo(/^Ver en el mapa$/, { back: true });
      await browser.press("Enter");
      await until("se dibuja", async () => (await text()).includes(TRIP_DRAWN));
      await focusIs(/^Ver en el mapa$/, "al dibujar el viaje");
      await browser.press("Escape");
      await focusIs(SEARCH, "al cerrar el planificador");
      return announced;
    });
    await step(browser, "con el teclado solo: abrir una línea, ver más paradas y cerrarla con la X", async () => {
      await find(LINE.query, LINE.option);
      await focusIs(new RegExp(`^${LINE.name}$`), "al elegir una línea");
      if (LINE.more) {
        await until("aparecen las paradas", async () => /Ver \d+ paradas? más/.test(await text()));
        await browser.tabTo(/^Ver \d+ paradas? más/);
        const next = await browser.eval<number>(`document.querySelectorAll("section ol button").length`);
        await browser.press("Enter");
        await until("el foco va a la primera parada nueva", () => browser.eval<boolean>(`document.activeElement === document.querySelectorAll("section ol button")[${next}]`));
      }
      await browser.tabTo(/^Cerrar$/, { back: true });
      await browser.press("Enter");
      await focusIs(SEARCH, "al cerrar con la X");
    });
    await step(browser, "con el teclado solo: paradas cerca de mí", async () => {
      await browser.locate({ lat: -34.6276, lon: -58.3815 });
      await browser.tabTo(/^Paradas cerca de mí$/);
      await browser.press("Enter");
      await focusIs(/^Paradas cerca de mí$/, "al abrir la lista");
      await until("lista las paradas", () => browser.eval<boolean>(`!!document.querySelector("section li button")`));
      await browser.tabTo(/ a \d+ m /);
      await browser.press("Enter");
      await until("abre la parada", async () => (await text()).includes("PRÓXIMAS SALIDAS"));
      await browser.press("Escape");
      await focusIs(SEARCH, "al cerrar la parada");
      await browser.tabTo(/^Paradas cerca de mí$/);
      await browser.press("Enter");
      await until("lista las paradas", () => browser.eval<boolean>(`!!document.querySelector("section li button")`));
      await browser.tabTo(/^Salir de acá$/);
      await browser.press("Enter");
      await until("pide el destino", async () => (await text()).includes("Cómo llegar. Elegí el destino"));
      await focusIs(SEARCH, "al elegir el origen");
      await browser.press("Escape");
    });
    await step(browser, "con el teclado solo: mandar un reporte, con un envío que falla", async () => {
      await find("La Plata", LA_PLATA);
      await browser.tabTo(/^Reportar$/);
      await browser.press("Enter");
      await browser.tabTo(/^Detalle \(opcional\)$/);
      await browser.send("Input.insertText", { text: "Andén cerrado" });
      await browser.tabTo(/^Enviar reporte$/);
      await browser.press("Enter");
      await until("falla el envío", async () => (await text()).includes("No se pudo enviar el reporte"));
      await focusIs(/^Enviar reporte$/, "si falla el envío");
      await browser.press("Enter");
      await focusIs(/^Gracias\./, "al enviarlo");
      await browser.press("Escape");
      await focusIs(SEARCH, "al cerrar la parada");
    });
    await step(browser, "con el teclado solo: reintentar no pierde el foco", async () => {
      await browser.send("Network.setBlockedURLs", { urls: ["*/departures/*"] });
      await find("Retiro", RETIRO_C);
      await until("avisa", async () => (await text()).includes("No se pudieron cargar los horarios"));
      await browser.send("Network.setBlockedURLs", { urls: [] });
      await browser.tabTo(/^Reintentar$/);
      await browser.press("Enter");
      await focusIs(/^Retiro$/, "al reintentar");
      await browser.press("Escape");
      ignoreFailed(browser);
    });
    await step(browser, "con el teclado solo: moderar un reporte", async () => {
      await browser.answer("*/api/admin/reports*", (method) => ({ status: 200, body: method === "GET" ? { reports: [REPORT] } : { ok: true } }));
      await openAdmin(browser, url);
      await browser.tabTo(/^Token de administración$/);
      await browser.send("Input.insertText", { text: "x" });
      await browser.press("Enter");
      await until("lista", async () => (await text()).includes("1 reporte pendiente."));
      await browser.tabTo(/^Aprobar$/);
      await browser.press("Enter");
      await focusIs(/^Moderación de reportes$/, "al aprobar");
      await until("anuncia que lo aprobó", async () => (await text()).includes("Reporte aprobado."));
    });
  } finally {
    await browser.close();
  }
}

export async function accessibilityChecks(url: string) {
  await Promise.all([axeChecks(url), keyboardChecks(url), axeWithoutMap(url)]);
}
