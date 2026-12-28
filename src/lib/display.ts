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
  const branch = branchOf(short);
  if (!branch) return `Línea ${short || longName}`;
  return `Línea ${branch.number} · ramal ${branch.suffix.replace(/^R(?=\d)/, "")}`;
}

function branchOf(shortName: string): { number: string; suffix: string } | null {
  const [, number, suffix] = /^(\d+)\s*([a-zñ]\w*)$/i.exec(shortName.trim()) ?? [];
  // The feed cannot write the Ñ in some names.
  return number ? { number, suffix: suffix === "ENIE" ? "Ñ" : suffix } : null;
}

/** A line where there is little room: "60C" as buses show it, but "503 · R16", which run together reads as one code. */
export function lineCode({ shortName, longName }: Pick<Route, "shortName" | "longName">): string {
  const branch = branchOf(shortName);
  if (!branch) return shortName || longName;
  return branch.number + (branch.suffix.length > 1 ? " · " : "") + branch.suffix;
}

/** Where the line runs, when the feed says it in words: "Retiro - Constitución". Bus feeds only give a code. */
export function lineRoute({ mode, shortName, longName }: Pick<Route, "mode" | "shortName" | "longName">): string | null {
  const text = mode === "tren" ? longName.split(" / ").at(-1)! : longName;
  return text === shortName || text === lineName({ mode, shortName, longName }) || /^J[A-Z]{4,5}[A-Z0-9]*\d*$/.test(text) ? null : text || null;
}

/** Checked against where each district's stops are in the feed. */
const DISTRICTS: Record<string, string> = {
  JMALBR: "Almirante Brown",
  JMAVEL: "Avellaneda",
  JMGNSM: "General San Martín",
  JMITUZ: "Ituzaingó",
  JMJUNI: "Junín",
  JMLANU: "Lanús",
  JMLDZM: "Lomas de Zamora",
  JMLMTZ: "La Matanza",
  JMLPLA: "La Plata",
  JMMERL: "Merlo",
  JMMORN: "Morón",
  JMQUIL: "Quilmes",
  JMSIDR: "San Isidro",
  JMSMIG: "San Miguel",
  JMTIGR: "Tigre",
};

/** The district of a municipal bus line, from the code the CABA feed gives as its long name ("JMALBR506"). */
export const districtOf = (longName: string): string | null => DISTRICTS[longName.slice(0, 6)] ?? null;
