"use client";

import * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import { CONNECTORS } from "@/lib/connectors";
import type { Mode, NetworkBundle } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";

// OpenFreeMap needs no API key; swap via env for MapTiler or self-hosted PMTiles.
const MAP_STYLE = process.env.NEXT_PUBLIC_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/positron";

// Copied by scripts/copy-maplibre-worker.mjs; versioned so upgrades bust caches.
maplibregl.setWorkerUrl(`/vendor/maplibre-gl-worker.mjs?v=${maplibregl.getVersion()}`);

// Plain background, used when the base style cannot be fetched (offline, blocked): without any
// style the map never fires "load", and then no line or stop would be drawn at all.
const OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#e5e7eb" } }],
};

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

const MAJOR_MODES = new Set<Mode>(["subte", "tren"]);
const STOP_LAYERS = ["stops", "stops-minor"] as const;
const MAJOR_STOPS: ExpressionSpecification = ["==", ["get", "major"], 1];
const MINOR_STOPS: ExpressionSpecification = ["==", ["get", "major"], 0];
/** Above this many stops, bus stops wait for street zoom: tens of thousands of dots hide the city. */
const DENSE_NETWORK_STOPS = 2000;
const MINOR_STOPS_MIN_ZOOM = 14;

function routesGeoJson(bundle: NetworkBundle): GeoJSON.FeatureCollection {
  const shapeById = new Map(bundle.shapes.map((s) => [s.id, s]));
  return {
    type: "FeatureCollection",
    features: bundle.routes.flatMap((r) =>
      r.shapeIds
        .map((id) => shapeById.get(id))
        .filter((s) => !!s)
        .map((s) => ({
          type: "Feature" as const,
          properties: { id: r.id, mode: r.mode, color: r.color },
          geometry: { type: "LineString" as const, coordinates: s.coordinates },
        })),
    ),
  };
}

function stopsGeoJson(bundle: NetworkBundle): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: bundle.stops.map((s) => ({
      type: "Feature" as const,
      // GeoJSON properties are flattened by MapLibre; keep modes as a delimited string.
      properties: {
        id: s.id,
        name: s.name,
        modes: `|${s.modes.join("|")}|`,
        // Stations stay visible at every zoom; bus stops only up close on a big network.
        major: s.modes.some((m) => MAJOR_MODES.has(m)) ? 1 : 0,
      },
      geometry: { type: "Point" as const, coordinates: [s.lon, s.lat] },
    })),
  };
}

export default function TransitMap({ bundle }: { bundle?: NetworkBundle }) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [baseOffline, setBaseOffline] = useState(false);
  const { region, modes, selection } = useAppStore();

  useEffect(() => {
    const c = CONNECTORS[useAppStore.getState().region];
    const map = new maplibregl.Map({ container: container.current!, style: MAP_STYLE, center: c.center, zoom: c.zoom });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    let styleLoaded = false;
    let usingFallback = false;
    map.on("style.load", () => {
      styleLoaded = true;
    });
    map.on("error", () => {
      // Tile and sprite failures after the style is up are not this case; only a style that never arrived is.
      if (styleLoaded || usingFallback) return;
      usingFallback = true;
      setBaseOffline(true);
      map.setStyle(OFFLINE_STYLE);
    });
    map.on("load", () => {
      map.addSource("routes", { type: "geojson", data: EMPTY });
      map.addSource("stops", { type: "geojson", data: EMPTY });
      map.addLayer({
        id: "routes",
        type: "line",
        source: "routes",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "color"], "line-width": 4, "line-opacity": 0.85 },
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
      map.addLayer({
        id: "stops-selected",
        type: "circle",
        source: "stops",
        filter: ["==", ["get", "id"], ""],
        paint: { "circle-radius": 10, "circle-color": "#f59e0b", "circle-stroke-color": "#0f172a", "circle-stroke-width": 2 },
      });
      for (const layer of STOP_LAYERS) {
        map.on("click", layer, (e) => {
          const id = e.features?.[0]?.properties?.id;
          if (id) useAppStore.getState().select({ kind: "stop", id });
        });
        map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
      }
      setReady(true);
    });
    mapRef.current = map;
    return () => {
      setReady(false);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Data: replace sources when the region bundle changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle) return;
    (map.getSource("routes") as GeoJSONSource).setData(routesGeoJson(bundle));
    (map.getSource("stops") as GeoJSONSource).setData(stopsGeoJson(bundle));
    map.setLayerZoomRange("stops-minor", bundle.stops.length > DENSE_NETWORK_STOPS ? MINOR_STOPS_MIN_ZOOM : 0, 24);
  }, [bundle, ready]);

  useEffect(() => {
    const c = CONNECTORS[region];
    mapRef.current?.flyTo({ center: c.center, zoom: c.zoom, duration: 800 });
  }, [region]);

  // Mode tabs filter both layers.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const routeFilter: FilterSpecification | null = modes.length ? ["in", ["get", "mode"], ["literal", modes]] : null;
    const stopFilter: ExpressionSpecification | null = modes.length
      ? ["any", ...modes.map((m) => ["in", `|${m}|`, ["get", "modes"]] as ExpressionSpecification)]
      : null;
    map.setFilter("routes", routeFilter);
    map.setFilter("stops", stopFilter ? ["all", MAJOR_STOPS, stopFilter] : MAJOR_STOPS);
    map.setFilter("stops-minor", stopFilter ? ["all", MINOR_STOPS, stopFilter] : MINOR_STOPS);
  }, [modes, ready]);

  // Highlight and focus the selected stop or route.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle) return;
    map.setFilter("stops-selected", ["==", ["get", "id"], selection?.kind === "stop" ? selection.id : ""]);
    map.setPaintProperty("routes", "line-width",
      selection?.kind === "route" ? ["case", ["==", ["get", "id"], selection.id], 7, 2] : 4);
    if (selection?.kind === "stop") {
      const stop = bundle.stops.find((s) => s.id === selection.id);
      if (stop) map.flyTo({ center: [stop.lon, stop.lat], zoom: Math.max(map.getZoom(), 14), duration: 600 });
    } else if (selection?.kind === "route") {
      const route = bundle.routes.find((r) => r.id === selection.id);
      const coords = route?.shapeIds.flatMap((id) => bundle.shapes.find((s) => s.id === id)?.coordinates ?? []);
      if (coords?.length) {
        const bounds = coords.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(coords[0], coords[0]));
        map.fitBounds(bounds, { padding: 60, duration: 600 });
      }
    }
  }, [selection, bundle, ready]);

  // MapLibre sets `position: relative` on its container, so position a wrapper instead.
  return (
    <div className="absolute inset-0">
      <div ref={container} className="h-full w-full" />
      {baseOffline && (
        <p
          role="status"
          className="absolute bottom-7 left-2 rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900 ring-1 ring-amber-300"
        >
          Mapa base no disponible: se muestran las líneas y las paradas
        </p>
      )}
    </div>
  );
}
