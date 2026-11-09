import { defaultMode, type RawRoute, type RegionConnector, type StaticFeed } from "@/lib/connectors/types";
import type {
  Agency,
  Calendar,
  CalendarDate,
  Departure,
  DepartureIndex,
  Mode,
  NetworkBundle,
  NetworkValidity,
  Route,
  Shape,
  Stop,
  StopTime,
  Trip,
} from "@/lib/model/types";
import { parseGtfsTime } from "./csv";
import {
  computeValidity,
  mergeValidity,
  NO_VALIDITY,
  SYNTHETIC_CALENDAR_END,
  SYNTHETIC_CALENDAR_START,
} from "./validity";

export type GtfsTables = Partial<Record<GtfsFile, Record<string, string>[]>>;

export type GtfsFile =
  | "agency"
  | "routes"
  | "stops"
  | "trips"
  | "stop_times"
  | "calendar"
  | "calendar_dates"
  | "shapes";

export const GTFS_FILES: GtfsFile[] = [
  "agency",
  "routes",
  "stops",
  "trips",
  "stop_times",
  "calendar",
  "calendar_dates",
  "shapes",
];

/** What normalizing a feed had to throw away or invent. All counters are zero for a clean feed. */
export interface FeedStats {
  /** Stops dropped for an empty, non-numeric or out-of-range latitude/longitude. */
  invalidStops: number;
  /** Shape points dropped for invalid coordinates or an unusable sequence. */
  invalidShapePoints: number;
  /** Shapes dropped because fewer than two valid points were left. */
  droppedShapes: number;
  /** Trips dropped because their route_id is not in routes.txt. */
  tripsWithoutRoute: number;
  /** stop_times rows dropped because their trip does not exist (or was dropped). */
  stopTimesWithoutTrip: number;
  /** stop_times rows dropped because stop_sequence is not an integer. */
  stopTimesBadSequence: number;
  /** stop_times rows kept but pointing at a stop that is not in the network; they produce no departures or routing. */
  stopTimesWithoutStop: number;
  /** service_ids used by trips that no calendar row or calendar_dates addition activates. */
  servicesWithoutCalendar: number;
  /** Calendars invented because the feed ships neither calendar.txt nor calendar_dates.txt. */
  synthesizedCalendars: number;
}

export interface NormalizedFeed {
  agencies: Agency[];
  routes: Route[];
  stops: Stop[];
  trips: Trip[];
  stopTimes: StopTime[];
  shapes: Shape[];
  calendars: Calendar[];
  calendarDates: CalendarDate[];
  /** Dates this feed covers; see NetworkValidity. */
  validity: NetworkValidity;
  /** Human-readable (Spanish) notes about anything dropped or assumed, for the ingest log. */
  warnings: string[];
  stats: FeedStats;
}

const REQUIRED: GtfsFile[] = ["agency", "routes", "stops", "trips", "stop_times"];

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/** A plain decimal number, or NaN. Unlike Number(), "" and "0x10" are not numbers. */
export function parseDecimal(value: string | undefined): number {
  if (value === undefined) return NaN;
  const text = value.trim();
  return DECIMAL.test(text) ? Number(text) : NaN;
}

/** An integer that fits in 32 bits ("12" and "12.0" are fine), or NaN. */
export function parseInteger(value: string | undefined): number {
  const n = parseDecimal(value);
  return Number.isInteger(n) && Math.abs(n) <= 2147483647 ? n : NaN;
}

/** A latitude (limit 90) or longitude (limit 180), or NaN when empty, malformed or out of range. */
export function parseCoordinate(value: string | undefined, limit: number): number {
  const n = parseDecimal(value);
  return Math.abs(n) <= limit ? n : NaN;
}

function emptyStats(): FeedStats {
  return {
    invalidStops: 0,
    invalidShapePoints: 0,
    droppedShapes: 0,
    tripsWithoutRoute: 0,
    stopTimesWithoutTrip: 0,
    stopTimesBadSequence: 0,
    stopTimesWithoutStop: 0,
    servicesWithoutCalendar: 0,
    synthesizedCalendars: 0,
  };
}

export function normalizeFeed(
  connector: RegionConnector,
  feed: StaticFeed,
  tables: GtfsTables,
): NormalizedFeed {
  for (const file of REQUIRED) {
    if (!tables[file]?.length) throw new Error(`[${connector.id}/${feed.id}] missing or empty ${file}.txt`);
  }
  const region = connector.id;
  const id = (raw: string) => `${region}:${feed.id}:${raw}`;
  const stats = emptyStats();
  const warnings: string[] = [];

  const agencies: Agency[] = tables.agency!.map((a, i) => ({
    id: id(a.agency_id || `agency${i}`),
    region,
    name: a.agency_name,
    url: a.agency_url || undefined,
    timezone: a.agency_timezone || "America/Argentina/Buenos_Aires",
  }));
  const defaultAgency = agencies[0].id;

  const routeModes = new Map<string, Mode>();
  const routes: Route[] = tables.routes!.map((r) => {
    const raw = r as unknown as RawRoute;
    const gtfsType = Number(r.route_type);
    const mode = connector.classifyRoute?.(raw) ?? defaultMode(gtfsType);
    routeModes.set(id(r.route_id), mode);
    return {
      id: id(r.route_id),
      region,
      agencyId: r.agency_id ? id(r.agency_id) : defaultAgency,
      shortName: r.route_short_name ?? "",
      longName: r.route_long_name ?? "",
      mode,
      gtfsType,
      color: `#${r.route_color || "64748b"}`,
      textColor: `#${r.route_text_color || "ffffff"}`,
      hasLiveFeed: connector.hasLiveFeed?.(raw) ?? false,
      shapeIds: [],
    };
  });
  const routeById = new Map(routes.map((r) => [r.id, r]));

  // A trip on a route that does not exist cannot be shown or planned; drop it instead of
  // leaving dangling route ids in stops and departures.
  const trips: Trip[] = [];
  for (const t of tables.trips!) {
    if (!routeById.has(id(t.route_id))) {
      stats.tripsWithoutRoute++;
      continue;
    }
    trips.push({
      id: id(t.trip_id),
      routeId: id(t.route_id),
      serviceId: id(t.service_id),
      headsign: t.trip_headsign ?? "",
      directionId: t.direction_id === "1" ? 1 : 0,
      shapeId: t.shape_id ? id(t.shape_id) : undefined,
    });
  }
  const tripById = new Map(trips.map((t) => [t.id, t]));

  const stopTimes: StopTime[] = [];
  for (const st of tables.stop_times!) {
    const departure = parseGtfsTime(st.departure_time || st.arrival_time);
    // Untimed intermediate stops are legal GTFS; they are skipped until we interpolate.
    if (Number.isNaN(departure)) continue;
    const tripId = id(st.trip_id);
    if (!tripById.has(tripId)) {
      stats.stopTimesWithoutTrip++;
      continue;
    }
    const sequence = parseInteger(st.stop_sequence);
    if (Number.isNaN(sequence)) {
      stats.stopTimesBadSequence++;
      continue;
    }
    stopTimes.push({ tripId, stopId: id(st.stop_id), sequence, departure });
  }

  // Derive which routes/modes serve each stop from the timetable.
  const stopRoutes = new Map<string, Set<string>>();
  for (const st of stopTimes) {
    const trip = tripById.get(st.tripId)!;
    let set = stopRoutes.get(st.stopId);
    if (!set) stopRoutes.set(st.stopId, (set = new Set()));
    set.add(trip.routeId);
  }

  const stops: Stop[] = tables.stops!
    // Keep platforms/stations (0/1); drop entrances, generic nodes and boarding areas.
    .filter((s) => !s.location_type || s.location_type === "0" || s.location_type === "1")
    .flatMap((s): Stop[] => {
      const lat = parseCoordinate(s.stop_lat, 90);
      const lon = parseCoordinate(s.stop_lon, 180);
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        stats.invalidStops++;
        return [];
      }
      const routeIds = [...(stopRoutes.get(id(s.stop_id)) ?? [])];
      if (routeIds.length === 0) return [];
      const modes = [...new Set(routeIds.map((r) => routeModes.get(r)!))];
      return [{ id: id(s.stop_id), region, name: s.stop_name, lat, lon, modes, routeIds }];
    });
  const stopById = new Map(stops.map((s) => [s.id, s]));
  for (const st of stopTimes) if (!stopById.has(st.stopId)) stats.stopTimesWithoutStop++;

  const shapes = buildShapes(tables.shapes ?? [], id, stats);
  if (shapes.length === 0) shapes.push(...shapesFromStops(trips, stopTimes, stops));
  linkRouteShapes(routes, trips, new Set(shapes.map((s) => s.id)));

  const { calendars, calendarDates, validity } = buildCalendars(
    tables.calendar ?? [],
    tables.calendar_dates ?? [],
    trips,
    id,
    stats,
    warnings,
  );

  describeStats(stats, warnings);
  return { agencies, routes, stops, trips, stopTimes, shapes, calendars, calendarDates, validity, warnings, stats };
}

/**
 * Calendars and their coverage. With calendar.txt we trust it; with only calendar_dates.txt
 * its additions already switch services on for those dates, so nothing is invented; with
 * neither (the CABA bus feed) every service used by a trip is assumed to run every day,
 * because "no calendar" must not mean "no service".
 */
function buildCalendars(
  calendarRows: Record<string, string>[],
  dateRows: Record<string, string>[],
  trips: Trip[],
  id: (raw: string) => string,
  stats: FeedStats,
  warnings: string[],
): { calendars: Calendar[]; calendarDates: CalendarDate[]; validity: NetworkValidity } {
  const calendars: Calendar[] = calendarRows.map((c) => ({
    serviceId: id(c.service_id),
    days: [c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday, c.sunday].map(
      (d) => d === "1",
    ) as Calendar["days"],
    start: c.start_date,
    end: c.end_date,
  }));
  const calendarDates: CalendarDate[] = dateRows.map((c) => ({
    serviceId: id(c.service_id),
    date: c.date,
    exceptionType: c.exception_type === "2" ? 2 : 1,
  }));

  const usedServices = [...new Set(trips.map((t) => t.serviceId))];

  if (calendars.length === 0 && calendarDates.length === 0) {
    for (const serviceId of usedServices) {
      calendars.push({
        serviceId,
        days: [true, true, true, true, true, true, true],
        start: SYNTHETIC_CALENDAR_START,
        end: SYNTHETIC_CALENDAR_END,
      });
    }
    stats.synthesizedCalendars = calendars.length;
    warnings.push(
      "ATENCIÓN: el feed no trae calendar.txt ni calendar_dates.txt. Se sintetizó un calendario que activa " +
        `${usedServices.length} service_id todos los días (${SYNTHETIC_CALENDAR_START}-${SYNTHETIC_CALENDAR_END}): ` +
        "los horarios se mostrarán aunque no correspondan al día real y la vigencia es desconocida (supuesta).",
    );
    return { calendars, calendarDates, validity: { start: null, end: null, assumed: true } };
  }

  const covered = new Set(calendars.map((c) => c.serviceId));
  for (const d of calendarDates) if (d.exceptionType === 1) covered.add(d.serviceId);
  const uncovered = usedServices.filter((s) => !covered.has(s));
  stats.servicesWithoutCalendar = uncovered.length;

  return { calendars, calendarDates, validity: computeValidity(calendars, calendarDates) };
}

function buildShapes(rows: Record<string, string>[], id: (raw: string) => string, stats: FeedStats): Shape[] {
  const byId = new Map<string, { seq: number; coord: [number, number] }[]>();
  for (const r of rows) {
    const lat = parseCoordinate(r.shape_pt_lat, 90);
    const lon = parseCoordinate(r.shape_pt_lon, 180);
    const seq = parseDecimal(r.shape_pt_sequence);
    if (Number.isNaN(lat) || Number.isNaN(lon) || Number.isNaN(seq)) {
      stats.invalidShapePoints++;
      continue;
    }
    const key = id(r.shape_id);
    let pts = byId.get(key);
    if (!pts) byId.set(key, (pts = []));
    pts.push({ seq, coord: [lon, lat] });
  }
  const shapes: Shape[] = [];
  for (const [shapeId, pts] of byId) {
    if (pts.length < 2) {
      stats.droppedShapes++;
      continue;
    }
    shapes.push({ id: shapeId, coordinates: pts.sort((a, b) => a.seq - b.seq).map((p) => p.coord) });
  }
  return shapes;
}

/** Feeds without shapes.txt: draw the longest trip of each route/direction stop to stop. */
function shapesFromStops(trips: Trip[], stopTimes: StopTime[], stops: Stop[]): Shape[] {
  const stopById = new Map(stops.map((s) => [s.id, s]));
  const byTrip = new Map<string, StopTime[]>();
  for (const st of stopTimes) {
    let list = byTrip.get(st.tripId);
    if (!list) byTrip.set(st.tripId, (list = []));
    list.push(st);
  }
  const best = new Map<string, StopTime[]>();
  for (const trip of trips) {
    const key = `${trip.routeId}:dir${trip.directionId}`;
    const list = byTrip.get(trip.id) ?? [];
    if (list.length > (best.get(key)?.length ?? 0)) best.set(key, list);
  }
  return [...best].map(([key, list]) => ({
    id: key,
    coordinates: [...list]
      .sort((a, b) => a.sequence - b.sequence)
      .map((st) => stopById.get(st.stopId))
      .filter((s): s is Stop => !!s)
      .map((s) => [s.lon, s.lat] as [number, number]),
  }));
}

/**
 * Lists on each route the shapes its trips run on. Membership checks go through Sets so
 * the cost is linear in trips, not trips x shapes (large feeds have thousands of both).
 */
function linkRouteShapes(routes: Route[], trips: Trip[], shapeIds: ReadonlySet<string>): void {
  const routeById = new Map(routes.map((r) => [r.id, r]));
  const linked = new Map<Route, Set<string>>();
  for (const trip of trips) {
    const route = routeById.get(trip.routeId);
    const shapeId = trip.shapeId ?? `${trip.routeId}:dir${trip.directionId}`;
    if (!route || !shapeIds.has(shapeId)) continue;
    let seen = linked.get(route);
    if (!seen) linked.set(route, (seen = new Set()));
    if (seen.has(shapeId)) continue;
    seen.add(shapeId);
    route.shapeIds.push(shapeId);
  }
}

function describeStats(stats: FeedStats, warnings: string[]): void {
  const note = (count: number, message: string) => {
    if (count > 0) warnings.push(`${count} ${message}`);
  };
  note(stats.invalidStops, "parada(s) descartada(s) por coordenadas inválidas (vacías, no numéricas o fuera de rango).");
  note(stats.invalidShapePoints, "punto(s) de shape descartado(s) por coordenadas o secuencia inválidas.");
  note(stats.droppedShapes, "shape(s) descartado(s) por quedar con menos de 2 puntos válidos.");
  note(stats.tripsWithoutRoute, "viaje(s) descartado(s) porque su route_id no existe en routes.txt.");
  note(stats.stopTimesWithoutTrip, "fila(s) de stop_times descartada(s) porque su viaje no existe o fue descartado.");
  note(stats.stopTimesBadSequence, "fila(s) de stop_times descartada(s) por stop_sequence inválido.");
  note(
    stats.stopTimesWithoutStop,
    "fila(s) de stop_times apuntan a paradas inexistentes o descartadas; no generan salidas ni ruteo.",
  );
  note(
    stats.servicesWithoutCalendar,
    "service_id usado(s) por viajes no figuran en calendar.txt ni en calendar_dates.txt; esos viajes nunca se activan.",
  );
}

export function mergeFeeds(region: NetworkBundle["region"], feeds: NormalizedFeed[]) {
  const bundle: NetworkBundle = {
    region,
    generatedAt: new Date().toISOString(),
    validity: mergeValidity(feeds.map((f) => f.validity ?? NO_VALIDITY)),
    agencies: feeds.flatMap((f) => f.agencies),
    routes: feeds.flatMap((f) => f.routes),
    stops: feeds.flatMap((f) => f.stops),
    shapes: feeds.flatMap((f) => f.shapes),
    calendars: feeds.flatMap((f) => f.calendars),
    calendarDates: feeds.flatMap((f) => f.calendarDates),
  };
  const departures = buildDepartureIndex(
    feeds.flatMap((f) => f.trips),
    feeds.flatMap((f) => f.stopTimes),
  );
  // Departures at stops that are not in the network have nowhere to be shown.
  const known = new Set(bundle.stops.map((s) => s.id));
  for (const stopId of Object.keys(departures)) if (!known.has(stopId)) delete departures[stopId];
  return {
    bundle,
    departures,
    trips: feeds.flatMap((f) => f.trips),
    stopTimes: feeds.flatMap((f) => f.stopTimes),
  };
}

export function buildDepartureIndex(trips: Trip[], stopTimes: StopTime[]): DepartureIndex {
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const lastSeq = new Map<string, number>();
  for (const st of stopTimes) {
    lastSeq.set(st.tripId, Math.max(lastSeq.get(st.tripId) ?? -1, st.sequence));
  }
  const index: DepartureIndex = {};
  for (const st of stopTimes) {
    // Nobody boards at the terminus.
    if (st.sequence === lastSeq.get(st.tripId)) continue;
    const trip = tripById.get(st.tripId);
    if (!trip) continue;
    const d: Departure = { routeId: trip.routeId, headsign: trip.headsign, serviceId: trip.serviceId, time: st.departure };
    (index[st.stopId] ??= []).push(d);
  }
  for (const list of Object.values(index)) list.sort((a, b) => a.time - b.time);
  return index;
}
