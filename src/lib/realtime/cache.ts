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

/**
 * In-memory TTL cache with request coalescing: concurrent callers share one
 * upstream fetch per key, so client polling never multiplies upstream calls.
 * If a refresh fails, the previous value is served with its original
 * `updatedAt` so callers can tell it is stale. It holds at most `maxEntries`
 * keys: past that, the entries refreshed longest ago are dropped first (an
 * evicted key simply has nothing to fall back on if its next load fails).
 * Swap for Redis (Upstash) in production by keeping this interface.
 */
export function createTtlCache<T>(
  ttlMs: number,
  clock: () => number = () => Date.now(),
  maxEntries: number = DEFAULT_MAX_ENTRIES,
) {
  const entries = new Map<string, Cached<T>>();
  const inflight = new Map<string, Promise<Cached<T> | null>>();
  // NaN or Infinity would turn every `size > cap` check false, i.e. no cap at all.
  const cap = Number.isFinite(maxEntries) ? Math.max(1, Math.floor(maxEntries)) : DEFAULT_MAX_ENTRIES;

  function store(key: string, entry: Cached<T>): void {
    // Delete before set so a refreshed key goes to the back: a Map iterates in
    // insertion order, which makes its front the entry refreshed longest ago.
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > cap) entries.delete(entries.keys().next().value as string);
  }

  async function get(key: string, load: () => Promise<T>): Promise<Cached<T> | null> {
    const hit = entries.get(key);
    if (hit && clock() - hit.updatedAt < ttlMs) return hit;

    const pending = inflight.get(key);
    if (pending) return pending;

    // Wrapped so a loader that throws synchronously falls back like one that rejects.
    const p = new Promise<T>((resolve) => resolve(load()))
      .then((value) => {
        const entry = { value, updatedAt: clock() };
        store(key, entry);
        return entry;
      })
      .catch(() => entries.get(key) ?? null)
      .finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  return { get, clear: () => entries.clear(), size: () => entries.size };
}
