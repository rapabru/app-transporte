import type { Calendar, CalendarDate, Departure } from "@/lib/model/types";
import { isArgentineHoliday } from "./holidays";
import { type CivilDate, DEFAULT_TIME_ZONE, addDays, serviceDayStart, toGtfsDate, weekdayOf, zonedCivilDate } from "./time";

// The time zone helpers live in ./time; they are re-exported here because this is the module
// the rest of the app imports its schedule logic from.
export {
  DEFAULT_TIME_ZONE,
  formatClock,
  resolveTimeZone,
  serviceDayStart,
  zonedDateParts,
  zonedSecondsOfDay,
} from "./time";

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
 * File name for the data of a stop or a line. Raw GTFS ids may hold ':' or non-ASCII
 * characters, which would need URL encoding that dev and static hosts decode
 * differently; keep names to a URL-safe alphabet instead.
 */
export function dataFileName(stopId: string): string {
  return `${stopId.replace(/:/g, "__").replace(/[^A-Za-z0-9._-]/g, "_")}.json`;
}

/** GTFS index (Monday = 0) of Sunday in Calendar.days. */
const SUNDAY = 6;

/**
 * Service ids running on a calendar date, applying calendar_dates exceptions.
 *
 * On an Argentine national holiday (see ./holidays) the calendars marked `projected` run as on a
 * Sunday: their week pattern was learned from an expired feed and knows nothing of this year's
 * holidays, and the lines run their "domingos y feriados" timetable on them. Real calendars are
 * left alone, since a valid feed lists its holidays in calendar_dates. Every caller (the next
 * departures, the route planner, the trips of the day before that run past midnight) goes through
 * here, so they all agree on which day a holiday is: a 24:30 trip belongs to the day it starts on.
 */
export function activeServicesOn(day: CivilDate, calendars: Calendar[], exceptions: CalendarDate[]): Set<string> {
  const key = toGtfsDate(day);
  const weekday = (weekdayOf(day) + 6) % 7; // JS Sunday=0 -> GTFS Monday=0
  let holiday: boolean | undefined;
  const active = new Set<string>();
  for (const c of calendars) {
    if (key < c.start || key > c.end) continue;
    let index = weekday;
    if (c.projected && (holiday ??= isArgentineHoliday(day))) index = SUNDAY;
    if (c.days[index]) active.add(c.serviceId);
  }
  for (const e of exceptions) {
    if (e.date !== key) continue;
    if (e.exceptionType === 1) active.add(e.serviceId);
    else active.delete(e.serviceId);
  }
  return active;
}

/**
 * Service ids running on the date that `date` falls on in `timeZone` (the agency's zone,
 * not the host's), applying calendar_dates exceptions.
 */
export function activeServices(
  date: Date,
  calendars: Calendar[],
  exceptions: CalendarDate[],
  timeZone: string = DEFAULT_TIME_ZONE,
): Set<string> {
  return activeServicesOn(zonedCivilDate(date, timeZone), calendars, exceptions);
}

export interface UpcomingDeparture extends Departure {
  /** Absolute time of the departure in ms. */
  at: number;
}

/**
 * Next scheduled departures after `now`. Also looks at yesterday's service day,
 * since GTFS trips after midnight are stored as 24:xx/25:xx of the previous day.
 *
 * Days are the agency's (`timeZone`), and each stop time is placed from the start of its
 * own service day (see serviceDayStart), so the result is right wherever the code runs and
 * on the days the clocks change.
 */
export function nextDepartures(
  departures: Departure[],
  now: Date,
  calendars: Calendar[],
  exceptions: CalendarDate[],
  limit = 8,
  timeZone: string = DEFAULT_TIME_ZONE,
): UpcomingDeparture[] {
  const nowMs = now.getTime();
  const today = zonedCivilDate(now, timeZone);
  const out: UpcomingDeparture[] = [];
  for (const offset of [-1, 0, 1]) {
    const day = addDays(today, offset);
    const services = activeServicesOn(day, calendars, exceptions);
    if (services.size === 0) continue;
    const start = serviceDayStart(day, timeZone);
    for (const d of departures) {
      if (!services.has(d.serviceId)) continue;
      const at = start + d.time * 1000;
      if (at >= nowMs) out.push({ ...d, at });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, limit);
}
