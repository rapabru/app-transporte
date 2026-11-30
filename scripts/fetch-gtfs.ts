// Downloads the real GTFS feeds that the connectors declare (StaticFeed.download) and unzips
// them into data/gtfs/<feed.dir>. The zips and the unzipped feeds are not committed.
//
//   npm run gtfs:fetch                 every region
//   npm run gtfs:fetch -- amba         only these regions
//   npm run gtfs:fetch -- amba/subte   only these feeds
//
// A feed that fails to download keeps its previous copy; the others still run.
//
// Uses the system `unzip`. A feed is replaced only once its new copy is complete. A zip that
// only holds another zip is opened once more.

import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CONNECTORS } from "../src/lib/connectors";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
/** A GTFS zip holds plain .txt tables at its root; anything else is refused. */
const GTFS_ENTRY = /^[a-z_]+\.txt$/;
const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1).replace(".", ",");

async function download(url: string, path: string): Promise<void> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const partial = `${path}.parcial`;
  await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream), createWriteStream(partial));
  renameSync(partial, path);
}

const listZip = (zip: string) => execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n").filter(Boolean);

function unzipInto(zip: string, dir: string, depth = 0): string[] {
  const entries = listZip(zip);
  // The subte feed is a zip holding a single zip (named "subte_gtfs", without extension).
  if (depth === 0 && entries.length === 1 && !GTFS_ENTRY.test(entries[0]) && /^[\w.-]+$/.test(entries[0])) {
    const inner = `${zip}.interno`;
    writeFileSync(inner, execFileSync("unzip", ["-p", zip, entries[0]], { maxBuffer: 1 << 30 }));
    try {
      return unzipInto(inner, dir, depth + 1);
    } finally {
      rmSync(inner, { force: true });
    }
  }
  const bad = entries.filter((name) => !GTFS_ENTRY.test(name));
  if (bad.length > 0) throw new Error(`${zip}: entradas inesperadas en el zip: ${bad.join(", ")}`);
  const next = `${dir}.nuevo`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  execFileSync("unzip", ["-oq", zip, "-d", next]);
  rmSync(dir, { recursive: true, force: true });
  renameSync(next, dir);
  return entries;
}

async function main() {
  const only = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
  const wanted = (region: string, feed: string) =>
    only.length === 0 || only.includes(region) || only.includes(`${region}/${feed}`);
  let fetched = 0;
  const failed: string[] = [];
  for (const connector of Object.values(CONNECTORS)) {
    for (const feed of connector.feeds) {
      if (!feed.download || !wanted(connector.id, feed.id)) continue;
      const label = `${connector.id}/${feed.id}`;
      const dir = join(gtfsRoot, feed.dir);
      const zip = join(gtfsRoot, connector.id, "_descargas", `${feed.id}.zip`);
      mkdirSync(dirname(zip), { recursive: true });
      console.log(`[${label}] descargando ${feed.download}`);
      try {
        await download(feed.download, zip);
        const entries = unzipInto(zip, dir);
        console.log(`[${label}] ${mb(statSync(zip).size)} MB, ${entries.length} archivos en data/gtfs/${feed.dir}`);
        fetched++;
      } catch (error) {
        console.error(`[${label}] FALLÓ: ${error instanceof Error ? error.message : error}`);
        failed.push(label);
      }
    }
  }
  if (fetched === 0 && failed.length === 0) console.log("No hay feeds reales para descargar con esos filtros.");
  else if (fetched > 0 && !existsSync(join(process.cwd(), "public", "data"))) console.log("Listo. Ahora: npm run gtfs:ingest");
  if (failed.length > 0) {
    console.error(`No se pudieron bajar: ${failed.join(", ")}. Se conserva la copia anterior, si había.`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
