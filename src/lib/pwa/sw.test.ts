import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";

// Loads the real public/sw.js in a vm with a fake service worker scope: self, caches and fetch are
// fakes; Response and URL are the platform classes so cloning and Response.error() behave for real.

const ORIGIN = "https://transito.test";
const SW_SOURCE = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");

const V1 = "2026-11-01T10:00:00.000Z";
const V2 = "2026-11-09T04:44:13.123Z";
const versioned = (path: string, version: string) => `${path}?v=${encodeURIComponent(version)}`;
const departures = (stop: string, region = "amba") => `/data/${region}/departures/${stop}.json`;

type CacheKey = string | { url: string };
/** Cache key of a request: like the real Cache API, it ignores the fragment. */
function hrefOf(key: CacheKey) {
  const url = new URL(typeof key === "string" ? key : key.url, ORIGIN);
  url.hash = "";
  return url.href;
}

/**
 * Gives a Response the URL a real fetch() would: the request's, fragment included (the internal URL
 * list keeps it even though Response.url hides it). Clones keep it too, as they do in a real cache.
 */
function fetchedFrom(response: Response, url: string): Response {
  const clone = response.clone.bind(response);
  Object.defineProperty(response, "url", { value: url });
  Object.defineProperty(response, "clone", { value: () => fetchedFrom(clone(), url) });
  return response;
}

/** In-memory Cache. Like the real one it lists keys in insertion order and put() re-appends a key. */
class FakeCache {
  readonly entries = new Map<string, Response>();
  async match(key: CacheKey) {
    return this.entries.get(hrefOf(key))?.clone();
  }
  async put(key: CacheKey, response: Response) {
    this.entries.delete(hrefOf(key));
    this.entries.set(hrefOf(key), response);
  }
  async delete(key: CacheKey) {
    return this.entries.delete(hrefOf(key));
  }
  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
  /** Stored entries as path + query, oldest first. */
  paths() {
    return [...this.entries.keys()].map((href) => href.slice(ORIGIN.length));
  }
}

class FakeCaches {
  readonly stores = new Map<string, FakeCache>();
  async open(name: string) {
    let cache = this.stores.get(name);
    if (!cache) this.stores.set(name, (cache = new FakeCache()));
    return cache;
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

/** Static file server: the query string is ignored, like Next does for public/. */
function createServer() {
  const files = new Map<string, { body: string; status: number }>();
  const calls: string[] = [];
  let online = true;
  return {
    calls,
    setOnline: (value: boolean) => void (online = value),
    serve: (path: string, body: string, status = 200) => void files.set(path, { body, status }),
    async fetch(input: { url: string }) {
      const url = new URL(input.url);
      calls.push(url.pathname + url.search);
      if (!online) throw new TypeError("Failed to fetch");
      const file = files.get(url.pathname);
      const response = file ? new Response(file.body, { status: file.status }) : new Response("not found", { status: 404 });
      return fetchedFrom(response, url.href);
    },
  };
}

interface FetchInit {
  mode?: string;
  destination?: string;
  method?: string;
  cache?: string;
  headers?: Record<string, string>;
}

function boot(swUrl = `${ORIGIN}/sw.js`) {
  const server = createServer();
  const caches = new FakeCaches();
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const self = {
    location: { origin: ORIGIN, href: swUrl },
    addEventListener: (type: string, fn: (event: unknown) => void) => void listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}) },
  };
  const fetchSpy = vi.fn((input: { url: string }) => server.fetch(input));
  const context = vm.createContext({ self, caches, fetch: fetchSpy, Response, URL });
  vm.runInContext(SW_SOURCE, context, { filename: "public/sw.js" });

  /** Runs every listener for an event, then lets the lifetime promises (background writes) settle. */
  async function dispatch(type: string, event: Record<string, unknown>) {
    const lifetime: Promise<unknown>[] = [];
    const full = { ...event, waitUntil: (p: Promise<unknown>) => void lifetime.push(p) };
    for (const fn of listeners.get(type) ?? []) fn(full);
    for (let i = 0; i < lifetime.length; i++) await lifetime[i];
  }

  /** Simulates the browser asking for a URL. `handled` is false when the worker stays out of it. */
  async function request(path: string, init: FetchInit = {}) {
    const req = {
      url: new URL(path, ORIGIN).href,
      method: init.method ?? "GET",
      mode: init.mode ?? "cors",
      destination: init.destination ?? "",
      cache: init.cache ?? "default",
      headers: new Headers(init.headers),
    };
    let answer: Promise<Response> | undefined;
    const lifetime: Promise<unknown>[] = [];
    const event = {
      request: req,
      respondWith: (p: Promise<Response>) => void (answer = p),
      waitUntil: (p: Promise<unknown>) => void lifetime.push(p),
    };
    for (const fn of listeners.get("fetch") ?? []) fn(event);
    const response = answer ? await answer : undefined;
    for (let i = 0; i < lifetime.length; i++) await lifetime[i];
    return { handled: answer !== undefined, response };
  }

  const constant = <T>(name: string) => vm.runInContext(name, context) as T;
  const cacheNamed = (name: string) => caches.open(name);
  return {
    server,
    caches,
    request,
    fetchSpy,
    self,
    constant,
    install: () => dispatch("install", {}),
    activate: () => dispatch("activate", {}),
    message: (data: unknown) => dispatch("message", { data }),
    data: () => cacheNamed(constant<string>("DATA")),
    shell: () => cacheNamed(constant<string>("STATIC")),
  };
}

const text = async (answer: { response?: Response }) => answer.response!.text();

describe("service worker: versioned data is cache-first", () => {
  it("serves a ?v= URL from the cache without asking the network again", async () => {
    const sw = boot();
    sw.server.serve(departures("a"), "A1");
    const url = versioned(departures("a"), V1);

    expect(await text(await sw.request(url))).toBe("A1");
    sw.server.serve(departures("a"), "changed on the server");
    expect(await text(await sw.request(url))).toBe("A1");
    expect(sw.server.calls).toHaveLength(1);

    sw.server.setOnline(false);
    expect(await text(await sw.request(url))).toBe("A1");
  });

  it("treats a new version as a new URL", async () => {
    const sw = boot();
    sw.server.serve(departures("a"), "A1");
    await sw.request(versioned(departures("a"), V1));
    sw.server.serve(departures("a"), "A2");

    expect(await text(await sw.request(versioned(departures("a"), V2)))).toBe("A2");
    expect(await text(await sw.request(versioned(departures("a"), V1)))).toBe("A1");
    expect(sw.server.calls).toHaveLength(2);
  });

  it("does not cache failed responses", async () => {
    const sw = boot();
    sw.server.serve(departures("gone"), "nope", 404);
    const answer = await sw.request(versioned(departures("gone"), V1));
    expect(answer.response!.status).toBe(404);
    expect((await sw.data()).paths()).toEqual([]);
  });
});

describe("service worker: network-first for network.json and unversioned data", () => {
  it("prefers the network, refreshes the cache and falls back to it offline", async () => {
    const sw = boot();
    const url = "/data/amba/network.json";
    sw.server.serve(url, "N1");
    expect(await text(await sw.request(url))).toBe("N1");

    sw.server.serve(url, "N2");
    expect(await text(await sw.request(url))).toBe("N2");

    sw.server.setOnline(false);
    expect(await text(await sw.request(url))).toBe("N2");
  });

  it("treats unversioned per-stop files as network-first too", async () => {
    const sw = boot();
    sw.server.serve(departures("a"), "D1");
    await sw.request(departures("a"));
    sw.server.serve(departures("a"), "D2");
    expect(await text(await sw.request(departures("a")))).toBe("D2");
  });

  it("falls back to the cache when the origin answers 5xx", async () => {
    const sw = boot();
    const url = "/data/amba/network.json";
    sw.server.serve(url, "N1");
    await sw.request(url);
    sw.server.serve(url, "bad gateway", 502);
    expect(await text(await sw.request(url))).toBe("N1");
  });

  it("returns the 5xx itself when there is nothing cached", async () => {
    const sw = boot();
    sw.server.serve("/data/amba/network.json", "bad gateway", 502);
    const answer = await sw.request("/data/amba/network.json");
    expect(answer.response!.status).toBe(502);
  });
});

describe("service worker: never answers with undefined", () => {
  const cases: Array<[string, string, FetchInit?]> = [
    ["versioned data", versioned(departures("nope"), V1)],
    ["network.json", "/data/amba/network.json"],
    ["unversioned data", departures("nope")],
    ["static chunk", "/_next/static/chunks/main.js"],
    ["vendor file", "/vendor/maplibre-gl-worker.mjs?v=6.14.0"],
    ["navigation", "/", { mode: "navigate" }],
    ["worker script", "/_next/static/chunks/turbopack-worker-0a1b.js#params=[1]", { destination: "worker" }],
  ];

  it.each(cases)("%s offline with an empty cache is a network error Response", async (_name, path, init) => {
    const sw = boot();
    sw.server.setOnline(false);
    const answer = await sw.request(path, init);
    expect(answer.handled).toBe(true);
    expect(answer.response).toBeInstanceOf(Response);
    expect(answer.response!.type).toBe("error");
  });

  it("falls back to the plain network when the Cache API is unusable", async () => {
    const sw = boot();
    sw.caches.open = async () => {
      throw new Error("storage disabled");
    };
    sw.server.serve("/data/amba/network.json", "N1");
    expect(await text(await sw.request("/data/amba/network.json"))).toBe("N1");

    sw.server.setOnline(false);
    expect((await sw.request("/data/amba/network.json")).response!.type).toBe("error");
  });
});

describe("service worker: shell and static assets", () => {
  it("keeps one shell entry per path and serves it offline for any query or unknown path", async () => {
    const sw = boot();
    sw.server.serve("/", "<html>shell</html>");
    expect(await text(await sw.request("/?utm_source=a", { mode: "navigate" }))).toBe("<html>shell</html>");
    await sw.request("/?utm_source=b", { mode: "navigate" });
    expect((await sw.shell()).paths()).toEqual(["/"]);

    sw.server.setOnline(false);
    expect(await text(await sw.request("/?utm_source=c", { mode: "navigate" }))).toBe("<html>shell</html>");
    expect(await text(await sw.request("/lineas", { mode: "navigate" }))).toBe("<html>shell</html>");
  });

  it("serves static assets from the cache and refreshes them in the background", async () => {
    const sw = boot();
    const url = "/_next/static/chunks/app.js";
    sw.server.serve(url, "js1");
    expect(await text(await sw.request(url))).toBe("js1");

    sw.server.serve(url, "js2");
    expect(await text(await sw.request(url))).toBe("js1");
    expect(await text(await sw.request(url))).toBe("js2");

    sw.server.setOnline(false);
    expect(await text(await sw.request(url))).toBe("js2");
  });

  it("starts each worker from its own URL when they share one cached bootstrap", async () => {
    // Turbopack boots every worker from the same file and names the entry in the fragment, which
    // the cache key ignores. The browser uses a response's URL, if it has one, as the worker's location.
    const sw = boot();
    const bootstrap = "/_next/static/chunks/turbopack-worker-0a1b.js";
    sw.server.serve(bootstrap, "bootstrap");
    const search = new URL(`${bootstrap}#params=["search"]`, ORIGIN).href;
    const routing = new URL(`${bootstrap}#params=["routing"]`, ORIGIN).href;
    const start = async (url: string) => {
      const answer = await sw.request(url, { destination: "worker" });
      expect(await text(answer)).toBe("bootstrap");
      return answer.response!.url || url;
    };

    for (const url of [search, routing, search, routing]) expect(await start(url)).toBe(url);
    expect((await sw.shell()).paths()).toEqual([bootstrap]);

    sw.server.setOnline(false);
    for (const url of [routing, search]) expect(await start(url)).toBe(url);
  });

  it("leaves other same-origin paths to the browser", async () => {
    const sw = boot();
    for (const path of ["/manifest.webmanifest", "/icons/icon-192.png", "/favicon.ico"]) {
      expect((await sw.request(path)).handled).toBe(false);
    }
  });
});

describe("service worker: purge by data version", () => {
  it("drops the files of that region stored under any other version", async () => {
    const sw = boot();
    const serve = async (path: string, version?: string) => {
      sw.server.serve(path.split("?")[0], path);
      await sw.request(version ? versioned(path, version) : path);
    };
    await serve("/data/amba/network.json");
    await serve(departures("a"), V1);
    await serve(departures("b"), V1);
    await serve("/data/amba/routing.json", V1);
    await serve(departures("u"));
    await serve(departures("c"), V2);
    await serve(departures("x", "laplata"), V1);
    await serve("/data/laplata/network.json");

    await sw.message({ type: "data-version", region: "amba", version: V2 });

    expect((await sw.data()).paths()).toEqual([
      "/data/amba/network.json",
      `${versioned(departures("c"), V2)}`,
      `${versioned(departures("x", "laplata"), V1)}`,
      "/data/laplata/network.json",
    ]);
  });

  it("ignores malformed messages", async () => {
    const sw = boot();
    sw.server.serve(departures("a"), "A1");
    await sw.request(versioned(departures("a"), V1));
    const before = (await sw.data()).paths();

    for (const data of [
      null,
      "data-version",
      { type: "other", region: "amba", version: V2 },
      { type: "data-version", region: "amba" },
      { type: "data-version", region: "amba", version: "" },
      { type: "data-version", region: "amba", version: 42 },
      { type: "data-version", region: "../amba", version: V2 },
      { type: "data-version", region: { toString: () => "amba" }, version: V2 },
    ]) {
      await sw.message(data);
    }
    expect((await sw.data()).paths()).toEqual(before);
  });
});

describe("service worker: size caps", () => {
  it("evicts the oldest data entries past the cap but never network.json", async () => {
    const sw = boot();
    const max = sw.constant<number>("MAX_DATA_ENTRIES");
    const cache = await sw.data();
    await cache.put("/data/amba/network.json", new Response("N"));
    for (let i = 0; i < max - 1; i++) await cache.put(versioned(departures(`s${i}`), V1), new Response("x"));
    expect(cache.entries.size).toBe(max);

    for (const stop of ["new1", "new2", "new3"]) {
      sw.server.serve(departures(stop), stop);
      await sw.request(versioned(departures(stop), V1));
    }

    const paths = cache.paths();
    expect(paths).toHaveLength(max);
    expect(paths).toContain("/data/amba/network.json");
    expect(paths).not.toContain(versioned(departures("s0"), V1));
    expect(paths).not.toContain(versioned(departures("s2"), V1));
    expect(paths).toContain(versioned(departures("s3"), V1));
    expect(paths.slice(-3)).toEqual(["new1", "new2", "new3"].map((s) => versioned(departures(s), V1)));
  });

  it("caps the static cache and keeps the shell", async () => {
    const sw = boot();
    const max = sw.constant<number>("MAX_STATIC_ENTRIES");
    const cache = await sw.shell();
    await cache.put("/", new Response("shell"));
    for (let i = 0; i < max - 1; i++) await cache.put(`/_next/static/chunks/old${i}.js`, new Response("x"));

    sw.server.serve("/_next/static/chunks/fresh.js", "fresh");
    await sw.request("/_next/static/chunks/fresh.js");

    const paths = cache.paths();
    expect(paths).toHaveLength(max);
    expect(paths).toContain("/");
    expect(paths).not.toContain("/_next/static/chunks/old0.js");
    expect(paths.at(-1)).toBe("/_next/static/chunks/fresh.js");
  });
});

describe("service worker: requests it must not touch", () => {
  const untouched: Array<[string, string, FetchInit?]> = [
    ["live arrivals", "/api/realtime/amba/arrivals?stop=amba:x:1"],
    ["reports api", "/api/reports?region=amba&stop=x"],
    ["admin navigation", "/admin/reports", { mode: "navigate" }],
    ["bare admin navigation", "/admin", { mode: "navigate" }],
    ["admin subresource", "/admin/reports?token=1"],
    ["range request", versioned(departures("a"), V1), { headers: { Range: "bytes=0-99" } }],
    ["non-GET", "/data/amba/network.json", { method: "POST" }],
    ["cross-origin", "https://tiles.example.org/data/amba/network.json"],
  ];

  it.each(untouched)("%s is never intercepted nor cached", async (_name, path, init) => {
    const sw = boot();
    sw.server.serve("/admin/reports", "<html>admin</html>");
    const answer = await sw.request(path, init);
    expect(answer.handled).toBe(false);
    expect(sw.fetchSpy).not.toHaveBeenCalled();
    expect(sw.caches.stores.size).toBe(0);
  });

  it("still handles look-alike paths such as /administrator assets", async () => {
    const sw = boot();
    sw.server.serve("/data/x/administrator/a.json", "ok");
    expect((await sw.request("/data/x/administrator/a.json")).handled).toBe(true);
  });
});

describe("service worker: lifecycle", () => {
  it("activates immediately and drops caches from older versions", async () => {
    const sw = boot();
    const DATA = sw.constant<string>("DATA");
    const STATIC = sw.constant<string>("STATIC");
    expect(sw.constant<string>("VERSION")).not.toBe("v1");
    for (const name of ["static-v1", "data-v1", "legacy", STATIC, DATA]) await sw.caches.open(name);

    await sw.activate();

    expect(await sw.caches.keys()).toEqual([STATIC, DATA]);
    expect(sw.self.clients.claim).toHaveBeenCalledOnce();
  });

  it("skips waiting on install", async () => {
    const sw = boot();
    await sw.install();
    expect(sw.self.skipWaiting).toHaveBeenCalledOnce();
  });
});

describe("service worker: departures served from a bucket", () => {
  const BUCKET = "https://abc.supabase.co/storage/v1/object/public/transito-datos";
  const remote = (stop: string, region = "amba") => `${BUCKET}/${region}/departures/${stop}.json`;
  const bootWithBucket = (base = BUCKET) => boot(`${ORIGIN}/sw.js?departures=${encodeURIComponent(base)}`);

  it("caches versioned bucket files cache-first and serves them offline", async () => {
    const sw = bootWithBucket();
    sw.server.serve(new URL(remote("a")).pathname, "A");
    expect(await (await sw.request(versioned(remote("a"), V1))).response!.text()).toBe("A");
    sw.server.setOnline(false);
    expect(await (await sw.request(versioned(remote("a"), V1))).response!.text()).toBe("A");
    expect(sw.fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("does the same with the files Worker, and leaves its maps alone", async () => {
    const sw = bootWithBucket("https://files.test/data");
    const stop = versioned("https://files.test/data/amba/departures/a.json", V1);
    sw.server.serve("/data/amba/departures/a.json", "A");
    await sw.request(stop);
    sw.server.setOnline(false);
    expect(await (await sw.request(stop)).response!.text()).toBe("A");
    expect((await sw.request("https://files.test/maps/x.pmtiles", { headers: { range: "bytes=0-9" } })).handled).toBe(false);
  });

  it("keeps the files of both buckets when there are two", async () => {
    const OTHER = "https://files.test/data";
    const sw = boot(`${ORIGIN}/sw.js?${new URLSearchParams([["departures", BUCKET], ["departures", OTHER]])}`);
    const stops = [versioned(remote("a"), V1), versioned(`${OTHER}/amba/departures/b.json`, V1)];
    sw.server.serve(new URL(stops[0]).pathname, "A");
    sw.server.serve(new URL(stops[1]).pathname, "B");
    for (const stop of stops) await sw.request(stop);
    sw.server.setOnline(false);
    const texts = [];
    for (const stop of stops) texts.push(await (await sw.request(stop)).response!.text());
    expect(texts).toEqual(["A", "B"]);
  });

  it("leaves unversioned bucket URLs, other paths and other buckets alone", async () => {
    const sw = bootWithBucket();
    for (const url of [
      remote("a"),
      versioned(`${BUCKET}/amba/routing.json`, V1),
      versioned(`${BUCKET}-otro/amba/departures/a.json`, V1),
      versioned("https://otro.supabase.co/storage/v1/object/public/transito-datos/amba/departures/a.json", V1),
    ]) {
      expect((await sw.request(url)).handled, url).toBe(false);
    }
    expect(sw.caches.stores.size).toBe(0);
  });

  it("purges bucket files of other versions along with the local ones", async () => {
    const sw = bootWithBucket();
    sw.server.serve(new URL(remote("a")).pathname, "A");
    sw.server.serve(new URL(remote("b")).pathname, "B");
    await sw.request(versioned(remote("a"), V1));
    await sw.request(versioned(remote("b"), V2));
    await sw.message({ type: "data-version", region: "amba", version: V2 });
    const hrefs = (await (await sw.data()).keys()).map((k) => hrefOf(k));
    expect(hrefs).toEqual([new URL(versioned(remote("b"), V2)).href]);
  });

  it("ignores a base that is not https", async () => {
    const sw = bootWithBucket("http://abc.supabase.co/storage/v1/object/public/transito-datos");
    expect((await sw.request(versioned("http://abc.supabase.co/storage/v1/object/public/transito-datos/amba/departures/a.json", V1))).handled).toBe(false);
  });
});

describe("service worker: subway entrances", () => {
  it("takes them from the network, and offline from the last copy", async () => {
    const sw = boot();
    sw.server.serve("/bocas/subte.json", "old");
    await sw.request("/bocas/subte.json");
    sw.server.serve("/bocas/subte.json", "new");
    expect(await text(await sw.request("/bocas/subte.json"))).toBe("new");
    sw.server.setOnline(false);
    expect(await text(await sw.request("/bocas/subte.json"))).toBe("new");
  });
});

describe("service worker: our own basemap", () => {
  const MAPS = "https://files.test/maps";
  const MAP = `${MAPS}/transito-1.pmtiles`;
  const bootWithMaps = () => boot(`${ORIGIN}/sw.js?maps=${encodeURIComponent(MAPS)}`);
  type Sw = ReturnType<typeof boot>;

  /** Answers ranges of `content` like the files Worker does. */
  function publish(sw: Sw, content: string) {
    let online = true;
    sw.fetchSpy.mockImplementation(async (input) => {
      if (!online) throw new TypeError("Failed to fetch");
      const range = (input as unknown as { headers: Headers }).headers.get("range");
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range!)!.map(Number);
      const headers = { ETag: '"m"', "Content-Range": `bytes ${start}-${end}/${content.length}` };
      return new Response(content.slice(start, end + 1), { status: 206, headers });
    });
    return { goOffline: () => void (online = false) };
  }
  const part = (sw: Sw, start: number, end: number, map = MAP) => sw.request(map, { headers: { range: `bytes=${start}-${end}` } });
  const stored = async (sw: Sw) => (await (await sw.caches.open("map-v2")).keys()).map(({ url }) => url.slice(MAPS.length + 1));

  it("keeps each part seen and serves it offline as the same 206", async () => {
    const sw = bootWithMaps();
    const { goOffline } = publish(sw, "0123456789");
    expect(await (await part(sw, 0, 3)).response!.text()).toBe("0123");
    expect(await (await part(sw, 4, 6)).response!.text()).toBe("456");
    goOffline();
    const again = (await part(sw, 4, 6)).response!;
    expect(again.status).toBe(206);
    expect(again.headers.get("etag")).toBe('"m"');
    expect(again.headers.get("content-range")).toBe("bytes 4-6/10");
    expect(await again.text()).toBe("456");
    expect(sw.fetchSpy).toHaveBeenCalledTimes(2);
    expect((await part(sw, 7, 9)).response!.type).toBe("error");
  });

  it("forgets the previous map when a new one is opened", async () => {
    const sw = bootWithMaps();
    publish(sw, "0123456789");
    await part(sw, 0, 3);
    await part(sw, 4, 6);
    const next = `${MAPS}/transito-2.pmtiles`;
    await part(sw, 0, 3, next);
    expect(await stored(sw)).toEqual(["transito-2.pmtiles?bytes=0-3"]);
  });

  it("caps the parts it keeps, but never drops the index that locates them", async () => {
    const sw = bootWithMaps();
    // Bytes 56 to 63 of a PMTiles file say where its tiles start: 100 here.
    publish(sw, `${"x".repeat(56)}${String.fromCharCode(100)}${"\0".repeat(7)}${"x".repeat(2000)}`);
    await part(sw, 0, 63);
    await part(sw, 70, 80);
    for (let i = 100; i < 705; i++) await part(sw, i, i);
    const kept = await stored(sw);
    expect(kept).toHaveLength(600);
    expect(kept.slice(0, 3)).toEqual(["0-63", "70-80", "107-107"].map((range) => `transito-1.pmtiles?bytes=${range}`));
  });

  it("asks the network again when told to reload, and stays out of anything else", async () => {
    const sw = bootWithMaps();
    publish(sw, "0123456789");
    await part(sw, 0, 3);
    await sw.request(MAP, { headers: { range: "bytes=0-3" }, cache: "reload" });
    expect(sw.fetchSpy).toHaveBeenCalledTimes(2);
    expect((await sw.request(MAP)).handled).toBe(false);
    expect((await sw.request(MAP, { headers: { range: "bytes=-5" } })).handled).toBe(false);
    expect((await part(sw, 0, 3, "https://otro.test/maps/a.pmtiles")).handled).toBe(false);
  });

  it("keeps the map's fonts and icons, which the app serves", async () => {
    const sw = boot();
    sw.server.serve("/basemap/1/sprite.json", "{}");
    await sw.request("/basemap/1/sprite.json");
    sw.server.setOnline(false);
    expect(await (await sw.request("/basemap/1/sprite.json")).response!.text()).toBe("{}");
  });
});
