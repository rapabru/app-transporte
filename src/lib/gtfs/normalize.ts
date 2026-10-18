import { defaultMode, type RawRoute, type RegionConnector, type StaticFeed } from "@/lib/connectors/types";
import type {
  Agency,
  Calendar,
  CalendarDate,
  Departure,
  DepartureIndex,
  Mode,
  NetworkBundle,
  Route,
  Shape,
  Stop,
  StopTime,
  Trip,
} from "@/lib/model/types";
import { parseGtfsTime } from "./csv";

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

export interface NormalizedFeed {
  agencies: Agency[];
  routes: Route[];
  stops: Stop[];
  trips: Trip[];
  stopTimes: StopTime[];
  shapes: Shape[];
  calendars: Calendar[];
  calendarDates: CalendarDate[];
}

const REQUIRED: GtfsFile[] = ["agency", "routes", "stops", "trips", "stop_times"];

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

  const agencies: Agency[] = tables.agency!.map((a, i) => ({
    id: id(a.agency_id || `agency${i}`),
    region,
    name: a.agency_name,
    url: a.agency_url || undefined,
    timezone: a.agency_timezone || "America/Argentina/Buenos_Aires",
  }));
  const defaultAgency = agencies[0].id;

  const trips: Trip[] = tables.trips!.map((t) => ({
    id: id(t.trip_id),
    routeId: id(t.route_id),
    serviceId: id(t.service_id),
    headsign: t.trip_headsign ?? "",
    directionId: t.direction_id === "1" ? 1 : 0,
    shapeId: t.shape_id ? id(t.shape_id) : undefined,
  }));
  const tripById = new Map(trips.map((t) => [t.id, t]));

  const stopTimes: StopTime[] = [];
  for (const st of tables.stop_times!) {
    const departure = parseGtfsTime(st.departure_time || st.arrival_time);
    // Untimed intermediate stops are legal GTFS; they are skipped until we interpolate.
    if (Number.isNaN(departure)) continue;
    stopTimes.push({
      tripId: id(st.trip_id),
      stopId: id(st.stop_id),
      sequence: Number(st.stop_sequence),
      departure,
    });
  }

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

  // Derive which routes/modes serve each stop from the timetable.
  const stopRoutes = new Map<string, Set<string>>();
  for (const st of stopTimes) {
    const trip = tripById.get(st.tripId);
    if (!trip) continue;
    let set = stopRoutes.get(st.stopId);
    if (!set) stopRoutes.set(st.stopId, (set = new Set()));
    set.add(trip.routeId);
  }

  const stops: Stop[] = tables.stops!
    // Keep platforms/stations (0/1); drop entrances, generic nodes and boarding areas.
    .filter((s) => !s.location_type || s.location_type === "0" || s.location_type === "1")
    .map((s) => {
      const routeIds = [...(stopRoutes.get(id(s.stop_id)) ?? [])];
      const modes = [...new Set(routeIds.map((r) => routeModes.get(r)!).filter(Boolean))];
      return {
        id: id(s.stop_id),
        region,
        name: s.stop_name,
        lat: Number(s.stop_lat),
        lon: Number(s.stop_lon),
        modes,
        routeIds,
      };
    })
    .filter((s) => s.routeIds.length > 0);

  const shapes = buildShapes(tables.shapes ?? [], id);
  if (shapes.length === 0) shapes.push(...shapesFromStops(trips, stopTimes, stops));
  for (const trip of trips) {
    const route = routeById.get(trip.routeId);
    const shapeId = trip.shapeId ?? `${trip.routeId}:dir${trip.directionId}`;
    if (route && shapes.some((s) => s.id === shapeId) && !route.shapeIds.includes(shapeId)) {
      route.shapeIds.push(shapeId);
    }
  }

  const calendars: Calendar[] = (tables.calendar ?? []).map((c) => ({
    serviceId: id(c.service_id),
    days: [c.monday, c.tuesday, c.wednesday, c.thursday, c.friday, c.saturday, c.sunday].map(
      (d) => d === "1",
    ) as Calendar["days"],
    start: c.start_date,
    end: c.end_date,
  }));
  const calendarDates: CalendarDate[] = (tables.calendar_dates ?? []).map((c) => ({
    serviceId: id(c.service_id),
    date: c.date,
    exceptionType: c.exception_type === "2" ? 2 : 1,
  }));

  return { agencies, routes, stops, trips, stopTimes, shapes, calendars, calendarDates };
}

function buildShapes(rows: Record<string, string>[], id: (raw: string) => string): Shape[] {
  const byId = new Map<string, { seq: number; coord: [number, number] }[]>();
  for (const r of rows) {
    const key = id(r.shape_id);
    let pts = byId.get(key);
    if (!pts) byId.set(key, (pts = []));
    pts.push({ seq: Number(r.shape_pt_sequence), coord: [Number(r.shape_pt_lon), Number(r.shape_pt_lat)] });
  }
  return [...byId].map(([shapeId, pts]) => ({
    id: shapeId,
    coordinates: pts.sort((a, b) => a.seq - b.seq).map((p) => p.coord),
  }));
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

export function mergeFeeds(region: NetworkBundle["region"], feeds: NormalizedFeed[]) {
  const bundle: NetworkBundle = {
    region,
    generatedAt: new Date().toISOString(),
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
