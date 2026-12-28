import { describe, expect, it } from "vitest";
import type { Mode, Stop } from "@/lib/model/types";
import { distanceText, metersBetween, nearbyStops, regionAt } from "./nearby";

const OBELISCO = { lon: -58.3816, lat: -34.6037 };
/** A stop so many metres north of the Obelisco. */
const stop = (id: string, meters: number, modes: Mode[] = ["colectivo"]): Stop => ({
  id,
  region: "amba",
  name: id,
  lon: OBELISCO.lon,
  lat: OBELISCO.lat + meters / 111_320,
  modes,
  routeIds: [],
});

describe("metersBetween", () => {
  it("measures a known distance: from the Obelisco to Plaza de Mayo", () => {
    expect(metersBetween(OBELISCO, { lon: -58.3722, lat: -34.6083 })).toBeCloseTo(1_002, -2);
  });
});

describe("nearbyStops", () => {
  it("lists the nearest first, only those within walking distance", () => {
    const found = nearbyStops([stop("lejos", 1_600), stop("b", 300), stop("a", 50)], OBELISCO, []);
    expect(found.inRegion && found.stops.map((s) => s.stop.id)).toEqual(["a", "b"]);
    expect(found.inRegion && found.stops[1].meters).toBeCloseTo(300, 0);
  });

  it("lists ten at most", () => {
    const stops = Array.from({ length: 30 }, (_, i) => stop(String(i), 10 * i));
    const found = nearbyStops(stops, OBELISCO, []);
    expect(found.inRegion && found.stops.map((s) => s.stop.id)).toEqual(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"]);
  });

  it("follows the mode tabs", () => {
    const stops = [stop("bus", 10), stop("subte", 400, ["subte"])];
    const found = nearbyStops(stops, OBELISCO, ["subte", "tren"]);
    expect(found.inRegion && found.stops.map((s) => s.stop.id)).toEqual(["subte"]);
  });

  it("tells a place without stops nearby from one outside the region, whatever the tabs say", () => {
    expect(nearbyStops([stop("a", 5_000)], OBELISCO, [])).toEqual({ inRegion: true, stops: [] });
    expect(nearbyStops([stop("a", 5_000)], OBELISCO, ["subte"])).toEqual({ inRegion: true, stops: [] });
    expect(nearbyStops([stop("a", 50_000)], OBELISCO, [])).toEqual({ inRegion: false });
    expect(nearbyStops([], OBELISCO, [])).toEqual({ inRegion: false });
  });
});

describe("regionAt", () => {
  const regions = [
    { id: "amba", center: [-58.4, -34.62] as [number, number] },
    { id: "laplata", center: [-57.95, -34.92] as [number, number] },
  ];
  it("finds the nearest region, and none far from all of them", () => {
    expect(regionAt(regions, OBELISCO)?.id).toBe("amba");
    expect(regionAt(regions, { lon: -57.95, lat: -34.9 })?.id).toBe("laplata");
    expect(regionAt(regions, { lon: -68.8, lat: -32.9 })).toBeUndefined();
  });
});

describe("distanceText", () => {
  it.each([
    [0, "10 m"],
    [84, "80 m"],
    [994, "990 m"],
    [996, "1 km"],
    [1_249, "1,2 km"],
  ])("%d m", (meters, text) => {
    expect(distanceText(meters)).toBe(text);
  });
});
