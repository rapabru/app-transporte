"use client";

import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLineStops } from "@/lib/data/queries";
import { destinationOf } from "@/lib/display";
import type { NetworkBundle, Route } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";

/** On a phone the list shares the screen with the line it draws on the map. */
const firstPage = () => (window.matchMedia("(min-width: 640px)").matches ? 12 : 5);
const PAGE = 30;

/** The stops of a line in travel order, one direction at a time. Mount it with the line's id as key. */
export default function LineStops({ bundle, route }: { bundle: NetworkBundle; route: Route }) {
  const { data, isPending, isError, refetch } = useLineStops(bundle.region, route.id);
  const select = useAppStore((s) => s.select);
  const [direction, setDirection] = useState(0);
  const [shown, setShown] = useState(firstPage);
  // The button that asks for more may go away, and what it brings comes before it: the focus goes to the first new stop.
  const list = useRef<HTMLOListElement>(null);
  const firstNew = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (firstNew.current !== null) list.current?.children[firstNew.current]?.querySelector("button")?.focus();
    firstNew.current = null;
  }, [shown]);
  const nameOf = useMemo(() => {
    const names = new Map(bundle.stops.filter((s) => s.routeIds.includes(route.id)).map((s) => [s.id, s.name]));
    return (id: string) => names.get(id) ?? id;
  }, [bundle, route.id]);

  if (isPending) return <p role="status" className="mt-3 text-sm text-slate-500">Cargando paradas…</p>;
  if (isError) {
    return (
      <p role="alert" className="mt-3 text-sm text-red-700">
        No se pudieron cargar las paradas.{" "}
        <button onClick={() => void refetch()} className="min-h-6 font-medium underline">
          Reintentar
        </button>
      </p>
    );
  }
  const directions = data.directions;
  if (directions.length === 0) return <p className="mt-3 text-sm text-slate-500">Esta línea no tiene servicios en los horarios cargados.</p>;

  const { stops, partial } = directions[direction];
  const label = (i: number) => {
    const names = directions.map(({ headsign, stops }) => destinationOf(route, headsign) || `a ${nameOf(stops[stops.length - 1])}`);
    const repeated = names.some((name, k) => k !== i && name === names[i]);
    return repeated ? `${names[i]} (desde ${nameOf(directions[i].stops[0])})` : names[i];
  };
  const rest = stops.length - shown;

  return (
    <>
      <div role="group" aria-label="Sentido" className="mt-3 flex gap-1">
        {directions.map((_, i) => (
          <button
            key={i}
            onClick={() => {
              setDirection(i);
              setShown(firstPage());
            }}
            aria-pressed={i === direction}
            className={`min-w-0 flex-1 rounded-lg px-2 py-1.5 text-xs font-medium ${
              i === direction ? "bg-sky-700 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
            }`}
          >
            {label(i)}
          </button>
        ))}
      </div>
      <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-500">{stops.length} paradas</h3>
      {partial && <p className="mt-1 text-xs text-slate-500">Algunos servicios no pasan por todas.</p>}
      <ol ref={list} className="mt-1">
        {stops.slice(0, shown).map((id, i) => (
          // A loop repeats its first stop, so the id alone is not a key.
          <li key={`${i}-${id}`} className="relative">
            {i < stops.length - 1 && (
              <span aria-hidden className="absolute left-[5px] top-1/2 h-full w-0.5" style={{ background: route.color }} />
            )}
            <button
              onClick={() => select({ kind: "stop", id })}
              className="flex w-full items-center gap-3 rounded-lg py-1.5 text-left text-sm hover:bg-slate-50"
            >
              <span aria-hidden className="relative size-3 shrink-0 rounded-full border-2 border-slate-900 bg-white" />
              <span className="min-w-0 flex-1 wrap-break-word">{nameOf(id)}</span>
            </button>
          </li>
        ))}
      </ol>
      {rest > 0 && (
        <button
          onClick={() => {
            firstNew.current = shown;
            setShown(shown + PAGE);
          }}
          className="relative mt-1 w-full rounded-lg bg-slate-100 px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-200"
        >
          {rest === 1 ? "Ver 1 parada más" : `Ver ${Math.min(rest, PAGE)} paradas más${rest > PAGE ? ` de ${rest}` : ""}`}
        </button>
      )}
    </>
  );
}
