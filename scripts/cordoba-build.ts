// The lines of Córdoba out of OpenStreetMap, as the feed data/gtfs/cordoba/osm that `npm run gtfs:ingest` reads.
//
//   npm run cordoba:build                  asks Overpass for them
//   npm run cordoba:build -- cordoba.json  from an answer already downloaded

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { OVERPASS_QUERY, osmToGtfs, type OsmElement } from "../src/lib/connectors/cordoba/osm";

const OVERPASS = "https://overpass.private.coffee/api/interpreter";

async function download(): Promise<string> {
  const res = await fetch(OVERPASS, { method: "POST", body: new URLSearchParams({ data: OVERPASS_QUERY }) });
  if (!res.ok) throw new Error(`${OVERPASS}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const path = process.argv[2];
  const { elements, remark, osm3s } = JSON.parse(path ? readFileSync(path, "utf8") : await download()) as {
    elements: OsmElement[];
    remark?: string;
    osm3s: { timestamp_osm_base: string };
  };
  // Overpass answers 200 with what it got to when it runs out of time.
  if (remark) throw new Error(`Overpass: ${remark}`);
  const { files, lines, trips, stops, gaps, skipped } = osmToGtfs(elements);
  if (lines < 60) throw new Error(`solo ${lines} líneas: la respuesta no parece completa`);
  const dir = join(process.cwd(), "data", "gtfs", "cordoba", "osm");
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, `${name}.txt`), text);
  console.log(`${dir}: ${lines} líneas, ${trips} recorridos, ${stops} paradas; datos del ${osm3s.timestamp_osm_base}.`);
  console.log(`Cortes de más de 30 m en los trazados: ${gaps}. Afuera: ${skipped.join(", ") || "ninguno"}.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
