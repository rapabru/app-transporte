// Writes src/lib/connectors/amba/streets.json: how to read the streets of the CABA stops, which the bus feed
// writes with the surname first ("GARAY JUAN DE AV."). The City's street list has the comma that tells the
// surname from the rest ("GARAY, JUAN DE AV."), so nothing is guessed: a street that is not there is left out.
//
//   npm run calles:build                    downloads the street list; needs the real bus feed in data/gtfs
//   npm run calles:build -- callejero.csv   from a file already downloaded
//
// https://data.buenosaires.gob.ar/dataset/calles (CC BY 2.5 AR). The result is committed: read its diff.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixLostLetters, streetKey } from "../src/lib/connectors/amba/stop-names";
import { parseCsv } from "../src/lib/gtfs/csv";
import { repairAccents } from "../src/lib/text/accents";
import { properCase } from "../src/lib/text/case";

const SOURCE = "https://cdn.buenosaires.gob.ar/datosabiertos/datasets/jefatura-de-gabinete-de-ministros/calles/callejero.csv";

const TITLE =
  /(?:^|\s)((?:(?:GRAL|CNEL|DR|DRA|PRES|TTE|INT|CAP|ALTE|MCAL|ING|PROF|SGTO|CABO|P\.T|DIP\.NAC)\.|GENERAL|CORONEL DE MARINA|CORONEL|TENIENTE|INTENDENTE|PRESIDENTE|MAYOR|MARISCAL|MINISTRO|PERITO|COMODORO|CAPITAN|ALMIRANTE)(?=\s|$))/g;

/** Streets whose comma is missing or not after the surname, in the order of the list's own map names (nom_mapa). */
const ODD: Record<string, string> = {
  "ARTIGAS MANUEL DE": "MANUEL DE ARTIGAS",
  "BARCO CENTENERA DEL": "DEL BARCO CENTENERA",
  "BARCO CENTENERA DEL AV.": "AV. DEL BARCO CENTENERA",
  "GARZON EUGENIO GENERAL": "GENERAL EUGENIO GARZON",
  "LAS HERAS GENERAL AV.": "AV. GENERAL LAS HERAS",
  "LINIERS VIRREY": "VIRREY LINIERS",
  "MOSCONI GENERAL AV.": "AV. GENERAL MOSCONI",
  "ROOSEVELT FRANKLIN D. AV.": "AV. FRANKLIN D. ROOSEVELT",
  "STORNI ALFONSINA": "ALFONSINA STORNI",
  "VERTIZ VIRREY AV.": "AV. VIRREY VERTIZ",
  "OBLIGADO RAFAEL, AV.COSTANERA": "AV. COSTANERA RAFAEL OBLIGADO",
  "URIBURU JOSE E., PRES.": "PRES. JOSE E. URIBURU",
  "GOYENECHE, ROBERTO PARQUE AV.": "AV. PARQUE ROBERTO GOYENECHE",
};

/** Accents that neither of the two sources has, or that the feed has wrong. */
const ACCENTS = new Map(
  (
    "AGÜERO AMENÁBAR ARÉVALO ÁVALOS BEIRÓ BELÁUSTEGUI BOYACÁ CABEZÓN CÁRDENAS CÉSAR CÓNDOR CORVALÁN CRISÓSTOMO CURAPALIGÜE " +
    "DIÓGENES ECHENAGUCÍA GALVÁN GARZÓN GAVILÁN GUALEGUAYCHÚ GÜIRALDES GUZMÁN HUMAITÁ IGUAZÚ JERÓNIMO MACHAÍN MÉXICO MORÁN " +
    "NAÓN NAPOLEÓN NOGOYÁ ORDÓÑEZ PAVÓN QUIRÓS RENÉ RÓMULO SANTAMARÍA SIMBRÓN SOLDÁN SUPERÍ TABARÉ TOMÉ TUYUTÍ VÉRTIZ VÍCTOR ZELARRAYÁN"
  )
    .split(" ")
    .map((word) => [withoutAccents(word), word]),
);

/** The tilde of the Ñ stays: it is not an accent that can be missing. */
function withoutAccents(word: string): string {
  return word.normalize("NFD").replace(/[\u0301\u0308]/g, "").normalize("NFC");
}

/** "SAENZ PEÑA, ROQUE, PRES. DIAGONAL NORTE AV." as "AV. PRES. ROQUE SAENZ PEÑA (DIAGONAL NORTE)": the same words, in the order they are said. */
function naturalOrder(official: string): string {
  if (ODD[official]) return ODD[official];
  let text = official.replace(/,(?=\S)/g, ", ");
  const avenue = / AV\.?$/.test(text);
  text = text.replace(/ AV\.?$/, "");
  const known = /\s*\b(DIAGONAL (?:NORTE|SUR))$/.exec(text)?.[1];
  if (known) text = text.slice(0, -known.length).trim();
  const [surname, ...others] = text.split(",").map((part) => part.trim());
  const rest = others.join(" ");
  const titles = [...rest.matchAll(TITLE)].map((m) => m[1]);
  const given = rest.replace(TITLE, " ").trim();
  // "VIRREY DEL" keeps its place next to the surname, like every given name.
  return [avenue && "AV.", ...titles, given, surname, known && `(${known})`].filter(Boolean).join(" ").replace("DIP.NAC.", "DIP. NAC.").replace(/\s+/g, " ");
}

/** The accents of the feed's other half, which has them: "PERÓN" in Avellaneda says how to write the "PERON" of CABA. */
function accentsFrom(names: string[]): Map<string, string> {
  const forms = new Map<string, Map<string, number>>();
  for (const word of names.flatMap((name) => name.toUpperCase().match(/\p{L}{3,}/gu) ?? [])) {
    const plain = withoutAccents(word);
    const count = forms.get(plain) ?? new Map<string, number>();
    forms.set(plain, count.set(word, (count.get(word) ?? 0) + 1));
  }
  const best = new Map<string, string>();
  for (const [plain, count] of forms) {
    const [form] = [...count].sort((a, b) => b[1] - a[1])[0];
    if (form !== plain) best.set(plain, form);
  }
  return best;
}

async function main() {
  const path = process.argv[2];
  const text = path ? readFileSync(path, "utf8") : await fetch(SOURCE).then((res) => {
    if (!res.ok) throw new Error(`${SOURCE}: HTTP ${res.status}`);
    return res.text();
  });
  const official = new Map<string, string>();
  for (const row of parseCsv(text)) if (row.nomoficial) official.set(streetKey(row.nomoficial), row.nomoficial);

  const stops = readFileSync(join("data", "gtfs", "amba", "colectivos", "stops.txt"), "utf8");
  const names = parseCsv(stops).map((stop) => fixLostLetters(stop.stop_name));
  const numbered = names.map((name) => /^\d+ (.+)$/.exec(name)?.[1]).filter((street) => street !== undefined);
  const accents = accentsFrom(names.filter((name) => !/^\d+ /.test(name)));
  const accented = (name: string) => name.replace(/\p{L}+/gu, (word) => ACCENTS.get(word) ?? accents.get(word) ?? word);

  const streets: Record<string, string> = {};
  const unknown = new Set<string>();
  for (const street of numbered) {
    const found = official.get(streetKey(street));
    if (found) streets[streetKey(street)] = repairAccents(properCase(accented(naturalOrder(found))));
    else unknown.add(street);
  }
  const sorted = Object.fromEntries(Object.entries(streets).sort(([a], [b]) => (a < b ? -1 : 1)));
  writeFileSync(join("src", "lib", "connectors", "amba", "streets.json"), `${JSON.stringify(sorted, null, 1)}\n`);
  console.log(`${Object.keys(sorted).length} calles; sin encontrar: ${[...unknown].filter((s) => !/^DE /.test(s)).join(", ")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
