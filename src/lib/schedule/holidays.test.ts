import { describe, expect, it } from "vitest";
import { argentineHolidayOn, argentineHolidays, easterSunday, isArgentineHoliday, movedHoliday } from "./holidays";
import type { CivilDate } from "./time";

const ymd = (text: string): CivilDate => ({ year: +text.slice(0, 4), month: +text.slice(4, 6), day: +text.slice(6, 8) });
const dates = (year: number) => argentineHolidays(year).map((h) => h.date);

describe("easterSunday", () => {
  it("computes Easter Sunday", () => {
    expect(easterSunday(2024)).toEqual({ year: 2024, month: 3, day: 31 });
    expect(easterSunday(2025)).toEqual({ year: 2025, month: 4, day: 20 });
    expect(easterSunday(2026)).toEqual({ year: 2026, month: 4, day: 5 });
    expect(easterSunday(2027)).toEqual({ year: 2027, month: 3, day: 28 });
  });

  it("gets the early and late extremes right", () => {
    expect(easterSunday(2008)).toEqual({ year: 2008, month: 3, day: 23 });
    expect(easterSunday(2038)).toEqual({ year: 2038, month: 4, day: 25 });
  });
});

describe("movedHoliday (Ley 27.399, art. 6)", () => {
  it("moves Tuesday and Wednesday to the Monday before", () => {
    expect(movedHoliday(ymd("20250617"))).toEqual(ymd("20250616")); // Tuesday
    expect(movedHoliday(ymd("20260617"))).toEqual(ymd("20260615")); // Wednesday
  });

  it("moves Thursday and Friday to the Monday after", () => {
    expect(movedHoliday(ymd("20270617"))).toEqual(ymd("20270621")); // Thursday
    expect(movedHoliday(ymd("20261120"))).toEqual(ymd("20261123")); // Friday
  });

  it("leaves Monday, Saturday and Sunday alone", () => {
    expect(movedHoliday(ymd("20261012"))).toEqual(ymd("20261012"));
    expect(movedHoliday(ymd("20271120"))).toEqual(ymd("20271120"));
    expect(movedHoliday(ymd("20250817"))).toEqual(ymd("20250817"));
  });
});

describe("argentineHolidays", () => {
  it("matches the official 2026 calendar", () => {
    // argentina.gob.ar/jefatura/feriados-nacionales-2026, without the días no laborables.
    expect(dates(2026)).toEqual([
      "20260101", // Año Nuevo
      "20260216", // Carnaval
      "20260217", // Carnaval
      "20260323", // turístico
      "20260324", // Memoria
      "20260402", // Malvinas
      "20260403", // Viernes Santo
      "20260501",
      "20260525",
      "20260615", // Güemes (17/6, Wednesday)
      "20260620", // Belgrano, a Saturday
      "20260709",
      "20260710", // turístico
      "20260817", // San Martín
      "20261012", // Diversidad Cultural
      "20261109", // Visita del Papa León XIV (Decreto 1103/2026)
      "20261123", // Soberanía Nacional (20/11, Friday)
      "20261207", // turístico
      "20261208",
      "20261225",
    ]);
  });

  it("matches the official 2025 calendar, with Sunday 12 October moved to Friday by decree", () => {
    expect(dates(2025)).toEqual([
      "20250101",
      "20250303",
      "20250304",
      "20250324",
      "20250402",
      "20250418",
      "20250501",
      "20250502", // turístico
      "20250525",
      "20250616", // Güemes (17/6, Tuesday)
      "20250620",
      "20250709",
      "20250815", // turístico
      "20250817", // San Martín, a Sunday, not moved
      "20251010", // Diversidad Cultural, moved from Sunday 12/10
      "20251121", // turístico
      "20251124", // Soberanía Nacional (20/11, Thursday)
      "20251208",
      "20251225",
    ]);
  });

  it("computes 2027 from the law alone: its bridge days are not published yet", () => {
    expect(dates(2027)).toEqual([
      "20270101",
      "20270208", // Carnaval
      "20270209",
      "20270324",
      "20270326", // Viernes Santo
      "20270402",
      "20270501",
      "20270525",
      "20270620", // Belgrano, a Sunday
      "20270621", // Güemes (17/6, Thursday)
      "20270709",
      "20270816", // San Martín (17/8, Tuesday)
      "20271011", // Diversidad Cultural (12/10, Tuesday)
      "20271120", // Soberanía Nacional, a Saturday
      "20271208",
      "20271225",
    ]);
  });

  it("labels each holiday with its kind", () => {
    const byDate = new Map(argentineHolidays(2026).map((h) => [h.date, h]));
    expect(byDate.get("20260403")).toMatchObject({ name: "Viernes Santo", kind: "inamovible" });
    expect(byDate.get("20260615")).toMatchObject({ kind: "trasladable" });
    expect(byDate.get("20260710")).toMatchObject({ kind: "turistico" });
    expect(byDate.get("20261109")).toMatchObject({ kind: "extraordinario" });
  });

  it("does not count Jueves Santo, a día no laborable", () => {
    expect(isArgentineHoliday(ymd("20260402"))).toBe(true); // Malvinas, which falls on Jueves Santo this year
    expect(isArgentineHoliday(ymd("20250417"))).toBe(false);
    expect(isArgentineHoliday(ymd("20270325"))).toBe(false);
  });

  it("keeps two holidays that share a date", () => {
    // 2 April 2021 was also Good Friday.
    const april2 = argentineHolidays(2021).filter((h) => h.date === "20210402");
    expect(april2.map((h) => h.name).sort()).toEqual(["Día del Veterano y de los Caídos en la Guerra de Malvinas", "Viernes Santo"]);
  });

  it("gives the computed holidays only for a year without decrees", () => {
    expect(dates(2030)).toHaveLength(16);
  });

  it("returns copies, so callers cannot corrupt the cache", () => {
    argentineHolidays(2026)[0].date = "x";
    expect(dates(2026)[0]).toBe("20260101");
  });
});

describe("argentineHolidayOn / isArgentineHoliday", () => {
  it("finds the holiday on a date, and nothing on an ordinary day", () => {
    expect(argentineHolidayOn(ymd("20261123"))).toMatchObject({ name: "Día de la Soberanía Nacional" });
    expect(argentineHolidayOn(ymd("20261120"))).toBeUndefined();
    expect(isArgentineHoliday(ymd("20261120"))).toBe(false);
    expect(isArgentineHoliday(ymd("20261207"))).toBe(true);
  });
});
