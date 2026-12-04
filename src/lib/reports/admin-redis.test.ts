import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeRedis, FAKE_URL, type FakeRedisMode } from "@/lib/server/__fixtures__/fake-redis";
import { createRedisClient, DEFAULT_COOLDOWN_MS, type RedisClient } from "@/lib/server/redis";
import { adminFailureKey } from "./admin";
import { createSharedFailureLimiter } from "./ratelimit";

const TOKEN = "tok-very-secret-123456";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function world() {
  let t = 0;
  const clock = () => t;
  const fake = createFakeRedis(TOKEN, clock);
  const client = createRedisClient({ url: FAKE_URL, token: TOKEN, fetch: fake.fetch, clock, timeoutMs: 20 });
  // Each call is one more server instance: its own memory, the same Redis.
  const instance = (redis: RedisClient | null = client) =>
    createSharedFailureLimiter(3, 60_000, { name: "admin", redis, clock });
  return { fake, client, instance, advance: (ms: number) => (t += ms) };
}

describe("createSharedFailureLimiter", () => {
  it("shares the failures between instances through Redis", async () => {
    const { fake, instance, advance } = world();
    const a = instance();
    const b = instance();
    await a.fail("k");
    await b.fail("k");
    expect(await a.retryAfterSec("k")).toBe(0);
    await a.fail("k");
    // The third failure was split between instances: both see the block.
    expect(await b.retryAfterSec("k")).toBe(60);
    expect(await a.retryAfterSec("k")).toBe(60);
    expect(fake.data.get("transito:ratelimit:admin:k")?.value).toBe("3");
    // Other clients are not affected.
    expect(await b.retryAfterSec("other")).toBe(0);
    advance(15_000);
    expect(await b.retryAfterSec("k")).toBe(45);
    // Failures while blocked do not extend the window.
    await b.fail("k");
    expect(await b.retryAfterSec("k")).toBe(45);
    advance(45_000);
    expect(await a.retryAfterSec("k")).toBe(0);
    expect(await b.retryAfterSec("k")).toBe(0);
  });

  it("without Redis, counts per instance in memory", async () => {
    const { instance } = world();
    const a = instance(null);
    const b = instance(null);
    for (let i = 0; i < 3; i++) await a.fail("k");
    expect(await a.retryAfterSec("k")).toBe(60);
    expect(await b.retryAfterSec("k")).toBe(0);
  });

  for (const mode of ["down", "slow", "error", "error-200", "unauthorized"] satisfies FakeRedisMode[]) {
    it(`falls back to the instance's in-memory failures when Redis is ${mode}`, async () => {
      const { fake, instance, advance } = world();
      const a = instance();
      fake.setMode(mode);
      for (let i = 0; i < 3; i++) {
        await a.fail("k");
        advance(DEFAULT_COOLDOWN_MS / 2);
      }
      const wait = await a.retryAfterSec("k");
      expect(wait).toBeGreaterThan(0);
      expect(wait).toBeLessThanOrEqual(60);
      expect(await a.retryAfterSec("other")).toBe(0);
    });
  }

  it("keeps the stricter answer when Redis lost a count the instance has", async () => {
    const { fake, instance } = world();
    const a = instance();
    for (let i = 0; i < 3; i++) await a.fail("k");
    fake.data.clear();
    expect(await a.retryAfterSec("k")).toBe(60);
  });

  it("gives back the window to a key that lost its expiry", async () => {
    const { fake, instance } = world();
    const a = instance();
    for (let i = 0; i < 3; i++) await a.fail("k");
    fake.data.get("transito:ratelimit:admin:k")!.expiresAt = null;
    expect(await instance().retryAfterSec("k")).toBe(60);
    expect(fake.data.get("transito:ratelimit:admin:k")!.expiresAt).not.toBeNull();
  });
});

describe("adminFailureKey", () => {
  it("never keeps the address in the clear", () => {
    const ip = "203.0.113.7";
    // In production without a usable salt (reports off, the admin still works).
    const plain = adminFailureKey(ip, { NODE_ENV: "production" });
    const salted = adminFailureKey(ip, {
      NODE_ENV: "production",
      REPORTS_IP_SALT: "a-long-enough-salt-for-the-tests-0123456789",
    });
    for (const key of [plain, salted]) {
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(key).not.toContain(ip);
    }
    expect(salted).not.toBe(plain);
    expect(adminFailureKey(ip, { NODE_ENV: "production" })).toBe(plain);
  });
});
