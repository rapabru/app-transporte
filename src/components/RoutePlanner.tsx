"use client";

import { ArrowUpDown, Footprints, Star, X } from "lucide-react";
import { useMemo } from "react";
import { useRouting } from "@/lib/data/queries";
import type { NetworkBundle } from "@/lib/model/types";
import { activeServices } from "@/lib/schedule/departures";
import { createRouter } from "@/lib/routing/raptor";
import { hasTrip, useFavorites } from "@/lib/state/favorites";
import { useAppStore } from "@/lib/state/store";

const hhmm = (secs: number) =>
  `${String(Math.floor(secs / 3600) % 24).padStart(2, "0")}:${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}`;

const secondsOfDay = (d: Date) => d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();

export default function RoutePlanner({ bundle }: { bundle: NetworkBundle }) {
  const { region, plan, swapPlan, setLiveOnly, clearPlan } = useAppStore();
  const trips = useFavorites();
  const active = !!(plan.from || plan.to);
  const ready = !!(plan.from && plan.to);
  const routing = useRouting(region, ready);

  const stopName = (id: string | null) => (id ? (bundle.stops.find((s) => s.id === id)?.name ?? id) : "Elegí una parada");
  const routeById = useMemo(() => new Map(bundle.routes.map((r) => [r.id, r])), [bundle]);
  const router = useMemo(() => (routing.data ? createRouter(routing.data) : null), [routing.data]);

  const journeys = useMemo(() => {
    if (!router || !plan.from || !plan.to) return [];
    const now = new Date();
    return router.plan({
      from: plan.from,
      to: plan.to,
      departAt: secondsOfDay(now),
      services: activeServices(now, bundle.calendars, bundle.calendarDates),
      allowedRoutes: plan.liveOnly ? new Set(bundle.routes.filter((r) => r.hasLiveFeed).map((r) => r.id)) : undefined,
    });
  }, [router, plan.from, plan.to, plan.liveOnly, bundle]);

  if (!active) return null;

  return (
    <section className="pointer-events-auto rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
      <header className="mb-3 flex items-start justify-between gap-2">
        <h2 className="text-base font-semibold">Cómo llegar</h2>
        <button onClick={clearPlan} aria-label="Cerrar" className="text-slate-400 hover:text-slate-600">
          <X className="size-5" />
        </button>
      </header>

      <div className="flex items-center gap-2">
        <dl className="min-w-0 flex-1 space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="w-12 text-slate-500">Desde</dt>
            <dd className="truncate font-medium">{stopName(plan.from)}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-12 text-slate-500">Hasta</dt>
            <dd className="truncate font-medium">{stopName(plan.to)}</dd>
          </div>
        </dl>
        <button onClick={swapPlan} aria-label="Invertir" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100">
          <ArrowUpDown className="size-4" />
        </button>
      </div>

      {!ready ? (
        <p className="mt-3 text-sm text-slate-500">Elegí {plan.from ? "el destino" : "el origen"} tocando una parada del mapa.</p>
      ) : (
        <>
          <button
            onClick={() => trips.toggleTrip({ region, from: plan.from!, to: plan.to! })}
            aria-pressed={hasTrip(trips.trips, { region, from: plan.from!, to: plan.to! })}
            className="mt-3 flex items-center gap-1 text-sm text-slate-700 hover:text-amber-600"
          >
            <Star
              className={`size-4 ${hasTrip(trips.trips, { region, from: plan.from!, to: plan.to! }) ? "fill-amber-400 text-amber-500" : ""}`}
            />
            {hasTrip(trips.trips, { region, from: plan.from!, to: plan.to! }) ? "Viaje guardado" : "Guardar como viaje diario"}
          </button>
          <label className="mt-2 flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={plan.liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} />
            Solo líneas con monitoreo en vivo
          </label>

          {routing.isPending ? (
            <p className="mt-3 text-sm text-slate-500">Calculando…</p>
          ) : routing.isError ? (
            <p className="mt-3 text-sm text-red-600">No se pudieron cargar los datos de ruteo.</p>
          ) : journeys.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">No hay viajes para hoy entre estas paradas.</p>
          ) : (
            <ul className="mt-3 space-y-3">
              {journeys.map((j, i) => (
                <li key={i} className="rounded-xl bg-slate-50 p-3">
                  <p className="text-sm font-semibold">
                    Llegás a las {hhmm(j.arrive)} · {j.transfers === 0 ? "directo" : `${j.transfers} combinación${j.transfers > 1 ? "es" : ""}`}
                    {i === journeys.length - 1 && journeys.length > 1 ? " · más rápido" : i === 0 && journeys.length > 1 ? " · menos combinaciones" : ""}
                  </p>
                  <ol className="mt-2 space-y-1 text-sm">
                    {j.legs.map((leg, li) =>
                      leg.type === "walk" ? (
                        <li key={li} className="flex items-center gap-2 text-slate-500">
                          <Footprints className="size-4" aria-hidden /> Caminar a {stopName(leg.toStop)}
                        </li>
                      ) : (
                        <li key={li} className="flex items-center gap-2">
                          <span
                            className="inline-flex min-w-8 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold"
                            style={{ background: routeById.get(leg.routeId)?.color, color: routeById.get(leg.routeId)?.textColor }}
                          >
                            {routeById.get(leg.routeId)?.shortName ?? "?"}
                          </span>
                          <span className="min-w-0 flex-1 truncate">
                            {stopName(leg.fromStop)} → {stopName(leg.toStop)}
                          </span>
                          <span className="tabular-nums text-xs text-slate-500">
                            {hhmm(leg.depart)}–{hhmm(leg.arrive)}
                          </span>
                        </li>
                      ),
                    )}
                  </ol>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <p className="mt-3 text-[11px] text-slate-400">Horarios programados; no incluye tiempo real todavía.</p>
    </section>
  );
}
