"use client";

import { MapPin, Search, X } from "lucide-react";
import { useState } from "react";
import { MODE_META } from "@/lib/model/modes";
import type { NetworkBundle } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";
import { useSearch } from "./useSearch";

export default function SearchBox({ bundle }: { bundle?: NetworkBundle }) {
  const [query, setQuery] = useState("");
  const { modes, select } = useAppStore();
  const { hits, ms } = useSearch(bundle, query, modes);

  return (
    <div className="relative">
      <label className="flex items-center gap-2 rounded-xl bg-white px-3 py-2 shadow ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-sky-500">
        <Search className="size-4 text-slate-400" aria-hidden />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Buscar línea o estación"
          className="w-full bg-transparent text-sm outline-none placeholder:text-slate-400"
          aria-label="Buscar línea o estación"
        />
        {query && (
          <button onClick={() => setQuery("")} aria-label="Borrar búsqueda" className="text-slate-400 hover:text-slate-600">
            <X className="size-4" />
          </button>
        )}
      </label>

      {query.trim() && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
          {hits.length === 0 ? (
            <p className="px-3 py-2 text-sm text-slate-500">Sin resultados</p>
          ) : (
            <ul className="max-h-80 overflow-y-auto">
              {hits.map((h) => {
                const Icon = h.kind === "stop" ? MapPin : MODE_META[h.modes[0]].icon;
                return (
                  <li key={h.id}>
                    <button
                      className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-slate-50"
                      onClick={() => {
                        select({ kind: h.kind, id: h.id });
                        setQuery("");
                      }}
                    >
                      <Icon className="size-4 shrink-0 text-slate-500" aria-hidden />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">{h.name}</span>
                        <span className="block truncate text-xs text-slate-500">
                          {h.kind === "stop" ? `Líneas: ${h.detail}` : h.detail}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {ms !== null && (
            <p className="border-t border-slate-100 px-3 py-1 text-right text-[10px] text-slate-400">
              {ms.toFixed(1)} ms
            </p>
          )}
        </div>
      )}
    </div>
  );
}
