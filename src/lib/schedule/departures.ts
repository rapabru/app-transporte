import type { Calendar, CalendarDate, Departure } from "@/lib/model/types";

/**
 * Per-stop departures file. Route ids, headsigns and service ids are
 * dictionary-encoded so a busy stop stays a few KB instead of hundreds.
 */
export interface StopDeparturesFile {
  routes: string[];
  headsigns: string[];
  services: string[];
  /** [routeIdx, headsignIdx, serviceIdx, seconds] sorted by seconds. */
  rows: [number, number, number, number][];
}

export function encodeStopDepartures(departures: Departure[]): StopDeparturesFile {
  const dict = () => {
    const values: string[] = [];
    const index = new Map<string, number>();
    return {
      values,
      idx(v: string) {
        let i = index.get(v);
        if (i === undefined) index.set(v, (i = values.push(v) - 1));
        return i;
      },
    };
  };
  const routes = dict();
  const headsigns = dict();
  const services = dict();
  const rows = departures.map(
    (d) => [routes.idx(d.routeId), headsigns.idx(d.headsign), services.idx(d.serviceId), d.time] as StopDeparturesFile["rows"][number],
  );
  return { routes: routes.values, headsigns: headsigns.values, services: services.values, rows };
}

export function decodeStopDepartures(file: StopDeparturesFile): Departure[] {
  return file.rows.map(([r, h, s, time]) => ({
    routeId: file.routes[r],
    headsign: file.headsigns[h],
    serviceId: file.services[s],
    time,
  }));
}

/**
 * File name for a stop's departures. Raw GTFS ids may hold ':' or non-ASCII
 * characters, which would need URL encoding that dev and static hosts decode
 * differently; keep names to a URL-safe alphabet instead.
 */
export function stopFileName(stopId: string): string {
  return `${stopId.replace(/:/g, "__").replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

const ymd = (d: Date) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;

/** Service ids running on the given local date, applying calendar_dates exceptions. */
export function activeServices(date: Date, calendars: Calendar[], exceptions: CalendarDate[]): Set<string> {
  const key = ymd(date);
  const weekday = (date.getDay() + 6) % 7; // JS Sunday=0 -> GTFS Monday=0
  const active = new Set(
    calendars.filter((c) => c.days[weekday] && c.start <= key && key <= c.end).map((c) => c.serviceId),
  );
  for (const e of exceptions) {
    if (e.date !== key) continue;
    if (e.exceptionType === 1) active.add(e.serviceId);
    else active.delete(e.serviceId);
  }
  return active;
}

export interface UpcomingDeparture extends Departure {
  /** Absolute time of the departure in ms. */
  at: number;
}

/**
 * Next scheduled departures after `now`. Also looks at yesterday's service day,
 * since GTFS trips after midnight are stored as 24:xx/25:xx of the previous day.
 */
export function nextDepartures(
  departures: Departure[],
  now: Date,
  calendars: Calendar[],
  exceptions: CalendarDate[],
  limit = 8,
): UpcomingDeparture[] {
  const out: UpcomingDeparture[] = [];
  for (const offset of [-1, 0, 1]) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const services = activeServices(day, calendars, exceptions);
    for (const d of departures) {
      if (!services.has(d.serviceId)) continue;
      const at = day.getTime() + d.time * 1000;
      if (at >= now.getTime()) out.push({ ...d, at });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, limit);
}
