// The subway entrances on the map: a sign of the line's colour (see entrance-icon.ts).

import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import type { Entrance } from "@/lib/entrances/entrances";
import type { Route } from "@/lib/model/types";
import { signName } from "./entrance-icon";

export const ENTRANCES_SOURCE = "entrances";
/** Any further out the signs cover each other: at 16, 296 of the 379 touch another one; at 17, 51. */
export const ENTRANCES_MIN_ZOOM = 17;
/** Loaded a little before they show, so they are there on arrival. */
export const ENTRANCES_LOAD_ZOOM = 16.5;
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

const signOf = (line: string, { color, text, ring }: EntranceLook) => signName(line, color, text, ring);

export function entrancesGeoJson(entrances: Entrance[], routes: Route[]): GeoJSON.FeatureCollection {
  const lines = new Map(routes.filter((r) => r.mode === "subte").map((r) => [r.shortName, r]));
  const isFaded = (e: Entrance) => !!(e.exitOnly || e.closed);
  return {
    type: "FeatureCollection",
    features: [...entrances].sort((a, b) => Number(isFaded(b)) - Number(isFaded(a))).map((e, order) => ({
      type: "Feature",
      properties: { id: e.id, order, sign: signOf(e.line, entranceLook(lines.get(e.line), isFaded(e))) },
      geometry: { type: "Point", coordinates: [e.lon, e.lat] },
    })),
  };
}

const byZoom = (near: number, close: number): ExpressionSpecification => ["interpolate", ["linear"], ["zoom"], ENTRANCES_MIN_ZOOM, near, ENTRANCES_MIN_ZOOM + 2, close];

/** From the bottom up. Hidden until there is something to show: a source in use puts its credit on the map. */
export function entranceLayers(): LayerSpecification[] {
  const common = { source: ENTRANCES_SOURCE, minzoom: ENTRANCES_MIN_ZOOM };
  return [
    {
      ...common,
      id: "entrances-selected",
      type: "circle",
      filter: ["==", ["get", "id"], ""],
      layout: { visibility: "none" },
      paint: { "circle-radius": byZoom(26, 32), "circle-color": "#f59e0b", "circle-stroke-color": DARK, "circle-stroke-width": 1.5 },
    },
    {
      ...common,
      id: "entrances",
      type: "symbol",
      layout: {
        visibility: "none",
        "icon-image": ["get", "sign"],
        "icon-size": byZoom(1, 1.25),
        // Every entrance shows, and none pushes the names of the streets away.
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "icon-padding": 0,
        "symbol-sort-key": ["get", "order"],
      },
    },
  ];
}
