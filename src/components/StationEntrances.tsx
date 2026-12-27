"use client";

import { useMemo } from "react";
import { useEntrances } from "@/lib/data/queries";
import { dayText, entranceDirection, entranceExtras, liftSummary } from "@/lib/entrances/entrance-text";
import { entrancesOf } from "@/lib/entrances/station";
import type { NetworkBundle, Stop } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";

/** The entrances of a station as a list: on the map they can only be reached with a pointer. */
export default function StationEntrances({ bundle, station }: { bundle: NetworkBundle; station: Stop }) {
  const select = useAppStore((s) => s.select);
  const { data, isPending, isError, refetch } = useEntrances(true);
  const entrances = useMemo(() => (data ? entrancesOf(station, data.entrances, bundle.stops, bundle.routes) : []), [bundle, data, station]);
  // The Premetro has no entrances: its stops are on the street.
  if (data && entrances.length === 0) return null;

  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Bocas de la estación</h3>
      {isPending && <p role="status" className="text-sm text-slate-500">Cargando…</p>}
      {isError && (
        <p role="alert" className="text-sm text-red-700">
          No se pudieron cargar las bocas.{" "}
          <button onClick={() => void refetch()} className="min-h-6 font-medium underline">
            Reintentar
          </button>
        </p>
      )}
      {data && (
        <>
          <p className="text-sm text-slate-700">{liftSummary(entrances)}</p>
          <ul className="divide-y divide-slate-100">
            {entrances.map((e) => (
              <li key={e.id}>
                <button onClick={() => select({ kind: "entrance", id: e.id })} className="w-full rounded py-2 text-left text-sm hover:bg-slate-50">
                  <span className="font-medium">{e.address}</span>
                  <span className="block text-slate-600">{[entranceDirection(e), ...entranceExtras(e)].join(" · ")}</span>
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-slate-500">Según el archivo de la Ciudad del {dayText(data.updated)}: puede haber cambios.</p>
        </>
      )}
    </div>
  );
}
