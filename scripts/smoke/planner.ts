import { Browser, check, NO_WEBGL2, until } from "./browser";
import { CONSTITUCION, journeys, leaveAt, pickStop, planTrip, readableDestinations, REAL_FEED, RETIRO_C, search, step, toggleModes } from "./steps";

export async function plannerChecks(url: string) {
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
    await step(browser, "próximas salidas: el destino es un lugar, no el ramal", () => readableDestinations(browser, "524A", /^Línea 524 · ramal A /));
    await step(browser, "00:30, todos los medios: sin dos caminatas seguidas", async () => {
      await planTrip(browser, "Retiro", RETIRO_C);
      await leaveAt(browser, "tomorrow", "00:30");
      const cards = await journeys(browser);
      const legs = await browser.eval<boolean[][]>(`[...document.querySelectorAll("li.rounded-xl ol")].map((ol) => [...ol.children].map((li) => li.innerText.trim().startsWith("Caminar ")))`);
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
