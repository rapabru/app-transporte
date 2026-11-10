import { describe, expect, it } from "vitest";
import {
  type CivilDate,
  DEFAULT_TIME_ZONE,
  addDays,
  dayDifference,
  formatClock,
  isValidTimeZone,
  parseClock,
  resolveTimeZone,
  serviceDayStart,
  toGtfsDate,
  zonedCivilDate,
  zonedDateParts,
  zonedInstantOn,
  zonedSecondsOfDay,
  zonedTimeToMs,
} from "./time";

// Every instant below is spelled in UTC, so the suite means the same thing whatever zone the
// host runs in (CI runs it under several TZ values).
const BA = "America/Argentina/Buenos_Aires"; // UTC-3, no DST
const NY = "America/New_York"; // UTC-5 / UTC-4; 2026 jumps: Mar 8 07:00Z and Nov 1 06:00Z
const SYD = "Australia/Sydney"; // UTC+10 / UTC+11; 2026 jumps: Apr 4 16:00Z and Oct 3 16:00Z
const utc = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);
const HOUR = 3_600_000;

describe("DEFAULT_TIME_ZONE", () => {
  it("is Buenos Aires", () => {
    expect(DEFAULT_TIME_ZONE).toBe(BA);
  });
});

describe("zonedDateParts", () => {
  it("reads the date and wall clock in the given zone", () => {
    expect(zonedDateParts(utc(2026, 10, 12, 3), BA)).toEqual({
      year: 2026, month: 10, day: 12, hour: 0, minute: 0, second: 0, weekday: 1,
    });
  });

  it("prints midnight as hour 0, never 24, and rolls the date one second before", () => {
    expect(zonedDateParts(utc(2026, 10, 12, 2, 59, 59), BA)).toMatchObject({
      day: 11, hour: 23, minute: 59, second: 59, weekday: 0,
    });
    expect(zonedDateParts(utc(2026, 10, 12, 3, 0, 0), BA).hour).toBe(0);
  });

  it("gives different dates for the same instant in different zones", () => {
    const instant = utc(2026, 10, 12, 3);
    expect(zonedDateParts(instant, "Asia/Tokyo")).toMatchObject({ day: 12, hour: 12, weekday: 1 });
    expect(zonedDateParts(instant, "Asia/Kolkata")).toMatchObject({ day: 12, hour: 8, minute: 30 });
    expect(zonedDateParts(instant, NY)).toMatchObject({ day: 11, hour: 23, weekday: 0 });
    expect(zonedDateParts(instant, "UTC")).toMatchObject({ day: 12, hour: 3 });
  });

  it("follows DST: the same wall hour is a different instant in summer and winter", () => {
    expect(zonedDateParts(utc(2026, 7, 15, 16), NY).hour).toBe(12);
    expect(zonedDateParts(utc(2026, 1, 15, 17), NY).hour).toBe(12);
    expect(zonedDateParts(utc(2026, 3, 8, 6, 59, 59), NY)).toMatchObject({ hour: 1, minute: 59 });
    expect(zonedDateParts(utc(2026, 3, 8, 7, 0, 0), NY)).toMatchObject({ hour: 3, minute: 0 });
  });

  it("defaults to Buenos Aires and accepts a Date or a number", () => {
    const instant = utc(2026, 10, 12, 11, 30);
    expect(zonedDateParts(instant)).toEqual(zonedDateParts(instant, BA));
    expect(zonedDateParts(new Date(instant), BA)).toEqual(zonedDateParts(instant, BA));
    expect(zonedCivilDate(instant)).toEqual({ year: 2026, month: 10, day: 12 });
  });

  it("throws on an unknown zone", () => {
    expect(() => zonedDateParts(0, "Nowhere/Land")).toThrow(RangeError);
  });
});

describe("zonedSecondsOfDay", () => {
  it("counts wall-clock seconds since local midnight", () => {
    expect(zonedSecondsOfDay(utc(2026, 10, 12, 11, 30, 15), BA)).toBe(8 * 3600 + 30 * 60 + 15);
    expect(zonedSecondsOfDay(utc(2026, 10, 12, 3, 0, 0), BA)).toBe(0);
    expect(zonedSecondsOfDay(utc(2026, 10, 12, 2, 59, 59), BA)).toBe(86399);
    expect(zonedSecondsOfDay(utc(2026, 10, 12, 11, 30, 15), "Asia/Tokyo")).toBe(20 * 3600 + 30 * 60 + 15);
  });
});

describe("zonedTimeToMs", () => {
  it("converts wall-clock times to instants", () => {
    expect(zonedTimeToMs({ year: 2026, month: 10, day: 12, hour: 8, minute: 30 }, BA)).toBe(utc(2026, 10, 12, 11, 30));
    expect(zonedTimeToMs({ year: 2026, month: 10, day: 12, hour: 8, minute: 30 }, "Asia/Tokyo")).toBe(utc(2026, 10, 11, 23, 30));
    expect(zonedTimeToMs({ year: 2026, month: 10, day: 12, hour: 8, minute: 30 }, "Asia/Kolkata")).toBe(utc(2026, 10, 12, 3));
    expect(zonedTimeToMs({ year: 2026, month: 7, day: 15, hour: 12 }, NY)).toBe(utc(2026, 7, 15, 16));
    expect(zonedTimeToMs({ year: 2026, month: 1, day: 15, hour: 12 }, NY)).toBe(utc(2026, 1, 15, 17));
  });

  it("defaults the time to midnight and the zone to Buenos Aires", () => {
    expect(zonedTimeToMs({ year: 2026, month: 10, day: 12 })).toBe(utc(2026, 10, 12, 3));
  });

  it("round-trips through zonedDateParts around every DST jump", () => {
    const jumps: [string, number][] = [
      [NY, utc(2026, 3, 8, 7)],
      [NY, utc(2026, 11, 1, 6)],
      [SYD, utc(2026, 4, 4, 16)],
      [SYD, utc(2026, 10, 3, 16)],
    ];
    for (const [zone, jump] of jumps) {
      for (let ms = jump - 6 * HOUR; ms <= jump + 6 * HOUR; ms += 15 * 60_000) {
        const { year, month, day, hour, minute, second } = zonedDateParts(ms, zone);
        const wall = { year, month, day, hour, minute, second };
        expect(zonedDateParts(zonedTimeToMs(wall, zone), zone)).toMatchObject(wall);
      }
    }
  });

  it("resolves a repeated wall time to its first occurrence, and a skipped one to a nearby instant", () => {
    // Nov 1: 01:30 happens twice in New York; the first is still daylight time (UTC-4).
    expect(zonedTimeToMs({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, NY)).toBe(utc(2026, 11, 1, 5, 30));
    // Mar 8: 02:30 does not exist; stay within an hour of 03:30 EDT.
    const skipped = zonedTimeToMs({ year: 2026, month: 3, day: 8, hour: 2, minute: 30 }, NY);
    expect(Math.abs(skipped - utc(2026, 3, 8, 7, 30))).toBeLessThanOrEqual(HOUR);
  });
});

describe("zonedInstantOn", () => {
  // Monday 02:30 UTC is Sunday 23:30 in Buenos Aires and Monday 11:30 in Tokyo.
  const now = utc(2026, 10, 12, 2, 30);

  it("counts today and tomorrow in the zone, not in the host's", () => {
    expect(zonedInstantOn(now, 0, 8 * 3600, BA)).toBe(utc(2026, 10, 11, 11)); // Sunday 08:00 BA
    expect(zonedInstantOn(now, 1, 8 * 3600 + 30 * 60, BA)).toBe(utc(2026, 10, 12, 11, 30)); // Monday 08:30 BA
    expect(zonedInstantOn(now, 0, 8 * 3600, "Asia/Tokyo")).toBe(utc(2026, 10, 11, 23)); // Monday 08:00 JST
    expect(zonedInstantOn(now, 1, 8 * 3600, "Asia/Tokyo")).toBe(utc(2026, 10, 12, 23)); // Tuesday 08:00 JST
  });

  it("defaults to Buenos Aires, takes seconds, and accepts a Date, a negative offset and a month change", () => {
    expect(zonedInstantOn(new Date(now), 0, 8 * 3600 + 30 * 60 + 15)).toBe(utc(2026, 10, 11, 11, 30, 15));
    expect(zonedInstantOn(now, -1, 0, BA)).toBe(utc(2026, 10, 10, 3));
    expect(zonedInstantOn(utc(2026, 11, 1, 2), 1, 0, BA)).toBe(utc(2026, 11, 1, 3)); // Oct 31 23:00 BA -> Nov 1 00:00
  });

  it("lands on the wall clock across a DST change", () => {
    const saturday = utc(2026, 3, 7, 20); // Mar 7 15:00 EST
    expect(zonedInstantOn(saturday, 0, 8 * 3600, NY)).toBe(utc(2026, 3, 7, 13)); // 08:00 EST
    expect(zonedInstantOn(saturday, 1, 8 * 3600, NY)).toBe(utc(2026, 3, 8, 12)); // 08:00 EDT
  });
});

describe("serviceDayStart", () => {
  it("is local midnight where the clocks do not change", () => {
    expect(serviceDayStart({ year: 2026, month: 10, day: 12 }, BA)).toBe(utc(2026, 10, 12, 3));
    expect(serviceDayStart({ year: 2026, month: 10, day: 12 })).toBe(utc(2026, 10, 12, 3));
    expect(serviceDayStart({ year: 2026, month: 10, day: 12 }, "Asia/Tokyo")).toBe(utc(2026, 10, 11, 15));
    expect(serviceDayStart({ year: 2026, month: 10, day: 12 }, "Asia/Kolkata")).toBe(utc(2026, 10, 11, 18, 30));
    expect(serviceDayStart({ year: 2026, month: 7, day: 15 }, NY)).toBe(utc(2026, 7, 15, 4));
    expect(serviceDayStart({ year: 2026, month: 10, day: 12 }, "UTC")).toBe(utc(2026, 10, 12));
  });

  it("is noon minus 12 hours on the days the clocks change, as GTFS defines it", () => {
    // New York, spring forward: the day starts at 23:00 of the previous wall-clock day.
    expect(serviceDayStart({ year: 2026, month: 3, day: 8 }, NY)).toBe(utc(2026, 3, 8, 4));
    // New York, fall back: the day starts at the first 01:00.
    expect(serviceDayStart({ year: 2026, month: 11, day: 1 }, NY)).toBe(utc(2026, 11, 1, 5));
    // Sydney, spring forward (Oct 4) and fall back (Apr 5).
    expect(serviceDayStart({ year: 2026, month: 10, day: 4 }, SYD)).toBe(utc(2026, 10, 3, 13));
    expect(serviceDayStart({ year: 2026, month: 4, day: 5 }, SYD)).toBe(utc(2026, 4, 4, 14));
  });

  it("leaves service days 23, 24 or 25 hours apart around a DST change", () => {
    const hoursInDay = (day: CivilDate, zone: string) =>
      (serviceDayStart(addDays(day, 1), zone) - serviceDayStart(day, zone)) / HOUR;
    expect(hoursInDay({ year: 2026, month: 3, day: 7 }, NY)).toBe(23); // Mar 7 -> Mar 8 crosses the spring-forward
    expect(hoursInDay({ year: 2026, month: 3, day: 8 }, NY)).toBe(24);
    expect(hoursInDay({ year: 2026, month: 10, day: 31 }, NY)).toBe(25); // Oct 31 -> Nov 1 crosses the fall-back
    expect(hoursInDay({ year: 2026, month: 11, day: 1 }, NY)).toBe(24);
    expect(hoursInDay({ year: 2026, month: 10, day: 12 }, BA)).toBe(24);
  });
});

describe("addDays / toGtfsDate", () => {
  it("does calendar arithmetic across months, years and leap days", () => {
    expect(addDays({ year: 2026, month: 12, day: 31 }, 1)).toEqual({ year: 2027, month: 1, day: 1 });
    expect(addDays({ year: 2028, month: 2, day: 28 }, 1)).toEqual({ year: 2028, month: 2, day: 29 });
    expect(addDays({ year: 2026, month: 3, day: 1 }, -1)).toEqual({ year: 2026, month: 2, day: 28 });
    expect(addDays({ year: 2026, month: 10, day: 12 }, 0)).toEqual({ year: 2026, month: 10, day: 12 });
    expect(addDays({ year: 2026, month: 1, day: 1 }, 365)).toEqual({ year: 2027, month: 1, day: 1 });
  });

  it("formats GTFS dates with zero padding", () => {
    expect(toGtfsDate({ year: 2026, month: 3, day: 9 })).toBe("20260309");
    expect(toGtfsDate({ year: 2026, month: 12, day: 31 })).toBe("20261231");
  });
});

describe("dayDifference", () => {
  it("counts calendar days in the given zone, not 24-hour spans", () => {
    const from = utc(2026, 10, 12, 2, 30);
    const to = utc(2026, 10, 12, 3, 30);
    expect(dayDifference(from, to, BA)).toBe(1); // 23:30 -> 00:30, across local midnight
    expect(dayDifference(from, to, "Asia/Tokyo")).toBe(0); // 11:30 -> 12:30
    expect(dayDifference(to, from, BA)).toBe(-1);
    expect(dayDifference(utc(2026, 10, 12, 12), utc(2026, 10, 14, 12), BA)).toBe(2);
  });

  it("counts a day across a DST change as one day", () => {
    expect(dayDifference(utc(2026, 3, 8, 1), utc(2026, 3, 9, 1), NY)).toBe(1); // 20:00 EST -> 21:00 EDT
  });
});

describe("formatClock", () => {
  it("formats HH:mm in 24 h in the given zone", () => {
    const instant = utc(2026, 10, 12, 11, 5);
    expect(formatClock(instant, BA)).toBe("08:05");
    expect(formatClock(instant, "Asia/Tokyo")).toBe("20:05");
    expect(formatClock(instant, "Asia/Kolkata")).toBe("16:35");
    expect(formatClock(instant, NY)).toBe("07:05");
    expect(formatClock(instant, "UTC")).toBe("11:05");
  });

  it("shows midnight as 00:00 and the last minute as 23:59", () => {
    expect(formatClock(utc(2026, 10, 12, 3), BA)).toBe("00:00");
    expect(formatClock(utc(2026, 10, 13, 2, 59, 59), BA)).toBe("23:59");
  });

  it("truncates seconds instead of rounding", () => {
    expect(formatClock(utc(2026, 10, 12, 11, 5, 59), BA)).toBe("08:05");
  });

  it("accepts a Date or a number, and defaults to Buenos Aires", () => {
    const instant = utc(2026, 10, 12, 11, 5);
    expect(formatClock(new Date(instant))).toBe("08:05");
    expect(formatClock(instant)).toBe("08:05");
  });

  it("always uses two digits per field, with no am/pm, whatever the host locale", () => {
    for (let h = 0; h < 24; h++) expect(formatClock(utc(2026, 10, 12, 3 + h, 7), BA)).toMatch(/^\d{2}:07$/);
  });

  it("gives a placeholder for an invalid instant instead of throwing", () => {
    expect(formatClock(Number.NaN)).toBe("--:--");
    expect(formatClock(new Date("nope"))).toBe("--:--");
  });

  it("shows DST days on the wall clock", () => {
    expect(formatClock(utc(2026, 3, 8, 6, 59), NY)).toBe("01:59");
    expect(formatClock(utc(2026, 3, 8, 7, 0), NY)).toBe("03:00");
  });
});

describe("parseClock", () => {
  it("parses the value of a time input", () => {
    expect(parseClock("08:05")).toBe(8 * 3600 + 5 * 60);
    expect(parseClock("00:00")).toBe(0);
    expect(parseClock("23:59")).toBe(86340);
    expect(parseClock("08:05:30")).toBe(8 * 3600 + 5 * 60 + 30);
    expect(parseClock(" 8:05 ")).toBe(8 * 3600 + 5 * 60);
  });

  it("rejects anything that is not a time of day", () => {
    for (const bad of ["", "24:00", "12:60", "12:30:60", "ab:cd", "1230", "12:3", "-1:00"]) {
      expect(parseClock(bad), bad).toBeNull();
    }
  });
});

describe("resolveTimeZone / isValidTimeZone", () => {
  it("keeps a valid IANA zone and falls back to the default otherwise", () => {
    expect(resolveTimeZone("Asia/Tokyo")).toBe("Asia/Tokyo");
    expect(resolveTimeZone("America/Argentina/Cordoba")).toBe("America/Argentina/Cordoba");
    expect(resolveTimeZone("UTC-3")).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone("")).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone(undefined)).toBe(DEFAULT_TIME_ZONE);
    expect(resolveTimeZone(null)).toBe(DEFAULT_TIME_ZONE);
  });

  it("knows which names are valid", () => {
    expect(isValidTimeZone("America/Argentina/Cordoba")).toBe(true);
    expect(isValidTimeZone("Nowhere/Land")).toBe(false);
  });
});

describe("zonedTimeToMs, a wall time that the clocks read twice", () => {
  /** Every instant (minute resolution) near the date at which the zone's clocks read the wall time. */
  function readings(timeZone: string, wall: { year: number; month: number; day: number; hour: number; minute: number }) {
    const start = Date.UTC(wall.year, wall.month - 1, wall.day) - 36 * 3_600_000;
    const found: number[] = [];
    for (let ms = start; ms < start + 96 * 3_600_000; ms += 60_000) {
      const p = zonedDateParts(ms, timeZone);
      if (p.year === wall.year && p.month === wall.month && p.day === wall.day && p.hour === wall.hour && p.minute === wall.minute) {
        found.push(ms);
      }
    }
    return found;
  }

  // Zones east of UTC (London in summer time, Lord Howe) and west of it (New York, Santiago)
  // must agree on the rule: the first of the two readings.
  const cases: [string, { year: number; month: number; day: number; hour: number; minute: number }][] = [
    ["Europe/London", { year: 2026, month: 10, day: 25, hour: 1, minute: 30 }],
    ["America/New_York", { year: 2026, month: 11, day: 1, hour: 1, minute: 30 }],
    ["Australia/Lord_Howe", { year: 2026, month: 4, day: 5, hour: 1, minute: 45 }],
    ["America/Santiago", { year: 2026, month: 4, day: 4, hour: 23, minute: 30 }],
  ];

  it.each(cases)("%s resolves to the first of the two readings", (timeZone, wall) => {
    const both = readings(timeZone, wall);
    expect(both).toHaveLength(2); // the scenario is a real fall-back repeat
    expect(zonedTimeToMs(wall, timeZone)).toBe(both[0]);
  });

  it("still resolves a time that exists once, on a day with a DST change", () => {
    const wall = { year: 2026, month: 10, day: 25, hour: 12, minute: 0 };
    expect(zonedTimeToMs(wall, "Europe/London")).toBe(Date.UTC(2026, 9, 25, 12, 0));
    expect(zonedTimeToMs({ year: 2026, month: 3, day: 8, hour: 12, minute: 0 }, "America/New_York")).toBe(
      Date.UTC(2026, 2, 8, 16, 0),
    );
  });
});
