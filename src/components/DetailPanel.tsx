"use client";

import { Star, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStopArrivals, useStopDepartures } from "@/lib/data/queries";
import { formatHeadsign, lineName, lineRoute, uniqueBy } from "@/lib/display";
import { MODE_META } from "@/lib/model/modes";
import type { NetworkBundle, Route } from "@/lib/model/types";
import { classifyFreshness } from "@/lib/realtime/freshness";
import { nextDepartures } from "@/lib/schedule/departures";
import { dayDifference, formatClock, resolveTimeZone } from "@/lib/schedule/time";
import { isFavorite, useFavorites } from "@/lib/state/favorites";
import { useAppStore } from "@/lib/state/store";
import FreshnessBadge from "./FreshnessBadge";
import LineStops from "./LineStops";
import StationEntrances from "./StationEntrances";
import StopReports from "./StopReports";

function useNow(intervalMs = 30_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function RouteChip({ route }: { route: Route }) {
  return (
    <span
      className="inline-flex min-w-8 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold"
      style={{ background: route.color, color: route.textColor }}
    >
      {route.shortName || route.longName}
    </span>
  );
}

export default function DetailPanel({ bundle }: { bundle: NetworkBundle }) {
  const { region, selection, select, setPlanStop } = useAppStore();
  const routeById = useMemo(() => new Map(bundle.routes.map((r) => [r.id, r])), [bundle]);
  const stop = selection?.kind === "stop" ? bundle.stops.find((s) => s.id === selection.id) : undefined;
  const route = selection?.kind === "route" ? routeById.get(selection.id) : undefined;
  const departures = useStopDepartures(region, stop?.id ?? null);
  const arrivals = useStopArrivals(region, stop?.id ?? null);
  const now = useNow();
  const favorites = useFavorites();
  const heading = useRef<HTMLHeadingElement>(null);
  // What opened the panel may be gone with it (a stop of the line that was open here): without this the
  // keyboard and the screen reader are left nowhere, and the new panel stays scrolled to where the old one was.
  useEffect(() => {
    if (selection && document.activeElement === document.body) heading.current?.focus();
  }, [selection]);
  // Days and clock times are the agency's, not the browser's: a visitor abroad still sees the local timetable.
  const timeZone = resolveTimeZone(bundle.agencies[0]?.timezone);

  if (!stop && !route) return null;

  // Live arrivals win while the signal is fresh; otherwise (no source, failed poll,
  // signal lost, every live arrival already gone) fall back to the timetable. The age is
  // judged here, on this device's clock, and not only when the server answered: a poll
  // that fails keeps its last answer, and that answer has to grow old on screen.
  const liveData = arrivals.data;
  const liveFreshness =
    liveData && liveData.freshness.kind !== "scheduled"
      ? classifyFreshness(liveData.freshness.updatedAt, now.getTime())
      : ({ kind: "scheduled" } as const);
  const liveUpcoming =
    liveData && liveFreshness.kind !== "scheduled" ? liveData.arrivals.filter((a) => a.at >= now.getTime()) : [];
  const live = liveUpcoming.length > 0;
  const freshness = live ? liveFreshness : ({ kind: "scheduled" } as const);
  const upcoming = live
    ? liveUpcoming
    : departures.data
      ? nextDepartures(departures.data, now, bundle.calendars, bundle.calendarDates, 8, timeZone)
      : [];

  return (
    <section className="pointer-events-auto rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
      <header className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 ref={heading} tabIndex={-1} className="text-base font-semibold outline-hidden">{stop ? stop.name : lineName(route!)}</h2>
          <div className="mt-1 flex flex-wrap gap-1">
            {uniqueBy(
              (stop?.routeIds ?? []).map((id) => routeById.get(id)!).filter(Boolean),
              (r) => `${r.mode}|${r.shortName || r.longName}`,
            ).map((r) => (
              <button key={r.id} className="min-h-6" onClick={() => select({ kind: "route", id: r.id })} title={lineName(r)}>
                <RouteChip route={r} />
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-3">
          {stop && (
            <button
              onClick={() => favorites.toggle({ region, stopId: stop.id })}
              aria-label={isFavorite(favorites.items, { region, stopId: stop.id }) ? "Quitar de favoritos" : "Agregar a favoritos"}
              className="-m-1 p-1 text-slate-500 hover:text-amber-700"
            >
              <Star
                className={`size-5 ${isFavorite(favorites.items, { region, stopId: stop.id }) ? "fill-amber-400 text-amber-500" : ""}`}
              />
            </button>
          )}
          <button onClick={() => select(null)} aria-label="Cerrar" className="-m-1 p-1 text-slate-500 hover:text-slate-700">
            <X className="size-5" />
          </button>
        </div>
      </header>

      {route && (
        <>
          {lineRoute(route) && <p className="text-sm font-medium text-slate-700">{lineRoute(route)}</p>}
          <p className="text-sm text-slate-600">
            {MODE_META[route.mode].label} · {bundle.agencies.find((a) => a.id === route.agencyId)?.name}
            {!route.hasLiveFeed && " · sin monitoreo en vivo"}
          </p>
          <LineStops key={route.id} bundle={bundle} route={route} />
        </>
      )}

      {stop && (
        <>
          <div className="mb-3 flex gap-2">
            <button
              onClick={() => setPlanStop("from", stop.id)}
              className="flex-1 rounded-lg bg-sky-700 px-2 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
            >
              Salir de acá
            </button>
            <button
              onClick={() => setPlanStop("to", stop.id)}
              className="flex-1 rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200"
            >
              Llegar acá
            </button>
          </div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Próximas salidas</h3>
            <FreshnessBadge freshness={freshness} simulated={live ? liveData!.simulated : false} />
          </div>
          {departures.isPending ? (
            <p role="status" className="text-sm text-slate-500">Cargando…</p>
          ) : departures.isError ? (
            <p role="alert" className="text-sm text-red-700">
              No se pudieron cargar los horarios.{" "}
              <button onClick={() => void departures.refetch()} className="font-medium underline">
                Reintentar
              </button>
            </p>
          ) : upcoming.length === 0 ? (
            <p className="text-sm text-slate-500">
              {departures.data.length === 0
                ? "Ninguna línea sale de esta parada: es el final del recorrido."
                : "Sin salidas programadas próximas."}
            </p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {upcoming.map((d, i) => {
                const r = routeById.get(d.routeId);
                const min = Math.round((d.at - now.getTime()) / 60000);
                const days = dayDifference(now, d.at, timeZone);
                return (
                  <li key={`${d.routeId}-${d.at}-${i}`} className="flex items-center gap-3 py-2">
                    {r && <RouteChip route={r} />}
                    <span className="min-w-0 flex-1 truncate text-sm">{formatHeadsign(d.headsign)}</span>
                    <span className="text-right text-sm tabular-nums">
                      {/* Beyond an hour the clock time reads better than a countdown. */}
                      {min < 60 && <span className="font-semibold">{min <= 0 ? "ahora" : `${min} min`}</span>}
                      <span className={min < 60 ? "ml-2 text-xs text-slate-500" : "font-semibold"}>
                        {days > 0 && <>{days === 1 ? "mañana" : `en ${days} días`} </>}
                        {formatClock(d.at, timeZone)}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {region === "amba" && stop.modes.includes("subte") && <StationEntrances bundle={bundle} station={stop} />}
          <StopReports key={stop.id} region={region} stopId={stop.id} />
        </>
      )}
    </section>
  );
}
