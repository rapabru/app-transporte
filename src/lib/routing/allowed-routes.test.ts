import { describe, expect, it } from "vitest";
import { allowedRoutes } from "./allowed-routes";

const ROUTES = [
  { id: "C", mode: "subte" as const, hasLiveFeed: true },
  { id: "ROCA", mode: "tren" as const, hasLiveFeed: false },
  { id: "60", mode: "colectivo" as const, hasLiveFeed: true },
];

describe("allowedRoutes", () => {
  it("does not restrict the plan when nothing is filtered", () => {
    expect(allowedRoutes(ROUTES, { liveOnly: false, avoidModes: [] })).toBeUndefined();
  });

  it("leaves out the avoided modes", () => {
    expect(allowedRoutes(ROUTES, { liveOnly: false, avoidModes: ["colectivo"] })).toEqual(["C", "ROCA"]);
  });

  it("combines the avoided modes with the live feed filter", () => {
    expect(allowedRoutes(ROUTES, { liveOnly: true, avoidModes: ["colectivo"] })).toEqual(["C"]);
  });

  it("allows no route, instead of all of them, when every mode is avoided", () => {
    expect(allowedRoutes(ROUTES, { liveOnly: false, avoidModes: ["subte", "tren", "colectivo"] })).toEqual([]);
  });
});
