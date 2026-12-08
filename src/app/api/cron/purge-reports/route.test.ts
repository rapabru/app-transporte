import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MIN_CRON_SECRET_LENGTH } from "@/lib/reports/cron";
import type { ReportStore } from "@/lib/reports/types";
import { resetWarnOnce } from "@/lib/server/warn-once";
import { GET } from "./route";

const g = globalThis as { __reportStore?: unknown };

const SECRET = "c".repeat(MIN_CRON_SECRET_LENGTH);
const ADMIN = "a".repeat(24);

function req(authorization?: string) {
  const headers: Record<string, string> = { "x-real-ip": "192.0.2.80", "user-agent": "vercel-cron/1.0" };
  if (authorization !== undefined) headers.authorization = authorization;
  return new Request("http://localhost/api/cron/purge-reports", { headers });
}

function expectPrivate(res: Response) {
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
}

/** A store whose purge records the retention it got and answers `result`. */
function recordingStore(calls: number[], result = { anonymized: 4, deleted: 2 }): ReportStore {
  const unused = async () => {
    throw new Error("not used");
  };
  return {
    create: unused,
    listApproved: unused,
    listPending: unused,
    countPending: unused,
    setStatus: unused,
    async purge(days) {
      calls.push(days);
      return result;
    },
  };
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  delete g.__reportStore;
  resetWarnOnce();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("ADMIN_TOKEN", ADMIN);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete g.__reportStore;
});

describe("GET /api/cron/purge-reports", () => {
  it("answers 401 without the header or with a wrong secret, and purges nothing", async () => {
    const calls: number[] = [];
    g.__reportStore = recordingStore(calls);
    for (const authorization of [undefined, "", "Bearer ", "Bearer wrong", `Bearer ${SECRET}x`, SECRET.slice(1), `Bearer ${ADMIN}`]) {
      const res = await GET(req(authorization));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "No autorizado" });
      expectPrivate(res);
    }
    expect(calls).toEqual([]);
  });

  it("stays closed without CRON_SECRET, even for an empty bearer", async () => {
    const calls: number[] = [];
    g.__reportStore = recordingStore(calls);
    vi.stubEnv("CRON_SECRET", undefined);
    expect((await GET(req("Bearer "))).status).toBe(401);
    expect((await GET(req())).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(req("Bearer "))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("stays closed with a CRON_SECRET that is too short, and warns once", async () => {
    const calls: number[] = [];
    g.__reportStore = recordingStore(calls);
    const short = "s".repeat(MIN_CRON_SECRET_LENGTH - 1);
    vi.stubEnv("CRON_SECRET", short);
    expect((await GET(req(`Bearer ${short}`))).status).toBe(401);
    expect((await GET(req(`Bearer ${short}`))).status).toBe(401);
    expect(calls).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("CRON_SECRET");
    expect(String(warn.mock.calls[0][0])).not.toContain(short);
  });

  it("answers 503 without storage", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(503);
    expectPrivate(res);
  });

  it("purges with the default retention and answers the counts", async () => {
    const calls: number[] = [];
    g.__reportStore = recordingStore(calls);
    const res = await GET(req(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, retentionDays: 30, anonymized: 4, deleted: 2 });
    expectPrivate(res);
    expect(calls).toEqual([30]);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith("[reports] cron purge: anonymized 4, deleted 2");
  });

  it("logs nothing about counts when the request is rejected or the purge fails", async () => {
    g.__reportStore = recordingStore([]);
    await GET(req("Bearer wrong"));
    g.__reportStore = { ...recordingStore([]), purge: async () => Promise.reject(new Error("boom")) };
    expect((await GET(req(`Bearer ${SECRET}`))).status).toBe(502);
    expect(info).not.toHaveBeenCalled();
  });

  describe("against Supabase", () => {
    beforeEach(() => {
      vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-key");
    });

    it("calls purge_reports with the default retention", async () => {
      const fetchMock = vi.fn(async () => Response.json([{ anonymized: 7, deleted: 1 }]));
      vi.stubGlobal("fetch", fetchMock);
      const res = await GET(req(`Bearer ${SECRET}`));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, retentionDays: 30, anonymized: 7, deleted: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe("https://example.supabase.co/rest/v1/rpc/purge_reports");
      expect(init.method).toBe("POST");
      expect(JSON.parse(String(init.body))).toEqual({ retention: "30 days" });
    });

    it("answers a generic 502 when Supabase fails, and logs it briefly", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => new Response("internal-detail", { status: 500 })));
      const res = await GET(req(`Bearer ${SECRET}`));
      expect(res.status).toBe(502);
      const text = await res.text();
      expect(text).not.toContain("internal-detail");
      expect(text).not.toContain("supabase");
      expectPrivate(res);
      expect(error).toHaveBeenCalledWith("[reports] purge failed:", "supabase 500");
    });
  });
});
