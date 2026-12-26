import { createPropertyExpression, latest, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import type { Entrance } from "@/lib/entrances/entrances";
import type { Route } from "@/lib/model/types";
import { ENTRANCES_LOAD_ZOOM, ENTRANCES_MIN_ZOOM, ENTRANCES_SOURCE, entranceLayers, entrancesGeoJson } from "./entrance-layer";

const entrance = (more: Partial<Entrance>): Entrance => ({
  id: "1", line: "C", station: "Retiro", to: "a Constitución", address: "Ramos Mejía 1300", neighborhood: "Retiro", lon: -58.37, lat: -34.59, ...more,
});
const route = (shortName: string, mode: Route["mode"], color: string) => ({ shortName, mode, color, textColor: "#FFFFFF" }) as Route;
const ROUTES = [route("C", "colectivo", "#123456"), route("C", "subte", "#0000FF")];
const properties = (more: Partial<Entrance>) => entrancesGeoJson([entrance(more)], ROUTES).features[0].properties!;

describe("entrancesGeoJson", () => {
  it("takes the colours of the subway line, not of a bus with the same name", () => {
    expect(properties({})).toEqual({ id: "1", line: "C", order: 0, color: "#0000FF", text: "#FFFFFF", ring: "#0f172a" });
  });

  it("fades what nobody can go in by", () => {
    expect(properties({ exitOnly: true, to: null }).color).toBe("#a6a6ff");
    expect(properties({ closed: true }).color).toBe("#a6a6ff");
  });

  it("puts what you can go in by over what you cannot", () => {
    const { features } = entrancesGeoJson([entrance({ id: "in" }), entrance({ id: "out", exitOnly: true })], ROUTES);
    expect(features.map((f) => [f.properties!.id, f.properties!.order])).toEqual([["out", 0], ["in", 1]]);
  });

  it("still draws a line that the network does not have", () => {
    expect(properties({ line: "F" })).toMatchObject({ line: "F", color: "#475569" });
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

  it("grows the circle and its light edge together, never under the 24 px that a finger needs", () => {
    const radius = (id: string, zoom: number) => {
      const paint = layers.find((l) => l.id === id)!.paint as { "circle-radius": never };
      const parsed = createPropertyExpression(paint["circle-radius"], "circle-radius", latest.paint_circle["circle-radius"] as never);
      if (parsed.result !== "success") throw new Error(id);
      return parsed.value.evaluate({ zoom }) as number;
    };
    expect([radius("entrances", 15), radius("entrances-edge", 15)]).toEqual([9, 12]);
    expect([radius("entrances", 18), radius("entrances-edge", 18)]).toEqual([12, 15]);
  });
});
