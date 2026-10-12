import type { Mode, RegionId } from "@/lib/model/types";

/** A static GTFS feed. Only local directories are ingested for now. */
export interface StaticFeed {
  /** Short id, unique within the region; used in logs. */
  id: string;
  /** Directory under `data/gtfs/` containing the unzipped GTFS .txt files. */
  dir: string;
  /** Where the real feed lives, for when it replaces the sample data. */
  upstream?: string;
}

export interface RawRoute {
  route_id: string;
  agency_id?: string;
  route_short_name?: string;
  route_long_name?: string;
  route_type: string;
  route_color?: string;
  route_text_color?: string;
}

export interface RegionConnector {
  id: RegionId;
  label: string;
  /** [lon, lat] */
  center: [number, number];
  zoom: number;
  feeds: StaticFeed[];
  /**
   * Map a GTFS route to an app mode. Regions override this because
   * "interurbano" is not a GTFS route_type: it depends on the agency/line.
   */
  classifyRoute?(route: RawRoute): Mode | undefined;
  /** Routes with a live feed once real-time connectors exist (Phase 2). */
  hasLiveFeed?(route: RawRoute): boolean;
}

/** Default GTFS route_type -> mode mapping (basic + extended types). */
export function defaultMode(routeType: number): Mode {
  if (routeType === 0 || routeType === 1 || (routeType >= 400 && routeType < 500) || routeType === 900) {
    return "subte"; // metro, and tram for the Premetro
  }
  if (routeType === 2 || (routeType >= 100 && routeType < 200)) return "tren";
  if (routeType === 202 || routeType === 204) return "interurbano";
  return "colectivo"; // 3, 11 (trolleybus), 7xx, 800...
}
