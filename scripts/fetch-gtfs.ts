// Downloads the real GTFS feeds that the connectors declare (StaticFeed.download) and unzips
// them into data/gtfs/<feed.dir>. The zips and the unzipped feeds are not committed.
//
//   npm run gtfs:fetch                 every region
//   npm run gtfs:fetch -- amba         only these regions
//   npm run gtfs:fetch -- amba/subte   only these feeds
//   npm run gtfs:fetch -- --force      download again even if the portal says nothing changed
//
// The zips are kept (data/gtfs/<region>/_descargas, or .next/cache/gtfs on Vercel, whose build
// cache restores that folder) with the ETag and Last-Modified the portal sent. The next run asks
// with If-None-Match / If-Modified-Since: an unchanged feed answers 304 and its zip is reused, so
// a build does not download the 200 MB bus feed again (about 8 minutes from Vercel's machines).
//
// Each download is tried up to four times (network errors, a minute without data, 429 and 5xx).
// A feed that still fails uses the zip from the previous run if there is one; otherwise it keeps
// its previous unzipped copy, the others still run, and the command fails.
//
// Uses the system `unzip`. A feed is replaced only once its new copy is complete. A zip that
// only holds another zip is opened once more.

import { execFileSync } from "node:child_process";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { CONNECTORS } from "../src/lib/connectors";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
/** Where the zips are kept between runs. On Vercel only .next/cache survives from one build to the next. */
const zipPath = (region: string, feed: string) =>
  process.env.VERCEL
    ? join(process.cwd(), ".next", "cache", "gtfs", region, `${feed}.zip`)
    : join(gtfsRoot, region, "_descargas", `${feed}.zip`);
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

/** What the portal said about the zip we hold, to ask next time whether it changed. */
interface Validators {
  url: string;
  etag?: string;
  lastModified?: string;
}

function readValidators(zip: string, url: string): Validators | null {
  if (!existsSync(zip) || !existsSync(`${zip}.json`)) return null;
  try {
    const saved = JSON.parse(readFileSync(`${zip}.json`, "utf8")) as Validators;
    return saved.url === url && (saved.etag || saved.lastModified) ? saved : null;
  } catch {
    return null;
  }
}

/** "unchanged" when the portal answers 304 to the validators; the body is in `partial` otherwise. */
async function downloadOnce(
  url: string,
  partial: string,
  known: Validators | null,
): Promise<{ unchanged: true } | { unchanged: false; validators: Validators }> {
  const controller = new AbortController();
  let timer = setTimeout(() => controller.abort(new Error(`sin datos durante ${STALL_MS / 1000} s`)), STALL_MS);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new Error(`sin datos durante ${STALL_MS / 1000} s`)), STALL_MS);
  };
  try {
    const headers: Record<string, string> = {};
    if (known?.etag) headers["If-None-Match"] = known.etag;
    if (known?.lastModified) headers["If-Modified-Since"] = known.lastModified;
    const res = await fetch(url, { redirect: "follow", signal: controller.signal, headers });
    if (res.status === 304 && known) {
      await res.body?.cancel();
      return { unchanged: true };
    }
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      throw new HttpError(url, res.status);
    }
    const body = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream);
    body.on("data", alive);
    await pipeline(body, createWriteStream(partial), { signal: controller.signal });
    return {
      unchanged: false,
      validators: {
        url,
        etag: res.headers.get("etag") ?? undefined,
        lastModified: res.headers.get("last-modified") ?? undefined,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Retries network errors, stalls, 429 and 5xx; the public portals drop connections now and then. */
type Outcome = "nuevo" | "sin cambios" | "copia anterior";

async function download(url: string, path: string, label: string, force: boolean): Promise<Outcome> {
  const partial = `${path}.parcial`;
  const known = force ? null : readValidators(path, url);
  for (let attempt = 1; ; attempt++) {
    try {
      const result = await downloadOnce(url, partial, known);
      if (result.unchanged) return "sin cambios";
      renameSync(partial, path);
      writeFileSync(`${path}.json`, JSON.stringify(result.validators));
      return "nuevo";
    } catch (error) {
      rmSync(partial, { force: true });
      const retriable = !(error instanceof HttpError) || error.status === 429 || error.status >= 500;
      if (!retriable || attempt >= ATTEMPTS) {
        // The zip from the previous run is a complete feed; better than failing the whole build.
        if (existsSync(path) && readValidators(path, url)) {
          console.warn(`[${label}] no se pudo bajar (${describe(error)}); se usa el zip de la corrida anterior.`);
          return "copia anterior";
        }
        throw new Error(describe(error), { cause: error });
      }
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
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const only = args.filter((arg) => !arg.startsWith("-"));
  const wanted = (region: string, feed: string) =>
    only.length === 0 || only.includes(region) || only.includes(`${region}/${feed}`);
  let fetched = 0;
  const failed: string[] = [];
  for (const connector of Object.values(CONNECTORS)) {
    for (const feed of connector.feeds) {
      if (!feed.download || !wanted(connector.id, feed.id)) continue;
      const label = `${connector.id}/${feed.id}`;
      const dir = join(gtfsRoot, feed.dir);
      const zip = zipPath(connector.id, feed.id);
      mkdirSync(dirname(zip), { recursive: true });
      console.log(`[${label}] descargando ${feed.download}`);
      try {
        const how = await download(feed.download, zip, label, force);
        const entries = unzipInto(zip, dir);
        console.log(
          `[${label}] ${mb(statSync(zip).size)} MB (${how}), ${entries.length} archivos en data/gtfs/${feed.dir}`,
        );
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
