import { describe, expect, it } from "vitest";
import type { Trip } from "@/lib/model/types";
import type { RoutingPattern } from "@/lib/routing/types";
import { LineStopsBuilder, mergePatterns } from "./line-stops";

describe("mergePatterns", () => {
  it("keeps the main pattern as it is when the others are part of it", () => {
    expect(mergePatterns([[1, 2, 3, 4], [2, 3], [1, 4]])).toEqual([1, 2, 3, 4]);
  });

  it("puts the stops of a longer run where that run visits them", () => {
    expect(mergePatterns([[2, 3, 5], [1, 2, 3, 4, 5, 6]])).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("loses no stop when the line branches", () => {
    expect(mergePatterns([[1, 2, 3], [1, 2, 8, 9]])).toEqual([1, 2, 8, 9, 3]);
  });

  it("keeps a loop closed and does not repeat a stop visited in another order", () => {
    expect(mergePatterns([[1, 2, 3, 1]])).toEqual([1, 2, 3, 1]);
    expect(mergePatterns([[1, 2, 3], [3, 2, 1]])).toEqual([1, 2, 3]);
  });

  it("is empty without patterns", () => {
    expect(mergePatterns([])).toEqual([]);
  });
});

describe("LineStopsBuilder", () => {
  const pattern = (routeId: string, stops: number[], trips: number): RoutingPattern => ({
    routeId,
    stops,
    trips: Array.from({ length: trips }, () => ({ serviceId: "S", times: stops.map((_, i) => i * 60) })),
  });
  const trip = (directionId: 0 | 1, headsign: string) => ({ directionId, headsign }) as Trip;

  it("gives one list per direction, named after its most frequent services", () => {
    const builder = new LineStopsBuilder();
    builder.add(pattern("R", [2, 1, 0], 5), trip(1, "Norte"));
    builder.add(pattern("R", [0, 1], 1), trip(0, "Centro"));
    builder.add(pattern("R", [0, 1, 2], 9), trip(0, "Sur"));
    builder.add(pattern("Q", [0, 2], 1), trip(0, ""));
    expect([...builder.files((i) => `s${i}`)]).toEqual([
      ["R", { directions: [
        { headsign: "Sur", stops: ["s0", "s1", "s2"], partial: true },
        { headsign: "Norte", stops: ["s2", "s1", "s0"] },
      ] }],
      ["Q", { directions: [{ headsign: "", stops: ["s0", "s2"] }] }],
    ]);
  });
});
