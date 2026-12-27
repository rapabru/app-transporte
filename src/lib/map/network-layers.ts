// What the app draws over the basemap: the lines, the stops and the chosen trip.

import type { ExpressionSpecification, LayerSpecification, Map, StyleSpecification } from "maplibre-gl";
import type { NetworkBundle, Shape } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";
import { BASEMAP_THEMES, type BasemapName, type BasemapTheme } from "./basemap-themes";
import { drawSignsOn } from "./entrance-icon";
import { ENTRANCES_CREDIT, ENTRANCES_SOURCE, entranceLayers } from "./entrance-layer";
import { MAJOR_MODES } from "./route-lines";

export const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export const ROUTE_WIDTH = 4;
/** How much wider than its line an edge is, on a basemap that needs one. */
export const LINE_EDGE = 1.5;
const STOP_LAYERS = ["stops", "stops-minor"] as const;
export const MAJOR_STOPS: ExpressionSpecification = ["==", ["get", "major"], 1];
export const MINOR_STOPS: ExpressionSpecification = ["==", ["get", "major"], 0];
export const MINOR_STOPS_MIN_ZOOM = 14;

const EDGE_LAYERS = ["routes-edge", "route-selected-edge", "trip-walk-edge"];
const LINE_LAYERS = ["routes", "route-selected"];

/** The look of the lines over a basemap: the edge around them shows on the dark one only. */
export function withLook(style: StyleSpecification, name: BasemapName): StyleSpecification {
  const { lineEdge } = BASEMAP_THEMES[name];
  const shown = lineEdge !== undefined;
  const layers = style.layers.map((layer) => {
    if (EDGE_LAYERS.includes(layer.id))
      return { ...layer, layout: { ...layer.layout, visibility: shown ? "visible" : "none" }, paint: { ...layer.paint, "line-color": lineEdge ?? "#ffffff" } } as LayerSpecification;
    if (LINE_LAYERS.includes(layer.id)) return { ...layer, paint: { ...layer.paint, "line-opacity": shown ? 1 : 0.85 } } as LayerSpecification;
    return layer;
  });
  return { ...style, layers };
}

export function selectedRouteGeoJson(bundle: NetworkBundle, shapes: Shape[], routeId: string | null): GeoJSON.FeatureCollection {
  const route = bundle.routes.find((r) => r.id === routeId);
  if (!route) return EMPTY;
  const ids = new Set(route.shapeIds);
  return {
    type: "FeatureCollection",
    features: shapes
      .filter((s) => ids.has(s.id))
      .map((s) => ({
        type: "Feature" as const,
        properties: { color: route.color },
        geometry: { type: "LineString" as const, coordinates: s.coordinates },
      })),
  };
}

export function stopsGeoJson(bundle: NetworkBundle, withMinor: boolean): GeoJSON.FeatureCollection {
  const isMajor = (s: NetworkBundle["stops"][number]) => s.modes.some((m) => MAJOR_MODES.has(m));
  return {
    type: "FeatureCollection",
    features: (withMinor ? bundle.stops : bundle.stops.filter(isMajor)).map((s) => ({
      type: "Feature" as const,
      // GeoJSON properties are flattened by MapLibre; keep modes as a delimited string.
      properties: {
        id: s.id,
        name: s.name,
        modes: `|${s.modes.join("|")}|`,
        // Stations stay visible at every zoom; bus stops only up close on a big network.
        major: isMajor(s) ? 1 : 0,
      },
      geometry: { type: "Point" as const, coordinates: [s.lon, s.lat] },
    })),
  };
}

export function addNetworkLayers(map: Map, { clearStations, lineEdge }: Partial<BasemapTheme>) {
  map.addSource("routes", { type: "geojson", data: EMPTY });
  map.addSource("route-selected", { type: "geojson", data: EMPTY });
  map.addSource("trip", { type: "geojson", data: EMPTY });
  map.addSource("stops", { type: "geojson", data: EMPTY });
  map.addSource(ENTRANCES_SOURCE, { type: "geojson", data: EMPTY, attribution: ENTRANCES_CREDIT });
  const shown = lineEdge !== undefined;
  const edge = (id: string, source: string, width: number) => {
    map.addLayer({
      id,
      type: "line",
      source,
      layout: { "line-cap": "round", "line-join": "round", visibility: shown ? "visible" : "none" },
      paint: { "line-color": lineEdge ?? "#ffffff", "line-width": width },
    });
  };
  edge("routes-edge", "routes", ROUTE_WIDTH + LINE_EDGE);
  map.addLayer({
    id: "routes",
    type: "line",
    source: "routes",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": ROUTE_WIDTH, "line-opacity": shown ? 1 : 0.85 },
  });
  edge("route-selected-edge", "route-selected", 7 + LINE_EDGE);
  map.addLayer({
    id: "route-selected",
    type: "line",
    source: "route-selected",
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 7, "line-opacity": shown ? 1 : 0.85 },
  });
  for (const id of STOP_LAYERS) {
    map.addLayer({
      id,
      type: "circle",
      source: "stops",
      filter: id === "stops" ? MAJOR_STOPS : MINOR_STOPS,
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 3, 15, 7],
        "circle-color": "#ffffff",
        "circle-stroke-color": "#0f172a",
        "circle-stroke-width": 2,
      },
    });
  }
  if (clearStations) {
    map.addLayer({
      // Never seen: circles do not push names away, icons do. This one is in the sprite of our own basemap.
      id: "stops-room",
      type: "symbol",
      source: "stops",
      filter: MAJOR_STOPS,
      layout: {
        "icon-image": "townspot",
        "icon-size": ["interpolate", ["linear"], ["zoom"], 10, 0.8, 15, 1.6],
        "icon-allow-overlap": true,
      },
      paint: { "icon-opacity": 0 },
    });
  }
  drawSignsOn(map);
  for (const layer of entranceLayers()) map.addLayer(layer);
  const isKind = (kind: string): ExpressionSpecification => ["==", ["get", "kind"], kind];
  map.addLayer({
    // White edge: some lines are yellow, and most buses are as grey as the streets.
    id: "trip-edge",
    type: "line",
    source: "trip",
    filter: isKind("ride"),
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": "#ffffff", "line-width": 11 },
  });
  map.addLayer({
    id: "trip-ride",
    type: "line",
    source: "trip",
    filter: isKind("ride"),
    layout: { "line-cap": "round", "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": 7 },
  });
  map.addLayer({
    id: "trip-walk-edge",
    type: "line",
    source: "trip",
    filter: isKind("walk"),
    layout: { "line-cap": "round", "line-join": "round", visibility: shown ? "visible" : "none" },
    // Dashes are measured in line widths: 1.25 of these 8 px are the 2 of 5 px of the dots on top.
    paint: { "line-color": lineEdge ?? "#ffffff", "line-width": 8, "line-dasharray": [0, 1.25] },
  });
  map.addLayer({
    id: "trip-walk",
    type: "line",
    source: "trip",
    filter: isKind("walk"),
    layout: { "line-cap": "round", "line-join": "round" },
    // Dashes of no length with round caps are dots.
    paint: { "line-color": ["get", "color"], "line-width": 5, "line-dasharray": [0, 2] },
  });
  map.addLayer({
    id: "trip-stops",
    type: "circle",
    source: "trip",
    filter: isKind("stop"),
    paint: { "circle-radius": 7, "circle-color": "#ffffff", "circle-stroke-color": "#0f172a", "circle-stroke-width": 3 },
  });
  map.addLayer({
    id: "stops-selected",
    type: "circle",
    source: "stops",
    filter: ["==", ["get", "id"], ""],
    paint: { "circle-radius": 10, "circle-color": "#f59e0b", "circle-stroke-color": "#0f172a", "circle-stroke-width": 2 },
  });
}

export function selectOnClick(map: Map) {
  for (const layer of STOP_LAYERS) {
    map.on("click", layer, (e) => {
      const id = e.features?.[0]?.properties?.id;
      if (id) useAppStore.getState().select({ kind: "stop", id });
    });
    map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
    map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
  }
  // After the stops: where an entrance covers one, both hear the click and the last to choose wins.
  map.on("click", "entrances", (e) => {
    const id = e.features?.[0]?.properties?.id;
    if (id) useAppStore.getState().select({ kind: "entrance", id });
  });
  map.on("mouseenter", "entrances", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "entrances", () => (map.getCanvas().style.cursor = ""));
}
