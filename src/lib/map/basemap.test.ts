import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { SourceSpecification, StyleSpecification } from "maplibre-gl";
import { describe, expect, it } from "vitest";
import { BASEMAP_SOURCE, basemapStyle, withOverlays } from "./basemap";

const style = basemapStyle("https://files.test/maps/x.pmtiles", "https://app.test");
const publicFile = (url: string) => join(process.cwd(), "public", decodeURI(url.replace("https://app.test/", "")));

describe("basemapStyle", () => {
  it("is a valid style that reads the map by ranges and credits OpenStreetMap", () => {
    expect(validateStyleMin(style)).toEqual([]);
    expect(style.sources[BASEMAP_SOURCE]).toMatchObject({ type: "vector", url: "pmtiles://https://files.test/maps/x.pmtiles" });
    expect(JSON.stringify(style.sources)).toContain("openstreetmap.org/copyright");
  });

  it("links to the licences of what it is made of", () => {
    expect(JSON.stringify(style.sources)).toContain("/licencias.txt");
    const licences = readFileSync(publicFile("https://app.test/licencias.txt"), "utf8");
    for (const what of ["OpenStreetMap", "ESA WorldCover", "CC BY 4.0", "Copyright (c) 2017 Mapzen", "Protomaps LLC", "OFL.txt"]) expect(licences).toContain(what);
  });

  it("asks for names in Spanish first", () => {
    const names = style.layers.filter((l) => l.type === "symbol" && JSON.stringify(l.layout?.["text-field"] ?? "").includes("name"));
    expect(names.length).toBeGreaterThan(5);
    for (const layer of names) expect(JSON.stringify(layer.layout), layer.id).toContain("name:es");
  });

  it("only uses fonts and icons that the app serves", () => {
    const fonts = new Set(JSON.stringify(style.layers).match(/Noto Sans [A-Z][a-z]+(?=")/g));
    expect(fonts.size).toBeGreaterThan(0);
    for (const font of fonts) {
      for (const range of ["0-255", "256-511", "8192-8447"]) {
        const url = style.glyphs!.replace("{fontstack}", font).replace("{range}", range);
        expect(existsSync(publicFile(url)), url).toBe(true);
      }
    }
    const icons = JSON.parse(readFileSync(publicFile(`${style.sprite as string}.json`), "utf8")) as object;
    expect(Object.keys(icons)).toEqual(expect.arrayContaining(["arrow", "capital", "townspot"]));
    for (const file of [".png", "@2x.json", "@2x.png"]) expect(existsSync(publicFile(`${style.sprite as string}${file}`)), file).toBe(true);
  });
});

describe("withOverlays", () => {
  const next: StyleSpecification = {
    version: 8,
    glyphs: "https://otro.test/{fontstack}/{range}.pbf",
    sources: { otro: { type: "vector", url: "https://otro.test" } },
    layers: [{ id: "fondo", type: "background" }],
  };

  it("carries the lines and stops, with their data, over to the other basemap", () => {
    const stops: SourceSpecification = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
    const current: StyleSpecification = {
      ...style,
      sources: { ...style.sources, stops },
      layers: [...style.layers, { id: "stops", type: "circle", source: "stops" }],
    };
    const merged = withOverlays(next, current);
    expect(Object.keys(merged.sources)).toEqual(["otro", "stops"]);
    expect(merged.sources.stops).toEqual(stops);
    expect(merged.layers.map((l) => l.id)).toEqual(["fondo", "stops"]);
    expect(merged.glyphs).toBe(next.glyphs);
  });

  it("is just the other basemap while nothing is drawn yet", () => {
    expect(withOverlays(next, undefined)).toBe(next);
    expect(withOverlays(next, style)).toEqual(next);
  });
});
