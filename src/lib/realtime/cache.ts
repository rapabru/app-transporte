import { redisKey, resolveRedis, type RedisClient, type RedisSource } from "@/lib/server/redis";

export interface Cached<T> {
  value: T;
  /** When the value was last fetched successfully, in ms. */
  updatedAt: number;
}

/**
 * Default cap on distinct keys. Keys come from user input (a stop id), so
 * without a cap anyone could grow the map until the process runs out of memory.
 */
export const DEFAULT_MAX_ENTRIES = 2000;

export interface SharedCacheOptions {
  /** Redis to share entries between instances. A getter is resolved on every load. */
  redis?: RedisSource;
  /** Name inside the Redis key: `transito:cache:<namespace>:<key>`. */
  namespace: string;
  /**
   * How long Redis keeps an entry after its last successful load (default:
   * the TTL). Longer than the TTL so that, when the upstream fails, another
   * instance can still serve the previous value as stale.
   */
  retainMs?: number;
}

/**
 * TTL cache with request coalescing: concurrent callers share one upstream
 * fetch per key, so client polling never multiplies upstream calls. If a
 * refresh fails, the previous value is served with its original `updatedAt`
 * so callers can tell it is stale. It holds at most `maxEntries` keys in
 * memory: past that, the entries refreshed longest ago are dropped first (an
 * evicted key simply has nothing to fall back on if its next load fails).
 *
 * With `shared.redis`, an expired key is first looked up in Redis (another
 * instance may have refreshed it) and every successful load is written there
 * as `{ value, updatedAt }`. Coalescing stays per instance. Redis is best
 * effort: if it fails, is slow or is not configured, the cache behaves exactly
 * as the in-memory one.
 */
export function createTtlCache<T>(
  ttlMs: number,
  clock: () => number = () => Date.now(),
  maxEntries: number = DEFAULT_MAX_ENTRIES,
  shared?: SharedCacheOptions,
) {
  const entries = new Map<string, Cached<T>>();
  const inflight = new Map<string, Promise<Cached<T> | null>>();
  // NaN or Infinity would turn every `size > cap` check false, i.e. no cap at all.
  const cap = Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : DEFAULT_MAX_ENTRIES;
  const retainMs = Math.max(ttlMs, shared?.retainMs ?? ttlMs);

  function store(key: string, entry: Cached<T>): void {
    // Delete before set so a refreshed key goes to the back: a Map iterates in
    // insertion order, which makes its front the entry refreshed longest ago.
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > cap) entries.delete(entries.keys().next().value as string);
  }

  const fresh = (entry: Cached<T>) => clock() - entry.updatedAt < ttlMs;

  async function load(key: string, loader: () => Promise<T>): Promise<Cached<T> | null> {
    const redis = shared ? resolveRedis(shared.redis) : null;
    const remoteKey = shared ? redisKey("cache", shared.namespace, key) : "";
    const remote = redis ? await readShared<T>(redis, remoteKey) : null;
    if (remote && fresh(remote)) {
      store(key, remote);
      return remote;
    }
    try {
      const entry = { value: await loader(), updatedAt: clock() };
      store(key, entry);
      if (redis) await writeShared(redis, remoteKey, entry, retainMs);
      return entry;
    } catch {
      return newest(entries.get(key), remote);
    }
  }

  async function get(key: string, loader: () => Promise<T>): Promise<Cached<T> | null> {
    const hit = entries.get(key);
    if (hit && fresh(hit)) return hit;

    const pending = inflight.get(key);
    if (pending) return pending;

    const p = load(key, loader).finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  return { get, clear: () => entries.clear(), size: () => entries.size };
}

function newest<T>(a: Cached<T> | undefined, b: Cached<T> | null): Cached<T> | null {
  if (!a) return b;
  if (!b) return a;
  return b.updatedAt > a.updatedAt ? b : a;
}

/** The entry stored in Redis, or null when there is none, it is malformed or Redis fails. */
async function readShared<T>(redis: RedisClient, key: string): Promise<Cached<T> | null> {
  try {
    const raw = await redis.command(["GET", key]);
    if (typeof raw !== "string") return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !("value" in parsed) || !("updatedAt" in parsed)) return null;
    const { value, updatedAt } = parsed as { value: T; updatedAt: unknown };
    return typeof updatedAt === "number" && Number.isFinite(updatedAt) ? { value, updatedAt } : null;
  } catch {
    // Failures are reported once by the client; the cache simply goes on in memory.
    return null;
  }
}

async function writeShared<T>(redis: RedisClient, key: string, entry: Cached<T>, retainMs: number): Promise<void> {
  try {
    await redis.command(["SET", key, JSON.stringify(entry), "PX", Math.ceil(retainMs)]);
  } catch {
    // Same as above: the value is already in memory, which is all this instance needs.
  }
}
