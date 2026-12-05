import type { Calendar, CalendarDate } from "@/lib/model/types";
import { activeServicesOn } from "@/lib/schedule/departures";
import { DEFAULT_TIME_ZONE, addDays, serviceDayStart, zonedCivilDate, type CivilDate } from "@/lib/schedule/time";
import type { Journey, PlanQuery, Router, ServiceDay } from "./types";

const DAY_SECONDS = 86_400;

/** Service ids of the service days whose trips a journey that starts at a given moment can ride. */
export interface ServiceDays {
  /** Services running on the service day that the query's `departAt` counts from. */
  today: Set<string>;
  /** Services running on the day before: its trips that run past 24:00 are still on the road after midnight. */
  yesterday: Set<string>;
  /** Services running on the day after: ridden only when today's and yesterday's get nowhere. */
  tomorrow?: Set<string>;
}

/**
 * Plans on today's, yesterday's and tomorrow's services in a single run of the router, so a
 * journey can ride one of yesterday's trips that runs past 24:00 and change to one of today's,
 * or ride one of today's last trips and change to one of tomorrow's first.
 *
 * Tomorrow is a fallback day (ServiceDay.fallback): when some journey gets there on today's and
 * yesterday's trips alone, those are the result, as when tomorrow was not planned at all; only
 * when none does are the journeys that ride tomorrow's trips returned instead.
 *
 * `query.departAt` counts seconds from the start of today's service day, and so does every
 * time in the result. Yesterday's trips are moved back by `previousDayLength` (its 24:30 is
 * today's 00:30) and tomorrow's forward by `dayLength` (its 05:30 is today's 29:30); a ride on
 * either carries that offset as `dayOffset`. `query.services` and `query.otherDays` are
 * ignored (the services come from `days`); `allowedRoutes` and `maxTransfers` apply to all.
 *
 * `previousDayLength` is the seconds from the start of yesterday's service day to the start of
 * today's, and `dayLength` from today's to tomorrow's: 86400, except around a DST change (see
 * serviceDayStart).
 */
export function planAcrossServiceDays(
  router: Router,
  query: Omit<PlanQuery, "services" | "otherDays">,
  days: ServiceDays,
  previousDayLength = DAY_SECONDS,
  dayLength = DAY_SECONDS,
): Journey[] {
  const otherDays: ServiceDay[] = [
    { offset: -previousDayLength, services: days.yesterday },
    { offset: dayLength, services: days.tomorrow ?? new Set(), fallback: true },
  ].filter((day) => day.services.size > 0);
  if (days.today.size === 0 && otherDays.length === 0) return [];
  return router.plan({ ...query, services: days.today, otherDays });
}

const ridesNextDay = (journey: Journey) =>
  journey.legs.some((leg) => leg.type === "ride" && (leg.dayOffset ?? 0) > 0);

export interface DatedJourneys {
  journeys: Journey[];
  /** Instant (ms) that the seconds in `journeys` count from: the start of the departure's service day. */
  dayStart: number;
  /**
   * True when no journey gets there on the departure's service day (or on the night trips of
   * the day before), and `journeys` ride trips of the following service day instead: its first
   * ones, maybe after the last ones of the departure's day.
   */
  nextDay: boolean;
  /** Date of the departure's service day, or of the following one when `nextDay`. */
  serviceDate: CivilDate;
}

/**
 * Journeys for someone ready to leave at the instant `departureMs`. The service day, its
 * services (calendar and exceptions) and those of the days before and after are worked out in
 * the agency's `timeZone`, and the length of each day is measured rather than assumed, so a
 * DST change does not shift the other days' trips by an hour. The three days are planned in a
 * single run (see planAcrossServiceDays).
 *
 * When no journey gets there on the trips of the departure's day and the night before, the
 * result is the journeys that ride the following day's trips (maybe after the last ones of the
 * departure's day), flagged with `nextDay`. Tomorrow's trips that left before the departure are
 * never boarded, which matters on a spring-forward day, whose service day starts an hour before
 * local midnight.
 *
 * Times in the result are seconds from `dayStart`, also for a next-day result (they run past
 * 86400): `dayStart + seconds * 1000` is the instant.
 */
export function planJourneysAt(
  router: Router,
  schedule: { calendars: Calendar[]; calendarDates: CalendarDate[] },
  request: Omit<PlanQuery, "departAt" | "services" | "otherDays">,
  departureMs: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): DatedJourneys {
  const today = zonedCivilDate(departureMs, timeZone);
  const yesterday = addDays(today, -1);
  const tomorrow = addDays(today, 1);
  const dayStart = serviceDayStart(today, timeZone);
  const servicesOn = (day: CivilDate) => activeServicesOn(day, schedule.calendars, schedule.calendarDates);
  const departAt = Math.floor((departureMs - dayStart) / 1000);
  const journeys = planAcrossServiceDays(
    router,
    { ...request, departAt },
    { today: servicesOn(today), yesterday: servicesOn(yesterday), tomorrow: servicesOn(tomorrow) },
    Math.round((dayStart - serviceDayStart(yesterday, timeZone)) / 1000),
    Math.round((serviceDayStart(tomorrow, timeZone) - dayStart) / 1000),
  );

  return journeys.some(ridesNextDay)
    ? { journeys, dayStart, nextDay: true, serviceDate: tomorrow }
    : { journeys, dayStart, nextDay: false, serviceDate: today };
}
