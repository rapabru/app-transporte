import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodeNetwork } from "@/lib/model/network-file";
import type { RegionId } from "@/lib/model/types";
import {
  createKnownStops,
  isStopIdShape,
  siteOrigin,
  STOPS_RETRY_MS,
  STOPS_TTL_MS,
  type KnownStopsDeps,
} from "./known-stops";
import { resetWarnOnce } from "./warn-once";

const network = (...ids: string[]) => JSON.stringify({ region: "amba", stops: ids.map((id) => ({ id })) });
const idList = (...ids: string[]) => JSON.stringify(ids);
const SITE = "https://transito.example";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** Lets a background refresh finish. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Loads started, counted by their first candidate file (a failed load also tries the next one). */
const loadsOf = (mock: { mock: { calls: unknown[][] } }) =>
  mock.mock.calls.filter(([target]) => String(target).endsWith("stop-ids.json")).length;

function setup(over: Partial<KnownStopsDeps> = {}) {
  let now = 0;
  const readFile = vi.fn<(path: string) => Promise<string>>(async () => network("amba:a", "amba:b"));
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => new Response(network("amba:from-http")),
  );
  const get = createKnownStops({
    readFile,
    fetch: fetchMock as unknown as typeof fetch,
    env: {},
    cwd: () => join("/srv", "app"),
    clock: () => now,
    ...over,
  });
  return { get, readFile, fetchMock, advance: (ms: number) => (now += ms) };
}

beforeEach(() => {
  resetWarnOnce();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("getKnownStopIds, from disk", () => {
  it("reads public/data/<region>/stop-ids.json relative to the working directory", async () => {
    const readFile = vi.fn<(path: string) => Promise<string>>(async () => idList("amba:a", "amba:b"));
    const { get, fetchMock } = setup({ readFile });
    const ids = await get("amba");
    expect([...ids!].sort()).toEqual(["amba:a", "amba:b"]);
    expect(readFile).toHaveBeenCalledWith(join("/srv", "app", "public", "data", "amba", "stop-ids.json"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for the compact list first and the full network only when that is missing", async () => {
    const paths: string[] = [];
    const readFile = async (path: string) => {
      paths.push(path);
      if (path.endsWith("stop-ids.json")) throw new Error("ENOENT");
      return network("amba:old-build");
    };
    const ids = await setup({ readFile }).get("amba");
    expect([...ids!]).toEqual(["amba:old-build"]);
    expect(paths).toEqual([
      join("/srv", "app", "public", "data", "amba", "stop-ids.json"),
      join("/srv", "app", "public", "data", "amba", "network.json"),
    ]);
  });

  it("does not touch the network file when the compact list is there", async () => {
    const paths: string[] = [];
    const readFile = async (path: string) => {
      paths.push(path);
      return idList("amba:a");
    };
    await setup({ readFile }).get("amba");
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/stop-ids\.json$/);
  });

  it("works with the real file reader, for both formats", async () => {
    const root = fileURLToPath(new URL("./__fixtures__", import.meta.url));
    const get = createKnownStops({ cwd: () => root, env: {} });
    // amba: only the full network (older data); laplata: only the compact list.
    expect([...(await get("amba"))!].sort()).toEqual(["amba:fixture:1", "amba:fixture:2"]);
    expect([...(await get("laplata"))!].sort()).toEqual(["laplata:fixture:1", "laplata:fixture:2", "laplata:fixture:3"]);
    expect(await get("cordoba")).toBeNull(); // no such file, and no fallback configured
  });

  it("only knows the stops of the list it loaded", async () => {
    const ids = await setup().get("amba");
    expect(ids!.has("amba:a")).toBe(true);
    expect(ids!.has("amba:nope")).toBe(false);
  });
});

describe("getKnownStopIds, cache", () => {
  it("keeps each region's list for the TTL (10 minutes), then reloads", async () => {
    const { get, readFile, advance } = setup();
    await get("amba");
    await get("laplata");
    expect(loadsOf(readFile)).toBe(2); // regions are cached separately
    advance(STOPS_TTL_MS - 1);
    await get("amba");
    expect(loadsOf(readFile)).toBe(2);
    advance(1);
    await get("amba");
    expect(loadsOf(readFile)).toBe(3);
  });

  it("shares one load between concurrent callers", async () => {
    const gate = deferred<string>();
    const readFile = vi.fn<(path: string) => Promise<string>>(() => gate.promise);
    const { get } = setup({ readFile });
    const calls = [get("amba"), get("amba"), get("amba")];
    expect(readFile).toHaveBeenCalledTimes(1);
    gate.resolve(network("amba:a"));
    const [a, b, c] = await Promise.all(calls);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(readFile).toHaveBeenCalledTimes(1);
  });

  it("serves the expired list while it reloads, and the new one afterwards", async () => {
    const gate = deferred<string>();
    const { get, readFile, advance } = setup();
    const first = await get("amba");
    expect([...first!].sort()).toEqual(["amba:a", "amba:b"]);

    readFile.mockImplementation(() => gate.promise);
    advance(STOPS_TTL_MS);
    // The reload is pending, yet the answer is immediate and is the previous list.
    expect(await get("amba")).toBe(first);
    expect(await get("amba")).toBe(first);
    expect(loadsOf(readFile)).toBe(2); // one reload, shared by both callers

    gate.resolve(idList("amba:new"));
    await flush();
    expect([...(await get("amba"))!]).toEqual(["amba:new"]);
    expect(loadsOf(readFile)).toBe(2);
  });

  it("makes a region with nothing loaded yet wait for its first load", async () => {
    const gate = deferred<string>();
    const readFile = vi.fn<(path: string) => Promise<string>>(() => gate.promise);
    const { get } = setup({ readFile });
    let settled = false;
    const call = get("amba").then((ids) => {
      settled = true;
      return ids;
    });
    await flush();
    expect(settled).toBe(false);
    gate.resolve(network("amba:a"));
    expect([...(await call)!]).toEqual(["amba:a"]);
  });

  it("retries a failed load only after a short pause, not on every request", async () => {
    const { get, readFile, advance } = setup();
    readFile.mockRejectedValue(new Error("missing"));
    expect(await get("amba")).toBeNull();
    expect(await get("amba")).toBeNull();
    expect(loadsOf(readFile)).toBe(1);
    advance(STOPS_RETRY_MS - 1);
    expect(await get("amba")).toBeNull();
    expect(loadsOf(readFile)).toBe(1);
    advance(1);
    readFile.mockResolvedValue(network("amba:late"));
    // Nothing was ever loaded, so this call waits for the reload instead of getting a stale list.
    expect([...(await get("amba"))!]).toEqual(["amba:late"]);
  });

  it("keeps serving the previous list when a refresh fails", async () => {
    const { get, readFile, advance } = setup();
    const first = await get("amba");
    readFile.mockRejectedValue(new Error("gone"));
    advance(STOPS_TTL_MS);
    expect(await get("amba")).toBe(first);
    await flush();
    expect(loadsOf(readFile)).toBe(2);
    advance(STOPS_RETRY_MS - 1);
    expect(await get("amba")).toBe(first);
    await flush();
    expect(loadsOf(readFile)).toBe(2);
    advance(1);
    readFile.mockResolvedValue(network("amba:new"));
    expect(await get("amba")).toBe(first);
    await flush();
    expect([...(await get("amba"))!]).toEqual(["amba:new"]);
  });
});

describe("getKnownStopIds, unusable data", () => {
  it("treats a list without stops, or that is not JSON, as unavailable", async () => {
    for (const text of ["{}", '{"stops":[]}', '{"stops":[{"name":"no id"}]}', "[]", "[1,2]", "not json", "null"]) {
      expect(await setup({ readFile: async () => text }).get("amba")).toBeNull();
    }
  });

  it("reads the ids of a network in the columnar layout, and gives up on an unknown layout", async () => {
    const columnar = encodeNetwork({
      region: "amba",
      generatedAt: "2026-01-01T00:00:00.000Z",
      agencies: [],
      routes: [],
      stops: ["amba:colectivos:1", "amba:subte:2"].map((id) => ({
        id,
        region: "amba" as const,
        name: id,
        lat: -34.6,
        lon: -58.4,
        modes: [],
        routeIds: [],
      })),
      shapes: [],
      calendars: [],
      calendarDates: [],
    });
    const fromDisk = (text: string) => setup({ readFile: async (path) => (path.endsWith("network.json") ? text : "[]") });
    expect([...(await fromDisk(JSON.stringify(columnar)).get("amba"))!]).toEqual(["amba:colectivos:1", "amba:subte:2"]);
    expect(await fromDisk(JSON.stringify({ ...columnar, format: 99 })).get("amba")).toBeNull();
  });

  it("refuses a region it does not serve, without reading or fetching anything", async () => {
    const { get, readFile, fetchMock } = setup({ env: { SITE_ORIGIN: SITE } });
    expect(await get("../../etc" as RegionId)).toBeNull();
    expect(await get("mendoza" as RegionId)).toBeNull();
    expect(readFile).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("getKnownStopIds, HTTP fallback and SSRF", () => {
  const noFile = async (): Promise<string> => {
    throw new Error("ENOENT");
  };

  it("fetches the compact list from SITE_ORIGIN when it is not on disk", async () => {
    const { get, fetchMock } = setup({ readFile: noFile, env: { SITE_ORIGIN: SITE } });
    expect([...(await get("amba"))!]).toEqual(["amba:from-http"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SITE}/data/amba/stop-ids.json`);
    expect(init?.cache).toBe("no-store");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("asks for the full network over HTTP when the compact list is not there", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      String(url).endsWith("stop-ids.json") ? new Response("no", { status: 404 }) : new Response(network("amba:full")),
    );
    const { get } = setup({ readFile: noFile, env: { SITE_ORIGIN: SITE }, fetch: fetchMock as unknown as typeof fetch });
    expect([...(await get("amba"))!]).toEqual(["amba:full"]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${SITE}/data/amba/stop-ids.json`,
      `${SITE}/data/amba/network.json`,
    ]);
  });

  it("prefers SITE_ORIGIN, then the project's production domain, then this deployment's URL", async () => {
    const deployment = setup({ readFile: noFile, env: { VERCEL_URL: "transito-abc.vercel.app" } });
    await deployment.get("laplata");
    expect(deployment.fetchMock.mock.calls[0][0]).toBe("https://transito-abc.vercel.app/data/laplata/stop-ids.json");

    const production = setup({
      readFile: noFile,
      env: { VERCEL_PROJECT_PRODUCTION_URL: "transito.example.com", VERCEL_URL: "transito-abc.vercel.app" },
    });
    await production.get("laplata");
    expect(production.fetchMock.mock.calls[0][0]).toBe("https://transito.example.com/data/laplata/stop-ids.json");

    const all = setup({
      readFile: noFile,
      env: { SITE_ORIGIN: SITE, VERCEL_PROJECT_PRODUCTION_URL: "p.example.com", VERCEL_URL: "transito-abc.vercel.app" },
    });
    await all.get("cordoba");
    expect(all.fetchMock.mock.calls[0][0]).toBe(`${SITE}/data/cordoba/stop-ids.json`);
  });

  it("has no fallback, and does not even try, without any origin configured", async () => {
    const { get, fetchMock } = setup({ readFile: noFile, env: {} });
    expect(await get("amba")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("builds the URL from the configuration alone: the function takes no request", async () => {
    // Nothing from a request can reach it: the only inputs are a region checked
    // against the known list and the environment.
    const { get, fetchMock } = setup({ readFile: noFile, env: { SITE_ORIGIN: SITE } });
    expect(createKnownStops.length).toBeLessThanOrEqual(1);
    await get("amba");
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${SITE}/data/amba/stop-ids.json`]);
  });

  it("answers null when the fetch fails, is refused or returns rubbish", async () => {
    const env = { SITE_ORIGIN: SITE };
    const rejecting = setup({ readFile: noFile, env, fetch: (async () => Promise.reject(new Error("net"))) as unknown as typeof fetch });
    expect(await rejecting.get("amba")).toBeNull();
    const notFound = setup({ readFile: noFile, env, fetch: (async () => new Response("no", { status: 404 })) as unknown as typeof fetch });
    expect(await notFound.get("amba")).toBeNull();
    const html = setup({ readFile: noFile, env, fetch: (async () => new Response("<html>")) as unknown as typeof fetch });
    expect(await html.get("amba")).toBeNull();
  });

  it("uses the fallback when the files on disk are unusable too", async () => {
    const { get, fetchMock } = setup({ readFile: async () => "{}", env: { SITE_ORIGIN: SITE } });
    expect([...(await get("amba"))!]).toEqual(["amba:from-http"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("siteOrigin", () => {
  it("keeps only the origin of an http(s) URL", () => {
    expect(siteOrigin({ SITE_ORIGIN: "https://a.example" })).toBe("https://a.example");
    expect(siteOrigin({ SITE_ORIGIN: "https://a.example/" })).toBe("https://a.example");
    expect(siteOrigin({ SITE_ORIGIN: " https://a.example/x/y?z=1#h " })).toBe("https://a.example");
    expect(siteOrigin({ SITE_ORIGIN: "https://user:secret@a.example:8443/p" })).toBe("https://a.example:8443");
    expect(siteOrigin({ SITE_ORIGIN: "http://localhost:3201" })).toBe("http://localhost:3201");
  });

  it("rejects anything that is not an http(s) origin, without falling back to the Vercel variables", () => {
    for (const bad of ["a.example", "a.example:8080", "javascript:alert(1)", "file:///etc/passwd", "ftp://a.example", "//a.example", "https://"]) {
      expect(siteOrigin({ SITE_ORIGIN: bad, VERCEL_URL: "x.vercel.app", VERCEL_PROJECT_PRODUCTION_URL: "p.example.com" })).toBeNull();
    }
  });

  it("is null when nothing is configured", () => {
    expect(siteOrigin({})).toBeNull();
    expect(siteOrigin({ SITE_ORIGIN: "  ", VERCEL_URL: "", VERCEL_PROJECT_PRODUCTION_URL: " " })).toBeNull();
  });
});

describe("isStopIdShape", () => {
  it("accepts 1 to 200 characters", () => {
    expect(isStopIdShape("")).toBe(false);
    expect(isStopIdShape("a")).toBe(true);
    expect(isStopIdShape("a".repeat(200))).toBe(true);
    expect(isStopIdShape("a".repeat(201))).toBe(false);
  });
});
