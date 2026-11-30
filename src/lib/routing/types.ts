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
  | { type: "ride"; routeId: string; fromStop: string; toStop: string; depart: number; arrive: number }
  | { type: "walk"; fromStop: string; toStop: string; depart: number; arrive: number };

export interface Journey {
  depart: number;
  arrive: number;
  /** Number of vehicles boarded minus one. */
  transfers: number;
  legs: Leg[];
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
  /** Only ride these routes, e.g. those with a live feed. Undefined means all. */
  allowedRoutes?: Set<string>;
  maxTransfers?: number;
}

export interface Router {
  /** Pareto set of (arrival, transfers) for the query, fewest transfers first. */
  plan(q: PlanQuery): Journey[];
}
