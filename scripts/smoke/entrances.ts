import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EntrancesFile } from "../../src/lib/entrances/entrances";
import { decodeNetwork, type NetworkFile } from "../../src/lib/model/network-file";
import { Browser, check, sleep, SOFTWARE_WEBGL2, until } from "./browser";
import { click, search, step } from "./steps";

/** Pixels from one place to another on the map at zoom 17. */
function pixelsAtZoom17(from: { lon: number; lat: number }, to: { lon: number; lat: number }) {
  const world = 512 * 2 ** 17;
  const x = (lon: number) => ((lon + 180) / 360) * world;
  const y = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * world;
  return { x: x(to.lon) - x(from.lon), y: y(to.lat) - y(from.lat) };
}

/** The subway entrances: the list of a station, with the keyboard alone, and the switch of the map. */
export async function entranceChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const asked = () => browser.requests.filter((r) => r.includes("/bocas/")).length;
  const credit = async () => (await browser.eval<string>(`document.querySelector(".maplibregl-ctrl-attrib")?.textContent ?? ""`)).includes("Bocas de subte: Ciudad de Buenos Aires");
  const FAILED = "No se pudieron cargar las bocas de subte";
  const HINT = "Acercá el mapa para ver las bocas de subte";
  const SWITCH = `[...document.querySelectorAll(".maplibregl-ctrl button")].find((b) => b.textContent === "Bocas de subte")`;
  const pressed = () => browser.eval<string | null>(`${SWITCH}?.getAttribute("aria-pressed") ?? null`);
  const panel = () => browser.eval<string>(`[...document.querySelectorAll("section")].map((s) => s.innerText.replace(/\\s+/g, " ")).find((t) => t.startsWith("Boca de ")) ?? ""`);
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
      await browser.tabTo(new RegExp(`^${entrance!.address}`));
      await browser.press("Enter");
      const text = await until("se abre el panel", panel);
      check(text.startsWith("Boca de Lavalle") && text.includes("Subte línea C") && text.includes(entrance!.address), `el panel dice: ${text}`);
      for (const kind of ["Ascensor", "Escalera mecánica", "Rampa"]) check(new RegExp(`${kind}: (sí|no)`).test(text), `falta "${kind}": ${text}`);
      check((await browser.focused()) === "Boca de Lavalle", `el foco quedó en "${await browser.focused()}"`);
      await until("se ve en el mapa con el botón apagado", credit);
      check((await pressed()) === "false", "prendió el botón");
      await browser.tabTo(/^Ver la estación/);
      await browser.press("Enter");
      await until("vuelve a la estación", async () => (await browser.text()).includes("PRÓXIMAS SALIDAS") && (await browser.focused()) === "Lavalle");
      await browser.press("Escape");
      await until("Escape la cierra", async () => !(await browser.text()).includes("PRÓXIMAS SALIDAS"));
      await until("la boca se va del mapa", async () => !(await credit()));
      return text;
    });
    await step(browser, "bocas de subte: el botón las muestra, pide acercarse, y recuerda la elección", async () => {
      await browser.open(url);
      await until("el botón está apagado", async () => (await pressed()) === "false");
      await browser.tabTo(/^Bocas de subte$/);
      await browser.press("Enter");
      await until("queda prendido y pide acercarse", async () => (await pressed()) === "true" && (await browser.text()).includes(HINT));
      await browser.send("Network.setBlockedURLs", { urls: ["*/bocas/*"] });
      await browser.open(url);
      await until("sigue prendido al volver", async () => (await pressed()) === "true");
      await openStation();
      // The flight to the station ends at zoom 14, three presses away from the entrances.
      await browser.mapStill();
      await browser.eval(`document.querySelector('section [aria-label="Cerrar"]').click()`);
      for (let i = 0; i < 3; i++) {
        await browser.eval(`document.querySelector('[aria-label="Acercar"]').click()`);
        await browser.mapStill();
      }
      await until("avisa que fallaron, y ya no reintenta sola", async () => {
        if (!(await browser.text()).includes(FAILED)) return false;
        await sleep(2000);
        return (await browser.text()).includes(FAILED);
      });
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
      const away = pixelsAtZoom17(station!, entrance!);
      const at = { x: middle.x + away.x, y: middle.y + away.y, button: "left", clickCount: 1 };
      const text = await until("se abre el panel", async () => {
        await browser.send("Input.dispatchMouseEvent", { ...at, type: "mousePressed" });
        await browser.send("Input.dispatchMouseEvent", { ...at, type: "mouseReleased" });
        await sleep(300);
        return panel();
      });
      check(text.includes(entrance!.address), `no es la boca que se tocó: ${text}`);
      await browser.press("Escape");
      await until("Escape lo cierra", async () => !(await panel()));
    });
    await step(browser, "bocas de subte: la boca dice con qué líneas combina", async () => {
      const match = /^Diagonal Norte Líneas: C\b/i;
      const index = (await search(browser, "Diagonal Norte", match)).findIndex((o) => match.test(o));
      await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
      await until("aparecen sus bocas", () => browser.eval<boolean>(`!!document.querySelector("section li button")`));
      await browser.eval(`document.querySelector("section li button").click()`);
      const text = await until("lo dice", async () => { const t = await panel(); return t.includes("Combina con las líneas B y D") && t; });
      await browser.press("Escape");
      return text.slice(0, 120);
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
