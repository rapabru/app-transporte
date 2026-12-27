// Turns the City's "Bocas de Subte" into public/bocas/subte.json, which is committed.
//
//   npm run bocas:build                                         downloads it
//   npm run bocas:build -- --fecha=2019-09-13 bocas.geojson    from a file already downloaded
//
// The date is that of the file (Last-Modified), not the "last updated" of its page on the portal: that
// one said 15/12/2026 for a file that had not changed since 2019.
// https://data.buenosaires.gob.ar/dataset/bocas-subte (CC BY 2.5 AR)

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildEntrances } from "../src/lib/entrances/entrances";

const SOURCE = "https://cdn.buenosaires.gob.ar/datosabiertos/datasets/sbase/bocas-subte/bocas-de-subte.geojson";

async function download(): Promise<{ text: string; date?: string }> {
  const res = await fetch(SOURCE);
  if (!res.ok) throw new Error(`${SOURCE}: HTTP ${res.status}`);
  const modified = new Date(res.headers.get("last-modified") ?? NaN);
  return { text: await res.text(), date: Number.isNaN(modified.getTime()) ? undefined : modified.toISOString().slice(0, 10) };
}

async function main() {
  const args = process.argv.slice(2);
  const path = args.find((arg) => !arg.startsWith("--"));
  const source = path ? { text: readFileSync(path, "utf8") } : await download();
  const date = args.find((arg) => arg.startsWith("--fecha="))?.slice("--fecha=".length) ?? ("date" in source ? source.date : undefined);
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Falta --fecha=AAAA-MM-DD, el día del archivo");
  const file = buildEntrances(JSON.parse(source.text), date);
  const dir = join(process.cwd(), "public", "bocas");
  mkdirSync(dir, { recursive: true });
  const json = `{"updated":${JSON.stringify(file.updated)},"entrances":[\n${file.entrances.map((e) => JSON.stringify(e)).join(",\n")}\n]}\n`;
  writeFileSync(join(dir, "subte.json"), json);
  console.log(`public/bocas/subte.json: ${file.entrances.length} bocas, archivo del ${file.updated}, ${Math.round(json.length / 1024)} KB`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
