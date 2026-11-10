import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetWarnOnce } from "@/lib/server/warn-once";

// Nothing is mocked here except the network: the real stop list loader runs
// with no file on disk, so it takes its HTTP fallback.

const g = globalThis as { __reportStore?: unknown };

/** Everything a client controls that a careless implementation might build a URL from. */
const hostile = {
  host: "evil.example",
  "x-forwarded-host": "evil.example:8443",
  "x-forwarded-proto": "http",
  "x-forwarded-port": "8443",
  forwarded: "host=evil.example;proto=http",
  origin: "https://evil.example",
  referer: "https://evil.example/path",
  "x-real-ip": "192.0.2.60",
};

const network = () => Response.json({ stops: [{ id: "amba:s:1" }] });
const report = { region: "amba", stopId: "amba:s:1", kind: "demora", note: "Pasa tarde" };

const postReport = () =>
  new Request("http://localhost/api/reports", {
    method: "POST",
    headers: { "content-type": "application/json", ...hostile },
    body: JSON.stringify(report),
  });

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  delete g.__reportStore;
  resetWarnOnce();
  vi.resetModules();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(process, "cwd").mockReturnValue("/nonexistent/for/these/tests");
  fetchMock = vi.fn(async () => network());
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete g.__reportStore;
});

const urlsFetched = () => fetchMock.mock.calls.map((c) => String(c[0]));

describe("stop list fallback never follows the request", () => {
  it("fetches only from SITE_ORIGIN, whatever the Host and forwarding headers say", async () => {
    vi.stubEnv("SITE_ORIGIN", "https://transito.example");
    vi.stubEnv("VERCEL_URL", "");
    const { POST } = await import("./route");
    const res = await POST(postReport());
    expect(res.status).toBe(201);
    expect(urlsFetched()).toEqual(["https://transito.example/data/amba/stop-ids.json"]);
    expect(urlsFetched().join(" ")).not.toContain("evil");
  });

  it("fetches only from https://VERCEL_URL when that is the only configuration", async () => {
    vi.stubEnv("SITE_ORIGIN", "");
    vi.stubEnv("VERCEL_URL", "transito-abc.vercel.app");
    const { POST } = await import("./route");
    expect((await POST(postReport())).status).toBe(201);
    expect(urlsFetched()).toEqual(["https://transito-abc.vercel.app/data/amba/stop-ids.json"]);
  });

  it("has no fallback at all without configuration: it does not fetch, and refuses the report", async () => {
    vi.stubEnv("SITE_ORIGIN", "");
    vi.stubEnv("VERCEL_URL", "");
    const { POST } = await import("./route");
    const res = await POST(postReport());
    expect(res.status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("holds for the arrivals route too", async () => {
    vi.stubEnv("SITE_ORIGIN", "https://transito.example");
    vi.stubEnv("VERCEL_URL", "");
    const { GET } = await import("../realtime/[region]/arrivals/route");
    const req = new Request("http://localhost/api/realtime/amba/arrivals?stop=amba:s:1", { headers: hostile });
    const res = await GET(req, { params: Promise.resolve({ region: "amba" }) });
    expect(res.status).toBe(200);
    expect(urlsFetched()).toEqual(["https://transito.example/data/amba/stop-ids.json"]);
  });

  it("never turns a hostile region or stop into a URL or path", async () => {
    vi.stubEnv("SITE_ORIGIN", "https://transito.example");
    const { GET } = await import("../realtime/[region]/arrivals/route");
    for (const region of ["../../etc", "amba/../..", "evil.example", "http://evil.example"]) {
      const res = await GET(new Request("http://localhost/x?stop=amba:s:1", { headers: hostile }), {
        params: Promise.resolve({ region }),
      });
      expect(res.status).toBe(400);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
