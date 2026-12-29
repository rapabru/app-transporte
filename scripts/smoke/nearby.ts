import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeNetwork, type NetworkFile } from "../../src/lib/model/network-file";
import { Browser, check, SOFTWARE_WEBGL2, until } from "./browser";
import { click, journeys, js, pickStop, readableDestinations, REAL_FEED, RETIRO_C, step } from "./steps";

const networkOf = (region: string) => decodeNetwork(JSON.parse(readFileSync(join("public", "data", region, "network.json"), "utf8")) as NetworkFile);
/** Which regions have their real feeds: La Plata takes its lines from those of the AMBA. */
const REAL_LA_PLATA = !networkOf("laplata").sample;

async function chooseRegion(browser: Browser, region: string) {
  await browser.eval(`{ const s = document.querySelector('[aria-label="Región"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(s, ${js(region)});
    s.dispatchEvent(new Event("change", { bubbles: true })); }`);
}

/** The stops around the rider, and La Plata with its real lines. */
export async function nearbyChecks(url: string) {
  const browser = await Browser.launch(SOFTWARE_WEBGL2);
  const text = () => browser.text();
  const open = () => click(browser, "Paradas cerca de mí");
  const constitucion = networkOf("amba").stops.find((s) => s.name === "Constitución" && s.modes.includes("tren"))!;
  try {
    await step(browser, "paradas cerca de mí: las lista con la distancia, sin pedir la ubicación antes ni mandarla", async () => {
      // Counts the times it is asked, and leaves out the position of a moment ago: the steps move the device around.
      await browser.send("Page.addScriptToEvaluateOnNewDocument", {
        source: `{ const real = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation); window.asked = 0;
          navigator.geolocation.getCurrentPosition = (ok, fail, options) => { window.asked++; real(ok, fail, { ...options, maximumAge: 0 }); }; }`,
      });
      await browser.open(url);
      await browser.locate(constitucion);
      await until("aparece el mapa", () => browser.eval<boolean>(`!!document.querySelector(".maplibregl-ctrl-attrib a")`));
      check((await browser.eval<number>("window.asked")) === 0, "pidió la ubicación al abrir");
      browser.requests.length = 0;
      await open();
      const nearest = await until("lista las paradas", () => browser.eval<string>(`document.querySelector("section li button")?.innerText.replace(/\\s+/g, " ")`));
      check(/ a 10 m /.test(nearest), `la más cercana no es la de al lado: ${nearest}`);
      check((await browser.focused()) === "Paradas cerca de mí", `el foco no va al título: ${await browser.focused()}`);
      await until("marca dónde está", () => browser.eval<boolean>(`!!document.querySelector('[aria-label="Tu ubicación"]')`));
      const sent = browser.requests.filter((r) => /34\.62\d|58\.38\d/.test(decodeURIComponent(r)));
      check(sent.length === 0, `la ubicación salió en un pedido: ${sent[0]}`);
      const kept = await browser.eval<string>("JSON.stringify({ ...localStorage, ...sessionStorage }) + location.href");
      check(!/34\.62|58\.38/.test(kept), "la ubicación quedó guardada");
      await browser.eval(`document.querySelector("section li button").click()`);
      await until("abre la parada", async () => (await text()).includes("PRÓXIMAS SALIDAS"));
      check(!(await browser.eval<boolean>(`!!document.querySelector('[aria-label="Tu ubicación"]')`)), "la marca queda después de cerrar la lista");
      return nearest;
    });
    await step(browser, "paradas cerca de mí: Salir de acá la pone de origen, sin abrirla ni guardar la ubicación", async () => {
      await browser.open(url);
      await browser.locate(constitucion);
      browser.requests.length = 0;
      await open();
      await until("lista las paradas", () => browser.eval<boolean>(`!!document.querySelector("section li button")`));
      const names = await browser.eval<string[]>(`[...document.querySelectorAll('section li button[aria-label^="Salir de acá: "]')].map((b) => b.getAttribute("aria-label").slice(14))`);
      const rows = await browser.eval<number>(`document.querySelectorAll("section ul.divide-y > li").length`);
      check(rows > 0 && names.length === rows, `hay ${names.length} botones para ${rows} paradas`);
      await browser.eval(`document.querySelector('section li button[aria-label^="Salir de acá: "]').click()`);
      await until("pide el destino", async () => (await text()).includes("Cómo llegar. Elegí el destino"));
      const from = await browser.eval<string>(`document.querySelector("section dd").innerText`);
      check(from === names[0], `el origen es ${from} y no ${names[0]}`);
      check(!(await text()).includes("PRÓXIMAS SALIDAS") && !(await text()).includes("en línea recta"), "quedó abierto otro panel");
      const sent = browser.requests.filter((r) => /34\.62\d|58\.38\d/.test(decodeURIComponent(r)));
      check(sent.length === 0, `la ubicación salió en un pedido: ${sent[0]}`);
      const kept = await browser.eval<string>("JSON.stringify({ ...localStorage, ...sessionStorage }) + location.href");
      check(!/34\.62|58\.38/.test(kept), "la ubicación quedó guardada");
      await pickStop(browser, "Retiro", RETIRO_C, "Llegar acá");
      return `${from}: ${(await journeys(browser))[0].slice(0, 70)}`;
    });
    await step(browser, "paradas cerca de mí: sin permiso, sin señal, fuera de la región y en otra región", async () => {
      await browser.open(url);
      await browser.locate(null);
      await open();
      await until("avisa que no hay permiso", async () => (await text()).includes("no tiene permiso para usar tu ubicación"));
      // In the middle of the river: no stops, and still in the region.
      await browser.locate({ lat: -34.53, lon: -58.3, accuracy: 900 });
      await click(browser, "Reintentar");
      await until("avisa que no hay paradas", async () => (await text()).includes("No hay paradas a menos de 1,5 km."));
      check((await text()).includes("puede errar en 900 m"), "no avisa que la ubicación es aproximada");
      await browser.press("Escape");
      // Once, by hand: Chrome has no way to emulate it.
      await browser.eval(`{ const usual = navigator.geolocation.getCurrentPosition; navigator.geolocation.getCurrentPosition = (_, fail) => { navigator.geolocation.getCurrentPosition = usual; fail({ code: 2, PERMISSION_DENIED: 1 }); }; } 0`);
      await open();
      await until("avisa que no hay señal", async () => (await text()).includes("No se pudo saber dónde estás"));
      await browser.locate({ lat: -31.4167, lon: -64.1833 });
      await click(browser, "Reintentar");
      await until("avisa que está fuera de la región", async () => (await text()).includes("Estás fuera de CABA / AMBA"));
      await click(browser, "Ver las de Córdoba");
      await until("lista las de la otra región", async () => /paradas? (más )?cercanas?|Hay 1 parada/.test(await text()));
    });
    if (!REAL_FEED || !REAL_LA_PLATA) {
      console.log("  SKIP  La Plata: necesita los feeds reales de AMBA");
      return;
    }
    await step(browser, "La Plata: avisa de qué año son los horarios y qué falta, y planea un viaje dentro de la ciudad", async () => {
      await browser.open(url);
      await chooseRegion(browser, "laplata");
      await until("avisa", async () => /2019 a 30\/04\/2020\).*Faltan la 129, la 508/.test(await text()));
      check(!(await text()).includes("Datos de ejemplo"), "dice que son datos de ejemplo");
      await pickStop(browser, "avenida 7 calle 607", /^Avenida 7 y Calle 607/, "Salir de acá");
      await pickStop(browser, "avenida 44 calle 6", /^Avenida 44 y Calle 6 /, "Llegar acá");
      return (await journeys(browser)).map((c) => c.slice(0, 70)).join(" | ");
    });
    await step(browser, "La Plata: el destino de las salidas es un lugar, no el ramal", () => readableDestinations(browser, "sur 19", /^Línea Sur 19 /));
    await step(browser, "La Plata: viaje a Constitución en el Roca", async () => {
      await pickStop(browser, "La Plata", /^La Plata Líneas:.*Roca/, "Salir de acá");
      await pickStop(browser, "Constitución", /^(Plaza )?Constitución Líneas:.*Roca/i, "Llegar acá");
      const cards = await journeys(browser);
      check(cards.some((c) => c.includes("Roca")), `ningún viaje en el Roca: ${cards.join(" | ")}`);
      return cards.map((c) => c.slice(0, 70)).join(" | ");
    });
  } finally {
    await browser.close();
  }
}
