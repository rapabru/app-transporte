import { describe, expect, it, vi } from "vitest";
import { createTtlCache, DEFAULT_MAX_ENTRIES } from "./cache";

describe("createTtlCache, size cap", () => {
  it("never holds more than maxEntries keys", async () => {
    const cache = createTtlCache<number>(10_000, () => 0, 3);
    for (const key of ["a", "b", "c", "d", "e"]) await cache.get(key, async () => 1);
    expect(cache.size()).toBe(3);
  });

  it("drops the oldest entries first, and keeps the newest ones cached", async () => {
    const cache = createTtlCache<string>(10_000, () => 0, 3);
    const loaders = { a: vi.fn(async () => "a"), b: vi.fn(async () => "b"), c: vi.fn(async () => "c"), d: vi.fn(async () => "d") };
    for (const [key, load] of Object.entries(loaders)) await cache.get(key, load);

    // "a" went to make room for "d"; "b", "c" and "d" are still served from memory.
    for (const key of ["b", "c", "d"] as const) {
      await cache.get(key, loaders[key]);
      expect(loaders[key]).toHaveBeenCalledTimes(1);
    }
    await cache.get("a", loaders.a);
    expect(loaders.a).toHaveBeenCalledTimes(2);
  });

  it("counts a refresh as new: the key refreshed longest ago is the one that goes", async () => {
    let t = 0;
    const cache = createTtlCache<string>(10_000, () => t, 3);
    const loaders = { a: vi.fn(async () => "a"), b: vi.fn(async () => "b"), c: vi.fn(async () => "c"), d: vi.fn(async () => "d") };
    await cache.get("a", loaders.a);
    t = 1;
    await cache.get("b", loaders.b);
    t = 2;
    await cache.get("c", loaders.c);
    t = 10_000; // "a" has expired, "b" and "c" have not
    await cache.get("a", loaders.a);
    expect(loaders.a).toHaveBeenCalledTimes(2); // refreshed, so now the newest
    await cache.get("d", loaders.d); // full: the oldest, "b", goes

    await cache.get("c", loaders.c);
    await cache.get("a", loaders.a);
    expect(loaders.c).toHaveBeenCalledTimes(1);
    expect(loaders.a).toHaveBeenCalledTimes(2);
    await cache.get("b", loaders.b);
    expect(loaders.b).toHaveBeenCalledTimes(2); // evicted, not expired: it had 1 ms of life left
  });

  it("defaults to 2000 keys", async () => {
    expect(DEFAULT_MAX_ENTRIES).toBe(2000);
    const cache = createTtlCache<number>(60_000, () => 0);
    for (let i = 0; i < DEFAULT_MAX_ENTRIES + 50; i++) await cache.get(`k${i}`, async () => i);
    expect(cache.size()).toBe(DEFAULT_MAX_ENTRIES);
  });

  it("treats a cap of zero or less as 1, and one that is not a finite number as the default, never as unbounded", async () => {
    for (const cap of [0, -5]) {
      const cache = createTtlCache<number>(1_000, () => 0, cap);
      await cache.get("a", async () => 1);
      await cache.get("b", async () => 2);
      expect(cache.size()).toBe(1);
    }
    for (const cap of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const cache = createTtlCache<number>(60_000, () => 0, cap);
      for (let i = 0; i < DEFAULT_MAX_ENTRIES + 10; i++) await cache.get(`k${i}`, async () => i);
      expect(cache.size()).toBe(DEFAULT_MAX_ENTRIES);
    }
  });

  it("still coalesces concurrent loads when the cache is full", async () => {
    const cache = createTtlCache<number>(10_000, () => 0, 2);
    for (const key of ["a", "b"]) await cache.get(key, async () => 1);
    const load = vi.fn(async () => 7);
    const results = await Promise.all([cache.get("c", load), cache.get("c", load), cache.get("c", load)]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r?.value === 7)).toBe(true);
    expect(cache.size()).toBe(2);
  });

  it("stays within the cap while many different keys load at once", async () => {
    const cache = createTtlCache<number>(10_000, () => 0, 5);
    await Promise.all(Array.from({ length: 50 }, (_, i) => cache.get(`k${i}`, async () => i)));
    expect(cache.size()).toBe(5);
  });

  it("serves the previous value, with its old timestamp, when a refresh fails (even in a full cache)", async () => {
    let t = 0;
    const cache = createTtlCache<number>(1_000, () => t, 2);
    await cache.get("a", async () => 7);
    t = 1;
    await cache.get("b", async () => 8);
    t = 5_000;
    const out = await cache.get("a", async () => {
      throw new Error("upstream down");
    });
    expect(out).toEqual({ value: 7, updatedAt: 0 });
    expect(cache.size()).toBe(2);
  });

  it("has nothing to serve for an evicted key whose reload fails", async () => {
    const cache = createTtlCache<number>(1_000, () => 0, 1);
    await cache.get("a", async () => 1);
    await cache.get("b", async () => 2); // "a" is gone
    const out = await cache.get("a", async () => {
      throw new Error("down");
    });
    expect(out).toBeNull();
    expect(cache.size()).toBe(1);
  });

  it("treats a loader that throws synchronously like one that rejects", async () => {
    let t = 0;
    const cache = createTtlCache<number>(1_000, () => t);
    expect(
      await cache.get("a", () => {
        throw new Error("sync");
      }),
    ).toBeNull();
    await cache.get("a", async () => 3);
    t = 5_000;
    expect(
      await cache.get("a", () => {
        throw new Error("sync");
      }),
    ).toEqual({ value: 3, updatedAt: 0 });
  });

  it("clear empties it", async () => {
    const cache = createTtlCache<number>(1_000, () => 0, 3);
    await cache.get("a", async () => 1);
    cache.clear();
    expect(cache.size()).toBe(0);
  });
});
