// Downloads the real GTFS feeds that the connectors declare (StaticFeed.download) and unzips
// them into data/gtfs/<feed.dir>. The zips and the unzipped feeds are not committed.
//
//   npm run gtfs:fetch                 every region
//   npm run gtfs:fetch -- amba         only these regions
//   npm run gtfs:fetch -- amba/subte   only these feeds
//
// A feed that fails to download keeps its previous copy; the others still run. Each download is
// tried up to four times (network errors, a minute without data, 429 and 5xx).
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

const ATTEMPTS = 4;
/** A download that receives nothing for this long is dropped and tried again. */
const STALL_MS = 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** "fetch failed" says nothing; the cause (ECONNRESET, ETIMEDOUT…) is what helps. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause as { code?: string; message?: string } | undefined;
  const detail = cause?.code ?? cause?.message;
  return detail && !error.message.includes(detail) ? `${error.message} (${detail})` : error.message;
}

class HttpError extends Error {
  constructor(
    url: string,
    readonly status: number,
  ) {
    super(`${url}: HTTP ${status}`);
  }
}

async function downloadOnce(url: string, partial: string): Promise<void> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(new Error(`sin datos durante ${STALL_MS / 1000} s`)), STALL_MS);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error(`sin datos durante ${STALL_MS / 1000} s`)), STALL_MS);
  };
  try {
    const res = await fetch(url, { redirect: "follow", signal: controller.signal });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new HttpError(url, res.status);
    }
    const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
    body.on("data", alive);
    await pipeline(body, createWriteStream(partial), { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Retries network errors, stalls, 429 and 5xx; the public portals drop connections now and then. */
async function download(url: string, path: string, label: string): Promise<void> {
  const partial = `${path}.parcial`;
  for (let attempt = 1; ; attempt++) {
    try {
      await downloadOnce(url, partial);
      renameSync(partial, path);
      return;
    } catch (error) {
      rmSync(partial, { force: true });
      const retriable = !(error instanceof HttpError) || error.status === 429 || error.status >= 500;
      if (!retriable || attempt >= ATTEMPTS) throw new Error(describe(error), { cause: error });
      const wait = 2000 * 2 ** (attempt - 1);
      console.warn(`[${label}] intento ${attempt} de ${ATTEMPTS} falló: ${describe(error)}. Reintento en ${wait / 1000} s.`);
      await sleep(wait);
    }
  }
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
        await download(feed.download, zip, label);
        const entries = unzipInto(zip, dir);
        console.log(`[${label}] ${mb(statSync(zip).size)} MB, ${entries.length} archivos en data/gtfs/${feed.dir}`);
        fetched++;
      } catch (error) {
        console.error(`[${label}] FALLÓ: ${describe(error)}`);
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
