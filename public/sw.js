// Offline support.
//
//   /data/**?v=<generatedAt>      cache-first. The ingest timestamp is part of the URL, so a cached
//                                 copy can never be out of date: new data means a new URL.
//   /data/** without ?v           network-first (network.json), falling back to the cache offline.
//   /_next/static/**, /vendor/**  stale-while-revalidate (content-hashed or versioned file names).
//                                 Worker scripts are answered without a response URL (see withoutUrl).
//   /basemap/**                   cache-first: the folder is named after the version of the fonts and icons.
//   /bocas/**                     network-first: the file keeps its name when the City updates the data.
//   navigations                   network-first, falling back to the cached app shell.
//   <maps base>/*.pmtiles         cache-first, each byte range on its own (see mapRange): the parts of the
//                                 map already seen stay available offline. The file name changes with the map.
//
// Departure files may live in a public bucket instead (NEXT_PUBLIC_DEPARTURES_BASE_URL). The page then
// registers sw.js?departures=<base>, once for each bucket that has them, and URLs under those bases are treated
// like /data/<the rest>. The same goes for our own basemap, with sw.js?maps=<base>.
//
// Never intercepted: /api (live data must be fresh or absent, and the UI already falls back to the
// timetable), /admin (moderation pages must not be stored on a shared device), any other Range request
// (206 responses cannot be cached as they are), non-GET and other cross-origin requests.
//
// After loading network.json the page posts { type: "data-version", region, version }; entries of
// that region stored under any other version are dropped. Each cache also has a hard size cap.

const VERSION = "v2";
const STATIC = `static-${VERSION}`;
const DATA = `data-${VERSION}`;
const MAP = `map-${VERSION}`;

// One departures file per stop plus routing.json: plenty for a long session, bounded for the quota.
const MAX_DATA_ENTRIES = 800;
// Hashed chunks from old deploys pile up here; the live shell needs a few dozen at most.
const MAX_STATIC_ENTRIES = 300;
// A city tile takes 20 to 150 KB: some tens of MB at most, a few neighbourhoods at every zoom.
const MAX_MAP_ENTRIES = 600;

// Entries that eviction must never take: they are what lets the app open offline at all.
const POLICY = {
  [DATA]: { max: MAX_DATA_ENTRIES, pinned: (path) => path.endsWith("/network.json") },
  [STATIC]: { max: MAX_STATIC_ENTRIES, pinned: (path) => path === "/" },
  // The index of the map (a few small parts): without it the tiles kept cannot be located.
  [MAP]: { max: MAX_MAP_ENTRIES, pinned: (_path, search) => Number(/^\?bytes=(\d+)-/.exec(search)?.[1]) < mapIndex.end },
};

const MATCH = { ignoreVary: true };

// Base URLs of the buckets, from this worker's own URL; only https (http on localhost).
function parseBase(value) {
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    if (url.search || url.hash || url.username || url.password) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}
const basesFrom = (param) => new URL(self.location.href).searchParams.getAll(param).map(parseBase).filter(Boolean);
const DEPARTURES_BASES = basesFrom("departures");
const [MAPS_BASE] = basesFrom("maps");

// The /data/... path a URL stands for: its own path on this origin, or the part after the
// departures base for a bucket URL (<base>/amba/departures/x.json -> /data/amba/departures/x.json).
// Null for anything else.
function dataPath(url) {
  if (url.origin === self.location.origin) return url.pathname.startsWith("/data/") ? url.pathname : null;
  const base = DEPARTURES_BASES.map((b) => new URL(b)).find((b) => url.origin === b.origin && url.pathname.startsWith(`${b.pathname}/`));
  if (!base) return null;
  const rest = url.pathname.slice(base.pathname.length);
  return /^\/[\w-]+\/departures\/[^/]+$/.test(rest) ? `/data${rest}` : null;
}

self.addEventListener("install", (event) => event.waitUntil(self.skipWaiting()));

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== STATIC && k !== DATA && k !== MAP).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  const msg = event.data;
  if (!msg || msg.type !== "data-version") return;
  const { region, version } = msg;
  if (typeof region !== "string" || !/^[\w-]{1,32}$/.test(region)) return;
  if (typeof version !== "string" || !version || version.length > 64) return;
  event.waitUntil(dropOtherVersions(region, version));
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  if (MAPS_BASE && request.url.startsWith(`${MAPS_BASE}/`)) {
    const range = /^bytes=\d+-\d+$/.exec(request.headers.get("range") ?? "");
    if (range) respond(event, mapRange(event, request, range[0]));
    return;
  }
  if (request.headers.has("range")) return;
  const url = new URL(request.url);
  const data = dataPath(url);
  if (data && url.origin !== self.location.origin) {
    // Only versioned bucket URLs are cached: they name one immutable snapshot.
    if (url.searchParams.get("v")) respond(event, cacheFirst(event, DATA, request));
    return;
  }
  if (url.origin !== self.location.origin || isPrivate(url.pathname)) return;

  if (data) {
    // The ?v= URL names one immutable snapshot; anything else (network.json) must be revalidated.
    respond(event, url.searchParams.get("v") ? cacheFirst(event, DATA, request) : networkFirst(event, DATA, request));
  } else if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/vendor/")) {
    const pending = staleWhileRevalidate(event, STATIC, request);
    respond(event, isWorkerScript(request) ? pending.then(withoutUrl) : pending);
  } else if (url.pathname.startsWith("/basemap/")) {
    respond(event, cacheFirst(event, STATIC, request));
  } else if (url.pathname.startsWith("/bocas/")) {
    respond(event, networkFirst(event, STATIC, request));
  } else if (request.mode === "navigate") {
    // One shell entry per path: ignoring the query keeps campaign links from piling up copies.
    const origin = url.origin;
    respond(event, networkFirst(event, STATIC, request, { key: origin + url.pathname, fallback: `${origin}/` }));
  }
});

const isPrivate = (path) => /^\/(api|admin)(\/|$)/.test(path);

const isWorkerScript = (request) => request.destination === "worker" || request.destination === "sharedworker";

// A worker takes its location from the response's URL when it has one, else from its own request.
// Turbopack boots every worker from one bootstrap file and names the entry in the fragment
// (#params=...), which the cache key ignores: a cached response carries the URL, fragment included,
// of whichever worker stored it, and the next worker would run that one's code. A constructed
// Response has no URL. Network responses go through it too, so both paths behave alike.
function withoutUrl(res) {
  if (res.type === "error" || res.redirected) return res;
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

// respondWith() must always get a Response. If the cache itself misbehaves, try the plain network;
// if that fails too, answer with a network error instead of leaving the page hanging on undefined.
function respond(event, pending) {
  event.respondWith(pending.catch(() => fetch(event.request)).catch(() => Response.error()));
}

const cacheable = (res) => res.status === 200;

function keepAlive(event, promise) {
  try {
    event.waitUntil(promise);
  } catch {
    // The event already ended: the write still runs, it just may be cut short.
  }
}

async function store(cacheName, cache, key, response) {
  try {
    await cache.put(key, response);
    await trim(cache, POLICY[cacheName]);
  } catch {
    // Quota exceeded or an uncacheable response: the page already got its copy.
  }
}

// Cache.keys() lists entries in insertion order and put() re-appends an existing key, so the front
// of the list holds the least recently written entries.
async function trim(cache, { max, pinned }) {
  const keys = await cache.keys();
  let excess = keys.length - max;
  for (const key of keys) {
    if (excess <= 0) break;
    const { pathname, search } = new URL(key.url);
    if (pinned(pathname, search)) continue;
    await cache.delete(key);
    excess--;
  }
}

async function dropOtherVersions(region, version) {
  const cache = await caches.open(DATA);
  const prefix = `/data/${region}/`;
  for (const key of await cache.keys()) {
    const url = new URL(key.url);
    const path = dataPath(url);
    // network.json is unversioned by design: it is what announces the current version.
    if (!path || !path.startsWith(prefix) || path === `${prefix}network.json`) continue;
    if (url.searchParams.get("v") !== version) await cache.delete(key);
  }
}

async function cacheFirst(event, cacheName, request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, MATCH);
  if (hit) return hit;
  try {
    const res = await fetch(request);
    if (cacheable(res)) keepAlive(event, store(cacheName, cache, request, res.clone()));
    return res;
  } catch {
    return Response.error();
  }
}

// Where the tiles start in the map file; everything before is its index. Read from the first part
// of the file, whose layout is fixed by the PMTiles format.
let mapIndex = { map: "", end: 1 };
async function readMapIndex(cache, map) {
  if (mapIndex.map === map) return;
  const first = (await cache.keys()).find((key) => key.url.startsWith(`${map}?bytes=0-`));
  const header = first && (await (await cache.match(first, MATCH)).arrayBuffer());
  if (!header || header.byteLength < 64) return;
  mapIndex = { map, end: Number(new DataView(header).getBigUint64(56, true)) };
}

// A part of the map. The Cache API refuses 206 responses, so each part is stored as a 200 under a URL of
// its own (<map>?bytes=0-16383) and turned back into a 206 when it is served.
async function mapRange(event, request, range) {
  const cache = await caches.open(MAP);
  const key = `${request.url}?${range}`;
  const as = (res, status) => new Response(res.body, { status, headers: res.headers });
  // The map library asks for a reload when a part does not belong to the file it knows.
  const hit = request.cache === "reload" ? undefined : await cache.match(key, MATCH);
  if (hit) return as(hit, 206);
  try {
    const res = await fetch(request);
    if (res.status === 206) {
      // The first part of another map: the parts of the previous one are of no use any more.
      if (range.startsWith("bytes=0-")) keepAlive(event, dropOtherMaps(cache, request.url));
      const part = as(res.clone(), 200);
      keepAlive(event, readMapIndex(cache, request.url).then(() => store(MAP, cache, key, part)));
    }
    return res;
  } catch {
    return Response.error();
  }
}

async function dropOtherMaps(cache, map) {
  for (const key of await cache.keys()) if (!key.url.startsWith(`${map}?`)) await cache.delete(key);
}

async function networkFirst(event, cacheName, request, { key = request, fallback } = {}) {
  const cache = await caches.open(cacheName);
  const offline = async (failure) =>
    (await cache.match(key, MATCH)) || (fallback && (await cache.match(fallback, MATCH))) || failure;
  try {
    const res = await fetch(request);
    // A proxy answering 5xx because the origin is down is as good as no network.
    if (res.status >= 500) return await offline(res);
    if (cacheable(res)) keepAlive(event, store(cacheName, cache, key, res.clone()));
    return res;
  } catch {
    return offline(Response.error());
  }
}

async function staleWhileRevalidate(event, cacheName, request) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, MATCH);
  const refresh = fetch(request).then((res) => {
    if (cacheable(res)) keepAlive(event, store(cacheName, cache, request, res.clone()));
    return res;
  });
  if (cached) {
    keepAlive(event, refresh.catch(() => {}));
    return cached;
  }
  return refresh.catch(() => Response.error());
}
