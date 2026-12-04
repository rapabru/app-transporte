import { describe, expect, it } from "vitest";
import { serviceDayLabel } from "./day-label";

const BA = "America/Argentina/Buenos_Aires";
// Monday 30 November 2026, 23:59 in Buenos Aires (02:59 UTC on 1 December).
const mondayNight = Date.UTC(2026, 11, 1, 2, 59);

describe("serviceDayLabel", () => {
  it("names the next day as tomorrow, with its weekday and date", () => {
    expect(serviceDayLabel({ year: 2026, month: 12, day: 1 }, mondayNight, BA)).toEqual({
      relative: "mañana",
      date: "martes 1 de diciembre",
    });
  });

  it("counts the days in the agency's zone, not in UTC", () => {
    // In UTC it is already Tuesday, so Tuesday is today.
    expect(serviceDayLabel({ year: 2026, month: 12, day: 1 }, mondayNight, "UTC").relative).toBe("hoy");
  });

  it("covers today, the day after tomorrow, and days further off or past", () => {
    const label = (day: number) => serviceDayLabel({ year: 2026, month: 11, day }, mondayNight, BA);
    expect(label(30)).toEqual({ relative: "hoy", date: "lunes 30 de noviembre" });
    expect(serviceDayLabel({ year: 2026, month: 12, day: 2 }, mondayNight, BA)).toEqual({
      relative: "pasado mañana",
      date: "miércoles 2 de diciembre",
    });
    expect(serviceDayLabel({ year: 2026, month: 12, day: 3 }, mondayNight, BA).relative).toBeNull();
    expect(label(29)).toEqual({ relative: null, date: "domingo 29 de noviembre" });
  });

  it("crosses a year", () => {
    const newYearsEve = Date.UTC(2026, 11, 31, 15);
    expect(serviceDayLabel({ year: 2027, month: 1, day: 1 }, newYearsEve, BA)).toEqual({
      relative: "mañana",
      date: "viernes 1 de enero",
    });
  });
});
