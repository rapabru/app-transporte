import { describe, expect, it } from "vitest";
import {
  classifyValidity,
  computeValidity,
  describeValidity,
  formatGtfsDate,
  isGtfsDate,
  mergeValidity,
  todayInBuenosAires,
} from "./validity";

describe("isGtfsDate", () => {
  it("accepts YYYYMMDD and rejects anything else", () => {
    expect(isGtfsDate("20261109")).toBe(true);
    for (const bad of ["", "2026-11-09", "2026110", "202611091", "20261309", "20260100", "abcdefgh"]) {
      expect(isGtfsDate(bad)).toBe(false);
    }
  });
});

describe("computeValidity", () => {
  it("takes the earliest start and the latest end of the calendar rows", () => {
    const v = computeValidity(
      [
        { start: "20260301", end: "20260630" },
        { start: "20260101", end: "20261231" },
      ],
      [],
    );
    expect(v).toEqual({ start: "20260101", end: "20261231", assumed: false });
  });

  it("extends the range with calendar_dates additions but not removals", () => {
    const v = computeValidity(
      [{ start: "20260301", end: "20260630" }],
      [
        { date: "20260215", exceptionType: 1 },
        { date: "20260801", exceptionType: 1 },
        { date: "20250101", exceptionType: 2 },
        { date: "20301231", exceptionType: 2 },
      ],
    );
    expect(v).toEqual({ start: "20260215", end: "20260801", assumed: false });
  });

  it("works with calendar_dates only", () => {
    const v = computeValidity([], [{ date: "20260310", exceptionType: 1 }, { date: "20260305", exceptionType: 1 }]);
    expect(v).toEqual({ start: "20260305", end: "20260310", assumed: false });
  });

  it("is null/null when there is nothing usable", () => {
    expect(computeValidity([], [])).toEqual({ start: null, end: null, assumed: false });
    expect(computeValidity([{ start: "", end: "nope" }], [{ date: "20260101", exceptionType: 2 }])).toEqual({
      start: null,
      end: null,
      assumed: false,
    });
  });

  it("carries the assumed flag it is given", () => {
    expect(computeValidity([], [], true)).toEqual({ start: null, end: null, assumed: true });
  });
});

describe("mergeValidity", () => {
  it("intersects ranges: latest start, earliest end", () => {
    const merged = mergeValidity([
      { start: "20260101", end: "20271231", assumed: false },
      { start: "20260601", end: "20261231", assumed: false },
    ]);
    expect(merged).toEqual({ start: "20260601", end: "20261231", assumed: false });
  });

  it("is assumed when any feed is, and an undated feed does not narrow the range", () => {
    const merged = mergeValidity([
      { start: "20260101", end: "20261231", assumed: false },
      { start: null, end: null, assumed: true },
    ]);
    expect(merged).toEqual({ start: "20260101", end: "20261231", assumed: true });
  });

  it("returns an empty validity for no feeds and keeps disjoint ranges visible", () => {
    expect(mergeValidity([])).toEqual({ start: null, end: null, assumed: false });
    const disjoint = mergeValidity([
      { start: "20250101", end: "20251231", assumed: false },
      { start: "20260101", end: "20261231", assumed: false },
    ]);
    expect(disjoint.start! > disjoint.end!).toBe(true);
  });
});

describe("classifyValidity", () => {
  const range = { start: "20260101", end: "20261231", assumed: false };

  it("flags expired, upcoming and assumed independently", () => {
    expect(classifyValidity(range, "20260615")).toEqual({ expired: false, upcoming: false, assumed: false });
    expect(classifyValidity(range, "20270101")).toEqual({ expired: true, upcoming: false, assumed: false });
    expect(classifyValidity(range, "20251231")).toEqual({ expired: false, upcoming: true, assumed: false });
    expect(classifyValidity({ start: null, end: null, assumed: true }, "20260615")).toEqual({
      expired: false,
      upcoming: false,
      assumed: true,
    });
  });

  it("treats the first and last service dates as valid", () => {
    expect(classifyValidity(range, "20260101")).toMatchObject({ expired: false, upcoming: false });
    expect(classifyValidity(range, "20261231")).toMatchObject({ expired: false, upcoming: false });
  });
});

describe("todayInBuenosAires", () => {
  it("uses the Buenos Aires calendar day, not UTC or the process timezone", () => {
    // 01:30 UTC is still the previous evening in Buenos Aires (UTC-3).
    expect(todayInBuenosAires(new Date("2026-11-09T01:30:00Z"))).toBe("20261108");
    expect(todayInBuenosAires(new Date("2026-11-09T02:59:59Z"))).toBe("20261108");
    expect(todayInBuenosAires(new Date("2026-11-09T03:00:00Z"))).toBe("20261109");
    expect(todayInBuenosAires(new Date("2026-12-31T23:59:00-03:00"))).toBe("20261231");
    expect(todayInBuenosAires(new Date("2027-01-01T00:00:00-03:00"))).toBe("20270101");
  });

  it("returns eight digits for the current moment", () => {
    expect(todayInBuenosAires()).toMatch(/^\d{8}$/);
  });
});

describe("describeValidity", () => {
  it("describes each state in Spanish", () => {
    const range = { start: "20260101", end: "20261231", assumed: false };
    expect(describeValidity(range, "20260615")).toBe("vigente del 01/01/2026 al 31/12/2026");
    expect(describeValidity(range, "20270105")).toMatch(/VENCIDO.*31\/12\/2026.*05\/01\/2027/);
    expect(describeValidity(range, "20251201")).toMatch(/AÚN NO VIGENTE.*01\/01\/2026/);
    expect(describeValidity({ start: null, end: null, assumed: true }, "20260615")).toMatch(/CALENDARIO SUPUESTO/);
    expect(describeValidity({ start: null, end: null, assumed: false }, "20260615")).toBe("sin datos de vigencia");
  });

  it("formats dates for the log", () => {
    expect(formatGtfsDate("20261109")).toBe("09/11/2026");
    expect(formatGtfsDate("n/a")).toBe("n/a");
  });
});

describe("projected calendars", () => {
  const projected = { start: null, end: null, assumed: true, projectedFrom: { start: "20190928", end: "20191231" } };

  it("says which dates are being repeated, without a date range of its own", () => {
    expect(describeValidity(projected, "20261129")).toBe(
      "CALENDARIO PROYECTADO: se repite la semana tipo del 28/09/2019 al 31/12/2019 en todas las fechas",
    );
  });

  it("spans every projected feed when merging, and stays assumed", () => {
    const trains = { start: null, end: null, assumed: true, projectedFrom: { start: "20200201", end: "20200430" } };
    expect(mergeValidity([projected, trains])).toEqual({
      start: null,
      end: null,
      assumed: true,
      projectedFrom: { start: "20190928", end: "20200430" },
    });
    expect(mergeValidity([{ start: "20260101", end: "20261231", assumed: false }])).not.toHaveProperty("projectedFrom");
  });
});
