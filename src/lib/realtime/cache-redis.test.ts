import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeRedis, FAKE_URL, type FakeRedisMode } from "@/lib/server/__fixtures__/fake-redis";
import { createRedisClient, DEFAULT_COOLDOWN_MS, type RedisClient } from "@/lib/server/redis";
import { createTtlCache } from "./cache";
import { STALE_MAX_AGE_MS } from "./freshness";
import { getArrivals } from "./service";
import type { Arrival, ArrivalsSource } from "./types";

const TOKEN = "tok-very-secret-123456";
const TTL = 15_000;

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** One fake Redis and a clock shared by every "instance" built on it. */
function world() {
  let t = 1_000_000;
  const clock = () => t;
  const fake = createFakeRedis(TOKEN, clock);
  const client = createRedisClient({ url: FAKE_URL, token: TOKEN, fetch: fake.fetch, clock, timeoutMs: 20 });
  const instance = (redis: RedisClient | null = client) =>
    createTtlCache<number>(TTL, clock, 100, { redis, namespace: "arrivals", retainMs: STALE_MAX_AGE_MS });
  return { fake, client, clock, instance, advance: (ms: number) => (t += ms) };
}

describe("createTtlCache with Redis", () => {
  it("does not touch Redis without one, nor the network", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const cache = createTtlCache<number>(TTL, () => 0, 100, { redis: () => null, namespace: "arrivals" });
    expect(await cache.get("k", async () => 1)).toEqual({ value: 1, updatedAt: 0 });
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("writes {value, updatedAt} under a transito: key that Redis keeps for the stale window", async () => {
    const { fake, instance, clock } = world();
    await instance().get("amba:s1", async () => 7);
    const stored = fake.data.get("transito:cache:arrivals:amba:s1");
    expect(JSON.parse(stored!.value)).toEqual({ value: 7, updatedAt: clock() });
    expect(stored!.expiresAt! - clock()).toBe(STALE_MAX_AGE_MS);
  });

  it("shares a value between two instances: the second does not call the upstream", async () => {
    const { instance, advance } = world();
    const a = instance();
    const b = instance();
    const loadA = vi.fn(async () => 7);
    const loadB = vi.fn(async () => 8);
    const first = await a.get("k", loadA);
    advance(5_000);
    expect(await b.get("k", loadB)).toEqual(first);
    expect(loadB).not.toHaveBeenCalled();
    // ...and keeps it in memory: no second Redis read while it is fresh.
    expect(await b.get("k", loadB)).toEqual(first);
  });

  it("reloads once the shared value is older than the TTL, and shares the new one", async () => {
    const { instance, advance } = world();
    const a = instance();
    const b = instance();
    await a.get("k", async () => 1);
    advance(TTL);
    const loadB = vi.fn(async () => 2);
    expect((await b.get("k", loadB))?.value).toBe(2);
    expect(loadB).toHaveBeenCalledTimes(1);
    // "a" had 1 in memory, now expired: it picks up b's refresh instead of calling upstream.
    const loadA = vi.fn(async () => 3);
    expect((await a.get("k", loadA))?.value).toBe(2);
    expect(loadA).not.toHaveBeenCalled();
  });

  it("still coalesces concurrent loads within an instance", async () => {
    const { instance } = world();
    const cache = instance();
    const load = vi.fn(async () => 7);
    await Promise.all([cache.get("k", load), cache.get("k", load), cache.get("k", load)]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("serves the old value with its original updatedAt to another instance when the upstream fails", async () => {
    const { instance, advance, clock } = world();
    await instance().get("k", async () => 7);
    const writtenAt = clock();
    advance(5 * 60_000);
    const fresh = instance(); // a cold instance: nothing in memory
    const out = await fresh.get("k", async () => {
      throw new Error("upstream down");
    });
    expect(out).toEqual({ value: 7, updatedAt: writtenAt });
  });

  it("has nothing once the stale window is over", async () => {
    const { instance, advance } = world();
    await instance().get("k", async () => 7);
    advance(STALE_MAX_AGE_MS);
    const out = await instance().get("k", async () => {
      throw new Error("upstream down");
    });
    expect(out).toBeNull();
  });

  it("feeds getArrivals a stale reading from Redis, so it answers stale with the original time", async () => {
    const { advance, clock, client } = world();
    const arrival: Arrival = { routeId: "r", headsign: "h", at: 1, delaySec: 0 };
    const ok: ArrivalsSource = { id: "t", simulated: false, fetchArrivals: async () => [arrival] };
    const down: ArrivalsSource = { id: "t", simulated: false, fetchArrivals: async () => Promise.reject(new Error("down")) };
    const cacheOf = () => createTtlCache<Arrival[]>(TTL, clock, 100, { redis: client, namespace: "arrivals", retainMs: STALE_MAX_AGE_MS });
    await getArrivals(ok, cacheOf(), "amba", "s", new Date(clock()));
    const writtenAt = clock();
    advance(2 * 60_000);
    const out = await getArrivals(down, cacheOf(), "amba", "s", new Date(clock()));
    expect(out.freshness).toEqual({ kind: "stale", updatedAt: writtenAt });
    expect(out.arrivals).toEqual([arrival]);
  });

  const outages: FakeRedisMode[] = ["down", "slow", "error", "error-200", "unauthorized"];
  for (const mode of outages) {
    it(`keeps working in memory when Redis is ${mode}, warning once without the token`, async () => {
      const { fake, instance, advance } = world();
      fake.setMode(mode);
      const cache = instance();
      const load = vi.fn(async () => 7);
      expect((await cache.get("k", load))?.value).toBe(7);
      expect(load).toHaveBeenCalledTimes(1);
      advance(1_000);
      expect((await cache.get("k", load))?.value).toBe(7); // from memory
      expect(load).toHaveBeenCalledTimes(1);

      advance(TTL); // expired, upstream fails: the old value is still served from memory
      const out = await cache.get("k", async () => {
        throw new Error("upstream down");
      });
      expect(out?.value).toBe(7);

      advance(DEFAULT_COOLDOWN_MS);
      await cache.get("other", async () => 1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).not.toContain(TOKEN);
    });
  }

  it("ignores a malformed entry in Redis", async () => {
    const { fake, instance } = world();
    fake.data.set("transito:cache:arrivals:k", { value: "not json", expiresAt: null });
    const load = vi.fn(async () => 7);
    expect((await instance().get("k", load))?.value).toBe(7);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
