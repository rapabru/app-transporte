import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_FAILURE_WINDOW_MS, ADMIN_MAX_FAILURES } from "@/lib/reports/admin";
import type { ReportStore } from "@/lib/reports/types";
import { resetWarnOnce } from "@/lib/server/warn-once";
import { GET, PATCH } from "./route";
import { POST as PURGE } from "./purge/route";

const g = globalThis as { __reportStore?: unknown; __adminFailures?: unknown };

const TOKEN = "a".repeat(24);
const UUID = "123e4567-e89b-12d3-a456-426614174000";

function req(opts: { token?: string | null; ip?: string; method?: string; body?: unknown; path?: string } = {}) {
  const headers: Record<string, string> = { "x-real-ip": opts.ip ?? "192.0.2.50" };
  const token = opts.token === undefined ? TOKEN : opts.token;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://localhost${opts.path ?? "/api/admin/reports"}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

function expectPrivate(res: Response) {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
}

function fakeStore(over: Partial<ReportStore> = {}): ReportStore {
  const fail = async () => {
    throw new Error("supabase 500 internal-detail");
  };
  return {
    create: fail,
    listApproved: fail,
    listPending: fail,
    countPending: fail,
    setStatus: fail,
    purge: fail,
    ...over,
  } as ReportStore;
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  delete g.__reportStore;
  delete g.__adminFailures;
  resetWarnOnce();
  vi.stubEnv("ADMIN_TOKEN", TOKEN);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete g.__reportStore;
  delete g.__adminFailures;
});

describe("admin access", () => {
  it("rejects a missing or wrong token, with private headers", async () => {
    for (const token of [null, "", "wrong"]) {
      const res = await GET(req({ token }));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "No autorizado" });
      expectPrivate(res);
      expect(res.headers.get("retry-after")).toBeNull();
    }
  });

  it("lets the right token in, with private headers", async () => {
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reports: [] });
    expectPrivate(res);
  });

  it("stays closed when ADMIN_TOKEN is unset or shorter than 24 characters, even for the exact token", async () => {
    vi.stubEnv("ADMIN_TOKEN", "a".repeat(23));
    expect((await GET(req({ token: "a".repeat(23) }))).status).toBe(401);
    vi.stubEnv("ADMIN_TOKEN", "");
    expect((await GET(req({ token: "" }))).status).toBe(401);
    expect((await PATCH(req({ method: "PATCH", token: TOKEN, body: { id: UUID, status: "approved" } }))).status).toBe(401);
  });
});

describe("admin brute force limit", () => {
  const wrong = (ip = "192.0.2.50") => req({ token: "wrong", ip });

  it("blocks a client after 10 failed attempts with 429 and Retry-After", async () => {
    for (let i = 0; i < ADMIN_MAX_FAILURES; i++) expect((await GET(wrong())).status).toBe(401);
    const res = await GET(wrong());
    expect(res.status).toBe(429);
    const retry = Number(res.headers.get("retry-after"));
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(ADMIN_FAILURE_WINDOW_MS / 1000);
    expect(await res.json()).toMatchObject({ retryAfterSec: retry });
    expectPrivate(res);
  });

  it("refuses even the right token while blocked, and does not touch other clients", async () => {
    for (let i = 0; i < ADMIN_MAX_FAILURES; i++) await GET(wrong());
    expect((await GET(req())).status).toBe(429);
    expect((await PATCH(req({ method: "PATCH", body: { id: UUID, status: "approved" } }))).status).toBe(429);
    expect((await GET(req({ ip: "192.0.2.51" }))).status).toBe(200);
  });

  it("does not spend any of the budget on correct accesses", async () => {
    for (let i = 0; i < ADMIN_MAX_FAILURES - 1; i++) await GET(wrong());
    for (let i = 0; i < 30; i++) expect((await GET(req())).status).toBe(200);
    // One failure of budget is still left.
    expect((await GET(wrong())).status).toBe(401);
    expect((await GET(wrong())).status).toBe(429);
  });

  it("does not let a correct access reset the failures either", async () => {
    for (let i = 0; i < ADMIN_MAX_FAILURES - 1; i++) await GET(wrong());
    expect((await GET(req())).status).toBe(200);
    await GET(wrong());
    expect((await GET(req())).status).toBe(429);
  });

  it("lets the client back in when the window ends", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0);
    for (let i = 0; i < ADMIN_MAX_FAILURES; i++) await GET(wrong());
    expect((await GET(req())).status).toBe(429);
    vi.setSystemTime(ADMIN_FAILURE_WINDOW_MS - 1);
    expect((await GET(req())).status).toBe(429);
    vi.setSystemTime(ADMIN_FAILURE_WINDOW_MS);
    expect((await GET(req())).status).toBe(200);
  });

  it("counts failures on GET, PATCH and purge against one budget, even from separately bundled routes", async () => {
    for (let i = 0; i < 4; i++) await GET(wrong());
    for (let i = 0; i < 3; i++) await PATCH(req({ method: "PATCH", token: "wrong", body: {} }));
    // A separate module copy, as dev bundling produces for the purge route.
    vi.resetModules();
    const other = await import("./purge/route");
    for (let i = 0; i < 3; i++) expect((await other.POST(req({ method: "POST", token: "wrong", path: "/api/admin/reports/purge" }))).status).toBe(401);
    expect((await GET(req())).status).toBe(429);
    expect((await other.POST(req({ method: "POST", path: "/api/admin/reports/purge" }))).status).toBe(429);
  });

  it('shares one bucket among clients without an address, and warns about it once', async () => {
    const noIp = (token: string) => new Request("http://localhost/api/admin/reports", { headers: { authorization: `Bearer ${token}` } });
    for (let i = 0; i < ADMIN_MAX_FAILURES; i++) await GET(noIp("wrong"));
    expect((await GET(noIp(TOKEN))).status).toBe(429);
    expect(warn.mock.calls.filter((c: unknown[]) => String(c[0]).includes("unknown"))).toHaveLength(1);
  });
});

describe("GET and PATCH /api/admin/reports", () => {
  it("lists pending reports and applies moderation", async () => {
    const { reportStore } = await import("@/lib/reports");
    const store = reportStore()!;
    await store.create({ region: "amba", stopId: "amba:s:1", kind: "demora", note: "Pasa tarde" }, "hash");
    const res = await GET(req());
    const { reports } = (await res.json()) as { reports: { id: string }[] };
    expect(reports).toHaveLength(1);

    const ok = await PATCH(req({ method: "PATCH", body: { id: reports[0].id, status: "approved" } }));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    expectPrivate(ok);
    expect(await store.listApproved("amba", "amba:s:1")).toHaveLength(1);
  });

  it("validates the moderation request", async () => {
    const bad = await PATCH(req({ method: "PATCH", body: { id: UUID, status: "pending" } }));
    expect(bad.status).toBe(400);
    expectPrivate(bad);
    expect((await PATCH(req({ method: "PATCH", body: { id: "nope", status: "approved" } }))).status).toBe(404);
    const missing = await PATCH(req({ method: "PATCH", body: { id: UUID, status: "rejected" } }));
    expect(missing.status).toBe(404);
    expectPrivate(missing);
  });

  it("answers 503 when no storage is configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const res = await GET(req());
    expect(res.status).toBe(503);
    expectPrivate(res);
  });

  it("hides storage failures behind a generic 502", async () => {
    g.__reportStore = fakeStore();
    for (const res of [await GET(req()), await PATCH(req({ method: "PATCH", body: { id: UUID, status: "approved" } }))]) {
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(text).not.toContain("internal-detail");
      expect(text).not.toContain("supabase");
      expectPrivate(res);
    }
    expect(error).toHaveBeenCalled();
  });
});

describe("POST /api/admin/reports/purge", () => {
  const purge = (opts: Parameters<typeof req>[0] = {}) =>
    PURGE(req({ method: "POST", path: "/api/admin/reports/purge", ...opts }));

  it("needs the admin token and has private headers", async () => {
    const res = await purge({ token: "wrong" });
    expect(res.status).toBe(401);
    expectPrivate(res);
  });

  it("purges with the default retention when no body is sent", async () => {
    const calls: number[] = [];
    g.__reportStore = fakeStore({
      purge: async (days) => {
        calls.push(days);
        return { anonymized: 4, deleted: 2 };
      },
    });
    const res = await purge();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, retentionDays: 30, anonymized: 4, deleted: 2 });
    expectPrivate(res);
    expect(calls).toEqual([30]);
  });

  it("takes the retention from the body", async () => {
    const calls: number[] = [];
    g.__reportStore = fakeStore({
      purge: async (days) => {
        calls.push(days);
        return { anonymized: 0, deleted: 0 };
      },
    });
    expect((await purge({ body: { retentionDays: 7 } })).status).toBe(200);
    expect((await purge({ body: {} })).status).toBe(200);
    expect(calls).toEqual([7, 30]);
  });

  it("rejects a retention that is not a sane number of days, without purging", async () => {
    const calls: number[] = [];
    g.__reportStore = fakeStore({
      purge: async (days) => {
        calls.push(days);
        return { anonymized: 0, deleted: 0 };
      },
    });
    for (const retentionDays of [0, -3, 1.5, "7", null, 99_999]) {
      const res = await purge({ body: { retentionDays } });
      expect(res.status).toBe(400);
      expectPrivate(res);
    }
    const garbage = await PURGE(
      new Request("http://localhost/api/admin/reports/purge", {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "x-real-ip": "192.0.2.50" },
        body: "{not json",
      }),
    );
    expect(garbage.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("answers 503 without storage and a generic 502 when the purge fails", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect((await purge()).status).toBe(503);
    vi.stubEnv("NODE_ENV", "test");
    g.__reportStore = fakeStore();
    const res = await purge();
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(text).not.toContain("internal-detail");
    expectPrivate(res);
  });

  it("works end to end on the in-memory store", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0);
    const { reportStore } = await import("@/lib/reports");
    const store = reportStore()!;
    await store.create({ region: "amba", stopId: "amba:s:1", kind: "demora", note: "uno" }, "h");
    await store.create({ region: "amba", stopId: "amba:s:1", kind: "demora", note: "dos" }, "h");
    const [first] = await store.listPending();
    await store.setStatus(first.id, "rejected");
    vi.setSystemTime(31 * 24 * 60 * 60 * 1000);
    const res = await purge();
    expect(await res.json()).toEqual({ ok: true, retentionDays: 30, anonymized: 1, deleted: 1 });
  });
});
