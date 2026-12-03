// Repeats the week pattern of an expired calendar on every date. Public feeds in Argentina
// are often years old (the CABA bus feed covers late 2019), and their timetables are still
// the best reference there is; without this the app would show no service at all.
//
// The pattern is learned from the dates the feed covers: a service belongs to a weekday when
// it runs on at least half of that weekday's dates. Services that only run on a few dates
// (holidays, one-off events) belong to no weekday and are dropped. The projected calendars are
// marked `projected`, so that on this year's national holidays they run their Sunday instead
// (see activeServicesOn in schedule/departures).

import type { Calendar, CalendarDate } from "@/lib/model/types";
import { activeServicesOn } from "@/lib/schedule/departures";
import { addDays, type CivilDate, toGtfsDate, weekdayOf } from "@/lib/schedule/time";
import { SYNTHETIC_CALENDAR_END, SYNTHETIC_CALENDAR_START } from "./validity";

/** Only the last year of a long calendar is looked at: older weeks say little about today. */
const MAX_DAYS = 366;

export interface ProjectedCalendar {
  calendars: Calendar[];
  /** Services that run on some dates but on no weekday often enough to be projected. */
  dropped: string[];
  /** The dates (YYYYMMDD) the pattern was learned from: the last year at most. */
  learnedFrom: { start: string; end: string };
}

function parseGtfsDate(value: string): CivilDate {
  return { year: Number(value.slice(0, 4)), month: Number(value.slice(4, 6)), day: Number(value.slice(6, 8)) };
}

/**
 * Week pattern of the calendar between `start` and `end` (YYYYMMDD, inclusive), as calendars
 * that run every matching weekday from SYNTHETIC_CALENDAR_START to SYNTHETIC_CALENDAR_END.
 * Exceptions are applied while learning the pattern and are not carried over; the calendars
 * are marked `projected` instead (holidays then follow the Sunday pattern).
 */
export function projectWeekPattern(
  calendars: Calendar[],
  calendarDates: CalendarDate[],
  start: string,
  end: string,
): ProjectedCalendar {
  const last = parseGtfsDate(end);
  let day = parseGtfsDate(start);
  const firstAllowed = addDays(last, -(MAX_DAYS - 1));
  if (toGtfsDate(day) < toGtfsDate(firstAllowed)) day = firstAllowed;
  const learnedFrom = { start: toGtfsDate(day), end };

  // GTFS weekday order: Monday = 0.
  const datesPerWeekday = [0, 0, 0, 0, 0, 0, 0];
  const runsPerWeekday = new Map<string, number[]>();
  const seen = new Set<string>();
  for (; toGtfsDate(day) <= end; day = addDays(day, 1)) {
    const weekday = (weekdayOf(day) + 6) % 7;
    datesPerWeekday[weekday]++;
    for (const serviceId of activeServicesOn(day, calendars, calendarDates)) {
      seen.add(serviceId);
      let runs = runsPerWeekday.get(serviceId);
      if (!runs) runsPerWeekday.set(serviceId, (runs = [0, 0, 0, 0, 0, 0, 0]));
      runs[weekday]++;
    }
  }

  const projected: Calendar[] = [];
  const dropped: string[] = [];
  for (const serviceId of seen) {
    const runs = runsPerWeekday.get(serviceId)!;
    const days = runs.map((n, w) => datesPerWeekday[w] > 0 && n * 2 >= datesPerWeekday[w]) as Calendar["days"];
    if (days.some(Boolean)) {
      projected.push({ serviceId, days, start: SYNTHETIC_CALENDAR_START, end: SYNTHETIC_CALENDAR_END, projected: true });
    } else {
      dropped.push(serviceId);
    }
  }
  return { calendars: projected, dropped, learnedFrom };
}
