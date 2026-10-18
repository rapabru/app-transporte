export interface Cached<T> {
  value: T;
  /** When the value was last fetched successfully, in ms. */
  updatedAt: number;
}

/**
 * In-memory TTL cache with request coalescing: concurrent callers share one
 * upstream fetch per key, so client polling never multiplies upstream calls.
 * If a refresh fails, the previous value is served with its original
 * `updatedAt` so callers can tell it is stale. Swap for Redis (Upstash) in
 * production by keeping this interface.
 */
export function createTtlCache<T>(ttlMs: number, clock: () => number = Date.now) {
  const entries = new Map<string, Cached<T>>();
  const inflight = new Map<string, Promise<Cached<T> | null>>();

  async function get(key: string, load: () => Promise<T>): Promise<Cached<T> | null> {
    const hit = entries.get(key);
    if (hit && clock() - hit.updatedAt < ttlMs) return hit;

    const pending = inflight.get(key);
    if (pending) return pending;

    const p = load()
      .then((value) => {
        const entry = { value, updatedAt: clock() };
        entries.set(key, entry);
        return entry;
      })
      .catch(() => entries.get(key) ?? null)
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  return { get, clear: () => entries.clear() };
}
