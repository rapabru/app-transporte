"use client";

import { X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useStopArrivals, useStopDepartures } from "@/lib/data/queries";
import { MODE_META } from "@/lib/model/modes";
import type { NetworkBundle, Route } from "@/lib/model/types";
import { nextDepartures } from "@/lib/schedule/departures";
import { useAppStore } from "@/lib/state/store";
import FreshnessBadge from "./FreshnessBadge";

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

const hhmm = (ms: number) => new Date(ms).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });

export default function DetailPanel({ bundle }: { bundle: NetworkBundle }) {
  const { region, selection, select } = useAppStore();
  const routeById = useMemo(() => new Map(bundle.routes.map((r) => [r.id, r])), [bundle]);
  const stop = selection?.kind === "stop" ? bundle.stops.find((s) => s.id === selection.id) : undefined;
  const route = selection?.kind === "route" ? routeById.get(selection.id) : undefined;
  const departures = useStopDepartures(region, stop?.id ?? null);
  const arrivals = useStopArrivals(region, stop?.id ?? null);
  const now = useNow();

  if (!stop && !route) return null;

  // Live arrivals win while the signal is fresh; otherwise (no source, failed
  // poll, signal lost) fall back to the timetable.
  const live = arrivals.data && arrivals.data.freshness.kind !== "scheduled" && arrivals.data.arrivals.length > 0;
  const freshness = live ? arrivals.data!.freshness : ({ kind: "scheduled" } as const);
  const upcoming = live
    ? arrivals.data!.arrivals.filter((a) => a.at >= now.getTime())
    : departures.data
      ? nextDepartures(departures.data, now, bundle.calendars, bundle.calendarDates)
      : [];

  return (
    <section className="pointer-events-auto rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
      <header className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold">{stop?.name ?? route?.longName}</h2>
          <div className="mt-1 flex flex-wrap gap-1">
            {(stop ? stop.routeIds.map((id) => routeById.get(id)!) : [route!]).filter(Boolean).map((r) => (
              <button key={r.id} onClick={() => select({ kind: "route", id: r.id })} title={r.longName}>
                <RouteChip route={r} />
              </button>
            ))}
          </div>
        </div>
        <button onClick={() => select(null)} aria-label="Cerrar" className="text-slate-400 hover:text-slate-600">
          <X className="size-5" />
        </button>
      </header>

      {route && (
        <p className="text-sm text-slate-600">
          {MODE_META[route.mode].label} · {bundle.agencies.find((a) => a.id === route.agencyId)?.name}
          {!route.hasLiveFeed && " · sin monitoreo en vivo"}
        </p>
      )}

      {stop && (
        <>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Próximas salidas</h3>
            <FreshnessBadge freshness={freshness} simulated={live ? arrivals.data!.simulated : false} />
          </div>
          {departures.isPending ? (
            <p className="text-sm text-slate-500">Cargando…</p>
          ) : departures.isError ? (
            <p className="text-sm text-red-600">No se pudieron cargar los horarios.</p>
          ) : upcoming.length === 0 ? (
            <p className="text-sm text-slate-500">Sin salidas programadas próximas.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {upcoming.map((d, i) => {
                const r = routeById.get(d.routeId);
                const min = Math.round((d.at - now.getTime()) / 60000);
                return (
                  <li key={`${d.routeId}-${d.at}-${i}`} className="flex items-center gap-3 py-2">
                    {r && <RouteChip route={r} />}
                    <span className="min-w-0 flex-1 truncate text-sm">a {d.headsign}</span>
                    <span className="text-right text-sm tabular-nums">
                      {/* Beyond an hour the clock time reads better than a countdown. */}
                      {min < 60 && <span className="font-semibold">{min <= 0 ? "ahora" : `${min} min`}</span>}
                      <span className={min < 60 ? "ml-2 text-xs text-slate-400" : "font-semibold"}>{hhmm(d.at)}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
