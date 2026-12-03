import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeRedis, FAKE_URL, type FakeRedisMode } from "@/lib/server/__fixtures__/fake-redis";
import { createRedisClient, DEFAULT_COOLDOWN_MS, type RedisClient } from "@/lib/server/redis";
import { createSharedRateLimiter } from "./ratelimit";

const TOKEN = "tok-very-secret-123456";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function world() {
  let t = 0;
  const clock = () => t;
  const fake = createFakeRedis(TOKEN, clock);
  const client = createRedisClient({ url: FAKE_URL, token: TOKEN, fetch: fake.fetch, clock, timeoutMs: 20 });
  const limiter = (limit = 2, windowMs = 10_000, redis: RedisClient | null = client) =>
    createSharedRateLimiter(limit, windowMs, { name: "reports", redis, clock });
  return { fake, client, limiter, advance: (ms: number) => (t += ms) };
}

const oks = async (l: ReturnType<ReturnType<typeof world>["limiter"]>, key: string, n: number) => {
  const out: boolean[] = [];
  for (let i = 0; i < n; i++) out.push((await l.hit(key)).ok);
  return out;
};

describe("createSharedRateLimiter, in memory", () => {
  it("has the same semantics as the in-memory limiter when there is no Redis", async () => {
    let t = 0;
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const l = createSharedRateLimiter(2, 10_000, { name: "x", redis: () => null, clock: () => t });
    expect(await oks(l, "a", 3)).toEqual([true, true, false]);
    expect(await l.hit("a")).toEqual({ ok: false, retryAfterSec: 10 });
    expect((await l.hit("b")).ok).toBe(true);
    t = 2_500;
    expect(await l.hit("a")).toEqual({ ok: false, retryAfterSec: 8 });
    t = 10_000;
    expect((await l.hit("a")).ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("createSharedRateLimiter, with Redis", () => {
  it("counts in Redis under a transito: key, and opens a new window when it ends", async () => {
    const { fake, limiter, advance } = world();
    const l = limiter();
    expect(await oks(l, "hash-a", 3)).toEqual([true, true, false]);
    expect(await l.hit("hash-a")).toEqual({ ok: false, retryAfterSec: 10 });
    expect(fake.data.get("transito:ratelimit:reports:hash-a")?.value).toBe("4");
    expect((await l.hit("hash-b")).ok).toBe(true);
    advance(2_500);
    expect(await l.hit("hash-a")).toEqual({ ok: false, retryAfterSec: 8 });
    advance(7_500);
    expect((await l.hit("hash-a")).ok).toBe(true);
  });

  it("refused hits do not extend the window", async () => {
    const { limiter, advance } = world();
    const l = limiter(1, 10_000);
    await l.hit("a");
    for (let i = 0; i < 9; i++) {
      advance(1_000);
      expect((await l.hit("a")).ok).toBe(false);
    }
    advance(1_000);
    expect((await l.hit("a")).ok).toBe(true);
  });

  it("shares one budget between two instances", async () => {
    const { limiter } = world();
    const a = limiter(5, 3_600_000);
    const b = limiter(5, 3_600_000);
    expect(await oks(a, "k", 3)).toEqual([true, true, true]);
    expect(await oks(b, "k", 3)).toEqual([true, true, false]);
    expect((await a.hit("k")).ok).toBe(false);
  });

  it("is atomic per hit: concurrent hits never let more than the limit through", async () => {
    const { limiter } = world();
    const l = limiter(5, 60_000);
    const results = await Promise.all(Array.from({ length: 20 }, () => l.hit("k")));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
  });

  const outages: FakeRedisMode[] = ["down", "slow", "error", "error-200", "unauthorized"];
  for (const mode of outages) {
    it(`falls back to the in-memory budget when Redis is ${mode}, warning once without the token`, async () => {
      const { fake, limiter, advance } = world();
      const l = limiter(1, 60_000);
      fake.setMode(mode);
      expect(await l.hit("k")).toEqual({ ok: true });
      for (let i = 0; i < 2; i++) {
        advance(DEFAULT_COOLDOWN_MS / 2);
        expect((await l.hit("k")).ok).toBe(false);
      }
      // A different key still has its own in-memory budget: the outage never blocks by itself.
      expect(await l.hit("other")).toEqual({ ok: true });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).not.toContain(TOKEN);
    });
  }

  it("goes back to counting in Redis once it recovers", async () => {
    const { fake, limiter, advance } = world();
    const l = limiter(1, 600_000);
    fake.setMode("down");
    expect((await l.hit("k")).ok).toBe(true);
    fake.setMode("up");
    advance(DEFAULT_COOLDOWN_MS);
    expect((await l.hit("k")).ok).toBe(true);
    expect((await l.hit("k")).ok).toBe(false);
  });
});
