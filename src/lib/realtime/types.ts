import type { Freshness, RegionId } from "@/lib/model/types";

export interface Arrival {
  routeId: string;
  headsign: string;
  /** Absolute predicted time in ms. */
  at: number;
  /** Seconds late versus the timetable; negative when early. */
  delaySec: number;
}

/** Where live arrivals come from. Real connectors implement this per region. */
export interface ArrivalsSource {
  id: string;
  /** True for demo data, so the UI never presents it as a real feed. */
  simulated: boolean;
  fetchArrivals(region: RegionId, stopId: string, now: Date): Promise<Arrival[]>;
}

export interface ArrivalsResponse {
  stopId: string;
  arrivals: Arrival[];
  freshness: Freshness;
  simulated: boolean;
}
