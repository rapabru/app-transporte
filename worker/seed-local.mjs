// Copies the generated files into the local bucket that `npm run dev` serves, so the Worker can be
// tried without touching the real one:
//
//   npm run seed                every region's departures and the maps in ../data/maps
//   npm run seed -- laplata     only this region's departures, and the maps

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy } from "wrangler";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const onlyRegions = process.argv.slice(2);
const files = [];

const maps = join(root, "data", "maps");
if (existsSync(maps)) {
  for (const name of readdirSync(maps)) if (name.endsWith(".pmtiles")) files.push([`maps/${name}`, join(maps, name)]);
}
const data = join(root, "public", "data");
for (const region of existsSync(data) ? readdirSync(data) : []) {
  const dir = join(data, region, "departures");
  if ((onlyRegions.length > 0 && !onlyRegions.includes(region)) || !existsSync(dir)) continue;
  for (const name of readdirSync(dir)) if (name.endsWith(".json")) files.push([`data/${region}/departures/${name}`, join(dir, name)]);
}

const { env, dispose } = await getPlatformProxy();
let next = 0;
await Promise.all(
  Array.from({ length: 16 }, async () => {
    while (next < files.length) {
      const [key, path] = files[next++];
      await env.FILES.put(key, readFileSync(path));
    }
  }),
);
await dispose();
console.log(`${files.length} archivos en el bucket local.`);
