import type { Calendar, CalendarDate } from "@/lib/model/types";
import { activeServicesOn } from "@/lib/schedule/departures";
import { DEFAULT_TIME_ZONE, addDays, serviceDayStart, zonedCivilDate, type CivilDate } from "@/lib/schedule/time";
import type { Journey, PlanQuery, Router, ServiceDay } from "./types";

const DAY_SECONDS = 86_400;
/**
 * A wait longer than this between two vehicles (an hour) makes the planner also look for a
 * journey that leaves later: someone facing a night at a station would rather stay home.
 */
export const LONG_WAIT_SECONDS = 60 * 60;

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
 * when none does are the journeys that ride tomorrow's trips returned instead. With
 * `tomorrowAsFallback` false, tomorrow's trips compete with the others on arrival time.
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
  tomorrowAsFallback = true,
): Journey[] {
  const otherDays: ServiceDay[] = [
    { offset: -previousDayLength, services: days.yesterday },
    { offset: dayLength, services: days.tomorrow ?? new Set(), ...(tomorrowAsFallback && { fallback: true }) },
  ].filter((day) => day.services.size > 0);
  if (days.today.size === 0 && otherDays.length === 0) return [];
  return router.plan({ ...query, services: days.today, otherDays });
}

const ridesNextDay = (journey: Journey) =>
  journey.legs.some((leg) => leg.type === "ride" && (leg.dayOffset ?? 0) > 0);

const firstBoarding = (journey: Journey) => journey.legs.find((leg) => leg.type === "ride")?.depart ?? journey.depart;

/** The longest wait between two legs once the first vehicle is boarded; 0 when there is none. */
export function longestWait(journey: Journey): number {
  const { legs } = journey;
  let wait = 0;
  let boarded = false;
  for (let i = 0; i < legs.length; i++) {
    if (boarded) wait = Math.max(wait, legs[i].depart - legs[i - 1].arrive);
    if (legs[i].type === "ride") boarded = true;
  }
  return wait;
}

/**
 * The journeys that no other one beats on arrival time, number of transfers and boarding time
 * of the first vehicle (later is better), fewest transfers first and then earliest arrival.
 * Of journeys that tie on all three, the first in the input is kept.
 */
export function paretoJourneys(journeys: Journey[]): Journey[] {
  const byArrival = [...journeys].sort(
    (a, b) => a.arrive - b.arrive || a.transfers - b.transfers || firstBoarding(b) - firstBoarding(a),
  );
  const front: Journey[] = [];
  for (const journey of byArrival) {
    // Everything already kept arrives no later, so it beats this one if it is as good on the other two.
    const beaten = front.some(
      (kept) => kept.transfers <= journey.transfers && firstBoarding(kept) >= firstBoarding(journey),
    );
    if (!beaten) front.push(journey);
  }
  return front.sort((a, b) => a.transfers - b.transfers || a.arrive - b.arrive);
}

/** What withLaterDepartures asks its planner for. */
export interface LaterPlan {
  departAt: number;
  /** Only journeys that arrive before this are wanted. */
  arriveBefore: number;
  /** Whether the next service day's trips may be ridden; when they may, they are not a fallback. */
  nextDay: boolean;
}

/**
 * Adds to `journeys` (planned from `departAt`) the ones that leave later, when some journey
 * waits longer than LONG_WAIT_SECONDS between two vehicles: e.g. the last train of the night,
 * six hours at a station, then the first subte of the morning. `plan` runs once more, from late
 * enough that the same connection would leave LONG_WAIT_SECONDS of waiting at most: that
 * journey's first boarding plus the rest of its wait. Of what it finds, only the journeys that
 * arrive no later than the waiting one plus that delay are wanted (leaving an hour later to
 * arrive two hours later is no help), which keeps the second run short.
 *
 * Every journey keeps `departAt` as its `depart`, and only the ones that no other beats are
 * kept (see paretoJourneys): one that leaves later and arrives as early replaces the one that waits.
 *
 * The second run rides the next day's trips only when `journeys` already do. Tomorrow is a
 * fallback day: a later departure must not bring in its trips while today's get there.
 */
export function withLaterDepartures(
  journeys: Journey[],
  departAt: number,
  plan: (request: LaterPlan) => Journey[],
): Journey[] {
  let later = Number.POSITIVE_INFINITY;
  let arriveBefore = Number.NEGATIVE_INFINITY;
  for (const journey of journeys) {
    const delay = longestWait(journey) - LONG_WAIT_SECONDS;
    if (delay <= 0) continue;
    later = Math.min(later, firstBoarding(journey) + delay);
    arriveBefore = Math.max(arriveBefore, journey.arrive + delay + 1);
  }
  if (later === Number.POSITIVE_INFINITY) return journeys;
  const extra = plan({ departAt: later, arriveBefore, nextDay: journeys.some(ridesNextDay) }).map((journey) => ({
    ...journey,
    depart: departAt,
  }));
  return extra.length > 0 ? paretoJourneys([...journeys, ...extra]) : journeys;
}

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
 * single run (see planAcrossServiceDays), and once more from a later departure when a journey
 * waits long between two vehicles (see withLaterDepartures).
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
  const days = { today: servicesOn(today), yesterday: servicesOn(yesterday), tomorrow: servicesOn(tomorrow) };
  const previousDayLength = Math.round((dayStart - serviceDayStart(yesterday, timeZone)) / 1000);
  const dayLength = Math.round((serviceDayStart(tomorrow, timeZone) - dayStart) / 1000);
  const first = planAcrossServiceDays(router, { ...request, departAt }, days, previousDayLength, dayLength);
  const journeys = withLaterDepartures(first, departAt, (later) =>
    planAcrossServiceDays(
      router,
      { ...request, departAt: later.departAt, arriveBefore: later.arriveBefore },
      later.nextDay ? days : { ...days, tomorrow: undefined },
      previousDayLength,
      dayLength,
      false,
    ),
  );

  return journeys.some(ridesNextDay)
    ? { journeys, dayStart, nextDay: true, serviceDate: tomorrow }
    : { journeys, dayStart, nextDay: false, serviceDate: today };
}
