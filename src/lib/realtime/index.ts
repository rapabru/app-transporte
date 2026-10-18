import { createTtlCache } from "./cache";
import { mockSource } from "./sources/mock";
import type { Arrival, ArrivalsSource } from "./types";

/** Upstream is queried at most once per TTL per stop, however many clients poll. */
export const CACHE_TTL_MS = 15_000;

export const arrivalsCache = createTtlCache<Arrival[]>(CACHE_TTL_MS);

/**
 * `REALTIME_SOURCE=mock|off`. Defaults to the demo source in development and
 * to off in production, so simulated data never ships by accident. Real
 * connectors plug in here once API credentials exist.
 */
export function activeSource(env: Record<string, string | undefined> = process.env): ArrivalsSource | null {
  const choice = env.REALTIME_SOURCE ?? (env.NODE_ENV === "production" ? "off" : "mock");
  return choice === "mock" ? mockSource : null;
}
