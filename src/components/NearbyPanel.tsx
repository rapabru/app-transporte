"use client";

import { LocateFixed, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CONNECTORS, REGION_IDS } from "@/lib/connectors";
import { uniqueBy } from "@/lib/display";
import { MODE_META } from "@/lib/model/modes";
import type { NetworkBundle } from "@/lib/model/types";
import { distanceText, MAX_METERS, nearbyStops, regionAt } from "@/lib/nearby/nearby";
import { askPosition, type PositionProblem } from "@/lib/nearby/position";
import { useAppStore } from "@/lib/state/store";
import PanelHeading from "./PanelHeading";
import RouteChip from "./RouteChip";

const TITLE = "Paradas cerca de mí";
/** Worse than this, the nearest stops of the list may not be the nearest ones. */
const ROUGH_METERS = 200;
const CHIPS = 6;

const PROBLEMS: Record<PositionProblem, string> = {
  denied: "El navegador no tiene permiso para usar tu ubicación. Podés dárselo en su configuración, o buscar una parada por su nombre.",
  unavailable: "No se pudo saber dónde estás. Probá de nuevo, o buscá una parada por su nombre.",
};

/** What opens the panel. It gives its place to whatever else is open. */
export function NearbyButton() {
  const { selection, plan, select } = useAppStore();
  if (selection || plan.from || plan.to) return null;
  return (
    <button
      onClick={() => select({ kind: "nearby", at: null })}
      className="pointer-events-auto flex min-h-8 w-fit shrink-0 items-center gap-1.5 rounded-full bg-white/90 px-3 py-1 text-xs font-medium text-slate-700 shadow ring-1 ring-slate-300 hover:bg-white focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-600"
    >
      <LocateFixed className="size-4 shrink-0" aria-hidden />
      {TITLE}
    </button>
  );
}

export default function NearbyPanel({ bundle }: { bundle: NetworkBundle }) {
  const open = useAppStore((s) => s.selection?.kind === "nearby");
  return open ? <Panel bundle={bundle} /> : null;
}

function Panel({ bundle }: { bundle: NetworkBundle }) {
  const { selection, select, modes, setRegion, setPlanStop } = useAppStore();
  const at = selection?.kind === "nearby" ? selection.at : null;
  const [problem, setProblem] = useState<PositionProblem | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // Coming from another region it is already known.
    if (at) return;
    let gone = false;
    askPosition().then(
      (position) => !gone && select({ kind: "nearby", at: position }),
      (reason: PositionProblem) => !gone && setProblem(reason),
    );
    return () => {
      gone = true;
    };
  }, [at, attempt, select]);

  const nearby = useMemo(() => at && nearbyStops(bundle.stops, at, modes), [at, bundle, modes]);
  const routeById = useMemo(() => new Map(bundle.routes.map((r) => [r.id, r])), [bundle]);
  const stops = nearby?.inRegion ? nearby.stops : [];
  const here = CONNECTORS[bundle.region].label;
  const other = at && nearby && !nearby.inRegion ? regionAt(REGION_IDS.map((id) => CONNECTORS[id]), at) : undefined;
  const chosen = modes.map((m) => MODE_META[m].label.toLowerCase()).join(" o ");

  const status = problem
    ? ""
    : !nearby
      ? "Buscando tu ubicación…"
      : !nearby.inRegion
        ? `Estás fuera de ${here}: no hay paradas cerca.`
        : stops.length === 0
          ? `No hay paradas${chosen && ` de ${chosen}`} a menos de ${distanceText(MAX_METERS)}.`
          : `${stops.length === 1 ? "Hay 1 parada" : `Las ${stops.length} paradas más cercanas`}${chosen && ` de ${chosen}`}, en línea recta.`;

  return (
    <section className="pointer-events-auto rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
      <header className="mb-1 flex items-start justify-between gap-2">
        <PanelHeading on="nearby">{TITLE}</PanelHeading>
        <button onClick={() => select(null)} aria-label="Cerrar" className="-m-1 p-1 text-slate-500 hover:text-slate-700">
          <X className="size-5" />
        </button>
      </header>
      <p role="status" className="text-sm text-slate-600">
        {status}
      </p>
      {problem && (
        <p role="alert" className="text-sm text-red-700">
          {PROBLEMS[problem]}{" "}
          <button
            onClick={() => {
              setProblem(null);
              setAttempt(attempt + 1);
            }}
            className="min-h-6 font-medium underline"
          >
            Reintentar
          </button>
        </p>
      )}
      {at && nearby?.inRegion && at.accuracy > ROUGH_METERS && (
        <p className="mt-1 text-sm text-amber-800">Tu ubicación es aproximada: puede errar en {distanceText(at.accuracy)}.</p>
      )}
      {other && other.id !== bundle.region && (
        <button
          onClick={() => {
            setRegion(other.id);
            select({ kind: "nearby", at });
          }}
          className="mt-3 w-full rounded-lg bg-sky-700 px-2 py-1.5 text-xs font-medium text-white hover:bg-sky-800"
        >
          Ver las de {other.label}
        </button>
      )}
      {stops.length > 0 && (
        <ul className="mt-2 divide-y divide-slate-100">
          {stops.map(({ stop, meters }) => {
            const lines = uniqueBy(
              stop.routeIds.map((id) => routeById.get(id)!).filter(Boolean),
              (r) => `${r.mode}|${r.shortName || r.longName}`,
            );
            return (
              <li key={stop.id} className="flex items-center gap-2">
                <button
                  onClick={() => select({ kind: "stop", id: stop.id })}
                  className="flex min-w-0 flex-1 flex-col gap-1 rounded-lg py-2 text-left hover:bg-slate-50"
                >
                  <span className="flex w-full items-baseline justify-between gap-2 text-sm">
                    <span className="min-w-0 font-medium wrap-break-word">{stop.name}</span>
                    <span className="shrink-0 text-slate-600">a {distanceText(meters)}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-1">
                    <span className="sr-only">Líneas:</span>
                    {lines.slice(0, CHIPS).map((r) => (
                      <RouteChip key={r.id} route={r} />
                    ))}
                    {lines.length > CHIPS && <span className="text-xs text-slate-600">y {lines.length - CHIPS} más</span>}
                  </span>
                </button>
                {!bundle.noTimetable && (
                  <button
                    onClick={() => {
                      setPlanStop("from", stop.id);
                      // Closed, the search is at hand to choose where to go.
                      select(null);
                    }}
                    aria-label={`Salir de acá: ${stop.name}`}
                    className="shrink-0 rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200"
                  >
                    Salir de acá
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-xs text-slate-500">La app no envía ni guarda tu ubicación.</p>
    </section>
  );
}
