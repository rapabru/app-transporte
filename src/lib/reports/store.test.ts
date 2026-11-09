import { describe, expect, it } from "vitest";
import { createMemoryStore, createSupabaseStore } from "./store";
import type { NewReport, ReportStore } from "./types";

const DAY = 24 * 60 * 60 * 1000;
const report = (note = "x"): NewReport => ({ region: "amba", stopId: "amba:s:1", kind: "demora", note });

async function idOf(store: ReportStore, note: string): Promise<string> {
  const row = (await store.listPending()).find((r) => r.note === note);
  if (!row) throw new Error(`no pending report with note ${note}`);
  return row.id;
}

describe("memory store: countPending", () => {
  it("counts only reports waiting for moderation", async () => {
    const store = createMemoryStore();
    expect(await store.countPending()).toBe(0);
    for (const note of ["a", "b", "c"]) await store.create(report(note), "h");
    expect(await store.countPending()).toBe(3);
    await store.setStatus(await idOf(store, "a"), "approved");
    await store.setStatus(await idOf(store, "b"), "rejected");
    expect(await store.countPending()).toBe(1);
  });
});

describe("memory store: purge", () => {
  it("deletes old rejected reports and blanks the hash of the other old ones, then settles", async () => {
    let now = 0;
    const store = createMemoryStore(() => now);
    for (const note of ["A", "B", "C"]) await store.create(report(note), "hash");
    await store.setStatus(await idOf(store, "B"), "approved");
    await store.setStatus(await idOf(store, "C"), "rejected");

    now = 31 * DAY;
    for (const note of ["D", "E"]) await store.create(report(note), "hash");
    await store.setStatus(await idOf(store, "E"), "rejected");

    // A, B, C are older than 30 days; D and E are not.
    expect(await store.purge(30)).toEqual({ anonymized: 2, deleted: 1 });
    expect(await store.purge(30)).toEqual({ anonymized: 0, deleted: 0 });
    // The reports themselves stay: only the address hash and old rejected rows go.
    expect((await store.listPending()).map((r) => r.note)).toEqual(["A", "D"]);
    expect((await store.listApproved("amba", "amba:s:1")).map((r) => r.note)).toEqual(["B"]);

    now = 62 * DAY; // now D and E are old too
    expect(await store.purge(30)).toEqual({ anonymized: 1, deleted: 1 });
  });

  it("keeps everything younger than the retention", async () => {
    let now = 0;
    const store = createMemoryStore(() => now);
    await store.create(report("A"), "hash");
    await store.setStatus(await idOf(store, "A"), "rejected");
    now = 30 * DAY; // exactly the retention: not older than it
    expect(await store.purge(30)).toEqual({ anonymized: 0, deleted: 0 });
    now = 30 * DAY + 1;
    expect(await store.purge(30)).toEqual({ anonymized: 0, deleted: 1 });
  });

  it("refuses a retention that is not a sane number of days", async () => {
    const store = createMemoryStore();
    for (const days of [0, -1, 1.5, Number.NaN, 100_000]) await expect(store.purge(days)).rejects.toThrow(RangeError);
  });
});

function fakeFetch(respond: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as unknown as typeof fetch;
  return { impl, calls };
}
const sent = (init: RequestInit) => init.headers as Record<string, string>;

describe("supabase store: countPending", () => {
  it("asks for an exact count with HEAD and reads the total from content-range", async () => {
    const { impl, calls } = fakeFetch(() => new Response(null, { status: 200, headers: { "content-range": "*/42" } }));
    expect(await createSupabaseStore("https://x.supabase.co/", "k", impl).countPending()).toBe(42);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://x.supabase.co/rest/v1/reports?select=id&status=eq.pending");
    expect(calls[0].init.method).toBe("HEAD");
    expect(sent(calls[0].init).Prefer).toBe("count=exact");
    expect(sent(calls[0].init).Authorization).toBe("Bearer k");
  });

  it("also understands the range form and an empty queue", async () => {
    const range = fakeFetch(() => new Response(null, { status: 206, headers: { "content-range": "0-0/7" } }));
    expect(await createSupabaseStore("https://x.supabase.co", "k", range.impl).countPending()).toBe(7);
    const empty = fakeFetch(() => new Response(null, { status: 200, headers: { "content-range": "*/0" } }));
    expect(await createSupabaseStore("https://x.supabase.co", "k", empty.impl).countPending()).toBe(0);
  });

  it("fails instead of guessing when the total is missing or the request fails", async () => {
    for (const range of ["*/*", "", "0-0/"]) {
      const { impl } = fakeFetch(() => new Response(null, { status: 200, headers: range ? { "content-range": range } : {} }));
      await expect(createSupabaseStore("https://x.supabase.co", "k", impl).countPending()).rejects.toThrow();
    }
    const down = fakeFetch(() => new Response(null, { status: 500 }));
    await expect(createSupabaseStore("https://x.supabase.co", "k", down.impl).countPending()).rejects.toThrow("supabase 500");
  });
});

describe("supabase store: purge", () => {
  it("calls the purge_reports function and returns its counts", async () => {
    const { impl, calls } = fakeFetch(() => Response.json([{ anonymized: 3, deleted: 2 }]));
    const result = await createSupabaseStore("https://x.supabase.co/", "k", impl).purge(30);
    expect(result).toEqual({ anonymized: 3, deleted: 2 });
    expect(calls[0].url).toBe("https://x.supabase.co/rest/v1/rpc/purge_reports");
    expect(calls[0].init.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ retention: "30 days" });
    expect(sent(calls[0].init).apikey).toBe("k");
  });

  it("also accepts a single object result", async () => {
    const { impl } = fakeFetch(() => Response.json({ anonymized: 1, deleted: 0 }));
    expect(await createSupabaseStore("https://x.supabase.co", "k", impl).purge(7)).toEqual({ anonymized: 1, deleted: 0 });
  });

  it("fails on errors and on results it cannot read", async () => {
    const down = fakeFetch(() => new Response("boom", { status: 500 }));
    await expect(createSupabaseStore("https://x.supabase.co", "k", down.impl).purge(30)).rejects.toThrow("supabase 500");
    const odd = fakeFetch(() => Response.json([]));
    await expect(createSupabaseStore("https://x.supabase.co", "k", odd.impl).purge(30)).rejects.toThrow();
  });

  it("never sends a retention that is not a sane number of days", async () => {
    const { impl, calls } = fakeFetch(() => Response.json([{ anonymized: 0, deleted: 0 }]));
    const store = createSupabaseStore("https://x.supabase.co", "k", impl);
    for (const days of [0, 1.5, Number.NaN, 100_000]) await expect(store.purge(days)).rejects.toThrow(RangeError);
    expect(calls).toHaveLength(0);
  });
});
