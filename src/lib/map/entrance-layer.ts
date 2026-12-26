// The subway entrances on the map: a circle of the line's colour with its letter.

import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import type { Entrance } from "@/lib/entrances/entrances";
import type { Route } from "@/lib/model/types";

export const ENTRANCES_SOURCE = "entrances";
export const ENTRANCES_MIN_ZOOM = 15;
/** Loaded a little before they show, so they are there on arrival. */
export const ENTRANCES_LOAD_ZOOM = 14.5;
/** Where the switch keeps on this device that they are shown. */
export const ENTRANCES_STORAGE_KEY = "mapa-bocas";
export const ENTRANCES_CREDIT =
  '<a href="https://data.buenosaires.gob.ar/dataset/bocas-subte" target="_blank">Bocas de subte: Ciudad de Buenos Aires</a>';

export const DARK = "#0f172a";
export const LIGHT = "#ffffff";
/** How much of an exit's colour gives way to white. */
const FADED = 0.65;

export interface EntranceLook {
  color: string;
  text: string;
  ring: string;
}

/**
 * An entrance that nobody can go in by is faded. By mixing its colour and not with opacity, so that
 * the letter reads the same whatever the basemap has underneath.
 */
export function entranceLook(line: Pick<Route, "color" | "textColor"> | undefined, faded: boolean): EntranceLook {
  const { color, textColor } = line ?? { color: "#475569", textColor: LIGHT };
  if (!faded) return { color, text: textColor, ring: DARK };
  const mixed = [1, 3, 5].map((i) => Math.round(parseInt(color.slice(i, i + 2), 16) * (1 - FADED) + 255 * FADED));
  return { color: `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`, text: DARK, ring: "#475569" };
}

export function entrancesGeoJson(entrances: Entrance[], routes: Route[]): GeoJSON.FeatureCollection {
  const lines = new Map(routes.filter((r) => r.mode === "subte").map((r) => [r.shortName, r]));
  const isFaded = (e: Entrance) => !!(e.exitOnly || e.closed);
  return {
    type: "FeatureCollection",
    features: [...entrances].sort((a, b) => Number(isFaded(b)) - Number(isFaded(a))).map((e, order) => ({
      type: "Feature",
      properties: { id: e.id, line: e.line, order, ...entranceLook(lines.get(e.line), isFaded(e)) },
      geometry: { type: "Point", coordinates: [e.lon, e.lat] },
    })),
  };
}

const RING = 1.5;
const grown = (by: number): ExpressionSpecification => ["interpolate", ["linear"], ["zoom"], 15, 9 + by, 17, 12 + by];

/** From the bottom up. Hidden until there is something to show: a source in use puts its credit on the map. */
export function entranceLayers(): LayerSpecification[] {
  const common = { source: ENTRANCES_SOURCE, minzoom: ENTRANCES_MIN_ZOOM };
  const layout = { visibility: "none" } as const;
  return [
    {
      ...common,
      id: "entrances-selected",
      type: "circle",
      filter: ["==", ["get", "id"], ""],
      layout,
      paint: { "circle-radius": grown(7), "circle-color": "#f59e0b", "circle-stroke-color": DARK, "circle-stroke-width": RING },
    },
    {
      // A light edge around the dark ring: one of the two stands out on any ground.
      ...common,
      id: "entrances-edge",
      type: "circle",
      layout: { ...layout, "circle-sort-key": ["get", "order"] },
      paint: { "circle-radius": grown(2 * RING), "circle-color": LIGHT },
    },
    {
      ...common,
      id: "entrances",
      type: "circle",
      layout: { ...layout, "circle-sort-key": ["get", "order"] },
      paint: {
        "circle-radius": grown(0),
        "circle-color": ["get", "color"],
        "circle-stroke-color": ["get", "ring"],
        "circle-stroke-width": RING,
      },
    },
    {
      ...common,
      id: "entrances-letter",
      type: "symbol",
      layout: {
        ...layout,
        "text-field": ["get", "line"],
        // The one font that both our own basemap and the public one serve.
        "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 15, 12, 17, 16],
        // Where two circles overlap only the one on top keeps its letter: the first placed is the last drawn.
        "symbol-sort-key": ["-", ["get", "order"]],
        "text-padding": 0,
      },
      paint: { "text-color": ["get", "text"] },
    },
  ];
}
