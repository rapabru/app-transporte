import { describe, expect, it } from "vitest";
import type { Calendar, CalendarDate } from "@/lib/model/types";
import { projectWeekPattern } from "./calendar-projection";
import { SYNTHETIC_CALENDAR_END, SYNTHETIC_CALENDAR_START } from "./validity";

const add = (serviceId: string, date: string): CalendarDate => ({ serviceId, date, exceptionType: 1 });

describe("projectWeekPattern", () => {
  it("learns weekday, Saturday and Sunday services from calendar_dates and drops one-off ones", () => {
    // Shaped like the CABA bus feed: 1 = Saturday, 2 = Sunday, 3 = weekdays, 4 = a holiday.
    const dates: CalendarDate[] = [];
    // Monday 2019-09-30 to Sunday 2019-10-27: four weeks.
    for (let d = 0; d < 28; d++) {
      const date = new Date(Date.UTC(2019, 8, 30 + d));
      const ymd = date.toISOString().slice(0, 10).replace(/-/g, "");
      const weekday = date.getUTCDay();
      if (ymd === "20191012") dates.push(add("4", ymd)); // a Saturday holiday
      else dates.push(add(weekday === 6 ? "1" : weekday === 0 ? "2" : "3", ymd));
    }
    const { calendars, dropped } = projectWeekPattern([], dates, "20190930", "20191027");
    const days = Object.fromEntries(calendars.map((c) => [c.serviceId, c.days.map(Number).join("")]));
    expect(days).toEqual({ "1": "0000010", "2": "0000001", "3": "1111100" });
    expect(dropped).toEqual(["4"]);
    for (const c of calendars) expect([c.start, c.end]).toEqual([SYNTHETIC_CALENDAR_START, SYNTHETIC_CALENDAR_END]);
  });

  it("keeps calendar.txt weekdays and applies removals while learning", () => {
    const calendars: Calendar[] = [
      { serviceId: "LAB", days: [true, true, true, true, true, false, false], start: "20200203", end: "20200301" },
    ];
    // One Monday removed out of four: still a Monday service.
    const removals: CalendarDate[] = [{ serviceId: "LAB", date: "20200210", exceptionType: 2 }];
    const { calendars: projected } = projectWeekPattern(calendars, removals, "20200203", "20200301");
    expect(projected).toEqual([
      {
        serviceId: "LAB",
        days: [true, true, true, true, true, false, false],
        start: SYNTHETIC_CALENDAR_START,
        end: SYNTHETIC_CALENDAR_END,
        projected: true,
      },
    ]);
  });

  it("only looks at the last year of a long calendar", () => {
    const calendars: Calendar[] = [
      // Ran on Mondays for years, then switched to Tuesdays for the last year.
      { serviceId: "S", days: [true, false, false, false, false, false, false], start: "20100104", end: "20181231" },
      { serviceId: "S", days: [false, true, false, false, false, false, false], start: "20190101", end: "20191231" },
    ];
    const { calendars: projected, learnedFrom } = projectWeekPattern(calendars, [], "20100104", "20191231");
    expect(projected.map((c) => c.days.map(Number).join(""))).toEqual(["0100000"]);
    // 366 days, the last one included.
    expect(learnedFrom).toEqual({ start: "20181231", end: "20191231" });
  });
});
