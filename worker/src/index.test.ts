import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "./index";

const APP = "https://app.test";
const MAP = "maps/transito-20261222-abc.pmtiles";
const STOP = "data/amba/departures/amba__subte__1000.json";

type Range = { offset: number; length?: number } | { suffix: number };

/** A bucket like R2: a range past the end throws error 10039, and etags come quoted. */
function bucket(files: Record<string, string>) {
  const find = (key: string) => {
    const content = files[key];
    return content === undefined ? null : { content, size: content.length, httpEtag: `"e-${content.length}"` };
  };
  return {
    head: vi.fn(async (key: string) => find(key)),
    get: vi.fn(async (key: string, options?: { range?: Range }) => {
      const object = find(key);
      if (!object) return null;
      const range = options?.range;
      let { content } = object;
      if (range && "suffix" in range) content = range.suffix ? content.slice(-range.suffix) : "";
      else if (range) {
        if (range.offset >= object.size) throw new Error("get: The requested range is not satisfiable (10039)");
        content = content.slice(range.offset, range.length === undefined ? undefined : range.offset + range.length);
      }
      return { ...object, body: new Response(content).body! };
    }),
  };
}

function edgeCache() {
  const copies = new Map<string, Response>();
  const cache = {
    match: async (url: string) => copies.get(url)?.clone(),
    put: async (url: string, response: Response) => {
      if (response.status === 206) throw new TypeError("Cannot cache response to a range request (206 Partial Content).");
      copies.set(url, new Response(await response.arrayBuffer(), { headers: response.headers }));
    },
  };
  vi.stubGlobal("caches", { default: cache });
  return copies;
}

function setup(files: Record<string, string> = { [MAP]: "0123456789", [STOP]: '{"a":1}', "data/amba/departures-manifest.json": "{}" }) {
  const FILES = bucket(files);
  const env = { FILES, ALLOWED_ORIGINS: `${APP}, https://otra.test` } as Env;
  const ask = async (path: string, headers: Record<string, string> = {}, method = "GET") => {
    const pending: Promise<unknown>[] = [];
    const response = await worker.fetch(new Request(`https://files.test/${path}`, { method, headers }), env, {
      waitUntil: (promise) => void pending.push(promise),
    });
    const text = await response.text();
    await Promise.all(pending);
    return { status: response.status, headers: response.headers, text };
  };
  return { ask, FILES };
}

afterEach(() => vi.unstubAllGlobals());

describe("files Worker: what it publishes", () => {
  it("serves maps and departures with their type and lifetime", async () => {
    const { ask } = setup();
    const map = await ask(MAP);
    expect(map).toMatchObject({ status: 200, text: "0123456789" });
    expect(map.headers.get("cache-control")).toContain("immutable");
    expect(map.headers.get("accept-ranges")).toBe("bytes");
    const stop = await ask(`${STOP}?v=2026-12-01T00:00:00.000Z`);
    expect(stop).toMatchObject({ status: 200, text: '{"a":1}' });
    expect(stop.headers.get("content-type")).toBe("application/json");
    // Overwritten in place: must not be kept forever.
    expect(stop.headers.get("cache-control")).toBe("public, max-age=3600");
  });

  it("answers 404 without asking the bucket for anything else", async () => {
    const { ask, FILES } = setup();
    for (const path of ["", "maps/", "data/amba/departures-manifest.json", "secreto.txt", "maps/../data/x", "data/amba/departures/a%2Fb.json"]) {
      expect((await ask(path)).status, path).toBe(404);
    }
    expect(FILES.get).not.toHaveBeenCalled();
  });

  it("says clearly that a file is missing, readable by the app", async () => {
    const missing = await setup().ask("data/amba/departures/no.json", { Origin: APP });
    expect(missing).toMatchObject({ status: 404, text: '{"error":"No existe"}' });
    expect(missing.headers.get("access-control-allow-origin")).toBe(APP);
  });

  it("answers HEAD without a body and refuses to write", async () => {
    const { ask, FILES } = setup();
    const head = await ask(MAP, {}, "HEAD");
    expect(head).toMatchObject({ status: 200, text: "" });
    expect(head.headers.get("content-length")).toBe("10");
    expect(FILES.get).not.toHaveBeenCalled();
    for (const method of ["PUT", "POST", "DELETE"]) expect((await ask(MAP, {}, method)).status).toBe(405);
  });

  it("answers 503, not cacheable, when the bucket fails", async () => {
    const { ask, FILES } = setup();
    FILES.get.mockRejectedValueOnce(new Error("internal error (10001)"));
    const failed = await ask(STOP);
    expect(failed.status).toBe(503);
    expect(failed.headers.get("cache-control")).toBe("no-store");
  });
});

describe("files Worker: ranges", () => {
  it.each([
    ["bytes=2-4", "234", "bytes 2-4/10"],
    ["bytes=7-", "789", "bytes 7-9/10"],
    ["bytes=8-99", "89", "bytes 8-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=-99", "0123456789", "bytes 0-9/10"],
  ])("%s", async (range, text, contentRange) => {
    const part = await setup().ask(MAP, { Range: range });
    expect(part).toMatchObject({ status: 206, text });
    expect(part.headers.get("content-range")).toBe(contentRange);
    expect(part.headers.get("content-length")).toBe(String(text.length));
  });

  it("answers 416 with the size when nothing of the range exists", async () => {
    for (const range of ["bytes=10-12", "bytes=-0"]) {
      const none = await setup().ask(MAP, { Range: range });
      expect(none.status, range).toBe(416);
      expect(none.headers.get("content-range")).toBe("bytes */10");
    }
  });

  it("ignores a range it does not understand", async () => {
    for (const range of ["bytes=4-2", "bytes=-", "bytes=0-1,3-4", "items=0-1"]) {
      expect(await setup().ask(MAP, { Range: range }), range).toMatchObject({ status: 200, text: "0123456789" });
    }
  });

  it("sends the whole file when If-Range names another version", async () => {
    const { ask } = setup();
    expect(await ask(MAP, { Range: "bytes=0-1", "If-Range": '"e-10"' })).toMatchObject({ status: 206, text: "01" });
    expect(await ask(MAP, { Range: "bytes=0-1", "If-Range": '"vieja"' })).toMatchObject({ status: 200, text: "0123456789" });
  });
});

describe("files Worker: ETag", () => {
  it("answers 304 for the same version, also when the edge made the tag weak", async () => {
    const { ask } = setup();
    for (const tag of ['"e-10"', 'W/"e-10"', '"x", "e-10"', "*"]) {
      const same = await ask(MAP, { "If-None-Match": tag });
      expect(same, tag).toMatchObject({ status: 304, text: "" });
      expect(same.headers.get("etag")).toBe('"e-10"');
    }
    expect((await ask(MAP, { "If-None-Match": '"vieja"' })).status).toBe(200);
  });

  it("answers 412 when If-Match names another version", async () => {
    const { ask } = setup();
    expect((await ask(MAP, { "If-Match": '"vieja"', Range: "bytes=0-1" })).status).toBe(412);
    expect((await ask(MAP, { "If-Match": '"e-10"', Range: "bytes=0-1" })).status).toBe(206);
  });
});

describe("files Worker: CORS", () => {
  it("lets the app and localhost read, and names the origin", async () => {
    const { ask } = setup();
    for (const origin of [APP, "https://otra.test", "http://localhost:3000", "http://127.0.0.1:41234"]) {
      const allowed = await ask(MAP, { Origin: origin });
      expect(allowed.status, origin).toBe(200);
      expect(allowed.headers.get("access-control-allow-origin")).toBe(origin);
      expect(allowed.headers.get("access-control-expose-headers")).toContain("ETag");
      expect(allowed.headers.get("vary")).toBe("Origin");
    }
  });

  it("refuses any other origin before touching the bucket", async () => {
    const { ask, FILES } = setup();
    for (const origin of ["https://malo.test", `${APP}.malo.test`, "https://localhost.malo.test", "http://localhost:3000.malo.test", "null"]) {
      const refused = await ask(MAP, { Origin: origin });
      expect(refused.status, origin).toBe(403);
      expect(refused.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(FILES.get).not.toHaveBeenCalled();
  });

  it("answers the preflight of a range request", async () => {
    const preflight = await setup().ask(MAP, { Origin: APP, "Access-Control-Request-Headers": "range" }, "OPTIONS");
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Range");
  });
});

describe("files Worker: edge cache", () => {
  it("keeps each range apart and does not read the bucket again", async () => {
    edgeCache();
    const { ask, FILES } = setup();
    for (let i = 0; i < 2; i++) {
      expect(await ask(MAP, { Range: "bytes=2-4", Origin: APP })).toMatchObject({ status: 206, text: "234" });
      expect(await ask(MAP, { Range: "bytes=-2" })).toMatchObject({ status: 206, text: "89" });
      expect(await ask(MAP)).toMatchObject({ status: 200, text: "0123456789" });
    }
    expect(FILES.get).toHaveBeenCalledTimes(3);
    const again = await ask(MAP, { Range: "bytes=2-4", Origin: "http://localhost:3000" });
    expect(again.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(again.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect((await ask(MAP, { "If-None-Match": '"e-10"' })).status).toBe(304);
    expect(FILES.get).toHaveBeenCalledTimes(3);
  });

  it("separates data versions but ignores any other query", async () => {
    const copies = edgeCache();
    const { ask, FILES } = setup();
    await ask(`${STOP}?v=2026-12-01T00:00:00.000Z`);
    await ask(`${STOP}?v=2026-12-02T00:00:00.000Z`);
    await ask(`${STOP}?x=1`);
    await ask(`${STOP}?x=2&v=${"a".repeat(20)}`);
    expect(FILES.get).toHaveBeenCalledTimes(3);
    expect(copies.size).toBe(3);
  });

  it("does not copy a file too large to be a part of the map", async () => {
    const copies = edgeCache();
    const { ask } = setup({ [MAP]: "x".repeat(6 * 1024 * 1024) });
    expect((await ask(MAP)).status).toBe(200);
    expect(copies.size).toBe(0);
  });
});
