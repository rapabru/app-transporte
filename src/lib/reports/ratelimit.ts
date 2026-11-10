/**
 * Fixed-window counters, in memory. Best effort: on serverless each instance
 * keeps its own counts, so treat them as a brake against casual abuse and rely
 * on the moderation queue for the rest. Swap for Redis alongside the cache.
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
