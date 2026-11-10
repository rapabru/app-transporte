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

export interface RoutingBundle {
  region: RegionId;
  stopIds: string[];
  /** [lon, lat], parallel to stopIds. */
  stopCoords: [number, number][];
  patterns: RoutingPattern[];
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
