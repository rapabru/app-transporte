import { describe, expect, it, vi } from "vitest";
import { createTtlCache } from "./cache";
import { classifyFreshness, LIVE_MAX_AGE_MS, STALE_MAX_AGE_MS } from "./freshness";
import { activeSource } from "./index";
import { getArrivals } from "./service";
import type { Arrival, ArrivalsSource } from "./types";

const arrival: Arrival = { routeId: "r", headsign: "h", at: 1, delaySec: 0 };

describe("classifyFreshness", () => {
  it("moves live -> stale -> scheduled with age", () => {
    const now = 1_000_000;
    expect(classifyFreshness(now - LIVE_MAX_AGE_MS, now).kind).toBe("live");
    expect(classifyFreshness(now - LIVE_MAX_AGE_MS - 1, now).kind).toBe("stale");
    expect(classifyFreshness(now - STALE_MAX_AGE_MS - 1, now).kind).toBe("scheduled");
    expect(classifyFreshness(null, now).kind).toBe("scheduled");
  });
});

describe("createTtlCache", () => {
  it("coalesces concurrent loads and honours the ttl", async () => {
    let t = 0;
    const cache = createTtlCache<number>(15_000, () => t);
    const load = vi.fn(async () => 1);
    await Promise.all([cache.get("k", load), cache.get("k", load), cache.get("k", load)]);
    expect(load).toHaveBeenCalledTimes(1);
    t = 14_999;
    await cache.get("k", load);
    expect(load).toHaveBeenCalledTimes(1);
    t = 15_000;
    await cache.get("k", load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("serves the previous value with its old timestamp when a refresh fails", async () => {
    let t = 0;
    const cache = createTtlCache<number>(1_000, () => t);
    await cache.get("k", async () => 7);
    t = 5_000;
    const out = await cache.get("k", async () => {
      throw new Error("upstream down");
    });
    expect(out).toEqual({ value: 7, updatedAt: 0 });
  });

  it("returns null when the first load fails", async () => {
    const cache = createTtlCache<number>(1_000);
    expect(
      await cache.get("k", async () => {
        throw new Error("down");
      }),
    ).toBeNull();
  });
});

describe("getArrivals", () => {
  const source = (fetchArrivals: ArrivalsSource["fetchArrivals"]): ArrivalsSource => ({
    id: "t",
    simulated: false,
    fetchArrivals,
  });

  it("answers scheduled when there is no source", async () => {
    const out = await getArrivals(null, createTtlCache<Arrival[]>(1_000), "amba", "s");
    expect(out.freshness.kind).toBe("scheduled");
    expect(out.arrivals).toEqual([]);
  });

  it("answers live with fresh data", async () => {
    const now = new Date(10_000);
    const out = await getArrivals(source(async () => [arrival]), createTtlCache<Arrival[]>(1_000, () => 10_000), "amba", "s", now);
    expect(out.freshness).toEqual({ kind: "live", updatedAt: 10_000 });
    expect(out.arrivals).toHaveLength(1);
  });

  it("orders arrivals by predicted time, whatever order the source returns them in", async () => {
    const late: Arrival = { routeId: "a", headsign: "h", at: 30, delaySec: 0 };
    const early: Arrival = { routeId: "b", headsign: "h", at: 10, delaySec: 0 };
    const middle: Arrival = { routeId: "c", headsign: "h", at: 20, delaySec: 0 };
    const unordered = [late, early, middle];
    const out = await getArrivals(
      source(async () => unordered),
      createTtlCache<Arrival[]>(1_000, () => 10_000),
      "amba",
      "s",
      new Date(10_000),
    );
    expect(out.arrivals.map((a) => a.routeId)).toEqual(["b", "c", "a"]);
    expect(unordered.map((a) => a.routeId)).toEqual(["a", "b", "c"]); // the cached list is not mutated
  });

  it("degrades live -> stale -> scheduled when the source goes down", async () => {
    let t = 0;
    const cache = createTtlCache<Arrival[]>(1_000, () => t);
    let down = false;
    const src = source(async () => {
      if (down) throw new Error("down");
      return [arrival];
    });
    expect((await getArrivals(src, cache, "amba", "s", new Date(t))).freshness.kind).toBe("live");
    down = true;
    t = 2 * LIVE_MAX_AGE_MS;
    expect((await getArrivals(src, cache, "amba", "s", new Date(t))).freshness.kind).toBe("stale");
    t = STALE_MAX_AGE_MS + 1;
    const out = await getArrivals(src, cache, "amba", "s", new Date(t));
    expect(out.freshness.kind).toBe("scheduled");
    expect(out.arrivals).toEqual([]);
  });
});

describe("activeSource", () => {
  it("is the demo source in dev and off in production unless overridden", () => {
    expect(activeSource({ NODE_ENV: "development" })?.simulated).toBe(true);
    expect(activeSource({ NODE_ENV: "production" })).toBeNull();
    expect(activeSource({ NODE_ENV: "production", REALTIME_SOURCE: "mock" })?.simulated).toBe(true);
    expect(activeSource({ NODE_ENV: "development", REALTIME_SOURCE: "off" })).toBeNull();
  });
});
