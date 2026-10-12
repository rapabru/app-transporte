import { describe, expect, it } from "vitest";
import type { Calendar, Departure } from "@/lib/model/types";
import { activeServices, decodeStopDepartures, encodeStopDepartures, nextDepartures, stopFileName } from "./departures";

const calendars: Calendar[] = [
  { serviceId: "LAB", days: [true, true, true, true, true, false, false], start: "20260101", end: "20271231" },
  { serviceId: "FDS", days: [false, false, false, false, false, true, true], start: "20260101", end: "20271231" },
];

const dep = (serviceId: string, h: number, m = 0): Departure => ({
  routeId: "r",
  headsign: "X",
  serviceId,
  time: h * 3600 + m * 60,
});

describe("activeServices", () => {
  it("maps JS weekdays to GTFS order", () => {
    expect([...activeServices(new Date(2026, 9, 12), calendars, [])]).toEqual(["LAB"]); // Monday
    expect([...activeServices(new Date(2026, 9, 11), calendars, [])]).toEqual(["FDS"]); // Sunday
  });

  it("applies holiday exceptions", () => {
    const active = activeServices(new Date(2026, 9, 12), calendars, [
      { serviceId: "LAB", date: "20261012", exceptionType: 2 },
      { serviceId: "FDS", date: "20261012", exceptionType: 1 },
    ]);
    expect([...active]).toEqual(["FDS"]);
  });
});

describe("nextDepartures", () => {
  it("returns upcoming departures for active services only, rolling into the next day", () => {
    const now = new Date(2026, 9, 12, 8, 5); // Monday 08:05
    const result = nextDepartures([dep("LAB", 8), dep("LAB", 8, 10), dep("FDS", 8, 15), dep("LAB", 9)], now, calendars, []);
    expect(result.map((d) => new Date(d.at))).toEqual([
      new Date(2026, 9, 12, 8, 10),
      new Date(2026, 9, 12, 9),
      new Date(2026, 9, 13, 8),
      new Date(2026, 9, 13, 8, 10),
      new Date(2026, 9, 13, 9),
    ]);
  });

  it("includes after-midnight trips from the previous service day", () => {
    const now = new Date(2026, 9, 13, 0, 10); // Tuesday 00:10
    const result = nextDepartures([dep("LAB", 24, 20)], now, calendars, []);
    expect(new Date(result[0].at)).toEqual(new Date(2026, 9, 13, 0, 20));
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
