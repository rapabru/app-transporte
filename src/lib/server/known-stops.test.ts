import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
const SITE = "https://transito.example";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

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
  it("reads public/data/<region>/network.json relative to the working directory", async () => {
    const { get, readFile, fetchMock } = setup();
    const ids = await get("amba");
    expect([...ids!].sort()).toEqual(["amba:a", "amba:b"]);
    expect(readFile).toHaveBeenCalledWith(join("/srv", "app", "public", "data", "amba", "network.json"));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("works with the real file reader", async () => {
    const root = fileURLToPath(new URL("./__fixtures__", import.meta.url));
    const get = createKnownStops({ cwd: () => root, env: {} });
    expect([...(await get("amba"))!].sort()).toEqual(["amba:fixture:1", "amba:fixture:2"]);
    expect(await get("cordoba")).toBeNull(); // no such file, and no fallback configured
  });

  it("only knows the stops of the network it loaded", async () => {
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
    expect(readFile).toHaveBeenCalledTimes(2); // regions are cached separately
    advance(STOPS_TTL_MS - 1);
    await get("amba");
    expect(readFile).toHaveBeenCalledTimes(2);
    advance(1);
    await get("amba");
    expect(readFile).toHaveBeenCalledTimes(3);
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

  it("retries a failed load only after a short pause, not on every request", async () => {
    const { get, readFile, advance } = setup();
    readFile.mockRejectedValue(new Error("missing"));
    expect(await get("amba")).toBeNull();
    expect(await get("amba")).toBeNull();
    expect(readFile).toHaveBeenCalledTimes(1);
    advance(STOPS_RETRY_MS - 1);
    expect(await get("amba")).toBeNull();
    expect(readFile).toHaveBeenCalledTimes(1);
    advance(1);
    readFile.mockResolvedValue(network("amba:late"));
    expect([...(await get("amba"))!]).toEqual(["amba:late"]);
  });

  it("keeps serving the previous list when a refresh fails", async () => {
    const { get, readFile, advance } = setup();
    const first = await get("amba");
    readFile.mockRejectedValue(new Error("gone"));
    advance(STOPS_TTL_MS);
    expect(await get("amba")).toBe(first);
    expect(readFile).toHaveBeenCalledTimes(2);
    advance(STOPS_RETRY_MS - 1);
    expect(await get("amba")).toBe(first);
    expect(readFile).toHaveBeenCalledTimes(2);
    advance(1);
    readFile.mockResolvedValue(network("amba:new"));
    expect([...(await get("amba"))!]).toEqual(["amba:new"]);
  });
});

describe("getKnownStopIds, unusable data", () => {
  it("treats a network without stops, or that is not JSON, as unavailable", async () => {
    for (const text of ["{}", '{"stops":[]}', '{"stops":[{"name":"no id"}]}', "not json", "null"]) {
      expect(await setup({ readFile: async () => text }).get("amba")).toBeNull();
    }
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

  it("fetches the list from SITE_ORIGIN when it is not on disk", async () => {
    const { get, fetchMock } = setup({ readFile: noFile, env: { SITE_ORIGIN: SITE } });
    expect([...(await get("amba"))!]).toEqual(["amba:from-http"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${SITE}/data/amba/network.json`);
    expect(init?.cache).toBe("no-store");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("falls back to https://VERCEL_URL, and SITE_ORIGIN wins over it", async () => {
    const vercel = setup({ readFile: noFile, env: { VERCEL_URL: "transito-abc.vercel.app" } });
    await vercel.get("laplata");
    expect(vercel.fetchMock.mock.calls[0][0]).toBe("https://transito-abc.vercel.app/data/laplata/network.json");

    const both = setup({ readFile: noFile, env: { SITE_ORIGIN: SITE, VERCEL_URL: "transito-abc.vercel.app" } });
    await both.get("cordoba");
    expect(both.fetchMock.mock.calls[0][0]).toBe(`${SITE}/data/cordoba/network.json`);
  });

  it("has no fallback, and does not even try, without SITE_ORIGIN or VERCEL_URL", async () => {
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
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([`${SITE}/data/amba/network.json`]);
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

  it("uses the fallback when the file on disk is unusable too", async () => {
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

  it("rejects anything that is not an http(s) origin, without falling back to VERCEL_URL", () => {
    for (const bad of ["a.example", "a.example:8080", "javascript:alert(1)", "file:///etc/passwd", "ftp://a.example", "//a.example", "https://"]) {
      expect(siteOrigin({ SITE_ORIGIN: bad, VERCEL_URL: "x.vercel.app" })).toBeNull();
    }
  });

  it("is null when nothing is configured", () => {
    expect(siteOrigin({})).toBeNull();
    expect(siteOrigin({ SITE_ORIGIN: "  ", VERCEL_URL: "" })).toBeNull();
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
