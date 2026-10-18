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
  /** Seconds since service-day midnight. */
  departAt: number;
  /** Service ids running that day (see activeServices). */
  services: Set<string>;
  /** Only ride these routes, e.g. those with a live feed. Undefined means all. */
  allowedRoutes?: Set<string>;
  maxTransfers?: number;
}
