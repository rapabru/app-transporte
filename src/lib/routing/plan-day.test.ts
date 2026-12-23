import { describe, expect, it } from "vitest";
import type { Calendar, CalendarDate } from "@/lib/model/types";
import { dayDifference, formatClock, zonedTimeToMs } from "@/lib/schedule/time";
import {
  LONG_WAIT_SECONDS,
  longestWait,
  paretoJourneys,
  planAcrossServiceDays,
  planJourneysAt,
  withLaterDepartures,
  type LaterPlan,
} from "./plan-day";
import { createRouter } from "./raptor";
import type { Journey, Leg, PlanQuery, Router, RoutingBundle } from "./types";

const t = (h: number, m = 0) => h * 3600 + m * 60;
const DAY = 86_400;
const BA = "America/Argentina/Buenos_Aires";
const NY = "America/New_York";
// Instants are spelled in UTC (or through `ba`, a fixed UTC-3), so the suite does not depend on the host TZ.
const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);
const ba = (y: number, mo: number, d: number, h = 0, mi = 0) => utc(y, mo, d, h + 3, mi);

// Stops 1.1 km apart on a line, so no walking links form between them.
const coords: Record<string, [number, number]> = { A: [-58, -34.5], B: [-58, -34.51], C: [-58, -34.52] };
const ids = Object.keys(coords);
const ix = (id: string) => ids.indexOf(id);

// "Y" is yesterday's service and "T" today's. Times past 24:00 are the small hours of the next day.
const bundle: RoutingBundle = {
  region: "amba",
  stopIds: ids,
  stopCoords: ids.map((id) => coords[id]),
  patterns: [
    // Night bus of yesterday's service, A -> B at 00:30 and 01:10 after midnight.
    { routeId: "NIGHT1", stops: [ix("A"), ix("B")], trips: [
      { serviceId: "Y", times: [t(24, 30), t(24, 40)] },
      { serviceId: "Y", times: [t(25, 10), t(25, 20)] },
    ] },
    // Connects at B: leaves 24:45, five minutes after NIGHT1's first trip gets in.
    { routeId: "NIGHT2", stops: [ix("B"), ix("C")], trips: [{ serviceId: "Y", times: [t(24, 45), t(24, 55)] }] },
    // Direct morning service of today.
    { routeId: "MORNING", stops: [ix("A"), ix("C")], trips: [{ serviceId: "T", times: [t(5, 30), t(6, 0)] }] },
    // Services that only some tests switch on.
    { routeId: "EARLY", stops: [ix("A"), ix("C")], trips: [{ serviceId: "T2", times: [t(0, 20), t(0, 50)] }] },
    { routeId: "TODAYX", stops: [ix("A"), ix("C")], trips: [{ serviceId: "T3", times: [t(0, 15), t(0, 50)] }] },
    { routeId: "NIGHTX", stops: [ix("A"), ix("C")], trips: [{ serviceId: "Y3", times: [t(24, 30), t(24, 50)] }] },
  ],
};

const router = createRouter(bundle);
const base = { from: "A", to: "B", departAt: t(0, 10) };
const toC = { ...base, to: "C" };
const days = { today: new Set(["T"]), yesterday: new Set(["Y"]) };
const summary = (journeys: Journey[]) => journeys.map((j) => [j.transfers, j.arrive]);

describe("planAcrossServiceDays", () => {
  it("finds a night trip of yesterday's service that today's services alone miss", () => {
    expect(router.plan({ ...base, services: days.today })).toEqual([]);
    const journeys = planAcrossServiceDays(router, base, days);
    expect(journeys).toHaveLength(1);
    expect(journeys[0]).toMatchObject({ transfers: 0, arrive: t(0, 40) });
  });

  it("moves every time of yesterday's journey back by a day", () => {
    const [journey] = planAcrossServiceDays(router, base, days);
    expect(journey.depart).toBe(t(0, 10));
    expect(journey.legs).toEqual([
      { type: "ride", routeId: "NIGHT1", fromStop: "A", toStop: "B", stops: ["A", "B"], depart: t(0, 30), arrive: t(0, 40), dayOffset: -DAY },
    ]);
  });

  it("boards the next night trip once the first has left", () => {
    const [journey] = planAcrossServiceDays(router, { ...base, departAt: t(0, 35) }, days);
    expect(journey.legs[0]).toMatchObject({ depart: t(1, 10), arrive: t(1, 20) });
  });

  it("offers nothing when every night trip has already left", () => {
    expect(planAcrossServiceDays(router, { ...base, departAt: t(1, 30) }, days)).toEqual([]);
  });

  it("keeps a night journey with a transfer next to a slower direct one", () => {
    const journeys = planAcrossServiceDays(router, toC, days);
    expect(summary(journeys)).toEqual([
      [0, t(6, 0)], // MORNING, direct
      [1, t(0, 55)], // NIGHT1 then NIGHT2, shifted from 24:55
    ]);
    expect(journeys[1].legs).toEqual([
      { type: "ride", routeId: "NIGHT1", fromStop: "A", toStop: "B", stops: ["A", "B"], depart: t(0, 30), arrive: t(0, 40), dayOffset: -DAY },
      { type: "ride", routeId: "NIGHT2", fromStop: "B", toStop: "C", stops: ["B", "C"], depart: t(0, 45), arrive: t(0, 55), dayOffset: -DAY },
    ]);
  });

  it("drops a night journey that one of today's trips beats on both counts", () => {
    const journeys = planAcrossServiceDays(router, toC, { today: new Set(["T", "T2"]), yesterday: days.yesterday });
    expect(summary(journeys)).toEqual([[0, t(0, 50)]]);
    expect(journeys[0].legs[0]).toMatchObject({ routeId: "EARLY" });
  });

  it("keeps a single journey when both days tie, the one that boards later", () => {
    // TODAYX boards at 00:15, NIGHTX (yesterday's, shifted) at 00:30; both arrive at 00:50 direct.
    const journeys = planAcrossServiceDays(router, toC, { today: new Set(["T3"]), yesterday: new Set(["Y3"]) });
    expect(summary(journeys)).toEqual([[0, t(0, 50)]]);
    expect(journeys[0].legs[0]).toMatchObject({ routeId: "NIGHTX", depart: t(0, 30), dayOffset: -DAY });
  });

  it("applies allowedRoutes to every day", () => {
    const night = planAcrossServiceDays(router, { ...toC, allowedRoutes: new Set(["NIGHT1", "NIGHT2"]) }, days);
    expect(summary(night)).toEqual([[1, t(0, 55)]]);
    const morning = planAcrossServiceDays(router, { ...toC, allowedRoutes: new Set(["MORNING"]) }, days);
    expect(summary(morning)).toEqual([[0, t(6, 0)]]);
    expect(planAcrossServiceDays(router, { ...toC, allowedRoutes: new Set(["NIGHT1"]) }, days)).toEqual([]);
    expect(planAcrossServiceDays(router, { ...toC, allowedRoutes: new Set() }, days)).toEqual([]);
  });

  it("applies maxTransfers to every day", () => {
    expect(summary(planAcrossServiceDays(router, { ...toC, maxTransfers: 0 }, days))).toEqual([[0, t(6, 0)]]);
    expect(planAcrossServiceDays(router, { ...toC, maxTransfers: 1 }, days).map((j) => j.transfers)).toEqual([0, 1]);
  });

  it("measures yesterday with the length it is given, for a day of 23 or 25 hours", () => {
    const stops: [number, number][] = [[-58, -34.5], [-58, -34.51]];
    const long = createRouter({
      region: "amba",
      stopIds: ["A", "B"],
      stopCoords: stops,
      patterns: [{ routeId: "N", stops: [0, 1], trips: [
        { serviceId: "Y", times: [t(25, 5), t(25, 15)] },
        { serviceId: "Y", times: [t(25, 30), t(25, 40)] },
      ] }],
    });
    const only = { today: new Set<string>(), yesterday: new Set(["Y"]) };
    const leg = (length?: number) => planAcrossServiceDays(long, base, only, length)[0].legs[0];
    // 24 h: 00:10 is 24:10 on yesterday's clock, so the 25:05 trip is next; shifted back by 24 h it is 01:05.
    expect(leg()).toMatchObject({ depart: t(1, 5), arrive: t(1, 15) });
    // 25 h: 00:10 is 25:10, the 25:05 trip has left and 25:30 is next; shifted back by 25 h it is 00:30.
    expect(leg(DAY + 3600)).toMatchObject({ depart: t(0, 30), arrive: t(0, 40) });
    // 23 h: 00:10 is 23:10 on yesterday's clock, so 25:05 is next; shifted back by 23 h it is 02:05.
    expect(leg(DAY - 3600)).toMatchObject({ depart: t(2, 5), arrive: t(2, 15) });
  });

  it("runs the router once, with each day on its own offset", () => {
    const calls: PlanQuery[] = [];
    const spy: Router = {
      plan: (q) => {
        calls.push(q);
        return router.plan(q);
      },
    };
    const tomorrow = new Set(["T2"]);
    planAcrossServiceDays(spy, toC, { ...days, tomorrow }, DAY + 3600, DAY - 3600);
    expect(calls).toEqual([
      {
        ...toC,
        services: days.today,
        otherDays: [
          { offset: -(DAY + 3600), services: days.yesterday },
          { offset: DAY - 3600, services: tomorrow, fallback: true },
        ],
      },
    ]);

    calls.length = 0;
    planAcrossServiceDays(spy, toC, { today: days.today, yesterday: new Set(), tomorrow: new Set() });
    expect(calls.map((c) => c.otherDays)).toEqual([[]]);

    calls.length = 0;
    planAcrossServiceDays(spy, toC, { today: new Set(), yesterday: days.yesterday });
    expect(calls.map((c) => [c.services.size, c.otherDays])).toEqual([[0, [{ offset: -DAY, services: days.yesterday }]]]);

    calls.length = 0;
    expect(planAcrossServiceDays(spy, toC, { today: new Set(), yesterday: new Set(), tomorrow: new Set() })).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("ignores query.services and query.otherDays, and does not touch the query it is given", () => {
    const query = { ...toC, services: new Set(["nothing"]), otherDays: [{ offset: 0, services: new Set(["T2"]) }] };
    const copy = { ...query };
    expect(summary(planAcrossServiceDays(router, query, days))).toEqual([[0, t(6, 0)], [1, t(0, 55)]]);
    expect(query).toEqual(copy);
  });

  it("returns nothing for unknown or identical stops", () => {
    expect(planAcrossServiceDays(router, { ...base, to: "nope" }, days)).toEqual([]);
    expect(planAcrossServiceDays(router, { ...base, to: "A" }, days)).toEqual([]);
  });
});

describe("later departures", () => {
  const ride = (routeId: string, depart: number, arrive: number, dayOffset?: number): Leg => ({
    type: "ride",
    routeId,
    fromStop: "x",
    toStop: "y",
    stops: ["x", "y"],
    depart,
    arrive,
    ...(dayOffset !== undefined && { dayOffset }),
  });
  const walk = (depart: number, arrive: number): Leg => ({ type: "walk", fromStop: "x", toStop: "y", depart, arrive });
  const journey = (departAt: number, ...legs: Leg[]): Journey => ({
    depart: departAt,
    arrive: legs[legs.length - 1].arrive,
    transfers: legs.filter((leg) => leg.type === "ride").length - 1,
    legs,
  });

  it("measures the longest wait between vehicles, not the one before the first", () => {
    expect(longestWait(journey(t(22), walk(t(22), t(22, 5)), ride("R", t(23), t(23, 30))))).toBe(0);
    const night = journey(t(22), ride("R", t(22, 17), t(23, 27)), walk(t(23, 27), t(23, 31)), ride("C", t(29, 30), t(29, 42), DAY));
    expect(longestWait(night)).toBe(t(29, 30) - t(23, 31));
  });

  it("keeps a journey that boards later even when it arrives later, and drops one beaten on all counts", () => {
    const waits = journey(t(22), ride("R", t(22, 17), t(23, 27)), ride("C", t(29, 30), t(29, 42), DAY));
    const morning = journey(t(22), ride("R", t(28, 23), t(29, 33), DAY), ride("C", t(29, 42), t(29, 55), DAY));
    const slower = journey(t(22), ride("R", t(28, 0), t(29, 33), DAY), ride("C", t(29, 42), t(29, 55), DAY));
    const direct = journey(t(22), ride("D", t(28), t(30)));
    expect(paretoJourneys([morning, slower, direct, waits])).toEqual([direct, waits, morning]);
  });

  it("keeps the one that boards later of two that arrive together, and the first of two equal ones", () => {
    const early = journey(t(8), ride("A", t(8), t(9)));
    const late = journey(t(8), ride("B", t(8, 30), t(9)));
    expect(paretoJourneys([early, late])).toEqual([late]);
    expect(paretoJourneys([late, { ...late }])).toEqual([late]);
  });

  it("plans again only after a wait of more than an hour, leaving late enough for an hour's wait", () => {
    const calls: LaterPlan[] = [];
    const plan = (request: LaterPlan) => {
      calls.push(request);
      return [journey(request.departAt, ride("R", t(28, 23), t(29, 33), DAY), ride("C", t(29, 42), t(29, 55), DAY))];
    };
    const short = [journey(t(22), ride("R", t(22, 17), t(23)), ride("C", t(24), t(24, 30), DAY))];
    expect(withLaterDepartures(short, t(22), plan)).toBe(short);
    expect(calls).toEqual([]);

    const night = [journey(t(22), ride("R", t(22, 17), t(23, 27)), ride("C", t(29, 30), t(29, 42), DAY))];
    const result = withLaterDepartures(night, t(22), plan);
    // Six hours and three minutes of waiting: leave five hours and three minutes later, and arrive no later than that either.
    const delay = t(29, 30) - t(23, 27) - LONG_WAIT_SECONDS;
    expect(calls).toEqual([{ departAt: t(22, 17) + delay, arriveBefore: t(29, 42) + delay + 1, nextDay: true }]);
    expect(result.map((j) => [j.depart, j.arrive])).toEqual([[t(22), t(29, 42)], [t(22), t(29, 55)]]);
  });

  it("does not ask for the next day's trips when today's get there", () => {
    const today = [journey(t(22), ride("R", t(22), t(22, 30)), ride("N", t(25), t(25, 30)))];
    const calls: LaterPlan[] = [];
    const sameDay = (request: LaterPlan) => {
      calls.push(request);
      return [journey(request.departAt, ride("M", t(26), t(27)))];
    };
    expect(withLaterDepartures(today, t(22), sameDay).map((j) => j.legs[0])).toEqual([ride("M", t(26), t(27)), today[0].legs[0]]);
    expect(calls.map((c) => c.nextDay)).toEqual([false]);
  });
});

describe("planJourneysAt", () => {
  // Monday to Friday service. Its night bus leaves A at 24:30 (00:30 the next morning) and the
  // morning bus at 05:30; both reach B ten minutes later.
  const lab: Calendar = {
    serviceId: "LAB",
    days: [true, true, true, true, true, false, false],
    start: "20260101",
    end: "20261231",
  };
  const stops: [number, number][] = [[-58, -34.5], [-58, -34.51]];
  const weekdayRouter = createRouter({
    region: "amba",
    stopIds: ["A", "B"],
    stopCoords: stops,
    patterns: [
      { routeId: "NIGHT", stops: [0, 1], trips: [{ serviceId: "LAB", times: [t(24, 30), t(24, 40)] }] },
      { routeId: "MORNING", stops: [0, 1], trips: [{ serviceId: "LAB", times: [t(5, 30), t(5, 40)] }] },
    ],
  });
  const request = { from: "A", to: "B" };
  const schedule = (calendarDates: CalendarDate[] = []) => ({ calendars: [lab], calendarDates });

  it("takes the night trip of yesterday's service after midnight", () => {
    const tuesday = ba(2026, 10, 13, 0, 10);
    const { journeys, dayStart } = planJourneysAt(weekdayRouter, schedule(), request, tuesday);
    expect(dayStart).toBe(ba(2026, 10, 13));
    expect(summary(journeys)).toEqual([[0, t(0, 40)]]);
    expect(formatClock(dayStart + journeys[0].arrive * 1000, BA)).toBe("00:40");
  });

  it("uses the exceptions of the previous day", () => {
    // Monday the 12th is a holiday with no LAB service, so there is no night bus on Tuesday's small hours.
    const holiday: CalendarDate[] = [{ serviceId: "LAB", date: "20261012", exceptionType: 2 }];
    const { journeys } = planJourneysAt(weekdayRouter, schedule(holiday), request, ba(2026, 10, 13, 0, 10), BA);
    expect(summary(journeys)).toEqual([[0, t(5, 40)]]);
  });

  it("does not take a night trip from a day whose service did not run", () => {
    // Monday 00:10: the previous day is Sunday, when LAB does not run.
    const { journeys } = planJourneysAt(weekdayRouter, schedule(), request, ba(2026, 10, 12, 0, 10), BA);
    expect(summary(journeys)).toEqual([[0, t(5, 40)]]);
  });

  it("works out the day in the zone it is given", () => {
    // Monday 02:30 UTC: Sunday 23:30 in Buenos Aires (no service Sunday or Saturday), so the
    // first bus of Monday morning, as a next-day result...
    const instant = utc(2026, 10, 12, 2, 30);
    const buenosAires = planJourneysAt(weekdayRouter, schedule(), request, instant, BA);
    expect(buenosAires.nextDay).toBe(true);
    expect(summary(buenosAires.journeys)).toEqual([[0, t(29, 40)]]);
    // ...and Monday 11:30 in Tokyo, where today's night bus is the next trip, after midnight (+1).
    const tokyo = planJourneysAt(weekdayRouter, schedule(), request, instant, "Asia/Tokyo");
    expect(tokyo.dayStart).toBe(utc(2026, 10, 11, 15));
    expect(tokyo.nextDay).toBe(false);
    expect(summary(tokyo.journeys)).toEqual([[0, t(24, 40)]]);
    expect(formatClock(tokyo.dayStart + tokyo.journeys[0].arrive * 1000, "Asia/Tokyo")).toBe("00:40");
  });

  describe("national holidays on a projected calendar", () => {
    // Expired feeds are projected (calendars marked `projected`): on a holiday they run their Sunday.
    const projected = (serviceId: string, days: Calendar["days"]): Calendar => ({
      serviceId,
      days,
      start: "19700101",
      end: "20991231",
      projected: true,
    });
    const week = {
      calendars: [
        projected("LAB", [true, true, true, true, true, false, false]),
        projected("DOM", [false, false, false, false, false, false, true]),
      ],
      calendarDates: [],
    };
    // Weekdays: a bus every hour from 05:30 and a night bus at 24:30. Sundays: 07:15 and 24:50.
    const holidayRouter = createRouter({
      region: "amba",
      stopIds: ["A", "B"],
      stopCoords: stops,
      patterns: [
        { routeId: "LAB-DAY", stops: [0, 1], trips: [5, 6, 7, 8].map((h) => ({ serviceId: "LAB", times: [t(h, 30), t(h, 40)] })) },
        { routeId: "LAB-NIGHT", stops: [0, 1], trips: [{ serviceId: "LAB", times: [t(24, 30), t(24, 40)] }] },
        { routeId: "DOM-DAY", stops: [0, 1], trips: [{ serviceId: "DOM", times: [t(7, 15), t(7, 25)] }] },
        { routeId: "DOM-NIGHT", stops: [0, 1], trips: [{ serviceId: "DOM", times: [t(24, 50), t(25, 0)] }] },
      ],
    });
    const routes = (journeys: Journey[]) => journeys.map((j) => j.legs.map((l) => (l.type === "ride" ? l.routeId : "walk")));

    it("plans on Sunday's timetable on a weekday holiday", () => {
      // Monday 17 August 2026 (San Martín), 06:00: no 06:30 weekday bus, the Sunday 07:15 one.
      const { journeys } = planJourneysAt(holidayRouter, week, request, ba(2026, 8, 17, 6), BA);
      expect(routes(journeys)).toEqual([["DOM-DAY"]]);
      expect(summary(journeys)).toEqual([[0, t(7, 25)]]);
      // The Monday after is an ordinary one.
      expect(routes(planJourneysAt(holidayRouter, week, request, ba(2026, 8, 24, 6), BA).journeys)).toEqual([["LAB-DAY"]]);
    });

    it("still takes the weekday night bus of the day before a holiday", () => {
      // Thursday 9 July 2026, 00:10: Wednesday's 24:30 runs; the holiday itself is on Sunday's timetable.
      const { journeys } = planJourneysAt(holidayRouter, week, request, ba(2026, 7, 9, 0, 10), BA);
      expect(routes(journeys)).toEqual([["LAB-NIGHT"]]);
      expect(summary(journeys)).toEqual([[0, t(0, 40)]]);
    });

    it("takes the Sunday night bus of the holiday, not the weekday one", () => {
      // Tuesday 24 November 2026, 00:10, after the Monday holiday (20/11 moved to the 23rd).
      const { journeys } = planJourneysAt(holidayRouter, week, request, ba(2026, 11, 24, 0, 10), BA);
      expect(routes(journeys)).toEqual([["DOM-NIGHT"]]);
      expect(summary(journeys)).toEqual([[0, t(1, 0)]]);
    });

    it("does not touch calendars that are not projected", () => {
      const real = {
        calendars: week.calendars.map((c) => ({ serviceId: c.serviceId, days: c.days, start: c.start, end: c.end })),
        calendarDates: [],
      };
      expect(routes(planJourneysAt(holidayRouter, real, request, ba(2026, 8, 17, 6), BA).journeys)).toEqual([["LAB-DAY"]]);
    });
  });

  describe("after the last trip of the day", () => {
    // Weekdays only: 05:30 and 22:00 from A, ten minutes to B; no night trips.
    const dayRouter = createRouter({
      region: "amba",
      stopIds: ["A", "B"],
      stopCoords: stops,
      patterns: [
        { routeId: "DAY", stops: [0, 1], trips: [5, 22].map((h) => ({ serviceId: "LAB", times: [t(h, h === 5 ? 30 : 0), t(h, h === 5 ? 40 : 10)] })) },
      ],
    });

    for (const zone of [BA, "UTC"]) {
      describe(`in ${zone}`, () => {
        const at = (day: number, hour: number, minute = 0) => zonedTimeToMs({ year: 2026, month: 11, day, hour, minute }, zone);

        it("plans the first trips of the next day and flags them", () => {
          // Wednesday 18 November, 23:00: the 22:00 has left; Thursday's 05:30 is next.
          const departure = at(18, 23);
          const result = planJourneysAt(dayRouter, schedule(), request, departure, zone);
          expect(result.nextDay).toBe(true);
          expect(result.serviceDate).toEqual({ year: 2026, month: 11, day: 19 });
          expect(result.dayStart).toBe(zonedTimeToMs({ year: 2026, month: 11, day: 18 }, zone));
          expect(result.journeys).toHaveLength(1);
          const [journey] = result.journeys;
          // Still on the departure day's timeline: 05:30 of the next day is 29:30.
          expect(journey.depart).toBe(t(23));
          expect(journey.legs).toEqual([
            { type: "ride", routeId: "DAY", fromStop: "A", toStop: "B", stops: ["A", "B"], depart: t(29, 30), arrive: t(29, 40), dayOffset: t(24) },
          ]);
          expect(formatClock(result.dayStart + journey.legs[0].depart * 1000, zone)).toBe("05:30");
          expect(dayDifference(departure, result.dayStart + journey.arrive * 1000, zone)).toBe(1);
        });

        it("changes nothing while a trip of the day is still ahead", () => {
          const result = planJourneysAt(dayRouter, schedule(), request, at(18, 21), zone);
          expect(result).toMatchObject({ nextDay: false, serviceDate: { year: 2026, month: 11, day: 18 } });
          expect(summary(result.journeys)).toEqual([[0, t(22, 10)]]);
        });

        it("finds the morning trip in the small hours without looking at the next day", () => {
          // Thursday 01:30 is already Thursday's service day, whose 05:30 is ahead.
          const result = planJourneysAt(dayRouter, schedule(), request, at(19, 1, 30), zone);
          expect(result).toMatchObject({ nextDay: false, serviceDate: { year: 2026, month: 11, day: 19 } });
          expect(summary(result.journeys)).toEqual([[0, t(5, 40)]]);
        });

        it("looks one day ahead only", () => {
          // Friday 23:00: Saturday has no service, and Monday is not searched.
          const result = planJourneysAt(dayRouter, schedule(), request, at(20, 23), zone);
          expect(result).toMatchObject({ journeys: [], nextDay: false, serviceDate: { year: 2026, month: 11, day: 20 } });
        });

        it("does not move to the next day while a night trip past 24:00 is ahead", () => {
          // Tuesday 23:00: Tuesday's own 24:30 is still ahead.
          const tonight = planJourneysAt(weekdayRouter, schedule(), request, at(17, 23), zone);
          expect(tonight.nextDay).toBe(false);
          expect(summary(tonight.journeys)).toEqual([[0, t(24, 40)]]);
          // Wednesday 00:10: the same trip, as the previous day's, is ahead too.
          const after = planJourneysAt(weekdayRouter, schedule(), request, at(18, 0, 10), zone);
          expect(after.nextDay).toBe(false);
          expect(summary(after.journeys)).toEqual([[0, t(0, 40)]]);
        });
      });
    }

    it("plans the three days in a single run, tomorrow as the fallback", () => {
      const calls: PlanQuery[] = [];
      const spy: Router = {
        plan: (q) => {
          calls.push(q);
          return dayRouter.plan(q);
        },
      };
      // Wednesday 23:00: Tuesday, Wednesday and Thursday all run LAB.
      planJourneysAt(spy, schedule(), request, ba(2026, 11, 18, 23), BA);
      expect(calls).toHaveLength(1);
      expect(calls[0].departAt).toBe(t(23));
      expect([...calls[0].services]).toEqual(["LAB"]);
      expect(calls[0].otherDays!.map((d) => [d.offset, [...d.services], d.fallback ?? false])).toEqual([
        [-DAY, ["LAB"], false],
        [DAY, ["LAB"], true],
      ]);
    });

    it("plans the next day from the departure when its service day starts before it (spring forward)", () => {
      // New York, Saturday 7 March 2026, 23:30 EST. Sunday's service day starts at 23:00 EST
      // (noon minus 12 hours on a 23-hour day), so its 00:15 trip left at 23:15, before the departure.
      const every: Calendar = { ...lab, serviceId: "ALL", days: [true, true, true, true, true, true, true] };
      const router = createRouter({
        region: "amba",
        stopIds: ["A", "B"],
        stopCoords: stops,
        patterns: [{ routeId: "R", stops: [0, 1], trips: [[0, 15], [5, 0]].map(([h, m]) => ({ serviceId: "ALL", times: [t(h, m), t(h, m + 10)] })) }],
      });
      const result = planJourneysAt(router, { calendars: [every], calendarDates: [] }, request, utc(2026, 3, 8, 4, 30), NY);
      expect(result.nextDay).toBe(true);
      expect(result.serviceDate).toEqual({ year: 2026, month: 3, day: 8 });
      expect(result.journeys).toHaveLength(1);
      const leg = result.journeys[0].legs[0];
      expect(formatClock(result.dayStart + leg.depart * 1000, NY)).toBe("05:00");
      expect(result.dayStart + leg.depart * 1000).toBe(utc(2026, 3, 8, 9));
    });
  });

  describe("journeys that change service day", () => {
    // A, B and C 1.1 km apart: no walking between them. Weekdays only (LAB).
    const line: [number, number][] = [[-58, -34.5], [-58, -34.51], [-58, -34.52]];
    const crossRouter = createRouter({
      region: "amba",
      stopIds: ["A", "B", "C"],
      stopCoords: line,
      patterns: [
        // The last bus of the evening to B, and the first train of the morning from B to C.
        { routeId: "LAST", stops: [0, 1], trips: [{ serviceId: "LAB", times: [t(23), t(23, 20)] }] },
        { routeId: "FIRST", stops: [1, 2], trips: [{ serviceId: "LAB", times: [t(5), t(5, 30)] }] },
        // A night bus to B past 24:00, and a bus from B to C just after midnight.
        { routeId: "NIGHT", stops: [0, 1], trips: [{ serviceId: "LAB", times: [t(24, 30), t(24, 40)] }] },
        { routeId: "EARLY", stops: [1, 2], trips: [{ serviceId: "LAB", times: [t(0, 50), t(1)] }] },
      ],
    });
    const toC = { from: "A", to: "C" };
    const routes = (journey: Journey) => journey.legs.map((l) => (l.type === "ride" ? l.routeId : "walk"));

    for (const zone of [BA, "UTC"]) {
      const at = (day: number, hour: number, minute = 0) => zonedTimeToMs({ year: 2026, month: 11, day, hour, minute }, zone);

      it(`rides today's last trip and then tomorrow's first (${zone})`, () => {
        // Wednesday 18 November, 23:30: the 24:30 night bus to B is ahead, but from B only
        // Thursday's 05:00 goes on (Wednesday's 00:50 and 05:00 left long ago).
        const result = planJourneysAt(crossRouter, schedule(), toC, at(18, 23, 30), zone);
        expect(result).toMatchObject({ nextDay: true, serviceDate: { year: 2026, month: 11, day: 19 } });
        expect(result.dayStart).toBe(zonedTimeToMs({ year: 2026, month: 11, day: 18 }, zone));
        expect(result.journeys.map(routes)).toEqual([["NIGHT", "EARLY"]]);
        // Thursday's 00:50 bus is the first ride from B after the night bus, on Wednesday's timeline.
        expect(result.journeys[0].legs).toEqual([
          { type: "ride", routeId: "NIGHT", fromStop: "A", toStop: "B", stops: ["A", "B"], depart: t(24, 30), arrive: t(24, 40) },
          { type: "ride", routeId: "EARLY", fromStop: "B", toStop: "C", stops: ["B", "C"], depart: t(24, 50), arrive: t(25), dayOffset: DAY },
        ]);
        expect(formatClock(result.dayStart + result.journeys[0].arrive * 1000, zone)).toBe("01:00");
      });

      it(`waits overnight at the transfer for tomorrow's first train (${zone})`, () => {
        // Wednesday 22:50 with the night buses left out: the 23:00 to B, then Thursday's 05:00 to C.
        const only = { ...toC, allowedRoutes: new Set(["LAST", "FIRST"]) };
        const result = planJourneysAt(crossRouter, schedule(), only, at(18, 22, 50), zone);
        expect(result).toMatchObject({ nextDay: true, serviceDate: { year: 2026, month: 11, day: 19 } });
        expect(result.journeys[0].legs).toEqual([
          { type: "ride", routeId: "LAST", fromStop: "A", toStop: "B", stops: ["A", "B"], depart: t(23), arrive: t(23, 20) },
          { type: "ride", routeId: "FIRST", fromStop: "B", toStop: "C", stops: ["B", "C"], depart: t(29), arrive: t(29, 30), dayOffset: DAY },
        ]);
        expect(formatClock(result.dayStart + result.journeys[0].legs[1].depart * 1000, zone)).toBe("05:00");
        expect(dayDifference(at(18, 22, 50), result.dayStart + result.journeys[0].arrive * 1000, zone)).toBe(1);
      });

      it(`rides last night's trip and then one of today's (${zone})`, () => {
        // Thursday 00:10: Wednesday's 24:30 night bus to B, then Thursday's own 00:50 to C.
        const result = planJourneysAt(crossRouter, schedule(), toC, at(19, 0, 10), zone);
        expect(result).toMatchObject({ nextDay: false, serviceDate: { year: 2026, month: 11, day: 19 } });
        expect(result.journeys[0].legs).toEqual([
          { type: "ride", routeId: "NIGHT", fromStop: "A", toStop: "B", stops: ["A", "B"], depart: t(0, 30), arrive: t(0, 40), dayOffset: -DAY },
          { type: "ride", routeId: "EARLY", fromStop: "B", toStop: "C", stops: ["B", "C"], depart: t(0, 50), arrive: t(1) },
        ]);
        expect(formatClock(result.dayStart + result.journeys[0].arrive * 1000, zone)).toBe("01:00");
      });
    }

    it("keeps today's journey and leaves out tomorrow's when today still gets there", () => {
      // Wednesday 22:00, with a direct bus to C at 23:30 that arrives at 02:00: slower and later
      // than the night bus plus Thursday's 00:50, but it gets there on Wednesday's trips.
      const withDirect = createRouter({
        region: "amba",
        stopIds: ["A", "B", "C"],
        stopCoords: line,
        patterns: [
          { routeId: "NIGHT", stops: [0, 1], trips: [{ serviceId: "LAB", times: [t(24, 30), t(24, 40)] }] },
          { routeId: "EARLY", stops: [1, 2], trips: [{ serviceId: "LAB", times: [t(0, 50), t(1)] }] },
          { routeId: "SLOW", stops: [0, 2], trips: [{ serviceId: "LAB", times: [t(23, 30), t(26)] }] },
        ],
      });
      const result = planJourneysAt(withDirect, schedule(), toC, ba(2026, 11, 18, 22), BA);
      expect(result).toMatchObject({ nextDay: false, serviceDate: { year: 2026, month: 11, day: 18 } });
      expect(result.journeys.map(routes)).toEqual([["SLOW"]]);
    });

    for (const [label, morning, expected] of [
      // 04:30 makes Thursday's 05:00, as the night journey does: it replaces the one that waits.
      ["replaces the journey that waits the night by one that leaves in the morning and arrives as early", t(4, 30), [["A-B 28:30", "B-C 29:00"]]],
      // 04:45 misses the 05:00 and arrives half an hour later: both are offered.
      ["offers, next to the journey that waits the night, the one that leaves in the morning", t(4, 45), [["A-B 23:00", "B-C 29:00"], ["A-B 28:45", "B-C 29:30"]]],
    ] as const) {
      it(label, () => {
        const r = createRouter({
          region: "amba",
          stopIds: ["A", "B", "C"],
          stopCoords: line,
          patterns: [
            { routeId: "A-B", stops: [0, 1], trips: [morning, t(23)].map((h) => ({ serviceId: "LAB", times: [h, h + t(0, 20)] })) },
            { routeId: "B-C", stops: [1, 2], trips: [t(5), t(5, 30)].map((h) => ({ serviceId: "LAB", times: [h, h + t(0, 30)] })) },
          ],
        });
        const hhmm = (s: number) => `${Math.floor(s / 3600)}:${String((s / 60) % 60).padStart(2, "0")}`;
        const result = planJourneysAt(r, schedule(), toC, ba(2026, 11, 18, 22, 50), BA);
        expect(result.nextDay).toBe(true);
        expect(result.journeys.map((j) => j.legs.map((l) => `${l.type === "ride" && l.routeId} ${hhmm(l.depart)}`))).toEqual(expected);
        expect(result.journeys.every((j) => j.depart === t(22, 50))).toBe(true);
      });
    }

    it("counts tomorrow from the start of its service day on a 25-hour day (fall back)", () => {
      // New York, Saturday 31 October 2026, 22:50 EDT. Sunday's service day starts at 01:00 EDT
      // (noon minus 12 hours on a 25-hour day), so its 05:00 is 05:00 EST, 10:00 UTC.
      const every: Calendar = { ...lab, serviceId: "LAB", days: [true, true, true, true, true, true, true] };
      const only = { ...toC, allowedRoutes: new Set(["LAST", "FIRST"]) };
      const result = planJourneysAt(crossRouter, { calendars: [every], calendarDates: [] }, only, utc(2026, 11, 1, 2, 50), NY);
      expect(result).toMatchObject({ nextDay: true, serviceDate: { year: 2026, month: 11, day: 1 } });
      const [, first] = result.journeys[0].legs;
      expect(first).toMatchObject({ routeId: "FIRST", dayOffset: DAY + 3600 });
      expect(result.dayStart + first.depart * 1000).toBe(utc(2026, 11, 1, 10));
      expect(formatClock(result.dayStart + first.depart * 1000, NY)).toBe("05:00");
    });
  });

  describe("days the clocks change", () => {
    const every: Calendar = { ...lab, serviceId: "ALL", days: [true, true, true, true, true, true, true] };
    const nightRouter = createRouter({
      region: "amba",
      stopIds: ["A", "B"],
      stopCoords: stops,
      patterns: [{ routeId: "NIGHT", stops: [0, 1], trips: [{ serviceId: "ALL", times: [t(24, 45), t(24, 55)] }] }],
    });
    const nightSchedule = { calendars: [every], calendarDates: [] };

    it("keeps yesterday's night trip on a 23-hour day (spring forward)", () => {
      // New York, Mar 8 2026, 00:30 EST. The service day began at 23:00 EST on the 7th and the
      // previous one lasted 23 hours, so 24:45 of Mar 7 is 00:45 on the wall, still ahead.
      const { journeys, dayStart } = planJourneysAt(nightRouter, nightSchedule, request, utc(2026, 3, 8, 5, 30), NY);
      expect(dayStart).toBe(utc(2026, 3, 8, 4));
      expect(journeys).toHaveLength(1);
      expect(journeys[0].legs[0]).toMatchObject({ depart: t(1, 45), arrive: t(1, 55) });
      expect(formatClock(dayStart + journeys[0].legs[0].depart * 1000, NY)).toBe("00:45");
      expect(formatClock(dayStart + journeys[0].arrive * 1000, NY)).toBe("00:55");
    });

    it("handles a service day that starts after local midnight on a 25-hour day (fall back)", () => {
      // New York, Nov 1 2026, 00:30 EDT. The service day starts at 01:00 EDT, so "now" is 30
      // minutes before its start (departAt is negative) and the previous day lasted 25 hours.
      const { journeys, dayStart } = planJourneysAt(nightRouter, nightSchedule, request, utc(2026, 11, 1, 4, 30), NY);
      expect(dayStart).toBe(utc(2026, 11, 1, 5));
      expect(journeys).toHaveLength(1);
      expect(journeys[0].legs[0]).toMatchObject({ depart: -t(0, 15), arrive: -t(0, 5) });
      expect(formatClock(dayStart + journeys[0].legs[0].depart * 1000, NY)).toBe("00:45");
      expect(formatClock(dayStart + journeys[0].arrive * 1000, NY)).toBe("00:55");
    });
  });
});
