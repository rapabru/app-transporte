import { createPropertyExpression, latest, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { basemapStyle } from "./basemap";
import { entranceLook, LIGHT } from "./entrance-layer";
import { BASEMAP_THEMES, type BasemapName, basemapNamed, DEFAULT_BASEMAP, NORMAL_BASEMAP } from "./basemap-themes";

const NAMES = Object.keys(BASEMAP_THEMES) as BasemapName[];
const publicFile = (url: string) => join(process.cwd(), "public", decodeURI(url.replace("https://app.test/", "")));

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb;
const linear = (hex: string) => rgb(hex).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as Rgb;

/** WCAG 2 contrast ratio. */
function contrast(a: string, b: string): number {
  const [dark, light] = [a, b].map((hex) => linear(hex).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0)).sort((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
}

/** How different two colours look: distance in OKLab, times 100. About 2 is the least an eye tells apart. */
function difference(a: string, b: string): number {
  const lab = (hex: string) => {
    const [r, g, b] = linear(hex);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [p, q] = [lab(a), lab(b)];
  return 100 * Math.hypot(...p.map((c, i) => c - q[i]));
}

// As they come in the AMBA feeds: subway lines A to H, the Premetro, and every train line.
const TEXT_ON = { A: "#000000", B: "#000000", C: "#FFFFFF", D: "#000000", E: "#FFFFFF", H: "#000000" };
const LINES = { A: "#A5C8FF", B: "#FF0000", C: "#0000FF", D: "#00AC67", E: "#8300BB", H: "#FFF300", premetro: "#FFBD33", tren: "#0e7490", colectivo: "#64748b" };

describe.each(NAMES)("basemap style %s", (name) => {
  const style = basemapStyle("https://files.test/maps/x.pmtiles", "https://app.test", name);

  it("is valid", () => {
    expect(validateStyleMin(style)).toEqual([]);
  });

  it("only uses fonts and icons that the app serves", () => {
    const text = JSON.stringify(style.layers);
    // The library also names fonts for scripts that no place here is written in.
    for (const [font] of text.matchAll(/Noto Sans [A-Z][a-z]+(?=")/g)) {
      expect(existsSync(publicFile(style.glyphs!.replace("{fontstack}", font).replace("{range}", "0-255"))), font).toBe(true);
    }
    const icons = Object.keys(JSON.parse(readFileSync(publicFile(`${style.sprite as string}.json`), "utf8")) as object);
    for (const layer of style.layers) {
      if (layer.type !== "symbol" || layer.layout?.["icon-image"] === undefined) continue;
      const image = JSON.stringify(layer.layout["icon-image"]);
      expect(icons.some((icon) => image.includes(icon) || image.includes(icon.replace(/\dchar$/, ""))), `${layer.id}: ${image}`).toBe(true);
    }
    expect(style.layers.map((l) => l.id), "it needs icons that the app does not serve").not.toContain("pois");
  });

  it("changes only layers that exist", () => {
    const known = basemapStyle("https://files.test/maps/x.pmtiles", "https://app.test", "clasico").layers.map((l) => l.id);
    expect(known).toEqual(expect.arrayContaining(Object.keys(BASEMAP_THEMES[name].layers ?? {})));
  });
});

describe.each(NAMES)("colours of %s", (name) => {
  const { palette: p, lineEdge } = BASEMAP_THEMES[name];
  const ground = [p.land, p.green, p.wood, p.grounds, p.square, p.airport, p.building, p.street, p.faint, p.halo];

  it("has names of towns and avenues that read over whatever is under them", () => {
    for (const under of [...ground, p.road, p.water]) {
      expect(contrast(p.cityName, under), `towns over ${under}`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.streetName, under), `avenues over ${under}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("writes large towns smaller than the usual style does, and lets names move aside for a station", () => {
    // The "clasico" look keeps the library's own sizes and shields: only the new ones change them.
    if (name === "clasico") return;
    const size = (style: BasemapName) => {
      const layer = basemapStyle("https://files.test/x.pmtiles", "https://app.test", style).layers.find((l) => l.id === "places_locality")!;
      const parsed = createPropertyExpression(layer.layout!["text-size" as never], "text-size", latest.layout_symbol["text-size"] as never);
      if (parsed.result !== "success") throw new Error("text-size");
      return parsed.value.evaluate({ zoom: 12 }, { type: 1, properties: { population_rank: 9 } } as never) as number;
    };
    expect(size("clasico")).toBeGreaterThan(20);
    expect(size(name)).toBeLessThan(14);
    expect(BASEMAP_THEMES[name].clearStations).toBe(true);
  });

  it("has road shields that read over their icon", () => {
    // The "clasico" look keeps the library's own sizes and shields: only the new ones change them.
    if (name === "clasico") return;
    const shields = basemapStyle("https://files.test/x.pmtiles", "https://app.test", name).layers.find((l) => l.id === "roads_shields")!;
    expect(contrast((shields.paint as { "text-color": string })["text-color"], "#dddddd")).toBeGreaterThanOrEqual(4.5);
    expect(JSON.stringify(shields.layout)).toMatch(/AR:national","RN ","AR:provincial","RP "/);
  });

  it("keeps the subway and train lines apart from the ground, the water and the avenues", () => {
    for (const [line, color] of Object.entries(LINES)) {
      for (const under of [...ground, p.road, p.water]) {
        const seen = Math.max(difference(color, under), lineEdge ? difference(lineEdge, under) : 0);
        // Line A over the water of "clasico" is at 8.1.
        expect(seen, `${line} over ${under}`).toBeGreaterThan(8);
      }
    }
  });
});

describe("subway entrances", () => {
  const looks = Object.entries(TEXT_ON).flatMap(([line, textColor]) =>
    [false, true].map((faded) => [`${line}${faded ? ", faded" : ""}`, entranceLook({ color: LINES[line as keyof typeof TEXT_ON], textColor }, faded)] as const),
  );

  it.each(looks)("line %s has a letter that reads over its circle", (_, { color, text }) => {
    expect(contrast(text, color)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(NAMES)("stand out on everything that %s has underneath, by their ring or by its edge", (name) => {
    const p = BASEMAP_THEMES[name].palette;
    for (const under of [p.land, p.green, p.wood, p.grounds, p.square, p.airport, p.building, p.street, p.faint, p.halo, p.road, p.water]) {
      for (const [line, { ring }] of looks) {
        // 3 is what WCAG asks of what is not text.
        expect(Math.max(contrast(ring, under), contrast(LIGHT, under)), `${line} over ${under}`).toBeGreaterThanOrEqual(3);
        expect(contrast(ring, LIGHT), line).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe("basemapNamed", () => {
  it("starts on the dark look unless the device kept another one", () => {
    expect(DEFAULT_BASEMAP).toBe("noche");
    expect(NORMAL_BASEMAP).toBe("marca");
    expect(basemapNamed("", "marca")).toBe("marca");
    expect(basemapNamed("", "otro")).toBe(DEFAULT_BASEMAP);
    expect(basemapNamed("?estilo=clasico", "marca")).toBe("clasico");
  });


  it("takes the style from the address, and the default for a name that is not one", () => {
    for (const name of NAMES) expect(basemapNamed(`?estilo=${name}`)).toBe(name);
    for (const search of ["", "?estilo=", "?estilo=Noche", "?estilo=constructor", "?otra=noche"]) expect(basemapNamed(search), search).toBe(DEFAULT_BASEMAP);
  });
});
