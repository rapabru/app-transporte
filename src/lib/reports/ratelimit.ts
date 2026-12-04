import { redisKey, resolveRedis, type RedisSource } from "@/lib/server/redis";

/**
 * Fixed-window counters. In memory they are best effort: on serverless each
 * instance keeps its own counts, so treat them as a brake against casual abuse
 * and rely on the moderation queue for the rest. `createSharedRateLimiter`
 * keeps the counts in Redis instead when it is configured, so every instance
 * shares one budget per key.
 */

interface Hit {
  count: number;
  resetAt: number;
}

/** Keys come from request headers and may be forged, so the map is bounded. */
const DEFAULT_MAX_KEYS = 10_000;

/** Late-bound so fake timers can drive it (a captured `Date.now` would not follow them). */
const systemClock = () => Date.now();

function createWindowCounter(windowMs: number, clock: () => number, maxKeys: number) {
  const hits = new Map<string, Hit>();
  // NaN or Infinity would turn every `size >= cap` check false, i.e. no cap at all.
  const cap = Number.isFinite(maxKeys) ? Math.max(1, Math.floor(maxKeys)) : DEFAULT_MAX_KEYS;

  /** The unexpired window for a key; an expired one is dropped on the way. */
  function live(key: string, now: number): Hit | undefined {
    const hit = hits.get(key);
    if (hit && hit.resetAt <= now) {
      hits.delete(key);
      return undefined;
    }
    return hit;
  }

  return {
    live: (key: string) => live(key, clock()),
    /** Counts one hit, opening a new window when the key has none. */
    add(key: string): Hit {
      const now = clock();
      const hit = live(key, now);
      if (hit) {
        hit.count++;
        return hit;
      }
      if (hits.size >= cap) {
        // Windows share one length and are created in time order, so the oldest
        // entries are the first to expire: drop the expired ones from the front,
        // then, if it is still full, the oldest live one.
        for (const [k, v] of hits) {
          if (v.resetAt > now) break;
          hits.delete(k);
        }
        while (hits.size >= cap) hits.delete(hits.keys().next().value as string);
      }
      const fresh = { count: 1, resetAt: now + windowMs };
      hits.set(key, fresh);
      return fresh;
    },
    secondsLeft: (hit: Hit) => Math.max(1, Math.ceil((hit.resetAt - clock()) / 1000)),
  };
}

export interface RateLimiter {
  /** Counts one hit for `key`; false once the key is over its limit in the current window. */
  (key: string): boolean;
  /** Seconds until `key` may hit again; 0 when it is not limited. Consumes nothing. */
  retryAfterSec(key: string): number;
}

export function createRateLimiter(
  limit: number,
  windowMs: number,
  clock: () => number = systemClock,
  maxKeys: number = DEFAULT_MAX_KEYS,
): RateLimiter {
  const counter = createWindowCounter(windowMs, clock, maxKeys);
  const allow = (key: string): boolean => {
    const hit = counter.live(key);
    if (hit && hit.count >= limit) return false;
    counter.add(key);
    return true;
  };
  allow.retryAfterSec = (key: string): number => {
    const hit = counter.live(key);
    return hit && hit.count >= limit ? counter.secondsLeft(hit) : 0;
  };
  return allow;
}

export type RateLimitResult = { ok: true } | { ok: false; retryAfterSec: number };

export interface SharedRateLimiter {
  /**
   * Counts one hit for `key`. Refused once the key is over `limit` in the
   * current window, with the seconds left until the window ends.
   */
  hit(key: string): Promise<RateLimitResult>;
}

/**
 * Atomic fixed-window hit: counts one, starts the window on the first hit (a
 * refused hit still counts but never extends it) and answers [count, ms left].
 * The second PEXPIRE repairs a key that somehow lost its expiry, so a client
 * can never be blocked for good.
 */
export const HIT_SCRIPT = `local c = redis.call('INCR', KEYS[1])
if c == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local t = redis.call('PTTL', KEYS[1])
if t < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); t = tonumber(ARGV[1]) end
return {c, t}`;

export interface SharedRateLimiterOptions {
  /** Name inside the Redis key: `transito:ratelimit:<name>:<key>`. */
  name: string;
  /** Redis to share the counts between instances. A getter is resolved on every hit. */
  redis?: RedisSource;
  clock?: () => number;
  maxKeys?: number;
}

/**
 * Same semantics as `createRateLimiter` (at most `limit` hits per key per
 * fixed window of `windowMs`), asynchronous so the counts can live in Redis.
 * Keys are stored as given, so pass something that is not personal data in
 * the clear (the reports routes pass a salted IP hash).
 *
 * Without Redis it is the in-memory limiter. With Redis, a failed, slow or
 * erroring request falls back to that same in-memory limiter: an infrastructure
 * problem never blocks reports by itself, and each instance still applies its
 * own budget during the outage (the client logs the outage once).
 */
export function createSharedRateLimiter(
  limit: number,
  windowMs: number,
  options: SharedRateLimiterOptions,
): SharedRateLimiter {
  const local = createRateLimiter(limit, windowMs, options.clock, options.maxKeys);
  const ttl = Math.max(1, Math.ceil(windowMs));
  return {
    async hit(key) {
      const inMemory = (): RateLimitResult =>
        local(key) ? { ok: true } : { ok: false, retryAfterSec: local.retryAfterSec(key) };
      const redis = resolveRedis(options.redis);
      if (!redis) return inMemory();
      let answer: unknown;
      try {
        answer = await redis.command(["EVAL", HIT_SCRIPT, 1, redisKey("ratelimit", options.name, key), ttl]);
      } catch {
        return inMemory();
      }
      if (!Array.isArray(answer)) return inMemory();
      const count = Number(answer[0]);
      const msLeft = Number(answer[1]);
      if (!Number.isFinite(count)) return inMemory();
      if (count <= limit) return { ok: true };
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((Number.isFinite(msLeft) ? msLeft : ttl) / 1000)) };
    },
  };
}

export interface FailureLimiter {
  /** Seconds `key` stays blocked; 0 while it has attempts left. Consumes nothing. */
  retryAfterSec(key: string): number;
  /** Records one failed attempt. Successful ones are simply never recorded. */
  fail(key: string): void;
}

/**
 * Counts only FAILED attempts (a wrong token), so legitimate use never eats
 * into the budget. Once a key reaches `limit` failures it is blocked until its
 * window ends; failures made while blocked do not extend the window.
 */
export function createFailureLimiter(
  limit: number,
  windowMs: number,
  clock: () => number = systemClock,
  maxKeys: number = DEFAULT_MAX_KEYS,
): FailureLimiter {
  const counter = createWindowCounter(windowMs, clock, maxKeys);
  return {
    retryAfterSec(key) {
      const hit = counter.live(key);
      return hit && hit.count >= limit ? counter.secondsLeft(hit) : 0;
    },
    fail(key) {
      counter.add(key);
    },
  };
}

export interface SharedFailureLimiter {
  /** Seconds `key` stays blocked; 0 while it has attempts left. Consumes nothing. */
  retryAfterSec(key: string): Promise<number>;
  /** Records one failed attempt. Successful ones are simply never recorded. */
  fail(key: string): Promise<void>;
}

/**
 * Seconds left on a key that reached the limit, 0 below it. Like `HIT_SCRIPT`, a key that lost
 * its expiry gets the window again, so nobody is locked out for good.
 */
export const PEEK_SCRIPT = `local c = tonumber(redis.call('GET', KEYS[1]) or '0')
if c < tonumber(ARGV[1]) then return 0 end
local t = redis.call('PTTL', KEYS[1])
if t < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[2]); t = tonumber(ARGV[2]) end
return t`;

/**
 * Same semantics as `createFailureLimiter`, with the counts in Redis when it is configured, so a
 * guesser gets `limit` failures in total instead of `limit` per instance.
 *
 * Every failure is also counted in memory. When Redis fails, is slow or answers something else,
 * the check falls back to those in-memory counts of the instance, like the reports limiter. When
 * Redis answers, the stricter of the two wins.
 */
export function createSharedFailureLimiter(
  limit: number,
  windowMs: number,
  options: SharedRateLimiterOptions,
): SharedFailureLimiter {
  const local = createFailureLimiter(limit, windowMs, options.clock, options.maxKeys);
  const ttl = Math.max(1, Math.ceil(windowMs));
  const key = (k: string) => redisKey("ratelimit", options.name, k);
  return {
    async retryAfterSec(k) {
      const inMemory = local.retryAfterSec(k);
      const redis = resolveRedis(options.redis);
      if (!redis) return inMemory;
      let answer: unknown;
      try {
        answer = await redis.command(["EVAL", PEEK_SCRIPT, 1, key(k), limit, ttl]);
      } catch {
        return inMemory;
      }
      const msLeft = Number(answer);
      if (answer === null || typeof answer === "object" || !Number.isFinite(msLeft)) return inMemory;
      const shared = msLeft > 0 ? Math.max(1, Math.ceil(msLeft / 1000)) : 0;
      return Math.max(shared, inMemory);
    },
    async fail(k) {
      local.fail(k);
      const redis = resolveRedis(options.redis);
      if (!redis) return;
      try {
        await redis.command(["EVAL", HIT_SCRIPT, 1, key(k), ttl]);
      } catch {
        // Counted in memory already; the client logs the outage once.
      }
    },
  };
}
