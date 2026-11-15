import { describe, expect, it } from "vitest";
import { createEngine, type Schedule } from "./engine";
import { zonedInstantOn } from "@/lib/schedule/time";
import type { RoutingBundle } from "./types";

const TZ = "America/Argentina/Buenos_Aires";
const bundle: RoutingBundle = {
  region: "amba",
  stopIds: ["A", "B"],
  stopCoords: [[-58, -34.5], [-58, -34.51]],
  patterns: [
    { routeId: "R1", stops: [0, 1], trips: [{ serviceId: "S", times: [8 * 3600, 8 * 3600 + 600] }] },
    { routeId: "R2", stops: [0, 1], trips: [{ serviceId: "S", times: [8 * 3600 + 60, 8 * 3600 + 300] }] },
  ],
};
const schedule: Schedule = {
  calendars: [{ serviceId: "S", days: [true, true, true, true, true, true, true], start: "20260101", end: "20261231" }],
  calendarDates: [],
};

describe("routing engine", () => {
  const engine = createEngine(bundle, schedule);
  const at = zonedInstantOn(Date.parse("2026-11-16T12:00:00Z"), 0, 7 * 3600 + 55 * 60, TZ);

  it("plans a ride from the schedule of the day", () => {
    const { journeys } = engine.plan({ from: "A", to: "B", departureMs: at, timeZone: TZ });
    expect(journeys).toHaveLength(1);
    expect(journeys[0].legs[0]).toMatchObject({ type: "ride", routeId: "R2" });
  });

  it("honours the allowed routes list", () => {
    const { journeys } = engine.plan({ from: "A", to: "B", allowedRoutes: ["R1"], departureMs: at, timeZone: TZ });
    expect(journeys[0].legs[0]).toMatchObject({ routeId: "R1" });
  });

  it("finds nothing for unknown stops", () => {
    expect(engine.plan({ from: "A", to: "NOPE", departureMs: at, timeZone: TZ }).journeys).toEqual([]);
  });
});
