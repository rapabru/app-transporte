import { groupRowsByTrip, timetableFromObjects, type Timetable } from "@/lib/gtfs/timetable";
import type { RegionId, Stop, StopTime, Trip } from "@/lib/model/types";
import type { PackedRoutingBundle, PackedRoutingPattern, RoutingBundle, RoutingPattern } from "./types";

export type OnPattern = (pattern: RoutingPattern, trip: Trip) => void;

interface PatternDraft {
  routeId: string;
  stops: number[];
  /** Timetable trip indices, in trip order. */
  trips: number[];
  /** First departure of each trip, parallel to `trips`. */
  firstTimes: number[];
}

/**
 * Patterns of a timetable, one at a time. Trips that call at the same stops in the same
 * order on the same route share a pattern; only the trip indices of every pattern are kept
 * while grouping, and a pattern's times are materialized just when it is produced, so the
 * peak memory is one pattern, not the whole timetable.
 *
 * Calls at stops outside the network are ignored, and trips left with fewer than two calls
 * are not routable. Patterns come in order of their first trip; trips inside a pattern are
 * sorted by first departure.
 *
 * `onPattern` also gets one trip of each pattern, for what a pattern does not keep (direction, destination).
 */
export function* iterateRoutingPatterns(tt: Timetable, onPattern?: OnPattern): Generator<RoutingPattern> {
  const { start, rows } = groupRowsByTrip(tt);
  const drafts = new Map<string, PatternDraft>();
  const stops: number[] = [];
  for (let t = 0; t < tt.trips.length; t++) {
    stops.length = 0;
    let firstTime = 0;
    for (let k = start[t]; k < start[t + 1]; k++) {
      const stop = tt.rowStop.get(rows[k]);
      if (stop < 0) continue;
      if (stops.length === 0) firstTime = tt.rowTime.get(rows[k]);
      stops.push(stop);
    }
    if (stops.length < 2) continue;
    const trip = tt.trips[t];
    const key = `${trip.routeId}|${stops.join(",")}`;
    let draft = drafts.get(key);
    if (!draft) drafts.set(key, (draft = { routeId: trip.routeId, stops: stops.slice(), trips: [], firstTimes: [] }));
    draft.trips.push(t);
    draft.firstTimes.push(firstTime);
  }

  for (const draft of drafts.values()) {
    const order = draft.trips.map((_, i) => i).sort((a, b) => draft.firstTimes[a] - draft.firstTimes[b] || a - b);
    const pattern: RoutingPattern = {
      routeId: draft.routeId,
      stops: draft.stops,
      trips: order.map((i) => {
        const t = draft.trips[i];
        const times: number[] = [];
        for (let k = start[t]; k < start[t + 1]; k++) {
          if (tt.rowStop.get(rows[k]) >= 0) times.push(tt.rowTime.get(rows[k]));
        }
        return { serviceId: tt.trips[t].serviceId, times };
      }),
    };
    onPattern?.(pattern, tt.trips[draft.trips[0]]);
    yield pattern;
  }
}

const stopIdsOf = (stops: readonly Stop[]) => stops.map((s) => s.id);
const stopCoordsOf = (stops: readonly Stop[]) => stops.map((s): [number, number] => [s.lon, s.lat]);

/** The whole routing bundle in memory; fine for small timetables. For big ones use serializeRoutingBundle. */
export function buildRoutingBundleFromTimetable(region: RegionId, stops: readonly Stop[], tt: Timetable): RoutingBundle {
  return { region, stopIds: stopIdsOf(stops), stopCoords: stopCoordsOf(stops), patterns: [...iterateRoutingPatterns(tt)] };
}

export function buildRoutingBundle(region: RegionId, stops: Stop[], trips: Trip[], stopTimes: StopTime[]): RoutingBundle {
  const stopIndex = new Map(stops.map((s, i) => [s.id, i]));
  const tt = timetableFromObjects(trips, stopTimes, (stopId) => stopIndex.get(stopId) ?? -1);
  return buildRoutingBundleFromTimetable(region, stops, tt);
}

/** One pattern in the routing.json form; `serviceIndex` maps service ids to their index in the bundle. */
export function packRoutingPattern(pattern: RoutingPattern, serviceIndex: ReadonlyMap<string, number>): PackedRoutingPattern {
  const profiles: number[][] = [];
  const profileIndex = new Map<string, number>();
  const trips: number[] = [];
  let previous = 0;
  for (const trip of pattern.trips) {
    const first = trip.times[0];
    const offsets = trip.times.map((time) => time - first);
    const key = offsets.join(",");
    let profile = profileIndex.get(key);
    if (profile === undefined) profileIndex.set(key, (profile = profiles.push(offsets) - 1));
    const service = serviceIndex.get(trip.serviceId);
    if (service === undefined) throw new Error(`service ${trip.serviceId} is not in the bundle's service list`);
    trips.push(first - previous, profile, service);
    previous = first;
  }
  return { routeId: pattern.routeId, stops: pattern.stops, profiles, trips };
}

/** Service ids in order of first use, with their indices. */
function serviceList(serviceIds: Iterable<string>): { services: string[]; index: Map<string, number> } {
  const index = new Map<string, number>();
  const services: string[] = [];
  for (const id of serviceIds) if (!index.has(id)) index.set(id, services.push(id) - 1);
  return { services, index };
}

/**
 * The routing.json form of a bundle. Services are listed in `serviceOrder` when given (it must
 * hold every service the trips use), otherwise in order of first use.
 */
export function packRoutingBundle(bundle: RoutingBundle, serviceOrder?: Iterable<string>): PackedRoutingBundle {
  const { services, index } = serviceList(serviceOrder ?? bundle.patterns.flatMap((p) => p.trips.map((t) => t.serviceId)));
  return {
    version: 2,
    region: bundle.region,
    stopIds: bundle.stopIds,
    stopCoords: bundle.stopCoords,
    services,
    patterns: bundle.patterns.map((p) => packRoutingPattern(p, index)),
  };
}

/**
 * Streams routing.json through `write`, one pattern at a time. The output is exactly
 * JSON.stringify(packRoutingBundle(buildRoutingBundle(...), <service ids of the trips, in
 * order>)), but never exists as one string, which would hit V8's string size limit on a big region.
 */
export function serializeRoutingBundle(
  region: RegionId,
  stops: readonly Stop[],
  tt: Timetable,
  write: (text: string) => void,
  onPattern?: OnPattern,
): { patterns: number } {
  const { services, index } = serviceList(tt.trips.map((t) => t.serviceId));
  const head = JSON.stringify({ version: 2, region, stopIds: stopIdsOf(stops), stopCoords: stopCoordsOf(stops), services });
  write(`${head.slice(0, -1)},"patterns":[`);
  let patterns = 0;
  for (const pattern of iterateRoutingPatterns(tt, onPattern)) {
    write((patterns > 0 ? "," : "") + JSON.stringify(packRoutingPattern(pattern, index)));
    patterns++;
  }
  write("]}");
  return { patterns };
}
