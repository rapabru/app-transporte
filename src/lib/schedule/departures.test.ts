import { describe, expect, it } from "vitest";
import type { Calendar, CalendarDate, Departure } from "@/lib/model/types";
import {
  DEFAULT_TIME_ZONE,
  activeServices,
  activeServicesOn,
  decodeStopDepartures,
  encodeStopDepartures,
  nextDepartures,
  stopFileName,
} from "./departures";

// Instants are spelled in UTC (or through `ba`, a fixed UTC-3 offset), never with the Date
// constructor's local fields, so these tests mean the same under any host TZ.
const BA = "America/Argentina/Buenos_Aires";
const NY = "America/New_York";
const TOKYO = "Asia/Tokyo";
const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(Date.UTC(y, mo - 1, d, h, mi, s));
/** Wall-clock time in Buenos Aires, which is UTC-3 all year. */
const ba = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => utc(y, mo, d, h + 3, mi, s);

const calendars: Calendar[] = [
  { serviceId: "LAB", days: [true, true, true, true, true, false, false], start: "20260101", end: "20271231" },
  { serviceId: "FDS", days: [false, false, false, false, false, true, true], start: "20260101", end: "20271231" },
];
const everyDay: Calendar[] = [
  { serviceId: "ALL", days: [true, true, true, true, true, true, true], start: "20260101", end: "20261231" },
];

const dep = (serviceId: string, h: number, m = 0): Departure => ({
  routeId: "r",
  headsign: "X",
  serviceId,
  time: h * 3600 + m * 60,
});

describe("activeServices", () => {
  it("maps JS weekdays to GTFS order", () => {
    expect([...activeServices(ba(2026, 10, 12, 12), calendars, [])]).toEqual(["LAB"]); // Monday
    expect([...activeServices(ba(2026, 10, 11, 12), calendars, [])]).toEqual(["FDS"]); // Sunday
  });

  it("applies holiday exceptions", () => {
    const active = activeServices(ba(2026, 10, 12, 12), calendars, [
      { serviceId: "LAB", date: "20261012", exceptionType: 2 },
      { serviceId: "FDS", date: "20261012", exceptionType: 1 },
    ]);
    expect([...active]).toEqual(["FDS"]);
  });

  it("includes a service that exists only through calendar_dates", () => {
    const special: CalendarDate[] = [{ serviceId: "ESP", date: "20261012", exceptionType: 1 }];
    expect([...activeServices(ba(2026, 10, 12, 12), calendars, special)].sort()).toEqual(["ESP", "LAB"]);
    expect([...activeServices(ba(2026, 10, 13, 12), calendars, special)]).toEqual(["LAB"]);
  });

  it("respects the validity range of a calendar, both ends included", () => {
    const range: Calendar[] = [{ ...everyDay[0], start: "20261010", end: "20261012" }];
    expect(activeServices(ba(2026, 10, 9, 23, 59), range, []).size).toBe(0);
    expect(activeServices(ba(2026, 10, 10, 0, 0), range, []).size).toBe(1);
    expect(activeServices(ba(2026, 10, 12, 23, 59), range, []).size).toBe(1);
    expect(activeServices(ba(2026, 10, 13, 0, 0), range, []).size).toBe(0);
  });

  it("switches day exactly at local midnight", () => {
    expect([...activeServices(ba(2026, 10, 11, 23, 59, 59), calendars, [])]).toEqual(["FDS"]);
    expect([...activeServices(ba(2026, 10, 12, 0, 0, 0), calendars, [])]).toEqual(["LAB"]);
  });

  describe("time zone", () => {
    // Monday 02:30 UTC: still Sunday 23:30 in Buenos Aires, already Monday 11:30 in Tokyo.
    const instant = utc(2026, 10, 12, 2, 30);

    it("defaults to Buenos Aires, whatever zone the host runs in", () => {
      expect(DEFAULT_TIME_ZONE).toBe(BA);
      expect([...activeServices(instant, calendars, [])]).toEqual(["FDS"]);
      expect([...activeServices(instant, calendars, [], BA)]).toEqual(["FDS"]);
    });

    it("reads the day in the zone it is given", () => {
      expect([...activeServices(instant, calendars, [], TOKYO)]).toEqual(["LAB"]);
      expect([...activeServices(instant, calendars, [], "UTC")]).toEqual(["LAB"]);
      expect([...activeServices(instant, calendars, [], NY)]).toEqual(["FDS"]); // Sunday 22:30
    });

    it("matches exceptions against the date in the zone", () => {
      const holiday: CalendarDate[] = [{ serviceId: "LAB", date: "20261012", exceptionType: 2 }];
      expect([...activeServices(instant, calendars, holiday, BA)]).toEqual(["FDS"]); // still Sunday the 11th
      expect([...activeServices(instant, calendars, holiday, TOKYO)]).toEqual([]); // Monday the 12th: holiday
      const sunday: CalendarDate[] = [{ serviceId: "ESP", date: "20261011", exceptionType: 1 }];
      expect([...activeServices(instant, calendars, sunday, BA)].sort()).toEqual(["ESP", "FDS"]);
      expect([...activeServices(instant, calendars, sunday, TOKYO)]).toEqual(["LAB"]);
    });

    it("matches the validity range against the date in the zone", () => {
      const range: Calendar[] = [{ ...everyDay[0], end: "20261011" }];
      expect(activeServices(instant, range, [], BA).size).toBe(1);
      expect(activeServices(instant, range, [], TOKYO).size).toBe(0);
    });
  });
});

describe("activeServicesOn", () => {
  it("takes a calendar date directly, with no instant or zone involved", () => {
    expect([...activeServicesOn({ year: 2026, month: 10, day: 12 }, calendars, [])]).toEqual(["LAB"]);
    expect([...activeServicesOn({ year: 2026, month: 10, day: 17 }, calendars, [])]).toEqual(["FDS"]);
    expect([...activeServicesOn({ year: 2028, month: 1, day: 1 }, calendars, [])]).toEqual([]); // past the range
  });
});

describe("nextDepartures", () => {
  it("returns upcoming departures for active services only, rolling into the next day", () => {
    const now = ba(2026, 10, 12, 8, 5); // Monday 08:05
    const result = nextDepartures([dep("LAB", 8), dep("LAB", 8, 10), dep("FDS", 8, 15), dep("LAB", 9)], now, calendars, []);
    expect(result.map((d) => new Date(d.at))).toEqual([
      ba(2026, 10, 12, 8, 10),
      ba(2026, 10, 12, 9),
      ba(2026, 10, 13, 8),
      ba(2026, 10, 13, 8, 10),
      ba(2026, 10, 13, 9),
    ]);
  });

  it("includes after-midnight trips from the previous service day", () => {
    const now = ba(2026, 10, 13, 0, 10); // Tuesday 00:10
    const result = nextDepartures([dep("LAB", 24, 20)], now, calendars, []);
    expect(new Date(result[0].at)).toEqual(ba(2026, 10, 13, 0, 20));
  });

  it("includes a departure at exactly `now` and drops the one a second earlier", () => {
    const departures = [dep("LAB", 8, 0)];
    expect(nextDepartures(departures, ba(2026, 10, 12, 8, 0, 0), calendars, [])[0].at).toBe(ba(2026, 10, 12, 8).getTime());
    expect(nextDepartures(departures, ba(2026, 10, 12, 8, 0, 1), calendars, [])[0].at).toBe(ba(2026, 10, 13, 8).getTime());
  });

  it("does not take after-midnight trips from a previous day whose service did not run", () => {
    const now = ba(2026, 10, 12, 0, 10); // Monday 00:10; Sunday ran FDS, not LAB
    const result = nextDepartures([dep("LAB", 24, 20), dep("LAB", 8), dep("FDS", 24, 30)], now, calendars, []);
    expect(result.map((d) => new Date(d.at))).toEqual([
      ba(2026, 10, 12, 0, 30), // Sunday's FDS trip, 24:30
      ba(2026, 10, 12, 8), // Monday's LAB
      ba(2026, 10, 13, 0, 20), // Monday's own 24:20, which is Tuesday 00:20; Sunday's LAB 24:20 never ran
      ba(2026, 10, 13, 8),
      ba(2026, 10, 14, 0, 20),
    ]);
  });

  it("applies exceptions to the previous service day too", () => {
    // Monday is a holiday: LAB did not run, so its 24:20 trip must not appear early on Tuesday.
    const holiday: CalendarDate[] = [{ serviceId: "LAB", date: "20261012", exceptionType: 2 }];
    const now = ba(2026, 10, 13, 0, 10); // Tuesday 00:10
    expect(nextDepartures([dep("LAB", 24, 20)], now, calendars, holiday).map((d) => new Date(d.at))).toEqual([
      ba(2026, 10, 14, 0, 20), // Tuesday's own 24:20 (Wednesday 00:20)
      ba(2026, 10, 15, 0, 20), // Wednesday's, which is within the one-day look-ahead
    ]);
    // A service added for Monday does run its night trips on Tuesday.
    const added: CalendarDate[] = [{ serviceId: "FDS", date: "20261012", exceptionType: 1 }];
    expect(nextDepartures([dep("FDS", 24, 20)], now, calendars, added).map((d) => new Date(d.at))).toEqual([
      ba(2026, 10, 13, 0, 20),
    ]);
  });

  it("honours the limit, which comes before the time zone argument", () => {
    const now = ba(2026, 10, 12, 8, 5);
    const result = nextDepartures([dep("LAB", 9), dep("LAB", 10), dep("LAB", 11)], now, calendars, [], 2, BA);
    expect(result.map((d) => new Date(d.at))).toEqual([ba(2026, 10, 12, 9), ba(2026, 10, 12, 10)]);
  });

  describe("time zone", () => {
    // Monday 02:30 UTC = Sunday 23:30 in Buenos Aires = Monday 11:30 in Tokyo.
    const now = utc(2026, 10, 12, 2, 30);
    const departures = [dep("FDS", 23, 45), dep("LAB", 0, 5), dep("LAB", 12)];

    it("defaults to Buenos Aires: the day, the service and the stop times are all Buenos Aires'", () => {
      const expected = [utc(2026, 10, 12, 2, 45), utc(2026, 10, 12, 3, 5), utc(2026, 10, 12, 15)];
      expect(nextDepartures(departures, now, calendars, []).map((d) => new Date(d.at))).toEqual(expected);
      expect(nextDepartures(departures, now, calendars, [], 8, BA).map((d) => new Date(d.at))).toEqual(expected);
    });

    it("uses the service day and clock of the zone it is given", () => {
      // In Tokyo it is already Monday noon: today's 12:00 is next, then Tuesday's early morning.
      expect(nextDepartures(departures, now, calendars, [], 8, TOKYO).map((d) => new Date(d.at))).toEqual([
        utc(2026, 10, 12, 3, 0), // Monday 12:00 JST
        utc(2026, 10, 12, 15, 5), // Tuesday 00:05 JST
        utc(2026, 10, 13, 3, 0), // Tuesday 12:00 JST
      ]);
    });

    it("handles a zone with a half-hour offset", () => {
      const result = nextDepartures([dep("LAB", 23, 50), dep("LAB", 24, 10)], utc(2026, 10, 12, 18, 15), calendars, [], 8, "Asia/Kolkata");
      expect(result.slice(0, 2).map((d) => new Date(d.at))).toEqual([utc(2026, 10, 12, 18, 20), utc(2026, 10, 12, 18, 40)]);
    });
  });

  describe("days the clocks change", () => {
    it("measures stop times from noon minus 12 h on a spring-forward day", () => {
      // New York, Mar 8 2026: 02:00 EST jumps to 03:00 EDT. 08:00 on the wall is 12:00 UTC;
      // local midnight plus 8 hours (the naive way) would give 13:00 UTC.
      const result = nextDepartures([dep("ALL", 8)], utc(2026, 3, 8, 5, 0), everyDay, [], 8, NY);
      expect(result.map((d) => d.at)).toEqual([Date.UTC(2026, 2, 8, 12), Date.UTC(2026, 2, 9, 12)]);
    });

    it("measures stop times from noon minus 12 h on a fall-back day", () => {
      // New York, Nov 1 2026: 08:00 EST is 13:00 UTC; the naive way gives 12:00 UTC.
      const result = nextDepartures([dep("ALL", 8)], utc(2026, 11, 1, 4, 0), everyDay, [], 8, NY);
      expect(result.map((d) => d.at)).toEqual([Date.UTC(2026, 10, 1, 13), Date.UTC(2026, 10, 2, 13)]);
    });

    it("finds the previous service day's trips after midnight across the spring-forward", () => {
      // Mar 8 00:30 EST. The 24:30 and 25:00 trips of Mar 7 are still ahead (00:30 and 01:00 EST).
      const now = utc(2026, 3, 8, 5, 30);
      const result = nextDepartures([dep("ALL", 24, 30), dep("ALL", 25), dep("ALL", 8)], now, everyDay, [], 3, NY);
      expect(result.map((d) => d.at)).toEqual([Date.UTC(2026, 2, 8, 5, 30), Date.UTC(2026, 2, 8, 6, 0), Date.UTC(2026, 2, 8, 12, 0)]);
    });

    it("does not repeat or lose a day around the change", () => {
      // Hourly-ish departures over three days that straddle the jump: no duplicates, ascending.
      const departures = [dep("ALL", 8), dep("ALL", 20)];
      const result = nextDepartures(departures, utc(2026, 3, 7, 18, 0), everyDay, [], 8, NY); // Mar 7 13:00 EST
      const times = result.map((d) => d.at);
      expect(times).toEqual([...times].sort((a, b) => a - b));
      expect(new Set(times).size).toBe(times.length);
      expect(times).toEqual([
        Date.UTC(2026, 2, 8, 1), // Mar 7 20:00 EST
        Date.UTC(2026, 2, 8, 12), // Mar 8 08:00 EDT
        Date.UTC(2026, 2, 9, 0), // Mar 8 20:00 EDT
      ]);
    });
  });
});

describe("national holidays on a projected calendar", () => {
  // Shaped like the projected CABA feeds: weekdays, Saturday and Sunday each have their own service.
  const week = (serviceId: string, days: Calendar["days"]): Calendar => ({
    serviceId,
    days,
    start: "19700101",
    end: "20991231",
    projected: true,
  });
  const projected: Calendar[] = [
    week("LAB", [true, true, true, true, true, false, false]),
    week("SAB", [false, false, false, false, false, true, false]),
    week("DOM", [false, false, false, false, false, false, true]),
  ];
  const real = (c: Calendar): Calendar => ({ serviceId: c.serviceId, days: c.days, start: c.start, end: c.end });
  const on = (y: number, m: number, d: number, list: Calendar[], exceptions: CalendarDate[] = []) => [
    ...activeServicesOn({ year: y, month: m, day: d }, list, exceptions),
  ];

  it("runs the Sunday services on a weekday holiday, not the weekday ones", () => {
    expect(on(2026, 8, 17, projected)).toEqual(["DOM"]); // Monday, San Martín
    expect(on(2026, 8, 24, projected)).toEqual(["LAB"]); // the Monday after, an ordinary one
    expect(on(2026, 6, 15, projected)).toEqual(["DOM"]); // Güemes, moved from Wednesday the 17th...
    expect(on(2026, 6, 17, projected)).toEqual(["LAB"]); // ...which is an ordinary Wednesday
    expect(on(2026, 7, 10, projected)).toEqual(["DOM"]); // a bridge day "con fines turísticos"
  });

  it("runs the Sunday services on a Saturday holiday too", () => {
    expect(on(2026, 6, 20, projected)).toEqual(["DOM"]); // Belgrano, a Saturday
    expect(on(2026, 6, 27, projected)).toEqual(["SAB"]);
  });

  it("leaves a calendar that is not projected alone: a valid feed lists its own holidays", () => {
    expect(on(2026, 8, 17, projected.map(real))).toEqual(["LAB"]);
    // It still gets its calendar_dates, as always.
    const holiday: CalendarDate[] = [
      { serviceId: "LAB", date: "20260817", exceptionType: 2 },
      { serviceId: "DOM", date: "20260817", exceptionType: 1 },
    ];
    expect(on(2026, 8, 17, projected.map(real), holiday)).toEqual(["DOM"]);
  });

  it("switches only the projected calendars of a region that mixes both", () => {
    const mixed = [...projected, { ...real(projected[0]), serviceId: "VIGENTE" }];
    expect(on(2026, 8, 17, mixed)).toEqual(["DOM", "VIGENTE"]);
  });

  it("still applies calendar_dates on top of a projected holiday", () => {
    expect(on(2026, 8, 17, projected, [{ serviceId: "DOM", date: "20260817", exceptionType: 2 }])).toEqual([]);
  });

  it("reads the holiday in the agency's zone", () => {
    // Tuesday 18 August, 02:30 UTC: Monday the 17th (San Martín) 23:30 in Buenos Aires, Tuesday in Tokyo.
    expect([...activeServices(utc(2026, 8, 18, 2, 30), projected, [], BA)]).toEqual(["DOM"]);
    expect([...activeServices(utc(2026, 8, 18, 2, 30), projected, [], TOKYO)]).toEqual(["LAB"]);
    // An hour later it is Tuesday in Buenos Aires too.
    expect([...activeServices(utc(2026, 8, 18, 3, 30), projected, [], BA)]).toEqual(["LAB"]);
  });

  it("shows the Sunday departures at a stop on a holiday", () => {
    const departures = [dep("LAB", 8), dep("SAB", 8, 10), dep("DOM", 8, 20)];
    const now = ba(2026, 8, 17, 7); // Monday 07:00, San Martín
    expect(nextDepartures(departures, now, projected, [], 2).map((d) => [d.serviceId, new Date(d.at)])).toEqual([
      ["DOM", ba(2026, 8, 17, 8, 20)],
      ["LAB", ba(2026, 8, 18, 8)], // Tuesday is an ordinary weekday again
    ]);
  });

  it("keeps a 24:30 trip of the day before the holiday on that day's pattern", () => {
    // Thursday 9 July is a holiday; Wednesday the 8th was not, so its weekday night trip runs.
    const night = [dep("LAB", 24, 30), dep("DOM", 24, 40), dep("DOM", 8)];
    const now = ba(2026, 7, 9, 0, 10);
    expect(nextDepartures(night, now, projected, [], 2).map((d) => [d.serviceId, new Date(d.at)])).toEqual([
      ["LAB", ba(2026, 7, 9, 0, 30)], // Wednesday's 24:30
      ["DOM", ba(2026, 7, 9, 8)], // the holiday's own morning, on Sunday's timetable
    ]);
  });

  it("runs a 24:30 trip of the holiday on the Sunday pattern", () => {
    // Monday 23 November is a holiday (20/11 moved); the small hours of Tuesday get its Sunday night trips.
    const night = [dep("LAB", 24, 30), dep("DOM", 24, 40)];
    const now = ba(2026, 11, 24, 0, 10);
    expect(nextDepartures(night, now, projected, [], 1).map((d) => [d.serviceId, new Date(d.at)])).toEqual([
      ["DOM", ba(2026, 11, 24, 0, 40)],
    ]);
    // On an ordinary Tuesday the Monday night trip is the weekday one.
    expect(
      nextDepartures(night, ba(2026, 12, 1, 0, 10), projected, [], 1).map((d) => [d.serviceId, new Date(d.at)]),
    ).toEqual([["LAB", ba(2026, 12, 1, 0, 30)]]);
  });
});

describe("stop departures files", () => {
  it("round-trips through the dictionary encoding", () => {
    const list = [dep("LAB", 8), dep("FDS", 9), dep("LAB", 10)];
    expect(decodeStopDepartures(encodeStopDepartures(list))).toEqual(list);
  });

  it("produces URL-safe file names", () => {
    expect(stopFileName("amba:sample:constitución")).toBe("amba__sample__constituci_n.json");
  });
});
