// Small text helpers for what real feeds put on screen.

import type { Mode, Route } from "@/lib/model/types";

/**
 * "a <destino>" for a departure. Some feeds already write the "a " (the CABA buses say
 * "a Est. Lanus"), and some leave the headsign empty.
 */
export function formatHeadsign(headsign: string): string {
  const text = headsign.trim();
  if (!text) return "";
  return /^a\s/i.test(text) ? text : `a ${text}`;
}

/**
 * The first item for each key, in order. Train branches are separate routes with the same
 * name ("Roca" six times at Constitución); riders only need to see it once.
 */
export function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Where a direction of a line goes. Half of the CABA bus headsigns name no destination ("Ramal A - IDA",
 * "B x 1 (ROJO)") and others put the branch first ("A - a Olivos"), so for a bus only what comes after
 * an "a" counts, and otherwise its last stop.
 */
export function directionName(headsign: string, mode: Mode, lastStop: string): string {
  const destination = /^(?:.* - )?(a\s.+)$/i.exec(headsign.trim())?.[1];
  if (destination) return destination;
  return (mode === "tren" || mode === "subte" ? formatHeadsign(headsign) : "") || `a ${lastStop}`;
}

/**
 * What riders call a line. The feeds write it in codes: branch "152A" of "JNAMBA152" is
 * "Línea 152 · ramal A", "505R3" is the 505's "ramal 3", and train routes say "Roca / Ezeiza - Cañuelas".
 */
export function lineName({ mode, shortName, longName }: Pick<Route, "mode" | "shortName" | "longName">): string {
  const short = shortName.trim();
  if (mode === "subte") return /^PM\b/.test(short) ? "Premetro" : `Subte ${short || longName}`;
  if (mode === "tren") {
    const name = longName.includes(" / ") ? longName.split(" / ")[0] : short || longName;
    return /^tren\b/i.test(name) ? name : `Tren ${name}`;
  }
  const branch = /^(\d+)\s*([a-zñ]\w*)$/i.exec(short);
  if (!branch) return `Línea ${short || longName}`;
  // The feed cannot write the Ñ in some names.
  const suffix = branch[2] === "ENIE" ? "Ñ" : branch[2].replace(/^R(?=\d)/, "");
  return `Línea ${branch[1]} · ramal ${suffix}`;
}

/** Where the line runs, when the feed says it in words: "Retiro - Constitución". Bus feeds only give a code. */
export function lineRoute({ mode, shortName, longName }: Pick<Route, "mode" | "shortName" | "longName">): string | null {
  const text = mode === "tren" ? longName.split(" / ").at(-1)! : longName;
  return text === shortName || text === lineName({ mode, shortName, longName }) || /^J[A-Z]{4,5}[A-Z0-9]*\d*$/.test(text) ? null : text || null;
}
