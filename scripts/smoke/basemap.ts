import { PATIENCE_MS } from "../../src/lib/data/json";
import { BASEMAP_THEMES, DEFAULT_BASEMAP } from "../../src/lib/map/basemap-themes";
import { Browser, check, sleep, SOFTWARE_WEBGL2, until } from "./browser";
import { click, CONSTITUCION, DEPARTURES_URL, FILES_URL, LA_PLATA, planTrip, REAL_FEED, RETIRO_C, search, step, TRIP_DRAWN } from "./steps";

/** Our own basemap, read from the files Worker, and what happens without it. */
export async function basemapChecks(url: string) {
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
    const openStop = async (query: string, match: RegExp) => {
      const index = (await search(browser, query, match)).findIndex((o) => match.test(o));
      await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
      await until("se abre la parada", async () => { const t = await browser.text(); return t.includes("PRÓXIMAS SALIDAS") && !t.includes("Cargando…"); });
      return browser.text();
    };
    if (!DEPARTURES_URL) {
      await step(browser, "horarios desde el Worker: una parada con salidas y una sin archivo", async () => {
        check(!(await openStop("La Plata", LA_PLATA)).includes("No se pudieron cargar"), "no cargó los horarios");
        check(asked(`${FILES_URL}/data/amba/departures/`) > 0, "no le pidió los horarios al Worker");
        check(!browser.requests.some((r) => r.startsWith(url) && r.includes("/departures/")), "le pidió los horarios a la app");
        if (REAL_FEED) check((await openStop("somellera 533", /^Somellera 533/)).includes("es el final del recorrido"), "una parada sin archivo no lo dice");
      });
    } else {
      await step(browser, "horarios con dos direcciones: usa la primera y, si no responde, la otra", async () => {
        browser.requests.length = 0;
        check(!(await openStop("La Plata", LA_PLATA)).includes("No se pudieron cargar"), "no cargó los horarios");
        check(asked(DEPARTURES_URL!) === 1 && asked(`${FILES_URL}/data/`) === 0, "no usó la primera, o usó las dos");
        await browser.send("Network.setBlockedURLs", { urls: [`${DEPARTURES_URL}/*`] });
        check(!(await openStop("Constitución", CONSTITUCION)).includes("No se pudieron cargar"), "no cargó los horarios con la primera cortada");
        check(asked(`${FILES_URL}/data/`) === 1, "no le pidió los horarios a la otra");
        await browser.send("Network.setBlockedURLs", { urls: [`${DEPARTURES_URL}/*`, `${FILES_URL}/data/*`] });
        check((await openStop("Retiro", RETIRO_C)).includes("No se pudieron cargar los horarios"), "sin ninguna de las dos no avisa");
        await browser.send("Network.setBlockedURLs", { urls: [] });
        ignoreBlocked();
      });
      await step(browser, "horarios con dos direcciones: si la primera se queda colgada, usa la otra", async () => {
        await browser.open(url);
        browser.requests.length = 0;
        await browser.answer(`${DEPARTURES_URL}/*`, () => null);
        const start = Date.now();
        check(!(await openStop("La Plata", LA_PLATA)).includes("No se pudieron cargar"), "no cargó los horarios");
        const waited = Date.now() - start;
        check(asked(DEPARTURES_URL!) === 1 && asked(`${FILES_URL}/data/`) === 1, "no le pidió a las dos, una vez a cada una");
        check(waited >= PATIENCE_MS, `no esperó a la primera: ${waited} ms`);
        await browser.send("Fetch.disable");
        ignoreBlocked();
        return `horarios a los ${(waited / 1000).toFixed(1)} s`;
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
export async function offlineMapChecks(url: string) {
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
