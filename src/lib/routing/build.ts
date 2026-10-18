import type { RegionId, Stop, StopTime, Trip } from "@/lib/model/types";
import type { RoutingBundle, RoutingPattern } from "./types";

export function buildRoutingBundle(region: RegionId, stops: Stop[], trips: Trip[], stopTimes: StopTime[]): RoutingBundle {
  const stopIndex = new Map(stops.map((s, i) => [s.id, i]));
  const byTrip = new Map<string, StopTime[]>();
  for (const st of stopTimes) {
    if (!stopIndex.has(st.stopId)) continue;
    const list = byTrip.get(st.tripId);
    if (list) list.push(st);
    else byTrip.set(st.tripId, [st]);
  }

  const patterns = new Map<string, RoutingPattern>();
  for (const trip of trips) {
    const calls = byTrip.get(trip.id);
    if (!calls || calls.length < 2) continue;
    calls.sort((a, b) => a.sequence - b.sequence);
    const idx = calls.map((c) => stopIndex.get(c.stopId)!);
    const key = `${trip.routeId}|${idx.join(",")}`;
    let pattern = patterns.get(key);
    if (!pattern) patterns.set(key, (pattern = { routeId: trip.routeId, stops: idx, trips: [] }));
    pattern.trips.push({ serviceId: trip.serviceId, times: calls.map((c) => c.departure) });
  }
  for (const p of patterns.values()) p.trips.sort((a, b) => a.times[0] - b.times[0]);

  return {
    region,
    stopIds: stops.map((s) => s.id),
    stopCoords: stops.map((s) => [s.lon, s.lat]),
    patterns: [...patterns.values()],
  };
}
