import { describe, expect, it } from "vitest";
import { dayNotices, durationText, journeyDays, journeyTags, leaveTime, minutesBetween, transfersLabel, walkMinutes } from "./journey-text";
import type { DatedJourneys } from "./plan-day";
import type { Journey, Leg } from "./types";

const t = (h: number, m = 0) => h * 3600 + m * 60;
const DAY = 86_400;
const BA = "America/Argentina/Buenos_Aires";
// Wednesday 2 December 2026, 00:00 in Buenos Aires (UTC-3).
const WEDNESDAY = Date.UTC(2026, 11, 2, 3);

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
const journey = (...legs: Leg[]): Journey => ({
  depart: t(22),
  arrive: legs[legs.length - 1].arrive,
  transfers: legs.filter((leg) => leg.type === "ride").length - 1,
  legs,
});

const routes = new Map([
  ["roca", { mode: "tren" as const, shortName: "Roca", longName: "" }],
  ["c", { mode: "subte" as const, shortName: "C", longName: "" }],
  ["60", { mode: "colectivo" as const, shortName: "60", longName: "" }],
]);

// The 22:17 Roca and Thursday's first C, and Thursday's 04:23 Roca and the 05:42 C.
const waits = journey(ride("roca", t(22, 17), t(23, 27)), walk(t(23, 27), t(23, 31)), ride("c", t(29, 30), t(29, 42), DAY));
const morning = journey(ride("roca", t(28, 23), t(29, 33), DAY), walk(t(29, 33), t(29, 37)), ride("c", t(29, 42), t(29, 55), DAY));
const tonight = journey(ride("60", t(22, 10), t(23)));

const result = (journeys: Journey[]): DatedJourneys => ({
  journeys,
  dayStart: WEDNESDAY,
  nextDay: journeys.some((j) => journeyDays(j) !== "same"),
  serviceDate: { year: 2026, month: 12, day: 3 },
});

describe("transfersLabel", () => {
  it("spells out the transfers, singular and plural", () => {
    expect([0, 1, 2, 3].map(transfersLabel)).toEqual(["directo", "1 combinación", "2 combinaciones", "3 combinaciones"]);
  });
});

describe("journeyTags", () => {
  const at = (transfers: number, arrive: number): Journey => ({ depart: 0, arrive, transfers, legs: [] });

  it("tags nothing when there is a single journey", () => {
    expect(journeyTags([at(0, t(9))])).toEqual([null]);
    expect(journeyTags([])).toEqual([]);
  });

  it("tags the fastest and the one with fewest transfers, and nothing in between", () => {
    expect(journeyTags([at(0, t(10)), at(1, t(9, 30)), at(2, t(9))])).toEqual(["menos combinaciones", null, "más rápido"]);
  });

  it("tags as leaving later a journey that another beats on arrival and transfers", () => {
    expect(journeyTags([waits, morning])).toEqual(["más rápido", "sale más tarde"]);
    expect(journeyTags([at(0, t(10)), at(1, t(9)), at(1, t(9, 20))])).toEqual(["menos combinaciones", "más rápido", "sale más tarde"]);
  });
});

describe("journeyDays", () => {
  it("tells a journey of the day, one that goes on tomorrow and one that leaves tomorrow apart", () => {
    expect(journeyDays(tonight)).toBe("same");
    expect(journeyDays(waits)).toBe("continues");
    expect(journeyDays(morning)).toBe("next");
    // Last night's trip is not the next day.
    expect(journeyDays(journey(ride("60", t(0, 30), t(0, 50), -DAY)))).toBe("same");
    expect(journeyDays(journey(walk(t(22), t(22, 5))))).toBe("same");
  });
});

describe("dayNotices", () => {
  const now = WEDNESDAY + t(22) * 1000;

  it("says nothing about a journey of the same day", () => {
    expect(dayNotices(result([tonight]), routes, now, BA)).toEqual({ allNextDay: false, notes: [null] });
  });

  it("notes, per journey, the first vehicle of tomorrow and when it leaves", () => {
    expect(dayNotices(result([waits, morning]), routes, now, BA)).toEqual({
      allNextDay: false,
      notes: [
        "El viaje sigue mañana, jueves 3 de diciembre: el subte C sale a las 05:30.",
        "El viaje empieza mañana, jueves 3 de diciembre: el tren Roca sale a las 04:23.",
      ],
    });
  });

  it("leaves it to the single notice when every journey leaves tomorrow", () => {
    expect(dayNotices(result([morning]), routes, now, BA)).toEqual({ allNextDay: true, notes: [null] });
  });

  it("names the day in full when it is not tomorrow, and copes with an unknown route", () => {
    // Planned for Wednesday from Monday: Thursday is three days off.
    const monday = now - 2 * DAY * 1000;
    const unknown = journey(ride("60", t(23), t(23, 30)), ride("?", t(29), t(29, 30), DAY));
    expect(dayNotices(result([unknown]), routes, monday, BA).notes).toEqual([
      "El viaje sigue el jueves 3 de diciembre: el primer tramo sale a las 05:00.",
    ]);
  });
});

describe("the length of a journey", () => {
  const walk = (depart: number, arrive: number): Leg => ({ type: "walk", fromStop: "a", toStop: "b", depart, arrive });
  const ride: Leg = { type: "ride", routeId: "r", fromStop: "b", toStop: "c", stops: ["b", "c"], depart: 1200, arrive: 5000 };
  const journey = (...legs: Leg[]): Journey => ({ depart: 0, arrive: 5000, transfers: 0, legs });

  it("is said in hours and minutes", () => {
    expect([0, 45, 60, 65].map(durationText)).toEqual(["0 min", "45 min", "1 h", "1 h 5 min"]);
  });

  it("adds up with the clocks, which do not show seconds", () => {
    expect(minutesBetween(12 * 3600 + 59, 12 * 3600 + 61)).toBe(1);
  });

  it("starts when you have to set off, not when you ask", () => {
    expect(leaveTime(journey(walk(0, 300), ride))).toBe(900);
    expect(leaveTime(journey(ride))).toBe(1200);
    expect(leaveTime(journey(walk(0, 300)))).toBe(0);
  });

  it("counts what you walk", () => {
    expect(walkMinutes([walk(0, 300), ride, walk(5000, 5130), walk(0, 5)])).toBe(8);
    expect(walkMinutes([ride])).toBe(0);
  });
});
