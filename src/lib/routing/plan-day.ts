import type { Calendar, CalendarDate } from "@/lib/model/types";
import { activeServicesOn } from "@/lib/schedule/departures";
import { DEFAULT_TIME_ZONE, addDays, serviceDayStart, zonedCivilDate, type CivilDate } from "@/lib/schedule/time";
import type { Journey, Leg, PlanQuery, Router } from "./types";

const DAY_SECONDS = 86_400;

/** Service ids of the two service days whose trips can be on the road at a given moment. */
export interface ServiceDays {
  /** Services running on the service day that the query's `departAt` counts from. */
  today: Set<string>;
  /** Services running on the day before: its trips that run past 24:00 are still on the road after midnight. */
  yesterday: Set<string>;
}

/** The same journey with every time (journey and legs) moved by `delta` seconds. */
export function shiftJourney(journey: Journey, delta: number): Journey {
  return {
    ...journey,
    depart: journey.depart + delta,
    arrive: journey.arrive + delta,
    legs: journey.legs.map((leg): Leg => ({ ...leg, depart: leg.depart + delta, arrive: leg.arrive + delta })),
  };
}

const firstBoarding = (j: Journey) => j.legs.find((l) => l.type === "ride")?.depart ?? j.depart;

/**
 * The journeys that no other journey beats on both arrival time and number of transfers,
 * fewest transfers first (the order `Router.plan` uses). Of two journeys that tie on both,
 * the one that boards later is kept (less waiting), then the one that comes first in the input.
 */
export function paretoJourneys(journeys: Journey[]): Journey[] {
  const byArrival = [...journeys].sort(
    (a, b) => a.arrive - b.arrive || a.transfers - b.transfers || firstBoarding(b) - firstBoarding(a),
  );
  const front: Journey[] = [];
  let fewest = Number.POSITIVE_INFINITY;
  for (const journey of byArrival) {
    // Everything already kept arrives no later, so a journey only survives by needing fewer transfers.
    if (journey.transfers < fewest) {
      front.push(journey);
      fewest = journey.transfers;
    }
  }
  return front.sort((a, b) => a.transfers - b.transfers);
}

/**
 * Plans on today's services and on yesterday's, and merges both into one Pareto set.
 *
 * `query.departAt` counts seconds from the start of today's service day. Trips of yesterday's
 * services that run past 24:00 (24:30, 25:10...) are still on the road after midnight, so
 * they are planned as a second query whose clock is a day ahead (`departAt + previousDayLength`);
 * its journeys are moved back by the same amount to share today's timeline. `query.services`
 * is ignored (the services come from `days`); `allowedRoutes` and `maxTransfers` apply to both runs.
 *
 * Each run sees a single day, so an itinerary that rides one of yesterday's trips and then
 * transfers to one of today's is not found.
 *
 * `previousDayLength` is the seconds from the start of yesterday's service day to the start of
 * today's: 86400, except around a DST change (see serviceDayStart).
 */
export function planAcrossServiceDays(
  router: Router,
  query: Omit<PlanQuery, "services">,
  days: ServiceDays,
  previousDayLength = DAY_SECONDS,
): Journey[] {
  const today = days.today.size > 0 ? router.plan({ ...query, services: days.today }) : [];
  const yesterday =
    days.yesterday.size > 0
      ? router
          .plan({ ...query, departAt: query.departAt + previousDayLength, services: days.yesterday })
          .map((journey) => shiftJourney(journey, -previousDayLength))
      : [];
  return paretoJourneys([...today, ...yesterday]);
}

export interface DatedJourneys {
  journeys: Journey[];
  /** Instant (ms) that the seconds in `journeys` count from: the start of the departure's service day. */
  dayStart: number;
  /**
   * True when nothing was left on the departure's service day from the departure on, and
   * `journeys` are the first ones of the following service day instead.
   */
  nextDay: boolean;
  /** Date of the service day the journeys were planned on: the departure's, or the following one when `nextDay`. */
  serviceDate: CivilDate;
}

/**
 * Journeys for someone ready to leave at the instant `departureMs`. The service day, its
 * services (calendar and exceptions) and the day before are worked out in the agency's
 * `timeZone`, and the length of the previous day is measured rather than assumed, so a DST
 * change does not shift yesterday's night trips by an hour.
 *
 * When that finds no journey at all (the last trip of the day has left), it plans once more on
 * the following service day only, and flags the result with `nextDay`. That run keeps the real
 * departure instant on the next day's clock (a negative time) instead of starting at its 00:00:
 * no trip of a service day leaves before its start, so it boards the same first trips, and on a
 * spring-forward day, whose service day starts an hour before local midnight, it cannot offer a
 * trip that left before the departure.
 *
 * Times in the result are seconds from `dayStart`, also for a next-day result (they run past
 * 86400): `dayStart + seconds * 1000` is the instant.
 */
export function planJourneysAt(
  router: Router,
  schedule: { calendars: Calendar[]; calendarDates: CalendarDate[] },
  request: Omit<PlanQuery, "departAt" | "services">,
  departureMs: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): DatedJourneys {
  const today = zonedCivilDate(departureMs, timeZone);
  const yesterday = addDays(today, -1);
  const dayStart = serviceDayStart(today, timeZone);
  const servicesOn = (day: CivilDate) => activeServicesOn(day, schedule.calendars, schedule.calendarDates);
  const departAt = Math.floor((departureMs - dayStart) / 1000);
  const journeys = planAcrossServiceDays(
    router,
    { ...request, departAt },
    { today: servicesOn(today), yesterday: servicesOn(yesterday) },
    Math.round((dayStart - serviceDayStart(yesterday, timeZone)) / 1000),
  );
  if (journeys.length > 0) return { journeys, dayStart, nextDay: false, serviceDate: today };

  const tomorrow = addDays(today, 1);
  const services = servicesOn(tomorrow);
  const dayLength = Math.round((serviceDayStart(tomorrow, timeZone) - dayStart) / 1000);
  const next =
    services.size > 0
      ? router
          .plan({ ...request, departAt: departAt - dayLength, services })
          .map((journey) => shiftJourney(journey, dayLength))
      : [];
  return next.length > 0
    ? { journeys: next, dayStart, nextDay: true, serviceDate: tomorrow }
    : { journeys: [], dayStart, nextDay: false, serviceDate: today };
}
