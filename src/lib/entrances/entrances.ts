// The street entrances ("bocas") of the subway: open data of the City of Buenos Aires, turned by
// `npm run bocas:build` into public/bocas/subte.json.

import { ACCENTED } from "@/lib/text/accents";

export interface Entrance {
  id: string;
  /** Letter of the line: "A" to "H". */
  line: string;
  station: string;
  /** Where its trains go ("a Catedral"); null for an exit. */
  to: string | null;
  address: string;
  neighborhood: string | null;
  lon: number;
  lat: number;
  /** Letters of the lines you can change to, "P" for the Premetro. Only written when there are any. */
  connections?: string[];
  // Only written when true.
  exitOnly?: true;
  closed?: true;
  lift?: true;
  escalator?: true;
  ramp?: true;
  /** A platform that takes a wheelchair up the stairs. */
  stairLift?: true;
  closedOnWeekends?: true;
}

export interface EntrancesFile {
  /** Day of the City's file: "2019-09-13". Its page on the portal shows a later one, of the page itself. */
  updated: string;
  entrances: Entrance[];
}

/** One entrance of the City's GeoJSON. Its field names come cut to ten letters. */
interface RawEntrance {
  geometry: { type: string; coordinates: [number, number] };
  properties: {
    id: number;
    linea: string;
    estacion: string;
    destino_bo: string | null;
    lineas_de_: string | null;
    cierra_fin: string;
    escalera_m: string;
    ascensor: string;
    rampa: string;
    salvaescal: string;
    calle: string;
    altura: number | null;
    barrio: string | null;
    observacio: string | null;
  };
}

/** [west, south, east, north] of the AMBA. */
const AMBA = [-59.35, -35.35, -57.7, -34.05] as const;

/** Words misspelt in this file, besides those without their accent. */
const MISSPELT: Record<string, string> = {
  hopitales: "Hospitales",
  puerredón: "Pueyrredón",
  pza: "Plaza",
  sánez: "Sáenz",
};
const SMALL_WORDS = new Set(["a", "de", "del", "las", "los", "y"]);

/** "TRIBUNALES - TEATRO COLÓN" as "Tribunales - Teatro Colón", with the accents that are missing. */
export function placeName(raw: string): string {
  const spaced = raw.trim().replace(/\.(?=\p{L})/gu, ". ").replace(/\bPza\./gi, "Pza");
  return spaced.replace(/[\p{L}]+/gu, (word, at: number) => {
    const lower = word.toLowerCase();
    if (lower === "amia") return "AMIA";
    const repaired = MISSPELT[lower] ?? ACCENTED[lower];
    if (repaired) return repaired;
    const opens = at === 0 || /- $/.test(spaced.slice(0, at));
    return SMALL_WORDS.has(lower) && !opens ? lower : lower[0].toUpperCase() + lower.slice(1);
  });
}

const isExitOnly = (text: string | null) => /^salida [uú]nicamente$/i.test(text?.trim() ?? "");

function destination(raw: string): string {
  // Three of them start with the platform: "Andén a Leandro N. Alem".
  const place = /^(?:and[eé]n )?a (.+)$/i.exec(raw.trim())?.[1];
  if (!place) throw new Error(`destino que no se entiende: "${raw}"`);
  return `a ${placeName(place)}`;
}

function toEntrance({ geometry, properties: p }: RawEntrance): Entrance {
  const [lon, lat] = geometry.coordinates;
  const [west, south, east, north] = AMBA;
  if (geometry.type !== "Point" || !(lon >= west && lon <= east && lat >= south && lat <= north))
    throw new Error(`boca ${p.id}: está fuera del AMBA`);
  if (!/^[A-H]$/.test(p.linea)) throw new Error(`boca ${p.id}: línea "${p.linea}"`);
  if (!/^[A-HP](-[A-HP])*$/.test(p.lineas_de_ ?? "P")) throw new Error(`boca ${p.id}: combina con "${p.lineas_de_}"`);
  // Three entrances say it only in the notes, and give a destination too.
  const exitOnly = isExitOnly(p.destino_bo) || isExitOnly(p.observacio);
  const flag = (value: string) => value === "True" || undefined;
  return {
    id: String(p.id),
    line: p.linea,
    station: placeName(p.estacion),
    to: exitOnly || !p.destino_bo ? null : destination(p.destino_bo),
    // Some say "Av" and most do not; one comes as "Figueroa Alcorta, Pres. Av." with the number 0.
    address: [placeName(p.calle.split(",")[0].replace(/^Av | Av$/, "")), p.altura || ""].join(" ").trim(),
    neighborhood: p.barrio && placeName(p.barrio),
    lon: Number(lon.toFixed(6)),
    lat: Number(lat.toFixed(6)),
    exitOnly: exitOnly || undefined,
    closed: /^boca cerrada$/i.test(p.observacio?.trim() ?? "") || undefined,
    lift: flag(p.ascensor),
    escalator: flag(p.escalera_m),
    connections: p.lineas_de_?.split("-").sort(),
    ramp: flag(p.rampa),
    stairLift: flag(p.salvaescal),
    closedOnWeekends: flag(p.cierra_fin),
  };
}

/** Fails on data that does not look like the City's, instead of publishing it half read. */
export function buildEntrances(raw: unknown, updated: string): EntrancesFile {
  const features = (raw as { features?: RawEntrance[] } | null)?.features;
  if (!Array.isArray(features) || features.length === 0) throw new Error("no es el GeoJSON de las bocas");
  const entrances = features.map(toEntrance);
  if (new Set(entrances.map((e) => e.id)).size !== entrances.length) throw new Error("hay bocas con el id repetido");
  return { updated, entrances };
}
