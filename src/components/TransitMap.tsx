"use client";

import * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { CONNECTORS } from "@/lib/connectors";
import { useEntrances, useMoreShapes } from "@/lib/data/queries";
import { basemapStyle, OWN_BASEMAP_URL, withOverlays } from "@/lib/map/basemap";
import { MAP_STYLE, watchBasemap } from "@/lib/map/basemap-fallback";
import { BASEMAP_STORAGE_KEY, BASEMAP_THEMES, type BasemapName, type BasemapTheme, basemapNamed, NORMAL_BASEMAP } from "@/lib/map/basemap-themes";
import { basemapSwitch, buttonRow, entrancesSwitch, SPANISH } from "@/lib/map/controls";
import { ENTRANCES_ALL_ZOOM, ENTRANCES_LOAD_ZOOM, ENTRANCES_MIN_ZOOM, ENTRANCES_SOURCE, ENTRANCES_STORAGE_KEY, entranceLayers, entrancesFilter, entrancesGeoJson } from "@/lib/map/entrance-layer";
import { frame, pointsOf } from "@/lib/map/frame";
import {
  addNetworkLayers,
  EMPTY,
  LINE_EDGE,
  MAJOR_STOPS,
  MINOR_STOPS,
  MINOR_STOPS_MIN_ZOOM,
  routeWidth,
  selectedRouteGeoJson,
  selectOnClick,
  stopsGeoJson,
  withLook,
} from "@/lib/map/network-layers";
import { DENSE_NETWORK_STOPS, drawnModes, routeLines } from "@/lib/map/route-lines";
import { tripGeoJson } from "@/lib/map/trip-lines";
import type { NetworkBundle } from "@/lib/model/types";
import { nearbyStops } from "@/lib/nearby/nearby";
import { useAppStore } from "@/lib/state/store";
import { readStored, writeStored } from "@/lib/state/stored-choice";

// Copied by scripts/copy-maplibre-worker.mjs; versioned so upgrades bust caches.
maplibregl.setWorkerUrl(`/vendor/maplibre-gl-worker.mjs?v=${maplibregl.getVersion()}`);

/** Loaded a little before they show, so they are there on arrival. */
const MINOR_STOPS_LOAD_ZOOM = 12.5;

function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <p role="alert" className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900 ring-1 ring-amber-300">
      No se pudieron cargar {what}.{" "}
      <button onClick={onRetry} className="min-h-6 font-medium underline">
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
    const unwatchBasemap = watchBasemap(map, () => setBaseOffline(true));
    map.on("load", () => {
      addNetworkLayers(map, { clearStations, lineEdge });
      selectOnClick(map);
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
      unwatchBasemap();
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
    map.setFilter("entrances", entrancesFilter(id));
    const entrance = id && entrances?.entrances.find((e) => e.id === id);
    // At the zoom it is seen: in the middle of a phone's screen its own panel would cover it.
    if (entrance) frame(map, [[entrance.lon, entrance.lat]], { maxZoom: Math.max(map.getZoom(), ENTRANCES_ALL_ZOOM) });
  }, [selection, entrances, ready]);

  const here = selection?.kind === "nearby" ? selection.at : null;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !bundle || !here) return;
    const dot = document.createElement("div");
    dot.className = "size-4 rounded-full border-[3px] border-white bg-blue-600 shadow-md ring-1 ring-blue-900 forced-color-adjust-none";
    dot.setAttribute("role", "img");
    dot.setAttribute("aria-label", "Tu ubicación");
    const marker = new maplibregl.Marker({ element: dot }).setLngLat([here.lon, here.lat]).addTo(map);
    const nearby = nearbyStops(bundle.stops, here, useAppStore.getState().modes);
    const around = nearby.inRegion ? nearby.stops.map(({ stop }): [number, number] => [stop.lon, stop.lat]) : [];
    frame(map, [[here.lon, here.lat], ...around], { panelShare: 0.74 });
    return () => void marker.remove();
  }, [here, bundle, ready]);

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
    mapRef.current?.setPaintProperty("routes", "line-width", routeWidth({ receding: highlighting }));
    mapRef.current?.setPaintProperty("routes-edge", "line-width", routeWidth({ receding: highlighting, edge: LINE_EDGE }));
  }, [highlighting, ready]);

  // MapLibre sets `position: relative` on its container, so position a wrapper instead.
  return (
    <div className="absolute inset-0 short:relative short:h-60">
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
