"use client";

import * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification, StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";
import { useEffect, useMemo, useRef, useState } from "react";
import { CONNECTORS } from "@/lib/connectors";
import { useEntrances, useMoreShapes } from "@/lib/data/queries";
import { BASEMAP_SOURCE, basemapStyle, OWN_BASEMAP_URL, withOverlays } from "@/lib/map/basemap";
import { BASEMAP_STORAGE_KEY, BASEMAP_THEMES, type BasemapName, type BasemapTheme, basemapNamed, NORMAL_BASEMAP } from "@/lib/map/basemap-themes";
import { ENTRANCES_CREDIT, ENTRANCES_LOAD_ZOOM, ENTRANCES_MIN_ZOOM, ENTRANCES_SOURCE, ENTRANCES_STORAGE_KEY, entranceLayers, entrancesGeoJson } from "@/lib/map/entrance-layer";
import { DENSE_NETWORK_STOPS, drawnModes, MAJOR_MODES, routeLines } from "@/lib/map/route-lines";
import { tripGeoJson } from "@/lib/map/trip-lines";
import type { NetworkBundle, Shape } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";

// OpenFreeMap needs no API key. It is the basemap without NEXT_PUBLIC_FILES_URL, and the fallback with it.
const MAP_STYLE = process.env.NEXT_PUBLIC_MAP_STYLE ?? "https://tiles.openfreemap.org/styles/positron";

// Copied by scripts/copy-maplibre-worker.mjs; versioned so upgrades bust caches.
maplibregl.setWorkerUrl(`/vendor/maplibre-gl-worker.mjs?v=${maplibregl.getVersion()}`);

const pmtiles = new Protocol();
if (OWN_BASEMAP_URL) maplibregl.addProtocol("pmtiles", pmtiles.tile);
/** Tiles of our own basemap that may fail before giving up on it: one can be bad luck. */
const MAX_FAILED_TILES = 3;

// Plain background, used when the base style cannot be fetched (offline, blocked): without any
// style the map never fires "load", and then no line or stop would be drawn at all.
const OFFLINE_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#e5e7eb" } }],
};

const SPANISH = {
  "Map.Title": "Mapa",
  "NavigationControl.ZoomIn": "Acercar",
  "NavigationControl.ZoomOut": "Alejar",
  "AttributionControl.ToggleAttribution": "Mostrar u ocultar los créditos del mapa",
};

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

const EDGE_LAYERS = ["routes-edge", "route-selected-edge", "trip-walk-edge"];
const LINE_LAYERS = ["routes", "route-selected"];

/** The look of the lines over a basemap: the edge around them shows on the dark one only. */
function withLook(style: StyleSpecification, name: BasemapName): StyleSpecification {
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

/** The switch that flips between the normal look and the dark one. */
function basemapSwitch(onPick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  // The library gives its buttons a fixed width and no padding, too little for a word.
  button.className = "w-auto! px-2! text-xs font-medium text-slate-700 hover:bg-slate-100";
  button.addEventListener("click", onPick);
  return {
    button,
    show(name: BasemapName) {
      const toNight = name !== "noche";
      button.textContent = toNight ? "Noche" : "Normal";
      button.setAttribute("aria-label", toNight ? "Cambiar al mapa nocturno" : "Cambiar al mapa normal");
    },
  };
}

/** The switch that shows and hides the subway entrances. */
function entrancesSwitch(onPress: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Bocas de subte";
  button.className = "w-auto! px-2! text-xs font-medium text-slate-700 aria-pressed:bg-sky-700! aria-pressed:text-white";
  button.addEventListener("click", onPress);
  return {
    button,
    update(offered: boolean, pressed: boolean) {
      button.hidden = !offered;
      button.setAttribute("aria-pressed", String(pressed));
    },
  };
}

/** The words go in one row: with one more on top, a long panel would cover it on a phone. */
function buttonRow(buttons: HTMLButtonElement[]): maplibregl.IControl {
  const row = document.createElement("div");
  // Without buttons on offer the library's frame would stay as an empty box.
  row.className = "maplibregl-ctrl flex gap-2";
  for (const button of buttons) {
    const group = document.createElement("div");
    group.className = "maplibregl-ctrl-group has-[[hidden]]:hidden";
    group.append(button);
    row.append(group);
  }
  return { onAdd: () => row, onRemove: () => row.remove() };
}

/** A choice kept on this device; in private browsing it lasts only the visit. */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Nothing to keep the choice in: the next visit starts from the default.
  }
}

const ROUTE_WIDTH = 4;
/** How much wider than its line an edge is, on a basemap that needs one. */
const LINE_EDGE = 1.5;
const STOP_LAYERS = ["stops", "stops-minor"] as const;
const MAJOR_STOPS: ExpressionSpecification = ["==", ["get", "major"], 1];
const MINOR_STOPS: ExpressionSpecification = ["==", ["get", "major"], 0];
const MINOR_STOPS_MIN_ZOOM = 14;
/** Loaded a little before they show, so they are there on arrival. */
const MINOR_STOPS_LOAD_ZOOM = 12.5;

function selectedRouteGeoJson(bundle: NetworkBundle, shapes: Shape[], routeId: string | null): GeoJSON.FeatureCollection {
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

function stopsGeoJson(bundle: NetworkBundle, withMinor: boolean): GeoJSON.FeatureCollection {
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

const pointsOf = ({ features }: GeoJSON.FeatureCollection) =>
  features.flatMap(({ geometry }) => (geometry.type === "LineString" ? (geometry.coordinates as [number, number][]) : []));

/**
 * Frames `points` in the part of the map that the floating panels leave free. `panelShare` is how far
 * down a phone's screen they will reach, for a panel that is still loading its content.
 */
function frame(map: maplibregl.Map, points: [number, number][], { panelShare = 0, maxZoom = 16 } = {}) {
  if (points.length === 0) return;
  const { clientWidth: width, clientHeight: height } = map.getContainer();
  const cover = document.querySelector("[data-map-cover]")?.getBoundingClientRect();
  const beside = !!cover && cover.width < width * 0.7;
  const margin = Math.min(60, width / 10);
  // The zoom buttons take the right edge and the credits the bottom one, in more lines on a phone.
  const padding = { top: margin, bottom: beside ? 70 : 100, left: margin, right: 60 };
  if (cover && beside) padding.left += cover.right;
  // Whatever the panels cover, some map is left to draw on: with more padding than map, MapLibre does not move at all.
  else if (cover) padding.top = Math.min(Math.max(margin + cover.bottom, height * panelShare), height * 0.75);
  const bounds = points.reduce((b, p) => b.extend(p), new maplibregl.LngLatBounds(points[0], points[0]));
  map.fitBounds(bounds, { padding, maxZoom, duration: 600 });
}

function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p role="alert" className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900 ring-1 ring-amber-300">
      No se pudieron cargar {what}.{" "}
      <button onClick={onRetry} className="font-medium underline">
        Reintentar
      </button>
    </p>
  );
}

export default function TransitMap({ bundle }: { bundle?: NetworkBundle }) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [near, setNear] = useState(false);
  const [close, setClose] = useState(false);
  const [entrancesInRange, setEntrancesInRange] = useState(false);
  const [entrancesOn, setEntrancesOn] = useState(() => readStored(ENTRANCES_STORAGE_KEY) === "1");
  const entrancesControl = useRef<ReturnType<typeof entrancesSwitch> | null>(null);
  const [baseOffline, setBaseOffline] = useState(false);
  const [initialBasemap] = useState(() => basemapNamed(window.location.search, readStored(BASEMAP_STORAGE_KEY)));
  const { clearStations, lineEdge }: Partial<BasemapTheme> = OWN_BASEMAP_URL ? BASEMAP_THEMES[initialBasemap] : {};
  const { region, modes, selection, trip } = useAppStore();
  const { data: moreShapes, isError: shapesFailed, refetch: retryShapes } = useMoreShapes(bundle, ready);
  const offersEntrances = region === "amba" && (modes.length === 0 || modes.includes("subte"));
  // One chosen in the panel of its station shows on the map even with the switch off.
  const showsEntrances = (offersEntrances && entrancesOn) || (region === "amba" && selection?.kind === "entrance");
  const { data: entrances, isError: entrancesFailed, refetch: retryEntrances } = useEntrances(ready && close && showsEntrances);
  const shapes = useMemo(() => [...(bundle?.shapes ?? []), ...(moreShapes ?? [])], [bundle, moreShapes]);
  const linesOf = useMemo(() => (bundle ? routeLines(bundle.routes, shapes) : null), [bundle, shapes]);

  useEffect(() => {
    const c = CONNECTORS[useAppStore.getState().region];
    const firstStyle = OWN_BASEMAP_URL ? basemapStyle(OWN_BASEMAP_URL, window.location.origin, initialBasemap) : MAP_STYLE;
    const map = new maplibregl.Map({ container: container.current!, style: firstStyle, center: c.center, zoom: c.zoom, locale: SPANISH });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    let current: BasemapName = initialBasemap;
    const switcher = basemapSwitch(() => {
      if (!OWN_BASEMAP_URL) return;
      current = current === "noche" ? NORMAL_BASEMAP : "noche";
      writeStored(BASEMAP_STORAGE_KEY, current);
      map.setStyle(withLook(withOverlays(basemapStyle(OWN_BASEMAP_URL, window.location.origin, current), map.getStyle()), current));
      switcher.show(current);
    });
    switcher.show(current);
    entrancesControl.current = entrancesSwitch(() => setEntrancesOn((on) => !on));
    map.addControl(buttonRow([entrancesControl.current.button, ...(OWN_BASEMAP_URL ? [switcher.button] : [])]), "bottom-right");
    let styleLoaded = false;
    let usingFallback = false;
    map.on("style.load", () => {
      styleLoaded = true;
    });
    let removed = false;
    let failedTiles = 0;
    let ownBasemap = OWN_BASEMAP_URL !== null;
    const leaveOwnBasemap = async (opened: boolean) => {
      ownBasemap = false;
      let next = OFFLINE_STYLE;
      try {
        const res = await fetch(MAP_STYLE);
        if (!res.ok) throw new Error(`${MAP_STYLE}: ${res.status}`);
        next = (await res.json()) as StyleSpecification;
      } catch {
        if (opened) {
          // Neither works: the parts of ours already seen are better than a plain background.
          ownBasemap = true;
          failedTiles = 0;
          return;
        }
        if (!removed) setBaseOffline(true);
      }
      if (!removed) map.setStyle(withOverlays(next, map.getStyle()));
    };
    map.on("error", (e: maplibregl.ErrorEvent & { sourceId?: string; tile?: unknown }) => {
      if (ownBasemap && e.sourceId === BASEMAP_SOURCE) {
        // Without a connection the public basemap would fail too, and this one may still have some tiles.
        if (e.tile && (!navigator.onLine || ++failedTiles < MAX_FAILED_TILES)) return;
        void leaveOwnBasemap(!!e.tile);
        return;
      }
      // Tile and sprite failures after the style is up are not this case; only a style that never arrived is.
      if (styleLoaded || usingFallback) return;
      usingFallback = true;
      setBaseOffline(true);
      map.setStyle(OFFLINE_STYLE);
    });
    const retryBasemap = () => {
      if (!ownBasemap) return;
      // The library remembers a part of the index that failed to load as failed forever.
      pmtiles.tiles.clear();
      failedTiles = 0;
      map.refreshTiles(BASEMAP_SOURCE);
    };
    window.addEventListener("online", retryBasemap);
    map.on("load", () => {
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
      for (const layer of STOP_LAYERS) {
        map.on("click", layer, (e) => {
          const id = e.features?.[0]?.properties?.id;
          if (id) useAppStore.getState().select({ kind: "stop", id });
        });
        map.on("mouseenter", layer, () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", layer, () => (map.getCanvas().style.cursor = ""));
      }
      // After the stops: where an entrance covers one, both hear the click and the last to choose wins.
      map.on("click", "entrances-edge", (e) => {
        const id = e.features?.[0]?.properties?.id;
        if (id) useAppStore.getState().select({ kind: "entrance", id });
      });
      map.on("mouseenter", "entrances-edge", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "entrances-edge", () => (map.getCanvas().style.cursor = ""));
      setReady(true);
    });
    const checkRange = () => setEntrancesInRange(map.getZoom() >= ENTRANCES_MIN_ZOOM);
    map.on("zoom", checkRange);
    const checkZoom = () => {
      if (map.getZoom() >= MINOR_STOPS_LOAD_ZOOM) setNear(true);
      if (map.getZoom() < ENTRANCES_LOAD_ZOOM) return;
      setClose(true);
      map.off("zoom", checkZoom);
    };
    map.on("zoom", checkZoom);
    checkZoom();
    mapRef.current = map;
    return () => {
      removed = true;
      window.removeEventListener("online", retryBasemap);
      setReady(false);
      map.remove();
      mapRef.current = null;
    };
  }, [initialBasemap, clearStations, lineEdge]);

  // Data: replace sources when the region bundle changes. Handing over the 43 thousand stops of the AMBA
  // blocks a phone for some 300 ms, right when the search is about to answer, so the bus stops wait until
  // the map is close enough to show them.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle) return;
    const dense = bundle.stops.length > DENSE_NETWORK_STOPS;
    (map.getSource("stops") as GeoJSONSource).setData(stopsGeoJson(bundle, near || !dense));
    map.setLayerZoomRange("stops-minor", dense ? MINOR_STOPS_MIN_ZOOM : 0, 24);
  }, [bundle, near, ready]);

  useEffect(() => {
    const c = CONNECTORS[region];
    mapRef.current?.flyTo({ center: c.center, zoom: c.zoom, duration: 800 });
  }, [region]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle || !linesOf) return;
    (map.getSource("routes") as GeoJSONSource).setData(linesOf(drawnModes(modes, bundle.stops.length)));
  }, [bundle, linesOf, modes, ready]);

  // Mode tabs filter the stops.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const stopFilter: ExpressionSpecification | null = modes.length
      ? ["any", ...modes.map((m) => ["in", `|${m}|`, ["get", "modes"]] as ExpressionSpecification)]
      : null;
    const majorFilter: ExpressionSpecification = stopFilter ? ["all", MAJOR_STOPS, stopFilter] : MAJOR_STOPS;
    map.setFilter("stops", majorFilter);
    if (clearStations) map.setFilter("stops-room", majorFilter);
    map.setFilter("stops-minor", stopFilter ? ["all", MINOR_STOPS, stopFilter] : MINOR_STOPS);
  }, [clearStations, modes, ready]);

  useEffect(() => {
    if (!ready || !bundle || !entrances) return;
    (mapRef.current?.getSource(ENTRANCES_SOURCE) as GeoJSONSource | undefined)?.setData(entrancesGeoJson(entrances.entrances, bundle.routes));
  }, [bundle, entrances, ready]);

  useEffect(() => {
    entrancesControl.current?.update(offersEntrances, entrancesOn);
    writeStored(ENTRANCES_STORAGE_KEY, entrancesOn ? "1" : "0");
  }, [entrancesOn, offersEntrances]);

  const entrancesVisible = showsEntrances && !!entrances;
  useEffect(() => {
    if (!ready) return;
    for (const { id } of entranceLayers()) mapRef.current?.setLayoutProperty(id, "visibility", entrancesVisible ? "visible" : "none");
  }, [entrancesVisible, ready]);

  // Highlight and focus the selected stop.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle) return;
    map.setFilter("stops-selected", ["==", ["get", "id"], selection?.kind === "stop" ? selection.id : ""]);
    const stop = selection?.kind === "stop" && bundle.stops.find((s) => s.id === selection.id);
    if (stop) map.flyTo({ center: [stop.lon, stop.lat], zoom: Math.max(map.getZoom(), 14), duration: 600 });
  }, [selection, bundle, ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const id = selection?.kind === "entrance" ? selection.id : "";
    map.setFilter("entrances-selected", ["==", ["get", "id"], id]);
    const entrance = id && entrances?.entrances.find((e) => e.id === id);
    // At the zoom it is seen: in the middle of a phone's screen its own panel would cover it.
    if (entrance) frame(map, [[entrance.lon, entrance.lat]], { maxZoom: Math.max(map.getZoom(), ENTRANCES_MIN_ZOOM) });
  }, [selection, entrances, ready]);

  // The selected route is drawn on its own, so a bus line shows even while the rest of the buses are off.
  const framedRoute = useRef<typeof selection>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle) return;
    const line = selectedRouteGeoJson(bundle, shapes, selection?.kind === "route" ? selection.id : null);
    (map.getSource("route-selected") as GeoJSONSource).setData(line);
    // Once per selection, as soon as its shape is here: the bus shapes arrive after the rest.
    if (line.features.length === 0 || framedRoute.current === selection) return;
    framedRoute.current = selection;
    frame(map, pointsOf(line), { panelShare: 0.74 });
  }, [selection, bundle, shapes, ready]);

  const tripData = useMemo(() => (bundle && trip ? tripGeoJson(bundle, shapes, trip.journey) : EMPTY), [bundle, shapes, trip]);
  const tripDataRef = useRef(tripData);
  useEffect(() => {
    tripDataRef.current = tripData;
    if (ready) (mapRef.current?.getSource("trip") as GeoJSONSource | undefined)?.setData(tripData);
  }, [tripData, ready]);

  // Only when a trip is chosen: its times refresh every minute, and that must not move the map.
  const pick = trip?.pick;
  useEffect(() => {
    if (!mapRef.current || !ready || !pick) return;
    frame(mapRef.current, pointsOf(tripDataRef.current));
  }, [pick, ready]);

  // The rest of the network steps back while something is highlighted over it.
  const highlighting = selection?.kind === "route" || !!trip;
  useEffect(() => {
    if (!ready) return;
    const width = highlighting ? 2 : ROUTE_WIDTH;
    mapRef.current?.setPaintProperty("routes", "line-width", width);
    mapRef.current?.setPaintProperty("routes-edge", "line-width", width + LINE_EDGE);
  }, [highlighting, ready]);

  // MapLibre sets `position: relative` on its container, so position a wrapper instead.
  return (
    <div className="absolute inset-0">
      <div ref={container} className="h-full w-full" />
      <p role="status" className="sr-only">
        {ready && tripData.features.length > 0 && "El viaje elegido está dibujado en el mapa"}
      </p>
      <div className="absolute bottom-14 left-2 flex flex-col items-start gap-1 max-sm:bottom-48">
        {shapesFailed && <LoadFailed what="los recorridos de los colectivos" onRetry={() => void retryShapes()} />}
        <div role="status">
          {ready && offersEntrances && entrancesOn && !entrancesInRange && (
            <p className="rounded bg-white/90 px-2 py-0.5 text-xs text-slate-700 ring-1 ring-slate-300">Acercá el mapa para ver las bocas de subte</p>
          )}
        </div>
        {entrancesFailed && showsEntrances && <LoadFailed what="las bocas de subte" onRetry={() => void retryEntrances()} />}
      </div>
      {baseOffline && (
        <p
          role="status"
          className="absolute bottom-7 left-2 rounded bg-amber-100 max-sm:bottom-24 px-2 py-0.5 text-xs text-amber-900 ring-1 ring-amber-300"
        >
          Mapa base no disponible: se muestran las líneas y las paradas
        </p>
      )}
    </div>
  );
}
