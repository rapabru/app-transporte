import type { RegionId } from "@/lib/model/types";
import type { createTtlCache } from "./cache";
import { classifyFreshness } from "./freshness";
import type { Arrival, ArrivalsResponse, ArrivalsSource } from "./types";

/** The "no live data" answer: no arrivals, and the client keeps showing the timetable. */
export function scheduledResponse(source: ArrivalsSource | null, stopId: string): ArrivalsResponse {
  return { stopId, arrivals: [], freshness: { kind: "scheduled" }, simulated: source?.simulated ?? false };
}

/**
 * Arrivals for a stop through the cache. Never throws: with no source, or
 * when the source fails and nothing is cached, it answers "scheduled" with no
 * arrivals and the client keeps showing the timetable.
 */
export async function getArrivals(
  source: ArrivalsSource | null,
  cache: ReturnType<typeof createTtlCache<Arrival[]>>,
  region: RegionId,
  stopId: string,
  now: Date = new Date(),
): Promise<ArrivalsResponse> {
  const scheduled = scheduledResponse(source, stopId);
  if (!source) return scheduled;

  const cached = await cache.get(`${region}:${stopId}`, () => source.fetchArrivals(region, stopId, now));
  if (!cached) return scheduled;

  const freshness = classifyFreshness(cached.updatedAt, now.getTime());
  if (freshness.kind === "scheduled") return scheduled;
  return { stopId, arrivals: cached.value, freshness, simulated: source.simulated };
}
