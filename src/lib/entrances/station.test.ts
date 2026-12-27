import { describe, expect, it } from "vitest";
import type { Route, Stop } from "@/lib/model/types";
import type { Entrance } from "./entrances";
import { entrancesOf, stationOf } from "./station";

const route = (shortName: string, mode: Route["mode"] = "subte") => ({ id: `${mode}:${shortName}`, shortName, mode }) as Route;
const ROUTES = [route("B"), route("D"), route("B", "colectivo")];
const stop = (id: string, lat: number, routeIds: string[], modes: Stop["modes"] = ["subte"]) => ({ id, lat, lon: -58.38, routeIds, modes }) as Stop;
// A thousandth of a degree is 111 metres.
const STOPS = [stop("b1", -34.6, ["subte:B"]), stop("b2", -34.604, ["subte:B"]), stop("d1", -34.6005, ["subte:D"]), stop("bus", -34.601, ["colectivo:B"], ["colectivo"])];
const boca = (id: string, lat: number, more: Partial<Entrance> = {}) => ({ id, line: "B", lon: -58.38, lat, ...more }) as Entrance;

describe("stationOf", () => {
  it("is the nearest station of its line, whatever else is closer", () => {
    expect(stationOf(boca("1", -34.601), STOPS, ROUTES)?.id).toBe("b1");
    expect(stationOf(boca("1", -34.603), STOPS, ROUTES)?.id).toBe("b2");
    expect(stationOf(boca("1", -34.601, { line: "D" }), STOPS, ROUTES)?.id).toBe("d1");
  });

  it("is none when the timetables do not have it", () => {
    expect(stationOf(boca("1", -34.61), STOPS, ROUTES)).toBeUndefined();
    expect(stationOf(boca("1", -34.6, { line: "H" }), STOPS, ROUTES)).toBeUndefined();
  });
});

describe("entrancesOf", () => {
  it("puts the lifts first and the exits last, and leaves out other stations", () => {
    const all = [boca("exit", -34.6, { exitOnly: true, lift: true }), boca("stairs", -34.6), boca("lift", -34.601, { lift: true }), boca("other", -34.604)];
    expect(entrancesOf(STOPS[0], all, STOPS, ROUTES).map((e) => e.id)).toEqual(["lift", "stairs", "exit"]);
  });
});
