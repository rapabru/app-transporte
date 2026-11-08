/**
 * Fixed-window limiter, in memory. Best effort: on serverless each instance
 * keeps its own counts, so treat it as a brake against casual abuse and rely
 * on the moderation queue for the rest. Swap for Redis alongside the cache.
 */
export function createRateLimiter(limit: number, windowMs: number, clock: () => number = Date.now) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return function allow(key: string): boolean {
    const now = clock();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
    const entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return true;
    }
    if (entry.count >= limit) return false;
    entry.count++;
    return true;
  };
}
