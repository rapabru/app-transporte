// Read-only access to the public files kept in a private Cloudflare R2 bucket: the basemap
// (maps/*.pmtiles, read by ranges) and the scheduled departures (data/<region>/departures/*.json).
// Anything else in the bucket answers 404, so it can also hold files that are not published.
//
// Deployed apart from the app (see "Archivos en Cloudflare R2" in docs/despliegue.md). It holds no keys:
// the bucket is a binding, and ALLOWED_ORIGINS a plain variable, both in wrangler.jsonc.

// The few parts of the Workers runtime used here. Its own type package redefines the DOM types the
// app is checked with, and this way `npm run check` covers the Worker without installing its tools.
interface StoredObject {
  size: number;
  httpEtag: string;
  body?: ReadableStream<Uint8Array>;
}
type ByteRange = { offset: number; length?: number } | { suffix: number };
export interface Env {
  FILES: {
    get(key: string, options?: { range?: ByteRange }): Promise<StoredObject | null>;
    head(key: string): Promise<StoredObject | null>;
  };
  /** Origins of the app, separated by commas. localhost is always allowed. */
  ALLOWED_ORIGINS: string;
}
interface Context {
  waitUntil(promise: Promise<unknown>): void;
}

const PUBLISHED = [
  // The name changes with the content, so a copy never goes stale.
  { path: /^\/maps\/[\w.-]+\.pmtiles$/, type: "application/vnd.pmtiles", cache: "public, max-age=31536000, immutable" },
  // Overwritten in place by each upload; the app asks for them with ?v=<data version>.
  { path: /^\/data\/[\w-]+\/departures\/[\w.-]+\.json$/, type: "application/json", cache: "public, max-age=3600" },
];
/** Tiles, map directories and stop files are far smaller; the whole map is not worth a copy per data center. */
const MAX_EDGE_COPY = 5 * 1024 * 1024;

function isAllowedOrigin(origin: string, env: Env): boolean {
  if (env.ALLOWED_ORIGINS.split(",").some((allowed) => allowed.trim() === origin)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/** Null when there is no range to honour: a missing, malformed or multiple one gets the whole file, as HTTP asks. */
function parseRange(header: string | null): ByteRange | null {
  const match = /^bytes=(\d{0,15})-(\d{0,15})$/.exec(header ?? "");
  if (!match || (!match[1] && !match[2])) return null;
  const [start, end] = [Number(match[1]), Number(match[2])];
  if (!match[1]) return { suffix: end };
  if (!match[2]) return { offset: start };
  return end < start ? null : { offset: start, length: end - start + 1 };
}

const isUnsatisfiable = (range: ByteRange, size: number) => ("suffix" in range ? range.suffix === 0 : range.offset >= size);

/** Weak comparison: the edge marks the ETag as weak when it compresses a JSON file. */
function matchesEtag(header: string | null, etag: string): boolean {
  const plain = (value: string) => value.trim().replace(/^W\//, "");
  return !!header && header.split(",").some((value) => value.trim() === "*" || plain(value) === plain(etag));
}

/** One object, or a part of it, from the edge cache or the bucket. */
async function read(request: Request, key: string, range: ByteRange | null, cache: string, env: Env, context: Context) {
  // Not in the DOM types.
  const edge = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const copyUrl = new URL(request.url);
  // Only a data version counts: any other query would let a visitor make as many copies as they like.
  const version = copyUrl.searchParams.get("v");
  copyUrl.search = "";
  if (version && /^[\d:.TZ-]{10,30}$/.test(version)) copyUrl.searchParams.set("v", version);
  // The edge refuses to store a 206, so each part is stored as a whole response of its own.
  if (range) copyUrl.searchParams.set("part", JSON.stringify(range));

  const copy = await edge?.match(copyUrl.href);
  if (copy) return { etag: copy.headers.get("ETag")!, size: Number(copy.headers.get("X-Object-Size")), body: copy.body };

  const object = await env.FILES.get(key, range ? { range } : undefined);
  if (!object) return null;
  const found = { etag: object.httpEtag, size: object.size, body: object.body ?? null };
  const length = range ? partOf(range, object.size).length : object.size;
  if (!edge || !found.body || length > MAX_EDGE_COPY) return found;
  const [answer, stored] = found.body.tee();
  const headers = {
    "Cache-Control": cache,
    "Content-Length": String(length),
    ETag: object.httpEtag,
    "X-Object-Size": String(object.size),
  };
  context.waitUntil(edge.put(copyUrl.href, new Response(stored, { headers })).catch(() => {}));
  return { ...found, body: answer };
}

function partOf(range: ByteRange, size: number): { offset: number; length: number } {
  if ("suffix" in range) return { offset: Math.max(0, size - range.suffix), length: Math.min(range.suffix, size) };
  return { offset: range.offset, length: Math.min(range.length ?? Infinity, size - range.offset) };
}

/** Not awaited: a body that is also being copied to the edge only finishes cancelling when both readers cancel. */
function discard(body: ReadableStream | null) {
  body?.cancel().catch(() => {});
}

async function answer(request: Request, env: Env, context: Context, headers: Headers): Promise<Response> {
  const refuse = (status: number, error: string) => {
    headers.set("Content-Type", "application/json");
    return new Response(request.method === "HEAD" ? null : JSON.stringify({ error }), { status, headers });
  };
  if (request.method === "OPTIONS") {
    headers.set("Access-Control-Allow-Methods", "GET, HEAD");
    headers.set("Access-Control-Allow-Headers", "Range, If-Range, If-Match, If-None-Match");
    headers.set("Access-Control-Max-Age", "86400");
    return new Response(null, { status: 204, headers });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    headers.set("Allow", "GET, HEAD, OPTIONS");
    return refuse(405, "Solo lectura");
  }

  const { pathname } = new URL(request.url);
  const kind = PUBLISHED.find(({ path }) => path.test(pathname));
  if (!kind) return refuse(404, "No existe");
  const key = pathname.slice(1);
  let range = request.method === "GET" ? parseRange(request.headers.get("Range")) : null;
  let object;
  try {
    object = request.method === "HEAD" ? await headOf(key, env) : await read(request, key, range, kind.cache, env, context);
    const condition = request.headers.get("If-Range");
    if (object && range && condition && condition !== object.etag) {
      // The part would belong to another version of the file than the one the client has.
      discard(object.body);
      range = null;
      object = await read(request, key, null, kind.cache, env, context);
    }
  } catch (error) {
    // R2 answers a range that starts past the end with this error instead of an object.
    const size = range && String(error).includes("(10039)") ? (await env.FILES.head(key))?.size : undefined;
    if (size === undefined) {
      headers.set("Cache-Control", "no-store");
      return refuse(503, "No se pudo leer el archivo");
    }
    object = { etag: "", size, body: null };
  }
  if (!object) {
    // Nothing departs from the last stop of a line, so a missing file is a common, valid answer.
    headers.set("Cache-Control", "public, max-age=300");
    return refuse(404, "No existe");
  }
  if (range && isUnsatisfiable(range, object.size)) {
    discard(object.body);
    headers.set("Content-Range", `bytes */${object.size}`);
    return refuse(416, "Fuera del archivo");
  }

  headers.set("ETag", object.etag);
  headers.set("Cache-Control", kind.cache);
  headers.set("Accept-Ranges", "bytes");
  const bare = (status: number) => {
    discard(object.body);
    return new Response(null, { status, headers });
  };
  const ifMatch = request.headers.get("If-Match");
  if (ifMatch && !matchesEtag(ifMatch, object.etag)) return bare(412);
  if (matchesEtag(request.headers.get("If-None-Match"), object.etag)) return bare(304);

  const part = range && partOf(range, object.size);
  headers.set("Content-Type", kind.type);
  headers.set("Content-Length", String(part ? part.length : object.size));
  if (part) headers.set("Content-Range", `bytes ${part.offset}-${part.offset + part.length - 1}/${object.size}`);
  return new Response(object.body, { status: part ? 206 : 200, headers });
}

async function headOf(key: string, env: Env) {
  const object = await env.FILES.head(key);
  return object && { etag: object.httpEtag, size: object.size, body: null };
}

const worker = {
  async fetch(request: Request, env: Env, context: Context): Promise<Response> {
    const headers = new Headers({ Vary: "Origin", "X-Content-Type-Options": "nosniff" });
    const origin = request.headers.get("Origin");
    if (origin !== null) {
      // Checked before touching the bucket, so another site cannot spend the app's quota of reads.
      if (!isAllowedOrigin(origin, env)) return new Response("Origen no permitido", { status: 403, headers });
      headers.set("Access-Control-Allow-Origin", origin);
      headers.set("Access-Control-Expose-Headers", "Content-Length, Content-Range, ETag");
    }
    return answer(request, env, context, headers);
  },
};

export default worker;
