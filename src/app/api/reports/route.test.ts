import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashIp } from "@/lib/reports";
import type { ReportStore } from "@/lib/reports/types";
import { createFakeRedis, FAKE_URL } from "@/lib/server/__fixtures__/fake-redis";
import { resetWarnOnce } from "@/lib/server/warn-once";

const g = globalThis as { __reportStore?: unknown; __reportLimiters?: unknown; __redisClient?: unknown };

// The stop list is the unit under test elsewhere; here it is whatever the test says.
const stops = vi.hoisted(() => ({ ids: null as Set<string> | null }));
vi.mock("@/lib/server/known-stops", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/known-stops")>()),
  getKnownStopIds: async () => stops.ids,
}));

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
  delete g.__reportLimiters;
  delete g.__redisClient;
  resetWarnOnce();
  stops.ids = new Set(["amba:s:1"]);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete g.__reportStore;
  delete g.__reportLimiters;
  delete g.__redisClient;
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
    // The queue is counted first (HEAD with a total), then the report is inserted.
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "HEAD"
        ? new Response(null, { status: 200, headers: { "content-range": "*/0" } })
        : new Response(null, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    productionWithSupabase({ REPORTS_IP_SALT: SALT });
    const { POST } = await load();

    const res = await POST(post({ "x-forwarded-for": "6.6.6.6, 192.0.2.9" }));
    expect(res.status).toBe(201);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    const [url, init] = calls.find(([, i]) => i.method === "POST")!;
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

function fakeStore(over: Partial<ReportStore> = {}): ReportStore {
  const unused = async () => {
    throw new Error("unexpected call");
  };
  return {
    create: async () => {},
    listApproved: async () => [],
    listPending: unused,
    countPending: async () => 0,
    setStatus: unused,
    purge: unused,
    ...over,
  } as ReportStore;
}

describe("POST /api/reports, pending queue cap", () => {
  const FULL = "Hay demasiados reportes pendientes de revisión; probá de nuevo más tarde";

  it("refuses new reports once REPORTS_MAX_PENDING are waiting, and accepts again after moderation", async () => {
    vi.stubEnv("REPORTS_MAX_PENDING", "2");
    const { POST } = await load();
    expect((await POST(post({ "x-real-ip": "192.0.2.20" }))).status).toBe(201);
    expect((await POST(post({ "x-real-ip": "192.0.2.21" }))).status).toBe(201);
    const full = await POST(post({ "x-real-ip": "192.0.2.22" }));
    expect(full.status).toBe(503);
    expect(await full.json()).toEqual({ error: FULL });

    const { reportStore } = await import("@/lib/reports");
    const store = reportStore()!;
    const [first] = await store.listPending();
    await store.setStatus(first.id, "approved");
    expect((await POST(post({ "x-real-ip": "192.0.2.23" }))).status).toBe(201);
  });

  it("defaults to 500 pending and never saves past it", async () => {
    const create = vi.fn(async () => {});
    const countPending = vi.fn(async () => 499);
    g.__reportStore = fakeStore({ create, countPending });
    const { POST } = await load();
    expect((await POST(post({ "x-real-ip": "192.0.2.24" }))).status).toBe(201);
    countPending.mockResolvedValue(500);
    const res = await POST(post({ "x-real-ip": "192.0.2.25" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: FULL });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("answers a generic 502, without saving, when the queue cannot be counted", async () => {
    const create = vi.fn(async () => {});
    g.__reportStore = fakeStore({
      create,
      countPending: async () => {
        throw new Error("supabase 500 internal-detail");
      },
    });
    const { POST } = await load();
    const res = await POST(post({ "x-real-ip": "192.0.2.26" }));
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("internal-detail");
    expect(create).not.toHaveBeenCalled();
  });

  it("says so when the reports of a stop cannot be read, without details", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    g.__reportStore = fakeStore({
      listApproved: async () => {
        throw new Error("supabase 500 internal-detail");
      },
    });
    const { GET } = await load();
    const res = await GET(get());
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("internal-detail");
  });

  it("falls back to 500 and warns once when REPORTS_MAX_PENDING is not a positive integer", async () => {
    const countPending = vi.fn(async () => 499);
    g.__reportStore = fakeStore({ countPending });
    vi.stubEnv("REPORTS_MAX_PENDING", "lots");
    const { POST } = await load();
    expect((await POST(post({ "x-real-ip": "192.0.2.27" }))).status).toBe(201);
    expect((await POST(post({ "x-real-ip": "192.0.2.28" }))).status).toBe(201);
    expect(warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("REPORTS_MAX_PENDING"))).toHaveLength(1);
  });
});

describe("POST /api/reports, stop validation", () => {
  it('rejects a stop that does not exist with 400 "Parada inexistente", without saving or spending quota', async () => {
    const create = vi.fn(async () => {});
    g.__reportStore = fakeStore({ create });
    const { POST } = await load();
    for (let i = 0; i < 10; i++) {
      const res = await POST(post({ "x-real-ip": "192.0.2.30" }, { ...payload, stopId: "amba:made-up" }));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Parada inexistente" });
    }
    expect(create).not.toHaveBeenCalled();
    expect((await POST(post({ "x-real-ip": "192.0.2.30" }))).status).toBe(201);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("answers 503 when there is no stop list to check against, without saving", async () => {
    stops.ids = null;
    const create = vi.fn(async () => {});
    g.__reportStore = fakeStore({ create });
    const { POST } = await load();
    const res = await POST(post({ "x-real-ip": "192.0.2.31" }));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "No pudimos verificar la parada en este momento; probá de nuevo más tarde" });
    expect(create).not.toHaveBeenCalled();
  });

  it("rejects an over-long stop id", async () => {
    const { POST } = await load();
    const res = await POST(post({ "x-real-ip": "192.0.2.32" }, { ...payload, stopId: "a".repeat(201) }));
    expect(res.status).toBe(400);
  });
});

describe("GET /api/reports, stop validation", () => {
  it("lists approved reports for a real stop", async () => {
    const listApproved = vi.fn(async () => [
      { id: "1", region: "amba" as const, stopId: "amba:s:1", kind: "demora" as const, note: "", createdAt: "2026-11-01T00:00:00Z" },
    ]);
    g.__reportStore = fakeStore({ listApproved });
    const { GET } = await load();
    const body = (await (await GET(get())).json()) as { reports: unknown[]; enabled: boolean };
    expect(body.reports).toHaveLength(1);
    expect(body.enabled).toBe(true);
    expect(listApproved).toHaveBeenCalledWith("amba", "amba:s:1");
  });

  it("answers an empty list for an unknown stop, without querying storage", async () => {
    const listApproved = vi.fn(async () => []);
    g.__reportStore = fakeStore({ listApproved });
    const { GET } = await load();
    const res = await GET(get("region=amba&stop=amba:made-up"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reports: [], enabled: true });
    expect(listApproved).not.toHaveBeenCalled();
  });

  it("answers an empty list, without querying storage, when there is no stop list", async () => {
    stops.ids = null;
    const listApproved = vi.fn(async () => []);
    g.__reportStore = fakeStore({ listApproved });
    const { GET } = await load();
    expect(await (await GET(get())).json()).toEqual({ reports: [], enabled: true });
    expect(listApproved).not.toHaveBeenCalled();
  });

  it("rejects a stop id longer than 200 characters", async () => {
    const { GET } = await load();
    expect((await GET(get(`region=amba&stop=${"a".repeat(201)}`))).status).toBe(400);
    expect((await GET(get(`region=amba&stop=${"a".repeat(200)}`))).status).toBe(200);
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
    // Disabled: the page is told so, and hides the form instead of offering one that can only refuse.
    expect(await res.json()).toEqual({ reports: [], enabled: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed query", async () => {
    const { GET } = await load();
    expect((await GET(get("region=mendoza&stop=x"))).status).toBe(400);
    expect((await GET(get("region=amba"))).status).toBe(400);
  });
});

describe("POST /api/reports, body size", () => {
  it("refuses an oversized body with 413 before validating or touching storage", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    productionWithSupabase({ REPORTS_IP_SALT: SALT });
    const { POST } = await load();

    const res = await POST(post({ "x-real-ip": "192.0.2.10" }, { ...payload, note: "x".repeat(10_000) }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "El reporte es demasiado largo" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 400 for a body that is not JSON", async () => {
    productionWithSupabase({ REPORTS_IP_SALT: SALT });
    const { POST } = await load();
    const req = new Request("http://localhost/api/reports", { method: "POST", body: "{nope" });
    const res = await POST(req);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Cuerpo inválido" });
  });
});

describe("POST /api/reports, limits shared through Redis", () => {
  const TOKEN = "tok-very-secret-123456";

  /** A new "instance": fresh module copies and process globals, same Redis. */
  async function instance() {
    delete g.__reportLimiters;
    delete g.__redisClient;
    return load();
  }

  it("shares the 5/hour budget between instances, keyed by the IP hash and never by the IP", async () => {
    const fake = createFakeRedis(TOKEN);
    vi.stubGlobal("fetch", fake.fetch);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", FAKE_URL);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", TOKEN);

    const a = await instance();
    for (let i = 0; i < 3; i++) expect((await a.POST(post({ "x-real-ip": "192.0.2.30" }))).status).toBe(201);
    const b = await instance();
    for (let i = 0; i < 2; i++) expect((await b.POST(post({ "x-real-ip": "192.0.2.30" }))).status).toBe(201);
    const res = await b.POST(post({ "x-real-ip": "192.0.2.30" }));
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBe(3600);

    const keys = [...fake.data.keys()];
    expect(keys).toEqual([`transito:ratelimit:reports:${hashIp("192.0.2.30")}`]);
    expect(JSON.stringify(fake.calls)).not.toContain("192.0.2.30");
  });

  it("also reads the variables Vercel's integration sets", async () => {
    const fake = createFakeRedis(TOKEN);
    vi.stubGlobal("fetch", fake.fetch);
    vi.stubEnv("KV_REST_API_URL", FAKE_URL);
    vi.stubEnv("KV_REST_API_TOKEN", TOKEN);
    const { POST } = await instance();
    expect((await POST(post())).status).toBe(201);
    expect([...fake.data.keys()]).toEqual([`transito:ratelimit:reports-unknown:${hashIp("unknown")}`]);
  });

  it("keeps the in-memory limit when Redis is down, warning once and never printing the token", async () => {
    const fake = createFakeRedis(TOKEN);
    fake.setMode("down");
    vi.stubGlobal("fetch", fake.fetch);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", FAKE_URL);
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", TOKEN);
    const { POST } = await instance();
    for (let i = 0; i < 5; i++) expect((await POST(post({ "x-real-ip": "192.0.2.31" }))).status).toBe(201);
    expect((await POST(post({ "x-real-ip": "192.0.2.31" }))).status).toBe(429);
    const redisWarnings = warn.mock.calls.map((c: unknown[]) => String(c[0])).filter((m: string) => m.includes("[redis]"));
    expect(redisWarnings).toHaveLength(1);
    expect(warn.mock.calls.flat().join(" ")).not.toContain(TOKEN);
  });

  it("stays in memory with only half of the configuration, and says so once", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubEnv("UPSTASH_REDIS_REST_URL", FAKE_URL);
    const { POST } = await instance();
    for (let i = 0; i < 5; i++) expect((await POST(post({ "x-real-ip": "192.0.2.32" }))).status).toBe(201);
    expect((await POST(post({ "x-real-ip": "192.0.2.32" }))).status).toBe(429);
    expect(fetchSpy).not.toHaveBeenCalled();
    const partial = warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("UPSTASH_REDIS_REST_TOKEN"));
    expect(partial).toHaveLength(1);
  });
});
