import { describe, expect, it } from "vitest";
import type { NetworkBundle, Route, Stop } from "@/lib/model/types";
import type { Journey, Leg } from "@/lib/routing/types";
import { cutLine, tripGeoJson } from "./trip-lines";

type Point = [number, number];
// 0.01 degrees is about 1.1 km.
const at = (x: number, y: number): Point => [-58 + x / 100, -34 + y / 100];
const near = (actual: Point[], expected: Point[]) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((p, i) => p.forEach((v, axis) => expect(v).toBeCloseTo(expected[i][axis], 6)));
};

describe("cutLine", () => {
  const bend = [at(0, 0), at(4, 0), at(4, 4)];

  it("follows the bends between the two stops and leaves the rest out", () => {
    const cut = cutLine(bend, [at(1, 0), at(4, 1)])!;
    near(cut.line, [at(1, 0), at(4, 0), at(4, 1)]);
    expect(cut.offset).toBeLessThan(1);
  });

  it("cuts inside a single stretch", () => {
    near(cutLine(bend, [at(1, 0), at(2, 0), at(3, 0)])!.line, [at(1, 0), at(3, 0)]);
  });

  it("does not go against the line's direction", () => {
    const back = cutLine(bend, [at(4, 3), at(1, 0)]);
    expect(back === null || back.offset > 250).toBe(true);
  });

  it("uses the stops in between to tell the way out from the way back", () => {
    // Out along y = 0, back along the same street, then up.
    const outAndBack = [at(0, 0), at(5, 0), at(0, 0), at(0, 3)];
    near(cutLine(outAndBack, [at(2, 0), at(5, 0), at(2, 0), at(0, 2)])!.line, [at(2, 0), at(5, 0), at(0, 0), at(0, 2)]);
    near(cutLine(outAndBack, [at(2, 0), at(1, 0), at(0, 2)])!.line, [at(2, 0), at(0, 0), at(0, 2)]);
  });

  it("goes all the way round a loop that ends where it starts", () => {
    const loop = [at(0, 0), at(2, 0), at(2, 2), at(0, 0)];
    near(cutLine(loop, [at(0, 0), at(2, 1), at(0, 0)])!.line, loop);
  });

  it("gives nothing without a line or without two stops", () => {
    expect(cutLine([at(0, 0)], [at(0, 0), at(1, 0)])).toBeNull();
    expect(cutLine(bend, [at(0, 0)])).toBeNull();
  });
});

describe("tripGeoJson", () => {
  const stops = { A: at(0, 0), B: at(4, 1), C: at(4, 4), D: at(5, 4) };
  const bundle = {
    stops: Object.entries(stops).map(([id, [lon, lat]]) => ({ id, lon, lat }) as Stop),
    routes: [{ id: "R", color: "#ff0000", shapeIds: ["back", "out", "missing"] } as Route],
  } as NetworkBundle;
  const shapes = (out: Point[]) => [{ id: "back", coordinates: [...out].reverse() }, { id: "out", coordinates: out }];
  const ride: Leg = { type: "ride", routeId: "R", fromStop: "A", toStop: "C", stops: ["A", "B", "C"], depart: 0, arrive: 60 };
  const walk: Leg = { type: "walk", fromStop: "C", toStop: "D", depart: 60, arrive: 120 };
  const journey: Journey = { depart: 0, arrive: 120, transfers: 0, legs: [ride, walk] };
  const lineOf = (collection: GeoJSON.FeatureCollection, kind: string) => {
    const found = collection.features.filter((f) => f.properties?.kind === kind);
    expect(found).toHaveLength(1);
    return { color: found[0].properties?.color, line: (found[0].geometry as GeoJSON.LineString).coordinates as Point[] };
  };

  it("draws the ride along its route in the direction of travel, the walk straight, and every change", () => {
    const drawn = tripGeoJson(bundle, shapes([at(0, 0), at(4, 0), at(4, 4)]), journey);
    const { color, line } = lineOf(drawn, "ride");
    expect(color).toBe("#ff0000");
    near(line, [at(0, 0), at(4, 0), at(4, 4)]);
    near(lineOf(drawn, "walk").line, [stops.C, stops.D]);
    expect(drawn.features.filter((f) => f.properties?.kind === "stop")).toHaveLength(3);
  });

  it("joins the stops when the route's drawing goes elsewhere", () => {
    const drawn = tripGeoJson(bundle, shapes([at(50, 50), at(60, 50)]), journey);
    near(lineOf(drawn, "ride").line, [stops.A, stops.B, stops.C]);
  });
});
