"use client";

import { WifiOff } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef } from "react";
import { CONNECTORS, REGION_IDS } from "@/lib/connectors";
import { keepFocus } from "@/lib/a11y/focus";
import { useNetwork } from "@/lib/data/queries";
import { MODE_META, modesOf } from "@/lib/model/modes";
import type { NetworkBundle, RegionId } from "@/lib/model/types";
import { announceDataVersion } from "@/lib/pwa/dataVersion";
import { useOnline } from "@/lib/pwa/useOnline";
import { useFavorites } from "@/lib/state/favorites";
import { useAppStore } from "@/lib/state/store";
import { supportsWebGL2 } from "@/lib/webgl";
import DetailPanel from "./DetailPanel";
import EntrancePanel from "./EntrancePanel";
import FeedValidityBanner from "./FeedValidityBanner";
import MapBoundary from "./MapBoundary";
import MapUnavailable from "./MapUnavailable";
import NearbyPanel, { NearbyButton } from "./NearbyPanel";
import RoutePlanner from "./RoutePlanner";
import SearchBox from "./SearchBox";

// MapLibre touches `window` at import time.
const TransitMap = dynamic<{ bundle?: NetworkBundle }>(
  async () => (supportsWebGL2() ? (await import("./TransitMap")).default : MapWithoutWebGL2),
  { ssr: false },
);

function MapWithoutWebGL2() {
  return <MapUnavailable reason="Tu navegador no puede mostrar el mapa" />;
}

// Visible keyboard focus for every control in the floating panels (the map behind is busy).
const FOCUS = "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-1";

export default function TransitApp() {
  const { region, setRegion, modes, toggleMode } = useAppStore();
  const network = useNetwork(region);
  const tabs = useMemo(() => (network.data ? modesOf(network.data) : []), [network.data]);
  const favorites = useFavorites((s) => s.items).filter((f) => f.region === region);
  const select = useAppStore((s) => s.select);
  const setPlanStop = useAppStore((s) => s.setPlanStop);
  const trips = useFavorites((s) => s.trips).filter((t) => t.region === region);
  const online = useOnline();

  // Escape closes the open stop, line, entrance or list of stops nearby and, with none open, the planner.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // The search box keeps Escape for its list and its text, and a field being filled in is not thrown away.
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest("select, textarea, input[type=time]")) return;
      const { selection, select, clearPlan } = useAppStore.getState();
      if (selection) select(null);
      else clearPlan();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const main = useRef<HTMLElement>(null);
  useEffect(() => keepFocus(main.current!), []);

  // Hydrate after mount so server and client markup match.
  useEffect(() => {
    void useFavorites.persist.rehydrate();
  }, []);

  // Let the service worker drop cached files of this region that belong to an older ingest.
  const loadedRegion = network.data?.region;
  const dataVersion = network.data?.generatedAt;
  useEffect(() => {
    if (loadedRegion && dataVersion) void announceDataVersion(loadedRegion, dataVersion);
  }, [loadedRegion, dataVersion]);

  return (
    <main ref={main} className="relative h-dvh w-full overflow-hidden short:h-auto short:overflow-visible bg-slate-100 text-slate-900">
      <h1 tabIndex={-1} className="sr-only">TransportAPP: transporte público en {CONNECTORS[region].label}</h1>
      {/* The controls come first in the DOM so keyboard users reach them before the map's many tab stops. */}
      <div
        // On a phone it takes the whole width: it stops above the map's buttons and credits (up to three lines), which a long
        // panel would hide while they still took the keyboard focus. Wider, it stops above the credits, which reach
        // under it on a small window.
        className="pointer-events-none absolute inset-x-0 top-0 z-10 flex max-h-dvh flex-col gap-2 p-3 max-sm:max-h-[calc(100dvh-12rem)] short:static short:max-h-none! sm:max-w-md sm:pb-10"
        data-map-cover
      >
        {/* Outside the scrolling area on purpose: the search results hang below this card, and a
            scroll container would clip them (or scroll the card out of view) instead of letting them overlap. */}
        <div className="pointer-events-auto relative z-20 flex shrink-0 flex-col gap-2 rounded-2xl bg-white/90 p-2 shadow backdrop-blur">
          <div className="flex items-center gap-2">
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value as RegionId)}
              className={`rounded-lg border border-slate-500 bg-white px-2 py-1.5 text-sm font-medium ${FOCUS}`}
              aria-label="Región"
            >
              {REGION_IDS.map((id) => (
                <option key={id} value={id}>
                  {CONNECTORS[id].label}
                </option>
              ))}
            </select>
            <div className="flex-1">
              <SearchBox bundle={network.data} />
            </div>
          </div>
          {/* Keeps its height while the network loads, when the region's modes are not known yet. */}
          <nav className="flex min-h-7 gap-1" aria-label="Modos de transporte">
            {tabs.map((mode) => {
              const { label, icon: Icon } = MODE_META[mode];
              const active = modes.includes(mode);
              return (
                <button
                  key={mode}
                  onClick={() => toggleMode(mode)}
                  aria-pressed={active}
                  className={`flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-medium transition ${FOCUS} ${
                    active ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  <Icon className="size-4" aria-hidden />
                  {label}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="pointer-events-none flex min-h-0 flex-col gap-2 overflow-y-auto overscroll-contain short:overflow-visible">
          {/* Always there: a screen reader only announces what changes inside a region it already knew. */}
          <div role="status" className="contents">
            {!online && (
              <p className="pointer-events-auto flex w-fit items-center gap-1.5 rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-900 shadow ring-1 ring-amber-300">
                <WifiOff className="size-3.5 shrink-0" aria-hidden />
                Sin conexión: se muestran horarios programados
              </p>
            )}
          </div>
          {network.data && <NearbyButton />}
          <FeedValidityBanner bundle={network.data} />

          {network.isError && (
            <div
              role="alert"
              className="pointer-events-auto flex items-center justify-between gap-2 rounded-xl bg-red-50 p-3 text-sm text-red-700"
            >
              <span>No se pudo cargar la red de {CONNECTORS[region].label}.</span>
              <button
                onClick={() => void network.refetch()}
                className={`shrink-0 rounded-lg bg-red-100 px-2 py-1 text-xs font-medium text-red-800 hover:bg-red-200 ${FOCUS}`}
              >
                Reintentar
              </button>
            </div>
          )}
          {network.data && favorites.length > 0 && (
            <div className="pointer-events-auto flex flex-wrap gap-1 rounded-2xl bg-white/90 p-2 shadow backdrop-blur">
              {favorites.map((f) => {
                const stop = network.data!.stops.find((s) => s.id === f.stopId);
                return stop ? (
                  <button
                    key={f.stopId}
                    onClick={() => select({ kind: "stop", id: stop.id })}
                    className={`rounded-lg bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 ${FOCUS}`}
                  >
                    ★ {stop.name}
                  </button>
                ) : null;
              })}
            </div>
          )}
          {network.data && trips.length > 0 && (
            <div className="pointer-events-auto flex flex-wrap gap-1 rounded-2xl bg-white/90 p-2 shadow backdrop-blur">
              {trips.map((t) => {
                const name = (id: string) => network.data!.stops.find((s) => s.id === id)?.name;
                const [a, b] = [name(t.from), name(t.to)];
                return a && b ? (
                  <button
                    key={`${t.from}>${t.to}`}
                    onClick={() => {
                      select(null);
                      setPlanStop("from", t.from);
                      setPlanStop("to", t.to);
                    }}
                    className={`rounded-lg bg-sky-50 px-2 py-1 text-xs font-medium text-sky-900 hover:bg-sky-100 ${FOCUS}`}
                  >
                    {a} → {b}
                  </button>
                ) : null;
              })}
            </div>
          )}
          {network.data && <RoutePlanner bundle={network.data} />}
          {network.data && <DetailPanel bundle={network.data} />}
          {network.data && <EntrancePanel bundle={network.data} />}
          {network.data && <NearbyPanel bundle={network.data} />}
        </div>
      </div>

      <MapBoundary>
        <TransitMap bundle={network.data} />
      </MapBoundary>

      {network.data && (
        // On a phone the map's own credits take the whole width of the bottom edge.
        <p className="absolute bottom-1 left-2 z-10 short:static short:max-w-none! rounded bg-white/80 max-sm:bottom-13 max-sm:max-w-[75%] px-1.5 text-xs text-slate-600">
          {network.data.sample || !CONNECTORS[region].attribution
            ? "Datos de ejemplo · no usar para viajar"
            : CONNECTORS[region].attribution}
        </p>
      )}
    </main>
  );
}
