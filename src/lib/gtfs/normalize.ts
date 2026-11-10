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
  RegionId,
  Route,
  Shape,
  Stop,
  StopTime,
  Trip,
} from "@/lib/model/types";
import { parseGtfsTime } from "./csv";
import {
  iterateStopDepartures,
  MAX_COLUMN_VALUE,
  Timetable,
  timetableFromObjects,
  type TimetableOptions,
} from "./timetable";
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

/** Read in this order: stop_times needs trips and stops already loaded. */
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

/**
 * A normalized feed whose trips and stop_times live in a (region-wide) Timetable instead of
 * as one object per row. This is what the streaming ingest produces; normalizeFeed() is the
 * object-based view of the same thing.
 */
export type FeedData = Omit<NormalizedFeed, "trips" | "stopTimes"> & {
  timetable: Timetable;
  /** Index of this feed's first stop in the region's stop list. */
  stopBase: number;
  /** This feed's trips are timetable.trips[tripStart, tripEnd). */
  tripStart: number;
  tripEnd: number;
  /** This feed's rows are rows [rowStart, rowEnd) of the timetable. */
  rowStart: number;
  rowEnd: number;
};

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
  return Number.isInteger(n) && Math.abs(n) <= MAX_COLUMN_VALUE ? n : NaN;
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

interface ShapeAccumulator {
  seq: number[];
  /** lon, lat, lon, lat... */
  coords: number[];
  sorted: boolean;
}

type RowHandler = (row: Record<string, string>) => void;

/**
 * Builds a normalized feed from its tables one row at a time, so no table has to exist as
 * a whole: stop_times, the only big one, goes straight into compact integer columns.
 *
 * Files must be fed in GTFS_FILES order (stop_times resolves trips and stops that must
 * already be known), calling endFile() after each one. Several builders may share one
 * Timetable, one after the other, to build a multi-feed region.
 */
export class FeedBuilder {
  readonly timetable: Timetable;
  private readonly region: RegionId;
  private readonly prefix: string;
  private readonly tripStart: number;
  private readonly rowStart: number;
  private readonly rowsSeen: Record<GtfsFile, number> = {
    agency: 0,
    routes: 0,
    stops: 0,
    trips: 0,
    stop_times: 0,
    calendar: 0,
    calendar_dates: 0,
    shapes: 0,
  };
  private readonly stats = emptyStats();
  private readonly warnings: string[] = [];
  private finished = false;

  private readonly agencies: Agency[] = [];

  private readonly routes: Route[] = [];
  private readonly routeModes: Mode[] = [];
  private readonly routeIndex = new Map<string, number>();

  /** Raw trip_id -> index in the timetable. */
  private readonly tripIndex = new Map<string, number>();
  /** Route index of each of this feed's trips (offset by tripStart). */
  private readonly tripRoute: number[] = [];

  // Stops that passed the location_type and coordinate checks; the ones that end up with
  // service become the network's stops.
  private readonly stopRaw: string[] = [];
  private readonly stopName: string[] = [];
  private readonly stopLat: number[] = [];
  private readonly stopLon: number[] = [];
  private readonly stopIndex = new Map<string, number>();
  private readonly stopRoutes: (Set<number> | undefined)[] = [];
  /** Last route recorded for each stop: skips the Set work when trips of one route come in a row. */
  private readonly stopLastRoute: number[] = [];

  private readonly calendars: Calendar[] = [];
  private readonly calendarDates: CalendarDate[] = [];

  private readonly shapePoints = new Map<string, ShapeAccumulator>();
  private lastShapeKey: string | undefined;
  private lastShape: ShapeAccumulator | undefined;

  constructor(
    private readonly connector: RegionConnector,
    private readonly feed: StaticFeed,
    timetable?: Timetable,
  ) {
    this.timetable = timetable ?? new Timetable();
    this.region = connector.id;
    this.prefix = `${connector.id}:${feed.id}:`;
    this.tripStart = this.timetable.trips.length;
    this.rowStart = this.timetable.rowCount;
  }

  private id(raw: string): string {
    return this.prefix + raw;
  }

  /** The function that consumes rows of `file`; resolve it once per file, not once per row. */
  handlerFor(file: GtfsFile): RowHandler {
    switch (file) {
      case "agency":
        return (row) => this.addAgency(row);
      case "routes":
        return (row) => this.addRoute(row);
      case "stops":
        return (row) => this.addStop(row);
      case "trips":
        return (row) => this.addTrip(row);
      case "stop_times":
        return (row) => this.addStopTime(row);
      case "calendar":
        return (row) => this.addCalendar(row);
      case "calendar_dates":
        return (row) => this.addCalendarDate(row);
      case "shapes":
        return (row) => this.addShapePoint(row);
    }
  }

  /** Convenience for small inputs; prefer handlerFor() in loops. */
  add(file: GtfsFile, row: Record<string, string>): void {
    this.handlerFor(file)(row);
  }

  /** Call after the last row of `file` (also for files that do not exist). Required files must not be empty. */
  endFile(file: GtfsFile): void {
    if (REQUIRED.includes(file) && this.rowsSeen[file] === 0) {
      throw new Error(`[${this.connector.id}/${this.feed.id}] missing or empty ${file}.txt`);
    }
  }

  private addAgency(a: Record<string, string>): void {
    this.rowsSeen.agency++;
    this.agencies.push({
      id: this.id(a.agency_id || `agency${this.agencies.length}`),
      region: this.region,
      name: a.agency_name,
      url: a.agency_url || undefined,
      timezone: a.agency_timezone || "America/Argentina/Buenos_Aires",
    });
  }

  private addRoute(r: Record<string, string>): void {
    this.rowsSeen.routes++;
    const raw = r as unknown as RawRoute;
    const gtfsType = Number(r.route_type);
    const mode = this.connector.classifyRoute?.(raw) ?? defaultMode(gtfsType);
    this.routeIndex.set(r.route_id, this.routes.length);
    this.routeModes.push(mode);
    this.routes.push({
      id: this.id(r.route_id),
      region: this.region,
      agencyId: r.agency_id ? this.id(r.agency_id) : this.agencies[0].id,
      shortName: r.route_short_name ?? "",
      longName: r.route_long_name ?? "",
      mode,
      gtfsType,
      color: `#${r.route_color || "64748b"}`,
      textColor: `#${r.route_text_color || "ffffff"}`,
      hasLiveFeed: this.connector.hasLiveFeed?.(raw) ?? false,
      shapeIds: [],
    });
  }

  private addStop(s: Record<string, string>): void {
    this.rowsSeen.stops++;
    // Keep platforms/stations (0/1); drop entrances, generic nodes and boarding areas.
    if (s.location_type && s.location_type !== "0" && s.location_type !== "1") return;
    const lat = parseCoordinate(s.stop_lat, 90);
    const lon = parseCoordinate(s.stop_lon, 180);
    if (Number.isNaN(lat) || Number.isNaN(lon)) {
      this.stats.invalidStops++;
      return;
    }
    this.stopIndex.set(s.stop_id, this.stopRaw.length);
    this.stopRaw.push(s.stop_id);
    this.stopName.push(s.stop_name);
    this.stopLat.push(lat);
    this.stopLon.push(lon);
    this.stopRoutes.push(undefined);
    this.stopLastRoute.push(-1);
  }

  private addTrip(t: Record<string, string>): void {
    this.rowsSeen.trips++;
    // A trip on a route that does not exist cannot be shown or planned; drop it instead of
    // leaving dangling route ids in stops and departures.
    const route = this.routeIndex.get(t.route_id);
    if (route === undefined) {
      this.stats.tripsWithoutRoute++;
      return;
    }
    const index = this.timetable.addTrip({
      id: this.id(t.trip_id),
      routeId: this.id(t.route_id),
      serviceId: this.id(t.service_id),
      headsign: t.trip_headsign ?? "",
      directionId: t.direction_id === "1" ? 1 : 0,
      shapeId: t.shape_id ? this.id(t.shape_id) : undefined,
    });
    this.tripIndex.set(t.trip_id, index);
    this.tripRoute.push(route);
  }

  private addStopTime(st: Record<string, string>): void {
    this.rowsSeen.stop_times++;
    const departure = parseGtfsTime(st.departure_time || st.arrival_time);
    // Untimed intermediate stops are legal GTFS; they are skipped until we interpolate.
    if (!(departure <= MAX_COLUMN_VALUE)) return;
    const trip = this.tripIndex.get(st.trip_id);
    if (trip === undefined) {
      this.stats.stopTimesWithoutTrip++;
      return;
    }
    const sequence = parseInteger(st.stop_sequence);
    if (Number.isNaN(sequence)) {
      this.stats.stopTimesBadSequence++;
      return;
    }
    const stop = this.stopIndex.get(st.stop_id);
    if (stop === undefined) {
      this.stats.stopTimesWithoutStop++;
      this.timetable.addRow(trip, this.timetable.phantomStop(this.id(st.stop_id)), sequence, departure);
      return;
    }
    this.timetable.addRow(trip, stop, sequence, departure);
    // Which routes serve each stop, derived from the timetable.
    const route = this.tripRoute[trip - this.tripStart];
    if (this.stopLastRoute[stop] !== route) {
      this.stopLastRoute[stop] = route;
      (this.stopRoutes[stop] ??= new Set()).add(route);
    }
  }

  private addCalendar(c: Record<string, string>): void {
    this.rowsSeen.calendar++;
    this.calendars.push({
      serviceId: this.id(c.service_id),
      days: [c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday, c.sunday].map(
        (d) => d === "1",
      ) as Calendar["days"],
      start: c.start_date,
      end: c.end_date,
    });
  }

  private addCalendarDate(c: Record<string, string>): void {
    this.rowsSeen.calendar_dates++;
    this.calendarDates.push({
      serviceId: this.id(c.service_id),
      date: c.date,
      exceptionType: c.exception_type === "2" ? 2 : 1,
    });
  }

  private addShapePoint(r: Record<string, string>): void {
    this.rowsSeen.shapes++;
    const lat = parseCoordinate(r.shape_pt_lat, 90);
    const lon = parseCoordinate(r.shape_pt_lon, 180);
    const seq = parseDecimal(r.shape_pt_sequence);
    if (Number.isNaN(lat) || Number.isNaN(lon) || Number.isNaN(seq)) {
      this.stats.invalidShapePoints++;
      return;
    }
    // Shape rows come grouped by shape; remembering the last one skips most Map lookups.
    let acc = r.shape_id === this.lastShapeKey ? this.lastShape : this.shapePoints.get(r.shape_id);
    if (acc === undefined) {
      acc = { seq: [], coords: [], sorted: true };
      this.shapePoints.set(r.shape_id, acc);
    }
    this.lastShapeKey = r.shape_id;
    this.lastShape = acc;
    if (acc.sorted && acc.seq.length > 0 && seq < acc.seq[acc.seq.length - 1]) acc.sorted = false;
    acc.seq.push(seq);
    acc.coords.push(lon, lat);
  }

  finish(): FeedData {
    if (this.finished) throw new Error(`[${this.connector.id}/${this.feed.id}] the feed was already finished`);
    this.finished = true;
    const tt = this.timetable;
    const tripEnd = tt.trips.length;
    const rowEnd = tt.rowCount;
    const stopBase = tt.stopCount;

    // The network's stops are those with service; point the rows at their final indices.
    const finalIndex = new Int32Array(this.stopRaw.length).fill(-1);
    const stops: Stop[] = [];
    for (let i = 0; i < this.stopRaw.length; i++) {
      const served = this.stopRoutes[i];
      if (served === undefined) continue;
      const routeIndices = [...served];
      stops.push({
        id: this.id(this.stopRaw[i]),
        region: this.region,
        name: this.stopName[i],
        lat: this.stopLat[i],
        lon: this.stopLon[i],
        modes: [...new Set(routeIndices.map((r) => this.routeModes[r]))],
        routeIds: routeIndices.map((r) => this.routes[r].id),
      });
      finalIndex[i] = stopBase + stops.length - 1;
    }
    tt.stopCount += stops.length;
    for (let r = this.rowStart; r < rowEnd; r++) {
      const stop = tt.rowStop.get(r);
      if (stop >= 0) tt.rowStop.set(r, finalIndex[stop]);
    }

    const shapes = this.buildShapes();
    if (shapes.length === 0) {
      for (const shape of this.shapesFromStops(stops, stopBase, tripEnd, rowEnd)) shapes.push(shape);
    }
    const trips = tt.trips.slice(this.tripStart, tripEnd);
    linkRouteShapes(this.routes, trips, new Set(shapes.map((s) => s.id)));

    const { calendars, calendarDates, validity } = buildCalendars(
      this.calendars,
      this.calendarDates,
      [...new Set(trips.map((t) => t.serviceId))],
      this.stats,
      this.warnings,
    );
    describeStats(this.stats, this.warnings);

    return {
      agencies: this.agencies,
      routes: this.routes,
      stops,
      shapes,
      calendars,
      calendarDates,
      validity,
      warnings: this.warnings,
      stats: this.stats,
      timetable: tt,
      stopBase,
      tripStart: this.tripStart,
      tripEnd,
      rowStart: this.rowStart,
      rowEnd,
    };
  }

  private buildShapes(): Shape[] {
    const shapes: Shape[] = [];
    for (const [rawId, acc] of this.shapePoints) {
      const count = acc.seq.length;
      if (count < 2) {
        this.stats.droppedShapes++;
        continue;
      }
      let order: number[] | undefined;
      if (!acc.sorted) {
        order = Array.from({ length: count }, (_, i) => i).sort((a, b) => acc.seq[a] - acc.seq[b] || a - b);
      }
      const coordinates: [number, number][] = new Array(count);
      for (let k = 0; k < count; k++) {
        const i = order ? order[k] : k;
        coordinates[k] = [acc.coords[2 * i], acc.coords[2 * i + 1]];
      }
      shapes.push({ id: this.id(rawId), coordinates });
    }
    return shapes;
  }

  /** Feeds without shapes.txt: draw the longest trip of each route/direction stop to stop. */
  private shapesFromStops(stops: Stop[], stopBase: number, tripEnd: number, rowEnd: number): Shape[] {
    const tt = this.timetable;
    const best = new Map<string, number>();
    const bestCalls = new Map<string, number>();
    for (let t = this.tripStart; t < tripEnd; t++) {
      const trip = tt.trips[t];
      const key = `${trip.routeId}:dir${trip.directionId}`;
      if (tt.calls[t] > (bestCalls.get(key) ?? 0)) {
        best.set(key, t);
        bestCalls.set(key, tt.calls[t]);
      }
    }
    // One pass over the rows to collect the calls of the chosen trips only.
    const slotOfTrip = new Int32Array(tripEnd - this.tripStart).fill(-1);
    const chosen = [...best.values()];
    for (let slot = 0; slot < chosen.length; slot++) slotOfTrip[chosen[slot] - this.tripStart] = slot;
    const rowsOfSlot: number[][] = chosen.map(() => []);
    for (let r = this.rowStart; r < rowEnd; r++) {
      const slot = slotOfTrip[tt.rowTrip.get(r) - this.tripStart];
      if (slot >= 0) rowsOfSlot[slot].push(r);
    }
    return [...best.keys()].map((key, slot) => {
      const rows = rowsOfSlot[slot].sort((a, b) => tt.rowSequence.get(a) - tt.rowSequence.get(b) || a - b);
      const coordinates: [number, number][] = [];
      for (const r of rows) {
        const stop = tt.rowStop.get(r);
        if (stop < 0) continue;
        const s = stops[stop - stopBase];
        coordinates.push([s.lon, s.lat]);
      }
      return { id: key, coordinates };
    });
  }
}

/** The object-per-row view of a FeedData, for callers that want plain arrays. Fine for small feeds. */
export function toNormalizedFeed(data: FeedData): NormalizedFeed {
  const tt = data.timetable;
  const stopId = (index: number) => data.stops[index - data.stopBase].id;
  const stopTimes: StopTime[] = [];
  for (let r = data.rowStart; r < data.rowEnd; r++) {
    stopTimes.push({
      tripId: tt.trips[tt.rowTrip.get(r)].id,
      stopId: tt.stopIdOf(tt.rowStop.get(r), stopId),
      sequence: tt.rowSequence.get(r),
      departure: tt.rowTime.get(r),
    });
  }
  return {
    agencies: data.agencies,
    routes: data.routes,
    stops: data.stops,
    trips: tt.trips.slice(data.tripStart, data.tripEnd),
    stopTimes,
    shapes: data.shapes,
    calendars: data.calendars,
    calendarDates: data.calendarDates,
    validity: data.validity,
    warnings: data.warnings,
    stats: data.stats,
  };
}

export function normalizeFeed(
  connector: RegionConnector,
  feed: StaticFeed,
  tables: GtfsTables,
  options?: TimetableOptions,
): NormalizedFeed {
  const builder = new FeedBuilder(connector, feed, new Timetable(options));
  for (const file of GTFS_FILES) {
    const handle = builder.handlerFor(file);
    for (const row of tables[file] ?? []) handle(row);
    builder.endFile(file);
  }
  return toNormalizedFeed(builder.finish());
}

/**
 * Calendars and their coverage. With calendar.txt we trust it; with only calendar_dates.txt
 * its additions already switch services on for those dates, so nothing is invented; with
 * neither (the CABA bus feed) every service used by a trip is assumed to run every day,
 * because "no calendar" must not mean "no service".
 */
function buildCalendars(
  calendars: Calendar[],
  calendarDates: CalendarDate[],
  usedServices: string[],
  stats: FeedStats,
  warnings: string[],
): { calendars: Calendar[]; calendarDates: CalendarDate[]; validity: NetworkValidity } {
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
      "CALENDARIO SUPUESTO: el feed no trae calendar.txt ni calendar_dates.txt. Se sintetizó un calendario que activa " +
        `${usedServices.length} service_id todos los días (${SYNTHETIC_CALENDAR_START}-${SYNTHETIC_CALENDAR_END}): ` +
        "los horarios se mostrarán aunque no correspondan al día real y la vigencia es desconocida (supuesta).",
    );
    return { calendars, calendarDates, validity: { start: null, end: null, assumed: true } };
  }

  const covered = new Set(calendars.map((c) => c.serviceId));
  for (const d of calendarDates) if (d.exceptionType === 1) covered.add(d.serviceId);
  stats.servicesWithoutCalendar = usedServices.filter((s) => !covered.has(s)).length;

  return { calendars, calendarDates, validity: computeValidity(calendars, calendarDates) };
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

/**
 * Region bundle for feeds built on one shared Timetable (see FeedBuilder), in the order
 * they were built. The timetable travels alongside: departures and routing are produced
 * from it without ever turning rows into objects.
 */
export function mergeFeedData(region: RegionId, feeds: FeedData[]) {
  const timetable = feeds[0]?.timetable ?? new Timetable();
  let stopBase = 0;
  for (const f of feeds) {
    if (f.timetable !== timetable || f.stopBase !== stopBase) {
      throw new Error(`[${region}] feeds must be built in order on one shared Timetable`);
    }
    stopBase += f.stops.length;
  }
  const bundle: NetworkBundle = {
    region,
    generatedAt: new Date().toISOString(),
    validity: mergeValidity(feeds.map((f) => f.validity)),
    agencies: feeds.flatMap((f) => f.agencies),
    routes: feeds.flatMap((f) => f.routes),
    stops: feeds.flatMap((f) => f.stops),
    shapes: feeds.flatMap((f) => f.shapes),
    calendars: feeds.flatMap((f) => f.calendars),
    calendarDates: feeds.flatMap((f) => f.calendarDates),
  };
  return { bundle, timetable };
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
  const ids: string[] = [];
  const known = new Map<string, number>();
  const tt = timetableFromObjects(trips, stopTimes, (stopId) => {
    let i = known.get(stopId);
    if (i === undefined) known.set(stopId, (i = ids.push(stopId) - 1));
    return i;
  });
  const byStop = new Map<string, Departure[]>(iterateStopDepartures(tt, ids));

  // Same key order as always: the order in which stops first show up with a boardable call.
  const index: DepartureIndex = {};
  const seen = new Set<number>();
  for (let r = 0; r < tt.rowCount; r++) {
    const stop = tt.rowStop.get(r);
    if (seen.has(stop) || tt.rowSequence.get(r) === tt.lastSequence[tt.rowTrip.get(r)]) continue;
    seen.add(stop);
    index[ids[stop]] = byStop.get(ids[stop])!;
  }
  return index;
}
