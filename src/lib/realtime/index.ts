import { sharedRedis } from "@/lib/server/redis";
import { createTtlCache, DEFAULT_MAX_ENTRIES } from "./cache";
import { STALE_MAX_AGE_MS } from "./freshness";
import { baTransporteFromEnv } from "./sources/ba-transporte";
import { mockSource } from "./sources/mock";
import type { Arrival, ArrivalsSource } from "./types";

/** Upstream is queried at most once per TTL per stop, however many clients poll. */
export const CACHE_TTL_MS = 15_000;

/**
 * Shared between instances through Redis when it is configured (see
 * `sharedRedis`); in memory otherwise. Redis keeps each entry for
 * `STALE_MAX_AGE_MS` after its last successful load: that is exactly as long as
 * `classifyFreshness` would still show it as "stale" if the upstream starts
 * failing, and after that it would fall back to the timetable anyway, so a
 * longer retention would only keep dead data.
 */
export const arrivalsCache = createTtlCache<Arrival[]>(CACHE_TTL_MS, undefined, DEFAULT_MAX_ENTRIES, {
  redis: () => sharedRedis(),
  namespace: "arrivals",
  retainMs: STALE_MAX_AGE_MS,
});

/**
 * `REALTIME_SOURCE=mock|ba-transporte|off`. Defaults to the demo source in
 * development and to off in production, so simulated data never ships by
 * accident. `ba-transporte` needs BA_TRANSPORTE_CLIENT_ID and
 * BA_TRANSPORTE_CLIENT_SECRET; without them it warns once and stays off.
 */
export function activeSource(env: Record<string, string | undefined> = process.env): ArrivalsSource | null {
  const choice = env.REALTIME_SOURCE ?? (env.NODE_ENV === "production" ? "off" : "mock");
  if (choice === "mock") return mockSource;
  if (choice === "ba-transporte") return baTransporteFromEnv(env);
  return null;
}
