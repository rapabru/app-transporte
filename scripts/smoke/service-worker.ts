import { Browser, check, SHOTS, sleep, SOFTWARE_WEBGL2, until } from "./browser";
import { click, CONSTITUCION, js, LA_PLATA, LINE, planTrip, REAL_FEED, search, step, TRIP_DRAWN } from "./steps";

export async function serviceWorkerChecks(url: string, stopApp: () => Promise<void>) {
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
      for (let i = 0; i < 3; i++) {
        await browser.eval(`document.querySelector('[aria-label="Acercar"]').click()`);
        await sleep(700);
      }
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
