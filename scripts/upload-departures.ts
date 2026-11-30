// Uploads public/data/<region>/departures/*.json to a public Supabase Storage bucket, so the
// deploy does not have to carry them (hundreds of MB for the AMBA). The app reads them from
// NEXT_PUBLIC_DEPARTURES_BASE_URL, which this script prints at the end.
//
//   npm run gtfs:ingest                      generate the files first
//   npm run data:upload                      every region in public/data
//   npm run data:upload -- amba              only these regions
//   npm run data:upload -- --dry-run         say what would change, upload nothing
//
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (the secret key: never in the browser), read
// from the environment or .env.local. DATA_BUCKET picks the bucket (default transito-datos); it is
// created public, JSON only, if it does not exist.
//
// Only files whose content changed are uploaded, and files of stops that no longer exist are
// deleted. What was uploaded is recorded in <region>/departures-manifest.json in the bucket, which
// is written last: an interrupted run just uploads again next time. Files are overwritten in
// place; the app asks for them with ?v=<data version>, which the CDN treats as a new object.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dataRoot = join(process.cwd(), "public", "data");
const MANIFEST = "departures-manifest.json";
const CONCURRENCY = 12;
const ATTEMPTS = 4;
/** Browsers keep a file this long; new data versions use a new ?v= URL anyway. */
const CACHE_SECONDS = 3600;
/** The largest AMBA stop file is ~200 KB, and the AMBA manifest ~2 MB. */
const FILE_SIZE_LIMIT = 10 * 1024 * 1024;

interface Manifest {
  version: 1;
  /** File name -> first 16 hex digits of the sha1 of its content: plenty to notice a change. */
  files: Record<string, string>;
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const onlyRegions = args.filter((arg) => !arg.startsWith("-"));

function config() {
  const url = (process.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  const bucket = process.env.DATA_BUCKET || "transito-datos";
  if (!/^[a-z0-9][a-z0-9_-]{1,62}$/.test(bucket)) throw new Error(`DATA_BUCKET=${bucket} no es un nombre de bucket válido`);
  if (!url || !key) {
    if (dryRun) return null;
    throw new Error("Faltan SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY (en el entorno o en .env.local)");
  }
  const parsed = new URL(url);
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !local) throw new Error("SUPABASE_URL tiene que ser https");
  return { url, key, bucket };
}
type Config = NonNullable<ReturnType<typeof config>>;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** fetch with retries on network errors, 429 and 5xx. */
async function request(cfg: Config, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, ...(init.headers as Record<string, string>) };
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${cfg.url}/storage/v1/${path}`, { ...init, headers });
      if ((res.status === 429 || res.status >= 500) && attempt < ATTEMPTS) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      return res;
    } catch (error) {
      if (attempt >= ATTEMPTS) throw error;
      await sleep(500 * 2 ** attempt);
    }
  }
}

async function failure(res: Response, what: string): Promise<Error> {
  return new Error(`${what}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
}

async function ensureBucket(cfg: Config): Promise<void> {
  const res = await request(cfg, `bucket/${cfg.bucket}`);
  if (res.ok) {
    const bucket = (await res.json()) as { public?: boolean };
    if (!bucket.public) {
      throw new Error(`El bucket ${cfg.bucket} existe pero no es público; la app no podría leerlo. Revisalo en Supabase.`);
    }
    return;
  }
  await res.body?.cancel();
  console.log(`Creando el bucket público ${cfg.bucket}…`);
  const created = await request(cfg, "bucket", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: cfg.bucket,
      name: cfg.bucket,
      public: true,
      file_size_limit: FILE_SIZE_LIMIT,
      allowed_mime_types: ["application/json"],
    }),
  });
  if (!created.ok) throw await failure(created, `crear el bucket ${cfg.bucket}`);
}

async function remoteManifest(cfg: Config | null, region: string): Promise<Manifest> {
  const empty: Manifest = { version: 1, files: {} };
  if (!cfg) return empty;
  // A unique query string skips the CDN copy, which may be older than the last upload.
  const res = await request(cfg, `object/${cfg.bucket}/${region}/${MANIFEST}?fresh=${Date.now()}`);
  if (!res.ok) {
    await res.body?.cancel();
    return empty;
  }
  const manifest = (await res.json()) as Manifest;
  return manifest?.version === 1 && manifest.files && typeof manifest.files === "object" ? manifest : empty;
}

async function upload(cfg: Config, path: string, body: Buffer | string): Promise<void> {
  const res = await request(cfg, `object/${cfg.bucket}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-upsert": "true", "cache-control": `max-age=${CACHE_SECONDS}` },
    body: typeof body === "string" ? body : new Uint8Array(body),
  });
  if (!res.ok) throw await failure(res, `subir ${path}`);
  await res.body?.cancel();
}

async function remove(cfg: Config, paths: string[]): Promise<void> {
  for (let i = 0; i < paths.length; i += 1000) {
    const res = await request(cfg, `object/${cfg.bucket}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: paths.slice(i, i + 1000) }),
    });
    if (!res.ok) throw await failure(res, "borrar archivos viejos");
    await res.body?.cancel();
  }
}

/** Runs `work` over `items` with at most CONCURRENCY at a time, reporting progress. */
async function pool<T>(items: T[], label: string, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  let done = 0;
  let lastReport = 0;
  const worker = async () => {
    while (next < items.length) {
      const item = items[next++];
      await work(item);
      done++;
      if (Date.now() - lastReport > 5000) {
        lastReport = Date.now();
        console.log(`  ${label}: ${done.toLocaleString("es-AR")} de ${items.length.toLocaleString("es-AR")}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
}

async function main() {
  const cfg = config();
  if (!existsSync(dataRoot)) throw new Error("No existe public/data: corré npm run gtfs:ingest");
  const regions = readdirSync(dataRoot).filter(
    (region) => (onlyRegions.length === 0 || onlyRegions.includes(region)) && existsSync(join(dataRoot, region, "network.json")),
  );
  if (regions.length === 0) throw new Error("No hay regiones para subir en public/data");
  if (cfg && !dryRun) await ensureBucket(cfg);

  for (const region of regions) {
    const dir = join(dataRoot, region, "departures");
    if (!existsSync(dir)) {
      throw new Error(`public/data/${region} no tiene departures/: corré npm run gtfs:ingest (sin --build)`);
    }
    const network = JSON.parse(readFileSync(join(dataRoot, region, "network.json"), "utf8")) as { sample?: boolean };
    const local: Manifest = { version: 1, files: {} };
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      local.files[name] = createHash("sha1").update(readFileSync(join(dir, name))).digest("hex").slice(0, 16);
    }
    const remote = await remoteManifest(cfg, region);
    const changed = Object.keys(local.files).filter((name) => remote.files[name] !== local.files[name]);
    const gone = Object.keys(remote.files).filter((name) => !(name in local.files));
    console.log(
      `[${region}] ${network.sample ? "datos de ejemplo" : "datos reales"}: ${Object.keys(local.files).length} archivos, ` +
        `${changed.length} para subir, ${gone.length} para borrar${dryRun ? " (simulación)" : ""}.`,
    );
    if (dryRun || !cfg) continue;

    await pool(changed, `[${region}] subidos`, (name) => upload(cfg, `${region}/departures/${name}`, readFileSync(join(dir, name))));
    if (gone.length > 0) await remove(cfg, gone.map((name) => `${region}/departures/${name}`));
    await upload(cfg, `${region}/${MANIFEST}`, JSON.stringify(local));
    console.log(`[${region}] listo.`);
  }

  if (cfg && !dryRun) {
    console.log(`\nPoné en el entorno del deploy:\n  NEXT_PUBLIC_DEPARTURES_BASE_URL=${cfg.url}/storage/v1/object/public/${cfg.bucket}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
