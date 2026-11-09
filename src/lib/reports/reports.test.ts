import { describe, expect, it } from "vitest";
import { isAdmin, MIN_ADMIN_TOKEN_LENGTH } from "./index";
import { createRateLimiter } from "./ratelimit";
import { createMemoryStore, createSupabaseStore } from "./store";
import { parseNewReport } from "./validate";

const ok = { region: "amba", stopId: "amba:s:1", kind: "demora", note: "  Pasa  tarde \n" };

describe("parseNewReport", () => {
  it("cleans the note", () => {
    expect(parseNewReport(ok)).toMatchObject({ note: "Pasa tarde" });
  });
  it("rejects bad input", () => {
    expect(parseNewReport(null)).toHaveProperty("error");
    expect(parseNewReport({ ...ok, region: "mendoza" })).toHaveProperty("error");
    expect(parseNewReport({ ...ok, kind: "x" })).toHaveProperty("error");
    expect(parseNewReport({ ...ok, note: "a".repeat(281) })).toHaveProperty("error");
    expect(parseNewReport({ ...ok, kind: "otro", note: "hi" })).toHaveProperty("error");
  });
});

describe("rate limiter", () => {
  it("blocks after the limit and resets with the window", () => {
    let t = 0;
    const allow = createRateLimiter(2, 1000, () => t);
    expect([allow("a"), allow("a"), allow("a"), allow("b")]).toEqual([true, true, false, true]);
    t = 1001;
    expect(allow("a")).toBe(true);
  });
});

describe("memory store moderation", () => {
  it("shows reports only once approved", async () => {
    const store = createMemoryStore();
    const report = parseNewReport(ok) as Exclude<ReturnType<typeof parseNewReport>, { error: string }>;
    await store.create(report, "h");
    expect(await store.listApproved("amba", "amba:s:1")).toHaveLength(0);
    const [pending] = await store.listPending();
    expect(await store.setStatus(pending.id, "approved")).toBe(true);
    expect(await store.listApproved("amba", "amba:s:1")).toHaveLength(1);
    expect(await store.listPending()).toHaveLength(0);
    expect(await store.setStatus("nope", "rejected")).toBe(false);
  });
});

describe("supabase store", () => {
  it("never selects ip_hash and filters by approved status", async () => {
    const urls: string[] = [];
    const fake = (async (url: string) => {
      urls.push(url);
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    await createSupabaseStore("https://x.supabase.co", "k", fake).listApproved("amba", "amba:s:1");
    expect(urls[0]).toContain("status=eq.approved");
    expect(urls[0]).not.toContain("ip_hash");
  });
});

describe("isAdmin", () => {
  const TOKEN = "t".repeat(MIN_ADMIN_TOKEN_LENGTH);
  const req = (auth?: string) => new Request("http://x", { headers: auth ? { authorization: auth } : {} });
  it("is closed without a configured token", () => {
    expect(isAdmin(req("Bearer anything"), {})).toBe(false);
  });
  it("accepts only the exact token", () => {
    expect(isAdmin(req(`Bearer ${TOKEN}`), { ADMIN_TOKEN: TOKEN })).toBe(true);
    expect(isAdmin(req(`Bearer ${TOKEN}x`), { ADMIN_TOKEN: TOKEN })).toBe(false);
    expect(isAdmin(req(), { ADMIN_TOKEN: TOKEN })).toBe(false);
  });
});
