// Normalized transit model shared by the ingest pipeline and the client.
// Every id is namespaced by region (`amba:stop:123`) because raw GTFS ids
// collide between feeds.

export type RegionId = "amba" | "laplata" | "cordoba";

export type Mode = "subte" | "tren" | "colectivo" | "interurbano";

export const MODES: Mode[] = ["subte", "tren", "colectivo", "interurbano"];

export interface Agency {
  id: string;
  region: RegionId;
  name: string;
  url?: string;
  timezone: string;
}

export interface Route {
  id: string;
  region: RegionId;
  agencyId: string;
  shortName: string;
  longName: string;
  mode: Mode;
  /** Raw GTFS route_type, kept for debugging and future mode rules. */
  gtfsType: number;
  color: string;
  textColor: string;
  /** Whether a live feed exists for this route (drives the "solo en vivo" filter). */
  hasLiveFeed: boolean;
  shapeIds: string[];
  /** What to show for the headsigns that do not read well as they come (see lines/destinations). */
  destinations?: Record<string, string>;
}

export interface Stop {
  id: string;
  region: RegionId;
  name: string;
  lat: number;
  lon: number;
  /** Modes served, derived from the trips that call here. */
  modes: Mode[];
  routeIds: string[];
}

export interface Trip {
  id: string;
  routeId: string;
  serviceId: string;
  headsign: string;
  directionId: 0 | 1;
  shapeId?: string;
}

export interface StopTime {
  tripId: string;
  stopId: string;
  sequence: number;
  /** Seconds since service-day midnight; may exceed 86400 (GTFS allows 25:10:00). */
  departure: number;
}

export interface Calendar {
  serviceId: string;
  /** Monday..Sunday, GTFS order. */
  days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean];
  start: string; // YYYYMMDD
  end: string; // YYYYMMDD
  /**
   * Set on the calendars the ingest projected from an expired feed (see gtfs/calendar-projection):
   * their week pattern is years old and carries no holidays, so on an Argentine national holiday
   * they run their Sunday (see activeServicesOn). Absent on real calendars, which bring their own
   * holidays in calendar_dates, and in network.json files written before the flag existed.
   */
  projected?: true;
}

export interface CalendarDate {
  serviceId: string;
  date: string; // YYYYMMDD
  /** 1 = service added, 2 = service removed. */
  exceptionType: 1 | 2;
}

export interface Shape {
  id: string;
  /** [lon, lat] pairs, ready for GeoJSON. */
  coordinates: [number, number][];
}

export type AlertSeverity = "info" | "warning" | "severe";

export interface ServiceAlert {
  id: string;
  region: RegionId;
  routeIds: string[];
  stopIds: string[];
  severity: AlertSeverity;
  header: string;
  description?: string;
  activeFrom?: string; // ISO
  activeUntil?: string; // ISO
}

/**
 * Where a piece of time-sensitive data came from. The UI must always be able
 * to say whether it is showing live data, stale live data or the timetable.
 */
export type Freshness =
  | { kind: "live"; updatedAt: number }
  | { kind: "stale"; updatedAt: number }
  | { kind: "scheduled" };

/** Compact per-region bundle the client downloads. */
/**
 * Dates the timetable covers, so the UI can warn about expired or unverifiable feeds.
 * For a region with several feeds this is the intersection of their ranges (latest
 * start, earliest end): "valid today" means every feed is valid today.
 */
export interface NetworkValidity {
  /** First service date covered, as YYYYMMDD; null when no feed carries calendar information. */
  start: string | null;
  /** Last service date covered, as YYYYMMDD; null when unknown. */
  end: string | null;
  /**
   * True when the calendar was synthesized (the feed shipped none) or projected (it had
   * expired), so whether a trip runs on a given date is a guess.
   */
  assumed: boolean;
  /**
   * Set when an expired calendar was projected onto every date: the dates (YYYYMMDD) whose
   * week pattern is being repeated. With several feeds, the span of all of them.
   */
  projectedFrom?: { start: string; end: string };
}

export interface NetworkBundle {
  region: RegionId;
  generatedAt: string;
  /** True when the bundle was built from the generated sample feeds, not from real data. */
  sample?: boolean;
  /** There are lines and stops, but no departures and no journeys to plan. */
  noTimetable?: true;
  /** Absent in bundles generated before validity tracking existed. */
  validity?: NetworkValidity;
  agencies: Agency[];
  routes: Route[];
  stops: Stop[];
  shapes: Shape[];
  /** The drawings of the rest of the lines are in shapes.json, which the map downloads once the app is open. */
  moreShapes?: true;
  calendars: Calendar[];
  calendarDates: CalendarDate[];
}

export interface Departure {
  routeId: string;
  headsign: string;
  serviceId: string;
  /** Seconds since service-day midnight. */
  time: number;
}

/** stopId -> departures sorted by time. Shipped separately so the map loads first. */
export type DepartureIndex = Record<string, Departure[]>;
