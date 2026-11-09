import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashIp } from "@/lib/reports";
import { resetWarnOnce } from "@/lib/server/warn-once";

const g = globalThis as { __reportStore?: unknown };

const SALT = "s".repeat(16);
const payload = { region: "amba", stopId: "amba:s:1", kind: "demora", note: "Pasa tarde" };

/** Fresh module copy per test, so the in-memory limiters start empty. */
async function load() {
  vi.resetModules();
  return import("./route");
}

const post = (headers: Record<string, string> = {}, body: unknown = payload) =>
  new Request("http://localhost/api/reports", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const get = (query = "region=amba&stop=amba:s:1") => new Request(`http://localhost/api/reports?${query}`);

function productionWithSupabase(extra: Record<string, string> = {}) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("SUPABASE_URL", "https://x.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  delete g.__reportStore;
  resetWarnOnce();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete g.__reportStore;
});

describe("POST /api/reports, fail closed", () => {
  it("is disabled in production without REPORTS_IP_SALT, and never touches storage", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    productionWithSupabase();
    const { POST } = await load();

    const res = await POST(post({ "x-real-ip": "192.0.2.9" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Los reportes no están habilitados" });
    expect(fetchMock).not.toHaveBeenCalled();

    await POST(post({ "x-real-ip": "192.0.2.9" }));
    const saltWarnings = warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("REPORTS_IP_SALT"));
    expect(saltWarnings).toHaveLength(1);
  });

  it("is disabled in production with a salt shorter than 16 characters", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    productionWithSupabase({ REPORTS_IP_SALT: "short-salt" });
    const { POST } = await load();
    expect((await POST(post({ "x-real-ip": "192.0.2.9" }))).status).toBe(503);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores the hash made with the real salt and the trusted address in production", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    productionWithSupabase({ REPORTS_IP_SALT: SALT });
    const { POST } = await load();

    const res = await POST(post({ "x-forwarded-for": "6.6.6.6, 192.0.2.9" }));
    expect(res.status).toBe(201);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://x.supabase.co/rest/v1/reports");
    const stored = JSON.parse(String(init.body)) as { ip_hash: string };
    expect(stored.ip_hash).toBe(hashIp("192.0.2.9", { NODE_ENV: "production", REPORTS_IP_SALT: SALT }));
  });

  it("keeps a default salt and the memory store in development", async () => {
    const { POST } = await load();
    expect((await POST(post({ "x-real-ip": "192.0.2.9" }))).status).toBe(201);
  });
});

describe("POST /api/reports, client address", () => {
  it("cannot be dodged by forging the first x-forwarded-for entry", async () => {
    const { POST } = await load();
    for (let i = 1; i <= 5; i++) {
      expect((await POST(post({ "x-forwarded-for": `10.9.9.${i}, 192.0.2.9` }))).status).toBe(201);
    }
    const res = await POST(post({ "x-forwarded-for": "10.9.9.99, 192.0.2.9" }));
    expect(res.status).toBe(429);
    const retry = Number(res.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(3600);
    expect(await res.json()).toMatchObject({ error: "Llegaste al límite de reportes por hora", retryAfterSec: retry });
    // Another real client is unaffected.
    expect((await POST(post({ "x-forwarded-for": "10.9.9.1, 192.0.2.77" }))).status).toBe(201);
  });

  it("gives x-real-ip priority over x-forwarded-for", async () => {
    const { POST } = await load();
    for (let i = 1; i <= 5; i++) {
      expect((await POST(post({ "x-real-ip": "192.0.2.10", "x-forwarded-for": `10.8.8.${i}` }))).status).toBe(201);
    }
    expect((await POST(post({ "x-real-ip": "192.0.2.10", "x-forwarded-for": "10.8.8.200" }))).status).toBe(429);
    expect((await POST(post({ "x-real-ip": "192.0.2.11", "x-forwarded-for": "10.8.8.1" }))).status).toBe(201);
  });

  it('gives clients without an address one shared, looser bucket (30/hour) and warns once', async () => {
    const { POST } = await load();
    for (let i = 0; i < 30; i++) expect((await POST(post())).status).toBe(201);
    const res = await POST(post());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // A client with an address still has its own, stricter bucket.
    expect((await POST(post({ "x-real-ip": "192.0.2.12" }))).status).toBe(201);
    const ipWarnings = warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("unknown"));
    expect(ipWarnings).toHaveLength(1);
  });

  it("does not spend quota on invalid bodies", async () => {
    const { POST } = await load();
    for (let i = 0; i < 10; i++) {
      expect((await POST(post({ "x-real-ip": "192.0.2.13" }, { ...payload, kind: "nope" }))).status).toBe(400);
    }
    expect((await POST(post({ "x-real-ip": "192.0.2.13" }))).status).toBe(201);
  });
});

describe("GET /api/reports, fail closed", () => {
  it("answers an empty list in production without a valid salt, without touching storage", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    productionWithSupabase();
    const { GET } = await load();
    const res = await GET(get());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reports: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed query", async () => {
    const { GET } = await load();
    expect((await GET(get("region=mendoza&stop=x"))).status).toBe(400);
    expect((await GET(get("region=amba"))).status).toBe(400);
  });
});
