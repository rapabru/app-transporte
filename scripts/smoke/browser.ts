// A headless Chrome driven over its debugging protocol, and the app it opens.

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
];
export const SHOTS = process.env.SMOKE_SHOTS;
/** Wednesday noon in Buenos Aires: night services and "mañana" depend on the day of the week. */
const FAKE_NOW = Date.parse("2026-12-09T15:00:00Z");
const TIMEOUT_MS = 20_000;

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until<T>(what: string, probe: () => Promise<T | null | undefined | false>): Promise<T> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`no pasó en ${TIMEOUT_MS / 1000} s: ${what}`);
}

export function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, () => {
      const address = server.address();
      server.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

export async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await gone;
}

export async function startApp(port: number): Promise<ChildProcess> {
  const next = join("node_modules", "next", "dist", "bin", "next");
  const child = spawn(process.execPath, [next, "start", "-p", String(port)], { stdio: "ignore" });
  await until("la app responde", async () => {
    check(child.exitCode === null, "next start terminó solo: ¿corriste npm run build?");
    return fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false);
  });
  return child;
}

type CdpMessage = { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };

export class Browser {
  /** Uncaught exceptions and console errors, of the page and of its workers. */
  readonly errors: string[] = [];
  /** Every request of the page and its workers since the last clear. */
  readonly requests: string[] = [];
  /** Workers of the page, the service worker included. */
  private readonly workers = new Set<string>();
  private answers: (method: string, url: string) => { status: number; body: unknown } | null = () => ({ status: 500, body: {} });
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
    } else if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = params as { requestId: string; request: { url: string; method: string } };
      const answer = this.answers(request.method, request.url);
      if (!answer) return;
      const { status, body } = answer;
      void this.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: status,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: Buffer.from(JSON.stringify(body)).toString("base64"),
      });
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

  async size(width: number, height: number) {
    await this.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: width < 640 });
  }

  /** A phone 390 px wide; without arguments, back to the desktop window. */
  async phone(on = true, height = 844) {
    if (on) await this.size(390, height);
    else await this.send("Emulation.clearDeviceMetricsOverride");
  }

  /** Answers the requests that match `pattern` in the server's place: this one has no database. With null, they wait forever. */
  async answer(pattern: string, answers: Browser["answers"]) {
    this.answers = answers;
    await this.send("Fetch.enable", { patterns: [{ urlPattern: pattern }] });
  }

  /** A real key press, which goes to whatever has the focus. */
  async press(key: "Tab" | "Enter" | "Escape" | "ArrowDown" | "Space", { shift = false } = {}) {
    const code = { Tab: 9, Enter: 13, Escape: 27, ArrowDown: 40, Space: 32 }[key];
    const text = { Enter: "\r", Space: " " }[key as string];
    const event = { key: key === "Space" ? " " : key, code: key, windowsVirtualKeyCode: code, modifiers: shift ? 8 : 0 };
    await this.send("Input.dispatchKeyEvent", { ...event, type: "keyDown", ...(text && { text }) });
    await this.send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  }

  /** What has the focus: its text or, without any, its label. */
  focused(): Promise<string> {
    return this.eval<string>(`(() => { const e = document.activeElement; return e === document.body ? "" : (e.innerText?.replace(/\\s+/g, " ").trim() || e.ariaLabel || e.tagName); })()`);
  }

  /** Puts the device somewhere; null is a rider who says no. */
  async locate(at: { lat: number; lon: number; accuracy?: number } | null) {
    const { origin } = new URL(await this.eval<string>("location.href"));
    await this.send("Browser.setPermission", { origin, permission: { name: "geolocation" }, setting: at ? "granted" : "denied" });
    if (at) await this.send("Emulation.setGeolocationOverride", { latitude: at.lat, longitude: at.lon, accuracy: at.accuracy ?? 20 });
  }

  /** Presses Tab until the focus is on something that matches. */
  async tabTo(what: RegExp, { back = false } = {}) {
    for (let i = 0; i < 150; i++) {
      await this.press("Tab", { shift: back });
      if (what.test(await this.focused())) return;
    }
    throw new Error(`con Tab no se llega a ${what}`);
  }

  /** Cuts the connection of the page and its workers. */
  async offline(offline = true) {
    const cut = { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
    for (const session of [undefined, ...this.workers]) {
      // A worker without network of its own does not know the command.
      await this.send("Network.enable", {}, session).catch(() => {});
      await this.send("Network.emulateNetworkConditions", cut, session).catch(() => {});
    }
  }

  /** Waits for the map to stop moving: how long a flight takes depends on how busy the machine is. */
  async mapStill() {
    const picture = async () => ((await this.send("Page.captureScreenshot", { format: "png", clip: { x: 500, y: 200, width: 300, height: 300, scale: 1 } })) as { data: string }).data;
    await until("el mapa se queda quieto", async () => {
      const before = await picture();
      await sleep(700);
      return (await picture()) === before;
    });
  }

  online() {
    return this.offline(false);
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

export const NO_WEBGL2 = ["--disable-3d-apis"];
export const SOFTWARE_WEBGL2 = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
