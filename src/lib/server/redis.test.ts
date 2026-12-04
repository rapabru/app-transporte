import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeRedis, FAKE_URL, type FakeRedisMode } from "./__fixtures__/fake-redis";
import {
  createRedisClient,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_TIMEOUT_MS,
  redisConfig,
  redisKey,
  RedisError,
  sharedRedis,
} from "./redis";
import { resetWarnOnce } from "./warn-once";

const TOKEN = "tok-very-secret-123456";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  resetWarnOnce();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  delete (globalThis as { __redisClient?: unknown }).__redisClient;
});

const warnings = () => warn.mock.calls.map((c: unknown[]) => String(c[0]));

describe("redisConfig", () => {
  it("is null without variables, and says nothing", () => {
    expect(redisConfig({})).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads the Upstash pair, and the pair Vercel's integration sets", () => {
    expect(redisConfig({ UPSTASH_REDIS_REST_URL: "https://a.upstash.io/", UPSTASH_REDIS_REST_TOKEN: "t1" })).toEqual({
      url: "https://a.upstash.io",
      token: "t1",
    });
    expect(redisConfig({ KV_REST_API_URL: "https://b.upstash.io", KV_REST_API_TOKEN: "t2" })).toEqual({
      url: "https://b.upstash.io",
      token: "t2",
    });
  });

  it("prefers the Upstash pair when both are complete", () => {
    const env = {
      UPSTASH_REDIS_REST_URL: "https://a.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "t1",
      KV_REST_API_URL: "https://b.upstash.io",
      KV_REST_API_TOKEN: "t2",
    };
    expect(redisConfig(env)?.url).toBe("https://a.upstash.io");
  });

  it("ignores half a pair, warning once and never printing the value", () => {
    for (let i = 0; i < 3; i++) expect(redisConfig({ UPSTASH_REDIS_REST_TOKEN: TOKEN })).toBeNull();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain("UPSTASH_REDIS_REST_URL");
    expect(warnings()[0]).not.toContain(TOKEN);

    expect(redisConfig({ KV_REST_API_URL: "https://b.upstash.io" })).toBeNull();
    expect(warnings()).toHaveLength(2);
    expect(warnings()[1]).toContain("KV_REST_API_TOKEN");
  });

  it("uses a complete pair even when the other one is half set", () => {
    const env = { UPSTASH_REDIS_REST_URL: "https://a.upstash.io", KV_REST_API_URL: "https://b.upstash.io", KV_REST_API_TOKEN: "t2" };
    expect(redisConfig(env)?.url).toBe("https://b.upstash.io");
    expect(warnings()).toHaveLength(1);
  });

  it("ignores a URL that is not http(s)", () => {
    expect(redisConfig({ UPSTASH_REDIS_REST_URL: "redis://a:6379", UPSTASH_REDIS_REST_TOKEN: TOKEN })).toBeNull();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).not.toContain(TOKEN);
  });
});

describe("sharedRedis", () => {
  it("is null without configuration and one client per process with it", () => {
    expect(sharedRedis({})).toBeNull();
    const env = { UPSTASH_REDIS_REST_URL: FAKE_URL, UPSTASH_REDIS_REST_TOKEN: TOKEN };
    const a = sharedRedis(env);
    expect(a).not.toBeNull();
    expect(sharedRedis(env)).toBe(a);
    expect(sharedRedis({ ...env, UPSTASH_REDIS_REST_TOKEN: "other" })).not.toBe(a);
  });
});

describe("redisKey", () => {
  it("prefixes every key with transito:", () => {
    expect(redisKey("cache", "arrivals", "amba:1")).toBe("transito:cache:arrivals:amba:1");
  });
});

describe("createRedisClient", () => {
  function setup(opts: { timeoutMs?: number } = {}) {
    let t = 0;
    const fake = createFakeRedis(TOKEN, () => t);
    const fetchSpy = vi.fn(fake.fetch);
    const client = createRedisClient({ url: FAKE_URL, token: TOKEN, fetch: fetchSpy, clock: () => t, ...opts });
    return { fake, fetchSpy, client, advance: (ms: number) => (t += ms) };
  }

  it("POSTs one command as a JSON array with the bearer token and returns its result", async () => {
    const { client, fetchSpy } = setup();
    expect(await client.command(["SET", "k", "v", "PX", 1000])).toBe("OK");
    expect(await client.command(["GET", "k"])).toBe("v");
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe(FAKE_URL);
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(String(init?.body))).toEqual(["SET", "k", "v", "PX", "1000"]);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("has short defaults: a timeout of a few hundred ms and a cooldown after failures", () => {
    expect(DEFAULT_TIMEOUT_MS).toBeLessThanOrEqual(500);
    expect(DEFAULT_COOLDOWN_MS).toBeGreaterThan(0);
  });

  const failures: [FakeRedisMode, string][] = [
    ["down", "network error"],
    ["slow", "no answer within 20 ms"],
    ["error", "HTTP 400"],
    ["error-200", "Redis error"],
    ["unauthorized", "HTTP 401"],
  ];
  for (const [mode, reason] of failures) {
    it(`rejects with a RedisError when Redis is ${mode}, warns once and never leaks the token`, async () => {
      const { client, fake, advance } = setup({ timeoutMs: 20 });
      fake.setMode(mode);
      const errors: unknown[] = [];
      for (let i = 0; i < 3; i++) {
        errors.push(await client.command(["GET", "k"]).catch((e: unknown) => e));
        advance(DEFAULT_COOLDOWN_MS); // past the cooldown, so every call really tries
      }
      for (const err of errors) {
        expect(err).toBeInstanceOf(RedisError);
        expect(String((err as Error).message)).not.toContain(TOKEN);
      }
      expect(String((errors[0] as Error).message)).toContain(reason);
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).not.toContain(TOKEN);
    });
  }

  it("leaves Redis alone during the cooldown after a failure, then tries again", async () => {
    const { client, fake, fetchSpy, advance } = setup();
    fake.setMode("down");
    await expect(client.command(["GET", "k"])).rejects.toBeInstanceOf(RedisError);
    fake.setMode("up");
    await expect(client.command(["GET", "k"])).rejects.toThrow("paused");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    advance(DEFAULT_COOLDOWN_MS);
    expect(await client.command(["GET", "k"])).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("warns again for a new outage after Redis recovered", async () => {
    const { client, fake, advance } = setup();
    fake.setMode("down");
    await client.command(["GET", "k"]).catch(() => {});
    advance(DEFAULT_COOLDOWN_MS);
    fake.setMode("up");
    await client.command(["GET", "k"]);
    fake.setMode("down");
    await client.command(["GET", "k"]).catch(() => {});
    expect(warnings()).toHaveLength(2);
  });
});
