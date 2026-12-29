// Uploads public/data/<region>/departures/*.json to a bucket, so the deploy does not have to carry
// them (hundreds of MB for the AMBA): the public Supabase Storage one, or the Cloudflare R2 one that
// the Worker in worker/ publishes. At the end it prints the variable that makes the app read them.
//
//   npm run gtfs:ingest                      generate the files first
//   npm run data:upload                      every region in public/data, to Supabase
//   npm run data:upload -- --to=r2           the same, to Cloudflare R2
//   npm run data:upload -- amba              only these regions
//   npm run data:upload -- --dry-run         say what would change, upload nothing
//
// Supabase needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (the secret key: never in the browser);
// DATA_BUCKET picks the bucket (default transito-datos), created public, JSON only, if it does not
// exist. R2 needs R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY. All are read
// from the environment or .env.local.
//
// Only files whose content changed are uploaded, and files of stops that no longer exist are
// deleted. What was uploaded is recorded in <region>/departures-manifest.json in the bucket, which
// is written last: an interrupted run just uploads again next time. Files are overwritten in
// place; the app asks for them with ?v=<data version>, which the CDN treats as a new object.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { r2FromEnv } from "./lib/r2";
import { failure, fetchWithRetries, pool } from "./lib/upload";

const dataRoot = join(process.cwd(), "public", "data");
const MANIFEST = "departures-manifest.json";
/** Browsers keep a file this long; new data versions use a new ?v= URL anyway. */
const CACHE_SECONDS = 3600;
/** The largest AMBA stop file is ~200 KB, and the AMBA manifest ~2 MB. */
const FILE_SIZE_LIMIT = 10 * 1024 * 1024;

interface Manifest {
  version: 1;
  /** File name -> first 16 hex digits of the sha1 of its content: plenty to notice a change. */
  files: Record<string, string>;
}

/** Where the files go. Paths are `<region>/...`; each bucket decides what it puts before them. */
interface Destination {
  concurrency: number;
  prepare(): Promise<void>;
  /** Null when there is none yet. */
  manifest(path: string): Promise<Manifest | null>;
  upload(path: string, body: Uint8Array): Promise<void>;
  remove(paths: string[]): Promise<void>;
  /** What to set in the deploy so the app reads from here. */
  setting: string;
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const to = args.find((arg) => arg.startsWith("--to="))?.slice("--to=".length) ?? "supabase";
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

function request(cfg: Config, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = { apikey: cfg.key, Authorization: `Bearer ${cfg.key}`, ...(init.headers as Record<string, string>) };
  return fetchWithRetries(`${cfg.url}/storage/v1/${path}`, () => ({ ...init, headers }));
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

function supabase(cfg: Config): Destination {
  return {
    concurrency: 12,
    prepare: () => ensureBucket(cfg),
    async manifest(path) {
      // A unique query string skips the CDN copy, which may be older than the last upload.
      const res = await request(cfg, `object/${cfg.bucket}/${path}?fresh=${Date.now()}`);
      if (res.ok) return (await res.json()) as Manifest;
      await res.body?.cancel();
      return null;
    },
    async upload(path, body) {
      const res = await request(cfg, `object/${cfg.bucket}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-upsert": "true", "cache-control": `max-age=${CACHE_SECONDS}` },
        body: new Uint8Array(body),
      });
      if (!res.ok) throw await failure(res, `subir ${path}`);
      await res.body?.cancel();
    },
    async remove(paths) {
      for (let i = 0; i < paths.length; i += 1000) {
        const res = await request(cfg, `object/${cfg.bucket}`, {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prefixes: paths.slice(i, i + 1000) }),
        });
        if (!res.ok) throw await failure(res, "borrar archivos viejos");
        await res.body?.cancel();
      }
    },
    setting: `NEXT_PUBLIC_DEPARTURES_BASE_URL=${cfg.url}/storage/v1/object/public/${cfg.bucket}`,
  };
}

function r2(): Destination {
  const bucket = r2FromEnv();
  const concurrency = 48;
  return {
    concurrency,
    prepare: async () => {},
    // The Worker publishes data/<region>/departures/, and nothing else under data/.
    manifest: async (path) => ((await (await bucket.get(`data/${path}`))?.json()) as Manifest | undefined) ?? null,
    upload: (path, body) => bucket.put(`data/${path}`, body, "application/json"),
    remove: (paths) => pool(paths, concurrency, "borrados", (path) => bucket.remove(`data/${path}`)),
    setting: "NEXT_PUBLIC_FILES_URL=<URL del Worker> (y sin NEXT_PUBLIC_DEPARTURES_BASE_URL, que tiene prioridad)",
  };
}

/** Null for a dry run without credentials: then everything counts as new. */
function destination(): Destination | null {
  if (to === "r2") return r2();
  if (to !== "supabase") throw new Error(`--to=${to}: tiene que ser supabase o r2`);
  const cfg = config();
  return cfg && supabase(cfg);
}

async function main() {
  const bucket = destination();
  if (!existsSync(dataRoot)) throw new Error("No existe public/data: corré npm run gtfs:ingest");
  const regions = readdirSync(dataRoot).filter(
    (region) => (onlyRegions.length === 0 || onlyRegions.includes(region)) && existsSync(join(dataRoot, region, "network.json")),
  );
  if (regions.length === 0) throw new Error("No hay regiones para subir en public/data");
  if (!dryRun) await bucket?.prepare();

  for (const region of regions) {
    const dir = join(dataRoot, region, "departures");
    const network = JSON.parse(readFileSync(join(dataRoot, region, "network.json"), "utf8")) as { sample?: boolean; noTimetable?: boolean };
    if (!existsSync(dir) && !network.noTimetable) {
      throw new Error(`public/data/${region} no tiene departures/: corré npm run gtfs:ingest (sin --build)`);
    }
    const local: Manifest = { version: 1, files: {} };
    // Without a timetable there is nothing to upload, but what it had before still has to go.
    for (const name of network.noTimetable ? [] : readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      local.files[name] = createHash("sha1").update(readFileSync(join(dir, name))).digest("hex").slice(0, 16);
    }
    const found = await bucket?.manifest(`${region}/${MANIFEST}`);
    const remote: Manifest = found?.version === 1 && found.files && typeof found.files === "object" ? found : { version: 1, files: {} };
    const changed = Object.keys(local.files).filter((name) => remote.files[name] !== local.files[name]);
    const gone = Object.keys(remote.files).filter((name) => !(name in local.files));
    console.log(
      `[${region}] ${network.sample ? "datos de ejemplo" : "datos reales"}: ${Object.keys(local.files).length} archivos, ` +
        `${changed.length} para subir, ${gone.length} para borrar${dryRun ? " (simulación)" : ""}.`,
    );
    if (dryRun || !bucket) continue;

    await pool(changed, bucket.concurrency, `[${region}] subidos`, (name) =>
      bucket.upload(`${region}/departures/${name}`, readFileSync(join(dir, name))),
    );
    if (gone.length > 0) await bucket.remove(gone.map((name) => `${region}/departures/${name}`));
    // Not when nothing changed: in R2 every write counts towards the monthly limit.
    if (changed.length + gone.length > 0) await bucket.upload(`${region}/${MANIFEST}`, Buffer.from(JSON.stringify(local)));
    console.log(`[${region}] listo.`);
  }

  if (bucket && !dryRun) console.log(`\nPoné en el entorno del deploy:\n  ${bucket.setting}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
