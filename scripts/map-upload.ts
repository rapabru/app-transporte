// Publishes the basemap that `npm run map:build` left in data/maps to the Cloudflare R2 bucket, and
// points the app at it (src/lib/map/basemap.json, to be committed and deployed).
//
//   npm run map:upload                    the newest one
//   npm run map:upload -- <file name>     that one
//
// Needs R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY, read from the
// environment or .env.local. Older maps stay in the bucket: the deployed app reads one until the
// next deploy.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { r2FromEnv } from "./lib/r2";

const mapsDir = join(process.cwd(), "data", "maps");
const NAME = /^transito-\d{8}-[0-9a-f]{8}\.pmtiles$/;

async function main() {
  const wanted = process.argv[2];
  const maps = existsSync(mapsDir) ? readdirSync(mapsDir).filter((name) => NAME.test(name)).sort() : [];
  const name = wanted ? maps.find((map) => map === wanted) : maps.at(-1);
  if (!name) throw new Error(`No está data/maps/${wanted ?? "transito-*.pmtiles"}: corré npm run map:build`);

  const bucket = r2FromEnv();
  const key = `maps/${name}`;
  const content = readFileSync(join(mapsDir, name));
  // The name carries a hash of the content, so the same name and size is the same map.
  if ((await bucket.size(key)) === content.length) {
    console.log(`${key} ya estaba en el bucket.`);
  } else {
    console.log(`Subiendo ${key} (${(content.length / 1e6).toFixed(1).replace(".", ",")} MB)…`);
    await bucket.put(key, content, "application/vnd.pmtiles");
    if ((await bucket.size(key)) !== content.length) throw new Error(`${key} no quedó completo en el bucket: corré el comando de nuevo`);
  }

  writeFileSync(join(process.cwd(), "src", "lib", "map", "basemap.json"), `{ "file": "${key}" }\n`);
  console.log("Listo. La app usa este mapa desde el próximo deploy: commiteá src/lib/map/basemap.json si cambió.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
