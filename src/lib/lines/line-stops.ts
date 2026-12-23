// The stops of each line in travel order, per direction: public/data/<region>/lines/<line>.json.
// Its own small file (about 1 KB gzipped) so that opening a line does not download routing.json.

import type { Trip } from "@/lib/model/types";
import type { RoutingPattern } from "@/lib/routing/types";

export interface LineDirection {
  /** Destination as the feed writes it; may be empty. */
  headsign: string;
  /** Stop ids in travel order. A loop repeats its first stop at the end. */
  stops: string[];
  /** Some services skip stops of the list (short runs, expresses, branches). */
  partial?: true;
}

export interface LineStopsFile {
  directions: LineDirection[];
}

/**
 * One list with every stop of `patterns` (most important first), each kept in its own order. A
 * stop that only a later pattern has goes right after the one that pattern visits before it.
 */
export function mergePatterns(patterns: readonly (readonly number[])[]): number[] {
  const merged = [...(patterns[0] ?? [])];
  for (const pattern of patterns.slice(1)) {
    let last = -1;
    for (const stop of pattern) {
      const next = merged.indexOf(stop, last + 1);
      if (next >= 0) last = next;
      else if (!merged.includes(stop)) merged.splice(++last, 0, stop);
    }
  }
  return merged;
}

/** Gathers the patterns of a region while routing.json is written, so the timetable is walked once. */
export class LineStopsBuilder {
  private readonly lines = new Map<string, Map<0 | 1, { headsign: string; stops: number[]; trips: number }[]>>();

  /** `trip` is any trip of the pattern: it gives the direction and the destination. */
  add(pattern: RoutingPattern, trip: Trip): void {
    let directions = this.lines.get(pattern.routeId);
    if (!directions) this.lines.set(pattern.routeId, (directions = new Map()));
    let patterns = directions.get(trip.directionId);
    if (!patterns) directions.set(trip.directionId, (patterns = []));
    patterns.push({ headsign: trip.headsign, stops: pattern.stops, trips: pattern.trips.length });
  }

  /** The file of every line that has trips. */
  *files(stopIdAt: (index: number) => string): Generator<[routeId: string, file: LineStopsFile]> {
    for (const [routeId, byDirection] of this.lines) {
      const directions = [...byDirection]
        .sort(([a], [b]) => a - b)
        .map(([, patterns]): LineDirection => {
          patterns.sort((a, b) => b.trips - a.trips || b.stops.length - a.stops.length);
          const stops = mergePatterns(patterns.map((p) => p.stops));
          return {
            headsign: patterns[0].headsign,
            stops: stops.map(stopIdAt),
            ...(patterns.some((p) => p.stops.length < stops.length) && { partial: true }),
          };
        });
      yield [routeId, { directions }];
    }
  }
}
