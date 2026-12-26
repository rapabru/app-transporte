"use client";

import { ArrowUpDown, Footprints, Map as MapIcon, Star, X } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { MODE_META, modesOf } from "@/lib/model/modes";
import type { NetworkBundle } from "@/lib/model/types";
import { allowedRoutes } from "@/lib/routing/allowed-routes";
import { serviceDayLabel } from "@/lib/routing/day-label";
import { dayNotices, journeyTags, transfersLabel } from "@/lib/routing/journey-text";
import { dayDifference, formatClock, parseClock, resolveTimeZone, zonedInstantOn } from "@/lib/schedule/time";
import { hasTrip, useFavorites } from "@/lib/state/favorites";
import { useAppStore } from "@/lib/state/store";
import { supportsWebGL2 } from "@/lib/webgl";
import { useJourneys } from "./useJourneys";

/** When the traveller leaves: right now (kept current) or at a chosen time of today or tomorrow. */
type DepartureChoice = { kind: "now" } | { kind: "at"; day: "today" | "tomorrow"; time: string };

const SAME_STOP = "El origen y el destino son la misma parada. Buscá otra o tocala en el mapa.";
const NO_MODES = "Elegí al menos un medio de transporte.";
const INVALID_TIME = "Elegí una hora de salida válida.";
const PAST_TIME = "Esa hora ya pasó. Elegí una hora posterior o «Mañana».";

/** A chosen time further back than this is flagged: the traveller probably meant tomorrow. */
const PAST_TOLERANCE_MS = 5 * 60_000;

/**
 * `Date.now()` refreshed on every minute boundary, and right away when the tab comes back to
 * the foreground (browsers throttle timers in background tabs, so it could be stale by minutes).
 */
function useMinuteClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      // The small margin makes sure the timer lands inside the new minute, never just before it.
      timer = setTimeout(() => {
        setNow(Date.now());
        schedule();
      }, 60_000 - (Date.now() % 60_000) + 50);
    };
    schedule();
    const onVisible = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return now;
}

/**
 * Clock time of an instant in the agency's zone, flagged when it falls on a later day than
 * `from` (the moment of departure): "+1", or in full "(día siguiente)" when `verbose`.
 */
function Clock({ ms, from, timeZone, verbose = false }: { ms: number; from: number; timeZone: string; verbose?: boolean }) {
  const days = dayDifference(from, ms, timeZone);
  const label = days === 1 ? "día siguiente" : `${days} días después`;
  return (
    <>
      {formatClock(ms, timeZone)}
      {days > 0 &&
        (verbose ? (
          ` (${label})`
        ) : (
          <>
            <span aria-hidden="true"> +{days}</span>
            <span className="sr-only"> ({label})</span>
          </>
        ))}
    </>
  );
}

export default function RoutePlanner({ bundle }: { bundle: NetworkBundle }) {
  const plan = useAppStore((s) => s.plan);
  const [status, setStatus] = useState("");
  return (
    <>
      {/* Outside the card: a screen reader only announces what changes inside a region it already knew. */}
      <p role="status" className="sr-only">
        {status}
      </p>
      {/* The card exists only while a plan is open, so its departure choice and clock start over with each plan. */}
      {(plan.from || plan.to) && <PlannerCard bundle={bundle} onStatus={setStatus} />}
    </>
  );
}

function PlannerCard({ bundle, onStatus }: { bundle: NetworkBundle; onStatus: (status: string) => void }) {
  const { region, plan, swapPlan, setLiveOnly, togglePlanMode, clearPlan, drawTrip, select } = useAppStore();
  const trips = useFavorites();
  const ready = !!(plan.from && plan.to);
  // Same stop at both ends has no trip to plan and nothing worth saving.
  const sameStop = ready && plan.from === plan.to;
  const planModes = useMemo(() => modesOf(bundle), [bundle]);
  const noModes = planModes.every((m) => plan.avoidModes.includes(m));
  const departureId = useId();
  // Days and clock times are the agency's, not the browser's: a visitor abroad still plans on local time.
  const timeZone = resolveTimeZone(bundle.agencies[0]?.timezone);
  const nowMs = useMinuteClock();
  const [departure, setDeparture] = useState<DepartureChoice>({ kind: "now" });

  const stopName = (id: string | null) => (id ? (bundle.stops.find((s) => s.id === id)?.name ?? id) : "Elegí una parada");
  const routeById = useMemo(() => new Map(bundle.routes.map((r) => [r.id, r])), [bundle]);

  // Instant the traveller is ready to leave; null while a chosen time is empty or invalid.
  const departureMs = useMemo(() => {
    if (departure.kind === "now") return nowMs;
    const seconds = parseClock(departure.time);
    return seconds === null ? null : zonedInstantOn(nowMs, departure.day === "tomorrow" ? 1 : 0, seconds, timeZone);
  }, [departure, nowMs, timeZone]);

  // Recomputed in place whenever the minute ticks over in "Ahora" mode: the previous result stays until the new one lands.
  const request = useMemo(
    () =>
      ready && !sameStop && !noModes
        ? {
            from: plan.from!,
            to: plan.to!,
            allowedRoutes: allowedRoutes(bundle.routes, plan),
          }
        : null,
    [ready, sameStop, noModes, plan, bundle.routes],
  );
  const { state: routingState, result } = useJourneys(bundle, ready && !sameStop, request, departureMs, timeZone);

  const chooseDay = (value: string) => {
    if (value === "now") {
      setDeparture({ kind: "now" });
      return;
    }
    setDeparture((prev) => ({
      kind: "at",
      day: value === "tomorrow" ? "tomorrow" : "today",
      // Coming from "Ahora" the field starts at the current time; afterwards it keeps what was typed.
      time: prev.kind === "at" ? prev.time : formatClock(nowMs, timeZone),
    }));
  };

  const journeys = useMemo(() => result?.journeys ?? [], [result]);
  // Journeys come sorted by transfers, so the count and the rank among those with as many is a stable key between refreshes.
  const keys = useMemo(
    () => journeys.map((j, i) => `${j.transfers}-${journeys.slice(0, i).filter((o) => o.transfers === j.transfers).length}`),
    [journeys],
  );
  const [hasMap] = useState(() => supportsWebGL2());
  const [pick, setPick] = useState<{ key: string; request: typeof request; departure: DepartureChoice } | null>(null);
  // Another request or departure time asks for other journeys: the choice does not carry over to them.
  const picked = pick && pick.request === request && pick.departure === departure ? keys.indexOf(pick.key) : -1;
  useEffect(() => {
    drawTrip(pick && picked >= 0 ? { journey: journeys[picked], pick } : null);
  }, [pick, picked, journeys, drawTrip]);
  useEffect(() => () => drawTrip(null), [drawTrip]);
  const choose = (key: string) => {
    if (picked >= 0 && keys[picked] === key) {
      setPick(null);
      return;
    }
    setPick({ key, request, departure });
    // The stop that was open would cover the trip on a phone, and its marker would compete with it.
    select(null);
  };
  const clock = (seconds: number, verbose = false) =>
    result && departureMs !== null ? (
      <Clock ms={result.dayStart + seconds * 1000} from={departureMs} timeZone={timeZone} verbose={verbose} />
    ) : null;
  const pastTime = departure.kind === "at" && departureMs !== null && departureMs < nowMs - PAST_TOLERANCE_MS;
  const departureDay = departure.kind === "at" && departure.day === "tomorrow" ? "mañana" : "hoy";
  const notices = result ? dayNotices(result, routeById, nowMs, timeZone) : null;
  const nextDay = result && notices?.allNextDay ? serviceDayLabel(result.serviceDate, nowMs, timeZone) : null;
  const tags = journeyTags(journeys);

  const calculating = routingState === "loading" || (routingState === "ready" && !result && departureMs !== null);
  const noJourneys = `No hay viajes para ${departureDay} ni para ${departureDay === "hoy" ? "mañana" : "pasado mañana"} entre estas paradas${plan.liveOnly || plan.avoidModes.length > 0 ? " con los filtros elegidos" : ""}.`;
  const invalidTime = departure.kind === "at" && departureMs === null;
  const chooseEnd = `Elegí ${plan.from ? "el destino" : "el origen"} buscando una parada o tocándola en el mapa.`;

  // What a screen reader hears: only what changes with what was asked, and not the times, which move every minute.
  const status = !ready
    ? `Cómo llegar. ${chooseEnd}`
    : sameStop
      ? SAME_STOP
      : invalidTime
        ? INVALID_TIME
        : noModes
          ? NO_MODES
          : routingState === "error"
            ? ""
            : calculating
              ? "Calculando…"
              : journeys.length === 0
                ? noJourneys
                : `${journeys.length === 1 ? "1 viaje" : `${journeys.length} viajes`} de ${stopName(plan.from)} a ${stopName(plan.to)}.${nextDay ? ` No quedan más viajes ${departureDay}: son del ${nextDay.date}.` : ""}${pastTime ? ` ${PAST_TIME}` : ""}`;
  useEffect(() => onStatus(status), [status, onStatus]);
  useEffect(() => () => onStatus(""), [onStatus]);

  // On a phone the card would cover the trip it draws, so it shrinks to the chosen journey.
  const tucked = picked >= 0 ? "max-sm:hidden" : "";

  return (
    <section className="pointer-events-auto rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
      <header className="mb-3 flex items-start justify-between gap-2">
        <h2 tabIndex={-1} className="text-base font-semibold focus:outline-hidden">Cómo llegar</h2>
        <button onClick={clearPlan} aria-label="Cerrar" className="-m-1 p-1 text-slate-500 hover:text-slate-700">
          <X className="size-5" />
        </button>
      </header>

      <div className={`flex items-center gap-2 ${tucked}`}>
        <dl className="min-w-0 flex-1 space-y-1 text-sm">
          <div className="flex gap-2">
            <dt className="w-12 shrink-0 text-slate-500">Desde</dt>
            <dd className="min-w-0 font-medium wrap-break-word">{stopName(plan.from)}</dd>
          </div>
          <div className="flex gap-2">
            <dt className="w-12 shrink-0 text-slate-500">Hasta</dt>
            <dd className="min-w-0 font-medium wrap-break-word">{stopName(plan.to)}</dd>
          </div>
        </dl>
        <button onClick={swapPlan} aria-label="Invertir" className="rounded-lg p-2 text-slate-500 hover:bg-slate-100">
          <ArrowUpDown className="size-4" />
        </button>
      </div>

      {!ready ? (
        <p className="mt-3 text-sm text-slate-500">{chooseEnd}</p>
      ) : sameStop ? (
        <p className="mt-3 text-sm text-amber-700">{SAME_STOP}</p>
      ) : (
        <>
          <div className={`mt-3 flex flex-wrap items-center gap-2 text-sm ${tucked}`}>
            <label htmlFor={departureId} className="w-12 text-slate-500">
              Salida
            </label>
            <select
              id={departureId}
              value={departure.kind === "now" ? "now" : departure.day}
              onChange={(e) => chooseDay(e.target.value)}
              className="rounded-lg border border-slate-500 bg-white px-2 py-1 text-sm"
            >
              <option value="now">Ahora</option>
              <option value="today">Hoy</option>
              <option value="tomorrow">Mañana</option>
            </select>
            {departure.kind === "at" ? (
              <input
                type="time"
                aria-label="Hora de salida"
                aria-invalid={invalidTime}
                aria-describedby={invalidTime || pastTime ? `${departureId}-time` : undefined}
                value={departure.time}
                onChange={(e) => setDeparture({ ...departure, time: e.target.value })}
                className="rounded-lg border border-slate-500 bg-white px-2 py-1 text-sm tabular-nums"
              />
            ) : (
              <span className="text-xs tabular-nums text-slate-500">{formatClock(nowMs, timeZone)}</span>
            )}
          </div>
          {invalidTime && (
            <p id={`${departureId}-time`} className="mt-1 text-xs text-slate-500">
              {INVALID_TIME}
            </p>
          )}
          {pastTime && (
            <p id={`${departureId}-time`} className="mt-1 text-xs text-amber-700">
              {PAST_TIME}
            </p>
          )}

          <button
            onClick={() => trips.toggleTrip({ region, from: plan.from!, to: plan.to! })}
            className={`mt-3 flex min-h-6 items-center gap-1 text-sm text-slate-700 hover:text-amber-700 ${tucked}`}
          >
            <Star
              className={`size-4 ${hasTrip(trips.trips, { region, from: plan.from!, to: plan.to! }) ? "fill-amber-400 text-amber-700" : ""}`}
            />
            {hasTrip(trips.trips, { region, from: plan.from!, to: plan.to! }) ? "Viaje guardado" : "Guardar como viaje diario"}
          </button>
          {planModes.length > 1 && (
            <div role="group" aria-label="Medios para este viaje" className={`mt-2 flex flex-wrap gap-1 ${tucked}`}>
              {planModes.map((mode) => {
                const { label, icon: Icon } = MODE_META[mode];
                const active = !plan.avoidModes.includes(mode);
                return (
                  <button
                    key={mode}
                    onClick={() => togglePlanMode(mode)}
                    aria-pressed={active}
                    className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition ${
                      active ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    <Icon className="size-4" aria-hidden />
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          <label className={`mt-2 flex min-h-6 items-center gap-2 text-sm text-slate-700 ${tucked}`}>
            <input type="checkbox" checked={plan.liveOnly} onChange={(e) => setLiveOnly(e.target.checked)} />
            Solo líneas con monitoreo en vivo
          </label>

          {noModes ? (
            <p className="mt-3 text-sm text-slate-500">{NO_MODES}</p>
          ) : calculating ? (
            <p className="mt-3 text-sm text-slate-500">Calculando…</p>
          ) : routingState === "error" ? (
            <p role="alert" className="mt-3 text-sm text-red-600">No se pudieron cargar los datos de ruteo.</p>
          ) : departureMs === null ? null : journeys.length === 0 ? (
            <p className="mt-3 text-sm text-slate-500">{noJourneys}</p>
          ) : (
            <>
              {nextDay && (
                <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  No quedan más viajes {departureDay}. Estos son los primeros{" "}
                  <strong className="font-semibold">
                    {nextDay.relative ? `de ${nextDay.relative}, ${nextDay.date}` : `del ${nextDay.date}`}
                  </strong>
                  .
                </p>
              )}
              <ul className="mt-3 space-y-3">
                {journeys.map((j, i) => (
                  <li
                    key={keys[i]}
                    className={`relative rounded-xl p-3 ${i === picked ? "bg-sky-50 ring-2 ring-sky-700" : `bg-slate-50 ${tucked}`}`}
                  >
                    <p id={`${departureId}-${keys[i]}`} className="text-sm font-semibold">
                      Llegás a las {clock(j.arrive, true)} · {transfersLabel(j.transfers)}
                      {tags[i] && ` · ${tags[i]}`}
                    </p>
                    {notices?.notes[i] && (
                      <p className="mt-1 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-800">{notices.notes[i]}</p>
                    )}
                    <ol className="mt-2 space-y-1 text-sm">
                      {j.legs.map((leg, li) =>
                        leg.type === "walk" ? (
                          <li key={li} className="flex items-center gap-2 text-slate-600">
                            <Footprints className="size-4" aria-hidden /> Caminar a {stopName(leg.toStop)}
                          </li>
                        ) : (
                          <li key={li} className="flex items-center gap-2">
                            <span
                              className="inline-flex min-w-8 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold forced-color-adjust-none"
                              style={{ background: routeById.get(leg.routeId)?.color, color: routeById.get(leg.routeId)?.textColor }}
                            >
                              {routeById.get(leg.routeId)?.shortName ?? "?"}
                            </span>
                            <span className="min-w-0 flex-1 wrap-break-word">
                              {stopName(leg.fromStop)} → {stopName(leg.toStop)}
                            </span>
                            <span className="tabular-nums text-xs text-slate-600">
                              {clock(leg.depart)}–{clock(leg.arrive)}
                            </span>
                          </li>
                        ),
                      )}
                    </ol>
                    {hasMap && (
                      <button
                        onClick={() => choose(keys[i])}
                        aria-pressed={i === picked}
                        aria-describedby={`${departureId}-${keys[i]}`}
                        // The pseudo-element stretches the click area over the whole card.
                        className="mt-1 flex min-h-6 items-center gap-1 text-xs font-medium text-sky-800 after:absolute after:inset-0 after:rounded-xl"
                      >
                        <MapIcon className="size-4" aria-hidden />
                        Ver en el mapa
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {picked >= 0 && (
                <button
                  onClick={() => setPick(null)}
                  className="mt-2 w-full rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200 sm:hidden"
                >
                  Ver las otras opciones
                </button>
              )}
            </>
          )}
        </>
      )}
      <p className={`mt-3 text-xs text-slate-500 ${tucked}`}>Horarios programados; no incluye tiempo real todavía.</p>
    </section>
  );
}
