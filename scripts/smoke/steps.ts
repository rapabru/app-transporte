// What a person does in the app, for the checks to put together.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Browser, check, sleep, until } from "./browser";

export const FILES_URL = process.env.NEXT_PUBLIC_FILES_URL?.replace(/\/+$/, "");
export const DEPARTURES_URL = process.env.NEXT_PUBLIC_DEPARTURES_BASE_URL?.replace(/\/+$/, "");

export const js = JSON.stringify;

/** Types in the search box and returns the options once one matches. */
export async function search(browser: Browser, query: string, match: RegExp): Promise<string[]> {
  await browser.eval(`document.querySelector('[aria-label="Borrar búsqueda"]')?.click()`);
  await browser.eval(`document.querySelector("input[role=combobox]").focus()`);
  await browser.send("Input.insertText", { text: query });
  return until(`la búsqueda de "${query}" da ${match}`, async () => {
    const options = await browser.eval<string[]>(`[...document.querySelectorAll("[role=option]")].map((o) => o.innerText.replace(/\\s+/g, " ").trim())`);
    return options.some((o) => match.test(o)) && options;
  });
}

export async function click(browser: Browser, label: string) {
  await until(`aparece el botón "${label}"`, () =>
    browser.eval<boolean>(`(() => { const b = [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === ${js(label)}); b?.click(); return !!b; })()`),
  );
}

export async function pickStop(browser: Browser, query: string, match: RegExp, end: "Salir de acá" | "Llegar acá") {
  const index = (await search(browser, query, match)).findIndex((o) => match.test(o));
  await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
  await click(browser, end);
}

export const LA_PLATA = /^La Plata Líneas:.*Roca/i;
export const CONSTITUCION = /^Constitución Líneas:.*Roca/i;
export const TRIP_DRAWN = "El viaje elegido está dibujado en el mapa";
export const RETIRO_C = /^Retiro Líneas: C\b/i;

/** Opens a line and then its first stop, whose departures have to say a place and not the branch. */
export async function readableDestinations(browser: Browser, query: string, option: RegExp): Promise<string> {
  const index = (await search(browser, query, option)).findIndex((o) => option.test(o));
  await browser.eval(`document.querySelectorAll("[role=option]")[${index}].click()`);
  const directions = await until("dice los sentidos", () => browser.eval<string>(`document.querySelector('[aria-label="Sentido"]')?.innerText.replace(/\\s+/g, " ")`));
  await browser.eval(`document.querySelector("section ol li button").click()`);
  const departures = await until("lista las salidas", () => browser.eval<string>(`[...document.querySelectorAll("section ul.divide-y li")].map((li) => li.innerText.replace(/\\s+/g, " ")).join(" | ")`));
  check(!/\b(?:IDA|VUELTA|Ramal)\b/i.test(directions + departures), `un destino dice el ramal: ${directions} | ${departures}`);
  return `${directions} / ${departures.slice(0, 120)}`;
}

export async function planTrip(browser: Browser, to: string, toMatch: RegExp) {
  await pickStop(browser, "La Plata", LA_PLATA, "Salir de acá");
  await pickStop(browser, to, toMatch, "Llegar acá");
  await journeys(browser);
}

/** The journey cards, once the planner has settled. */
export async function journeys(browser: Browser): Promise<string[]> {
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

export async function leaveAt(browser: Browser, day: "today" | "tomorrow", time: string) {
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
export async function toggleModes(browser: Browser, labels: RegExp) {
  const pressed = await browser.eval<number>(`(() => { const all = [...document.querySelectorAll('[aria-label="Medios para este viaje"] button')].filter((b) => ${labels}.test(b.innerText)); all.forEach((b) => b.click()); return all.length; })()`);
  check(pressed > 0, "no están los botones de medios del viaje");
}

export const REAL_FEED = !(JSON.parse(readFileSync(join("public", "data", "amba", "network.json"), "utf8")) as { sample?: boolean }).sample;
/** A bus branch with the real feed; the samples have no branches. */
export const LINE = REAL_FEED
  ? { query: "152A", option: /^Línea 152 · ramal A /, name: "Línea 152 · ramal A", more: true }
  : { query: "subte C", option: /^Subte C /, name: "Subte C", more: false };
export const failures: string[] = [];

export async function step(browser: Browser, name: string, run: () => Promise<string | void>) {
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
