import { describe, expect, it } from "vitest";
import type { NetworkBundle } from "@/lib/model/types";
import { DENSE_NETWORK_STOPS, drawnModes, mergeLines, routeLines, splitShapes, stretchesByUse } from "./route-lines";

type Point = [number, number];
const [A, B, C, D, E]: Point[] = [[0, 0], [1, 0], [2, 0], [3, 0], [2, 1]];

/** Every stretch of a drawing, whatever its direction, in a fixed order. */
const stretches = (lines: Point[][]) =>
  lines.flatMap((line) => line.slice(1).map((p, i) => [p.join(), line[i].join()].sort().join(" "))).sort();

describe("mergeLines", () => {
  it("draws a shared stretch once, also when it is ridden the other way", () => {
    const merged = mergeLines([[A, B, C, D], [D, C, B, A], [A, B, C]]);
    expect(merged).toHaveLength(1);
    expect(stretches(merged)).toEqual(stretches([[A, B, C, D]]));
  });

  it("splits only where lines branch, and loses no stretch", () => {
    const merged = mergeLines([[A, B, C, D], [A, B, C, E]]);
    expect(merged).toHaveLength(3);
    expect(stretches(merged)).toEqual(stretches([[A, B, C], [C, D], [C, E]]));
  });

  it("closes a loop without corners", () => {
    const merged = mergeLines([[B, C, E, B]]);
    expect(merged).toHaveLength(1);
    expect(merged[0][0]).toEqual(merged[0].at(-1));
    expect(stretches(merged)).toEqual(stretches([[B, C, E, B]]));
  });

  it("ignores repeated points and lines without a stretch", () => {
    expect(mergeLines([[A, A, B], [C], []])).toEqual([[A, B]]);
  });
});

describe("drawnModes", () => {
  it("leaves the buses out of a dense network until they are asked for", () => {
    expect(drawnModes([], 43_929)).toEqual(["subte", "tren"]);
    expect(drawnModes(["colectivo"], 43_929)).toEqual(["colectivo"]);
  });

  it("draws every mode of a small network", () => {
    expect(drawnModes([], 17)).toEqual(expect.arrayContaining(["subte", "tren", "colectivo", "interurbano"]));
  });
});

describe("splitShapes", () => {
  const network = (stopCount: number) =>
    ({
      stops: Array.from({ length: stopCount }, () => ({})),
      shapes: ["bus", "metro", "both", "unused"].map((id) => ({ id, coordinates: [A, B] })),
      routes: [
        { id: "60A", mode: "colectivo", shapeIds: ["bus", "both"] },
        { id: "C", mode: "subte", shapeIds: ["metro", "both"] },
      ],
    }) as unknown as NetworkBundle;

  it("leaves for later only what a dense network does not draw on opening, and loses nothing", () => {
    const { bundle, later } = splitShapes(network(DENSE_NETWORK_STOPS + 1));
    expect(bundle.shapes.map((s) => s.id)).toEqual(["metro", "both"]);
    expect(bundle.moreShapes).toBe(true);
    expect(later.map((s) => s.id)).toEqual(["bus", "unused"]);
  });

  it("does not split a small network", () => {
    const whole = network(3);
    expect(splitShapes(whole)).toEqual({ bundle: whole, later: [] });
  });
});

describe("stretchesByUse", () => {
  it("tells the streets apart by the lines on them, whichever way they run, and counts the branches of a line once", () => {
    const drawing = (line: string, ...points: Point[]) => ({ line, points });
    const byUse = stretchesByUse([drawing("60", A, B, C, D), drawing("60", A, B), drawing("152", C, B), ...["1", "2", "3", "4"].map((l) => drawing(l, D, C))]);
    expect(stretches(byUse.get(1)!)).toEqual(stretches([[A, B]]));
    expect(stretches(byUse.get(2)!)).toEqual(stretches([[B, C]]));
    expect(stretches(byUse.get(3)!)).toEqual(stretches([[C, D]]));
  });
});

describe("routeLines", () => {
  const bundle = {
    shapes: [{ id: "1", coordinates: [A, B] }, { id: "2", coordinates: [B, A] }],
    routes: [
      { id: "60A", mode: "colectivo", color: "#111111", shapeIds: ["1"] },
      { id: "60B", mode: "colectivo", color: "#111111", shapeIds: ["2"] },
      { id: "C", mode: "subte", color: "#0000ff", shapeIds: ["1", "missing"] },
    ],
  } as unknown as NetworkBundle;

  it("merges lines of one colour and keeps the others apart", () => {
    const colors = (modes: Parameters<ReturnType<typeof routeLines>>[0]) =>
      routeLines(bundle.routes, bundle.shapes)(modes).features.map((f) => f.properties?.color);
    expect(colors(["colectivo"])).toEqual(["#111111"]);
    expect(colors(["subte", "colectivo"])).toEqual(["#0000ff", "#111111"]);
    expect(colors(["tren"])).toEqual([]);
  });
});
