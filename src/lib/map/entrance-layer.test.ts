import { createPropertyExpression, latest, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import type { Entrance } from "@/lib/entrances/entrances";
import type { Route } from "@/lib/model/types";
import { SIGN } from "./entrance-icon";
import { ENTRANCES_LOAD_ZOOM, ENTRANCES_MIN_ZOOM, ENTRANCES_SOURCE, entranceLayers, entrancesGeoJson, mainEntrances } from "./entrance-layer";

const entrance = (more: Partial<Entrance>): Entrance => ({
  id: "1", line: "C", station: "Retiro", to: "a Constitución", address: "Ramos Mejía 1300", neighborhood: "Retiro", lon: -58.37, lat: -34.59, ...more,
});
const route = (shortName: string, mode: Route["mode"], color: string) => ({ shortName, mode, color, textColor: "#FFFFFF" }) as Route;
const ROUTES = [route("C", "colectivo", "#123456"), route("C", "subte", "#0000FF")];
const properties = (more: Partial<Entrance>) => entrancesGeoJson([entrance(more)], ROUTES).features[0].properties!;

describe("entrancesGeoJson", () => {
  it("takes the colours of the subway line, not of a bus with the same name", () => {
    expect(properties({})).toEqual({ id: "1", order: 0, main: true, sign: "boca|C|#0000FF|#FFFFFF|#0f172a" });
  });

  it("fades what nobody can go in by", () => {
    expect(properties({ exitOnly: true, to: null }).sign).toContain("|#a6a6ff|");
    expect(properties({ closed: true }).sign).toContain("|#a6a6ff|");
  });

  it("puts what you can go in by over what you cannot", () => {
    const { features } = entrancesGeoJson([entrance({ id: "in" }), entrance({ id: "out", exitOnly: true })], ROUTES);
    expect(features.map((f) => [f.properties!.id, f.properties!.order])).toEqual([["out", 0], ["in", 1]]);
  });

  it("still draws a line that the network does not have", () => {
    expect(properties({ line: "F" })).toMatchObject({ sign: "boca|F|#475569|#ffffff|#0f172a" });
  });
});

describe("mainEntrances", () => {
  it("takes the most central one of each station and line that lets people in", () => {
    const all = [
      entrance({ id: "north", lat: -34.58 }), entrance({ id: "middle", lat: -34.591 }), entrance({ id: "south", lat: -34.6 }),
      entrance({ id: "exit", lat: -34.59, exitOnly: true }), entrance({ id: "other line", line: "E" }), entrance({ id: "closed", station: "Otra", closed: true }),
    ];
    expect([...mainEntrances(all)]).toEqual(["middle", "other line", "closed"]);
  });
});

describe("entranceLayers", () => {
  const layers = entranceLayers();

  it("is a valid style, over any basemap", () => {
    const source = { type: "geojson", data: entrancesGeoJson([entrance({})], ROUTES) } as const;
    expect(validateStyleMin({ version: 8, sources: { [ENTRANCES_SOURCE]: source }, layers } as StyleSpecification)).toEqual([]);
  });

  it("starts at zoom 15, hidden until the data is here, which is asked for a little before", () => {
    for (const layer of layers) {
      expect(layer).toMatchObject({ minzoom: ENTRANCES_MIN_ZOOM, layout: { visibility: "none" } });
    }
    expect(ENTRANCES_MIN_ZOOM).toBe(15);
    expect(ENTRANCES_LOAD_ZOOM).toBeLessThan(ENTRANCES_MIN_ZOOM);
  });

  it("never goes under the 24 px that a finger needs", () => {
    const layout = layers.find((l) => l.id === "entrances")!.layout as { "icon-size": never };
    const size = createPropertyExpression(layout["icon-size"], "icon-size", latest.layout_symbol["icon-size"] as never);
    if (size.result !== "success") throw new Error("icon-size");
    expect(size.value.evaluate({ zoom: ENTRANCES_MIN_ZOOM }) * Math.min(SIGN.width, SIGN.height)).toBeGreaterThanOrEqual(24);
  });
});
