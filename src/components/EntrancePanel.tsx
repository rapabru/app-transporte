"use client";

import { Check, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useEntrances } from "@/lib/data/queries";
import { dayText, entranceAccess, entranceAddress, entranceDirection } from "@/lib/entrances/entrance-text";
import { stationOf } from "@/lib/entrances/station";
import type { NetworkBundle } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";

export default function EntrancePanel({ bundle }: { bundle: NetworkBundle }) {
  const { selection, select } = useAppStore();
  const id = selection?.kind === "entrance" ? selection.id : null;
  const { data } = useEntrances(id !== null);
  const entrance = data?.entrances.find((e) => e.id === id);
  const heading = useRef<HTMLHeadingElement>(null);
  // Same as in DetailPanel: what had the focus may be gone with the panel that was open here.
  useEffect(() => {
    if (id && document.activeElement === document.body) heading.current?.focus();
  }, [id]);

  if (!data || !entrance) return null;
  const line = bundle.routes.find((r) => r.mode === "subte" && r.shortName === entrance.line);
  const station = stationOf(entrance, bundle.stops, bundle.routes);
  const chip = "inline-flex min-w-8 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold";

  return (
    <section className="pointer-events-auto rounded-2xl bg-white p-4 shadow-lg ring-1 ring-slate-200">
      <header className="mb-2 flex items-start justify-between gap-2">
        <div>
          <h2 ref={heading} tabIndex={-1} className="text-base font-semibold outline-hidden">
            Boca de {entrance.station}
          </h2>
          <div className="mt-1 flex items-center gap-2 text-sm font-medium text-slate-700">
            {line && (
              <button
                onClick={() => select({ kind: "route", id: line.id })}
                aria-label={`Ver la línea ${entrance.line}`}
                className={`${chip} min-h-6 items-center`}
                style={{ background: line.color, color: line.textColor }}
              >
                {entrance.line}
              </button>
            )}
            Subte línea {entrance.line}
          </div>
        </div>
        <button onClick={() => select(null)} aria-label="Cerrar" className="-m-1 p-1 text-slate-500 hover:text-slate-700">
          <X className="size-5" />
        </button>
      </header>
      <p className={`text-sm font-medium ${entrance.exitOnly || entrance.closed ? "text-amber-800" : "text-slate-700"}`}>
        {entranceDirection(entrance)}
      </p>
      <p className="text-sm text-slate-600">{entranceAddress(entrance)}</p>
      {entrance.closedOnWeekends && <p className="mt-1 text-sm font-medium text-amber-800">Cierra los fines de semana</p>}
      <h3 className="mt-3 mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Accesibilidad</h3>
      <ul className="flex flex-col gap-1 text-sm text-slate-700">
        {entranceAccess(entrance).map(({ label, has }) => {
          const Icon = has ? Check : X;
          return (
            <li key={label} className="flex items-center gap-2">
              <Icon className={`size-4 shrink-0 ${has ? "text-emerald-700" : "text-slate-500"}`} aria-hidden />
              {label}: {has ? "sí" : "no"}
            </li>
          );
        })}
      </ul>
      {station && (
        <button
          onClick={() => select({ kind: "stop", id: station.id })}
          className="mt-3 w-full rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200"
        >
          Ver la estación y sus otras bocas
        </button>
      )}
      <p className="mt-3 text-xs text-slate-500">
        Datos de la Ciudad de Buenos Aires (CC BY 2.5 AR), archivo del {dayText(data.updated)}: puede haber cambios. Si dependés del
        ascensor, confirmalo antes de salir.
      </p>
    </section>
  );
}
