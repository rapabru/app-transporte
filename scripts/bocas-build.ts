// Turns the City's "Bocas de Subte" into public/bocas/subte.json, which is committed.
//
//   npm run bocas:build -- --fecha=2026-12-15                  downloads it
//   npm run bocas:build -- --fecha=2026-12-15 bocas.geojson    from a file already downloaded
//
// --fecha is the "last updated" day that the portal shows: the file does not carry it.
// https://data.buenosaires.gob.ar/dataset/bocas-subte (CC BY 2.5 AR)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildEntrances } from "../src/lib/entrances/entrances";

const SOURCE = "https://cdn.buenosaires.gob.ar/datosabiertos/datasets/sbase/bocas-subte/bocas-de-subte.geojson";

async function download(): Promise<string> {
  const res = await fetch(SOURCE);
  if (!res.ok) throw new Error(`${SOURCE}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const args = process.argv.slice(2);
  const date = args.find((arg) => arg.startsWith("--fecha="))?.slice("--fecha=".length);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Falta --fecha=AAAA-MM-DD, el día de la última actualización que muestra el portal");
  const path = args.find((arg) => !arg.startsWith("--"));
  const file = buildEntrances(JSON.parse(path ? readFileSync(path, "utf8") : await download()), date);
  const dir = join(process.cwd(), "public", "bocas");
  mkdirSync(dir, { recursive: true });
  const json = `{"updated":${JSON.stringify(file.updated)},"entrances":[\n${file.entrances.map((e) => JSON.stringify(e)).join(",\n")}\n]}\n`;
  writeFileSync(join(dir, "subte.json"), json);
  console.log(`public/bocas/subte.json: ${file.entrances.length} bocas, ${Math.round(json.length / 1024)} KB`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
