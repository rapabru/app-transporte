import { describe, expect, it } from "vitest";
import type { NetworkValidity } from "@/lib/model/types";
import { DEFAULT_TIMEZONE, describeValidity, formatYmd, todayInZone } from "./validity";

const TODAY = "20261109";
const validity = (over: Partial<NetworkValidity>): NetworkValidity => ({ start: null, end: null, assumed: false, ...over });

describe("describeValidity", () => {
  const projected = validity({ assumed: true, projectedFrom: { start: "20190928", end: "20200430" } });

  it("presents a projected timetable as a reference, with the dates it repeats", () => {
    expect(describeValidity(projected, "20261110")).toBe(
      "Horarios de referencia: se repiten los de 28/09/2019 a 30/04/2020 según el día de la semana. " +
        "Pueden no coincidir con el servicio actual.",
    );
  });

  it("says that a projected timetable runs its Sunday on a national holiday", () => {
    expect(describeValidity(projected, "20261123")).toBe(
      "Horarios de referencia: se repiten los de 28/09/2019 a 30/04/2020 según el día de la semana. " +
        "Hoy es feriado: se usa el horario de domingo. Pueden no coincidir con el servicio actual.",
    );
    expect(describeValidity(projected, "20261207")).toMatch(
      /Hoy es día no laborable con fines turísticos: se usa el horario de domingo\./,
    );
    // A valid timetable says nothing on a holiday: it brings its own.
    expect(describeValidity(validity({ start: "20260101", end: "20261231" }), "20261123")).toBeNull();
  });

  it("warns that an expired timetable may not match reality", () => {
    expect(describeValidity(validity({ start: "20260101", end: "20261031" }), TODAY)).toBe(
      "Los horarios cargados vencieron el 31/10/2026. Las salidas pueden no coincidir con la realidad.",
    );
  });

  it("says when a timetable has not started yet", () => {
    expect(describeValidity(validity({ start: "20261201", end: "20271231" }), TODAY)).toBe(
      "Los horarios cargados rigen desde el 01/12/2026.",
    );
  });

  it("says the validity is unknown when the calendar was assumed", () => {
    expect(describeValidity(validity({ assumed: true }), TODAY)).toBe(
      "No se conoce la vigencia de los horarios de esta región; se asume que rigen todos los días.",
    );
    // Dates synthesized around an assumed calendar do not make it "expired" or "future".
    expect(describeValidity(validity({ start: "20260101", end: "20261231", assumed: true }), TODAY)).toBe(
      "No se conoce la vigencia de los horarios de esta región; se asume que rigen todos los días.",
    );
  });

  it("stays quiet while the timetable is valid, including on its first and last day", () => {
    expect(describeValidity(validity({ start: "20260101", end: "20261231" }), TODAY)).toBeNull();
    expect(describeValidity(validity({ start: TODAY, end: "20261231" }), TODAY)).toBeNull();
    expect(describeValidity(validity({ start: "20260101", end: TODAY }), TODAY)).toBeNull();
    expect(describeValidity(validity({ start: "20260101" }), TODAY)).toBeNull();
    expect(describeValidity(validity({ end: "20261231" }), TODAY)).toBeNull();
    expect(describeValidity(validity({}), TODAY)).toBeNull();
  });

  it("stays quiet for bundles without validity information", () => {
    expect(describeValidity(undefined, TODAY)).toBeNull();
    expect(describeValidity(null, TODAY)).toBeNull();
  });

  it("gives expiry priority over a not-yet-started range and over the assumed notice", () => {
    expect(describeValidity(validity({ start: "20261201", end: "20261031" }), TODAY)).toMatch(/vencieron el 31\/10\/2026/);
    expect(describeValidity(validity({ end: "20261031", assumed: true }), TODAY)).toMatch(/vencieron/);
    expect(describeValidity(validity({ start: "20261201", assumed: true }), TODAY)).toMatch(/rigen desde el 01\/12\/2026/);
  });

  it("ignores malformed dates instead of guessing", () => {
    for (const bad of ["", "2026-10-31", "31/10/2026", "20261399", "20260001", "abcdefgh", "2026103"]) {
      expect(describeValidity(validity({ start: bad, end: bad }), TODAY)).toBeNull();
    }
    expect(describeValidity(validity({ end: "20261031" }), "")).toBeNull();
    expect(describeValidity(validity({ end: "20261031" }), "hoy")).toBeNull();
  });
});

describe("formatYmd", () => {
  it("writes day/month/year", () => {
    expect(formatYmd("20261109")).toBe("09/11/2026");
    expect(formatYmd("20270101")).toBe("01/01/2027");
  });
});

describe("todayInZone", () => {
  it("uses the wall clock of the given zone, not the machine's", () => {
    const instant = new Date("2026-11-09T01:30:00Z");
    expect(todayInZone(instant, "America/Argentina/Buenos_Aires")).toBe("20261108"); // 22:30 the day before
    expect(todayInZone(instant, "UTC")).toBe("20261109");
    const evening = new Date("2026-11-09T20:00:00Z");
    expect(todayInZone(evening, "America/Argentina/Buenos_Aires")).toBe("20261109");
    expect(todayInZone(evening, "Asia/Tokyo")).toBe("20261110");
  });

  it("rolls over the year in the given zone", () => {
    const instant = new Date("2026-12-31T23:30:00Z");
    expect(todayInZone(instant, "America/Argentina/Cordoba")).toBe("20261231");
    expect(todayInZone(instant, "Asia/Tokyo")).toBe("20270101");
  });

  it("defaults to Buenos Aires and falls back to it for an unknown zone", () => {
    const instant = new Date("2026-11-09T01:30:00Z");
    expect(DEFAULT_TIMEZONE).toBe("America/Argentina/Buenos_Aires");
    expect(todayInZone(instant)).toBe("20261108");
    expect(todayInZone(instant, "Not/AZone")).toBe("20261108");
    expect(todayInZone(instant, "")).toBe("20261108");
  });

  it("keeps a timetable that ends 'today' valid just after UTC midnight", () => {
    const instant = new Date("2026-11-09T01:30:00Z"); // still the 8th in Argentina
    const today = todayInZone(instant, "America/Argentina/Buenos_Aires");
    expect(describeValidity(validity({ end: "20261108" }), today)).toBeNull();
    // Using the UTC date would have wrongly reported it as expired.
    expect(describeValidity(validity({ end: "20261108" }), todayInZone(instant, "UTC"))).toMatch(/vencieron/);
  });
});
