import type { Mode, RegionId } from "@/lib/model/types";

/** A static GTFS feed, read from an unzipped directory under `data/gtfs/`. */
export interface StaticFeed {
  /** Short id, unique within the region; used in logs and in every id the feed produces. */
  id: string;
  /** Directory under `data/gtfs/` containing the unzipped GTFS .txt files. */
  dir: string;
  /** Public zip that `npm run gtfs:fetch` downloads into `dir`. */
  download?: string;
  /** Where the feed comes from, for the record (portal page or API). */
  upstream?: string;
  /**
   * What to do when the feed's calendar has already ended: "project" repeats the last week
   * pattern it describes (weekday, Saturday, Sunday) on every date and flags the region's
   * validity as assumed, so an outdated but real timetable still shows departures.
   * Without it an expired feed simply has no service today.
   */
  expiredCalendar?: "project";
  /** The feed only knows which stops each line makes, in order: its times mean nothing. The region goes without a timetable. */
  noTimetable?: true;
  /** The lines to take from a feed that covers more than the region. Everything only the others use is left out too. */
  includeRoute?(route: RawRoute): boolean;
  /** Repairs the names of stops and lines that the feed got wrong (lost characters or accents, for instance). */
  fixName?(name: string): string;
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
  /** Real feeds. Used when all of them are on disk (see selectFeeds). */
  feeds: StaticFeed[];
  /** Generated sample feeds (npm run gtfs:sample): the fallback, and what the tests use. */
  sampleFeeds: StaticFeed[];
  /** Credit line shown on the map when the region runs on its real feeds. */
  attribution?: string;
  /** What the real feeds lack, for riders to know: shown next to the notice about how old the timetable is. */
  coverageNote?: string;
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
