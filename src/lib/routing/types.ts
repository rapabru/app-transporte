import type { RegionId } from "@/lib/model/types";

/**
 * Routing-friendly view of the timetable. Trips that call at the same stops in
 * the same order on the same route share a pattern, which is what RAPTOR scans.
 */
export interface RoutingPattern {
  routeId: string;
  /** Indices into RoutingBundle.stopIds, in travel order. */
  stops: number[];
  /** Sorted by first time. `times[i]` is the departure from `stops[i]`, in seconds since service-day midnight. */
  trips: { serviceId: string; times: number[] }[];
}

/** The routing data with every trip spelled out: what tests and small timetables work with. */
export interface RoutingBundle {
  region: RegionId;
  stopIds: string[];
  /** [lon, lat], parallel to stopIds. */
  stopCoords: [number, number][];
  patterns: RoutingPattern[];
}

/**
 * A pattern as routing.json stores it. Trips of a pattern mostly share their travel times
 * (bus feeds are generated from frequencies), so each distinct set of times is stored once
 * as a profile and a trip is its first departure plus a profile: the CABA bus feed goes from
 * 29 million times to about 200 thousand.
 */
export interface PackedRoutingPattern {
  routeId: string;
  stops: number[];
  /** Distinct travel-time profiles: seconds from the trip's first departure to its departure from each stop. */
  profiles: number[][];
  /**
   * Trips sorted by first departure, three numbers each: first departure minus the previous
   * trip's (the first trip's is absolute), profile index, index in PackedRoutingBundle.services.
   */
  trips: number[];
}

/** routing.json. */
export interface PackedRoutingBundle {
  version: 2;
  region: RegionId;
  stopIds: string[];
  /** [lon, lat], parallel to stopIds. */
  stopCoords: [number, number][];
  /** Service ids that the trips point at. */
  services: string[];
  patterns: PackedRoutingPattern[];
}

export type Leg =
  | {
      type: "ride";
      routeId: string;
      fromStop: string;
      toStop: string;
      /** Every stop the vehicle calls at along the way, from `fromStop` to `toStop`. */
      stops: string[];
      depart: number;
      arrive: number;
      /** Set when the trip belongs to one of `PlanQuery.otherDays`: that day's offset. */
      dayOffset?: number;
    }
  | { type: "walk"; fromStop: string; toStop: string; depart: number; arrive: number };

export interface Journey {
  depart: number;
  arrive: number;
  /** Number of vehicles boarded minus one. */
  transfers: number;
  legs: Leg[];
}

export interface ServiceDay {
  /**
   * Seconds from the start of the query's service day to the start of this one: -86400 for
   * the day before and 86400 for the day after, an hour more or less around a DST change.
   */
  offset: number;
  /** Service ids running on this service day. */
  services: Set<string>;
  /**
   * Ride this day's trips only when nothing else gets there: a journey that rides one counts as
   * worse than any journey that does not, whatever their arrival times, and is only returned
   * when every journey found rides one. Used for the day after, so its trips stand in for the
   * departure's day once that has nothing left, and never crowd out the departure day's journeys.
   */
  fallback?: boolean;
}

export interface PlanQuery {
  from: string;
  to: string;
  /**
   * Seconds since the start of the service day the query runs on. Every time in the result
   * (journey and legs) is on the same timeline, so it can exceed 86400 when the trip runs
   * past 24:00.
   */
  departAt: number;
  /** Service ids running on that service day (see activeServices). */
  services: Set<string>;
  /**
   * Other service days whose trips can be boarded in the same run, e.g. the day before (its
   * trips past 24:00) and the day after. A trip of one of them is placed on the query's
   * timeline by adding the day's offset to its times, so a journey can change from one service
   * day to another.
   */
  otherDays?: readonly ServiceDay[];
  /** Only ride these routes, e.g. those with a live feed. Undefined means all. */
  allowedRoutes?: Set<string>;
  /**
   * Only journeys that arrive before this time (same timeline as `departAt`); the search does
   * not look past it, so it also runs faster. A journey that rides a fallback day never counts
   * as arriving before it.
   */
  arriveBefore?: number;
  maxTransfers?: number;
}

export interface Router {
  /** Pareto set of (arrival, transfers) for the query, fewest transfers first. */
  plan(q: PlanQuery): Journey[];
}
