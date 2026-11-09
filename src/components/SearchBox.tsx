"use client";

import { MapPin, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { MODE_META } from "@/lib/model/modes";
import type { NetworkBundle } from "@/lib/model/types";
import type { SearchHit } from "@/lib/search";
import { useAppStore } from "@/lib/state/store";
import { nextActiveIndex, useSearch, type ListNavKey } from "./useSearch";

const NAV_KEYS: readonly string[] = ["ArrowDown", "ArrowUp", "Home", "End"];

const resultCount = (count: number) =>
  count === 0 ? "Sin resultados" : count === 1 ? "1 resultado" : `${count} resultados`;

// ARIA 1.2 combobox with a listbox popup. Focus never leaves the input; the highlighted option is
// announced through aria-activedescendant.
export default function SearchBox({ bundle }: { bundle?: NetworkBundle }) {
  const uid = useId().replace(/[^\w-]/g, "");
  const listId = `${uid}-results`;
  const optionId = (index: number) => `${uid}-option-${index}`;

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [query, setQuery] = useState("");
  // Escape and blur close the popup but keep what was typed, so openness is tracked apart.
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const { modes, select } = useAppStore();
  const { hits, ms, pending } = useSearch(bundle, query, modes);

  const hasQuery = query.trim() !== "";
  // Until the first answer arrives "no results" is not known yet, so the popup stays hidden.
  const showPopup = open && hasQuery && (hits.length > 0 || !pending);
  const expanded = showPopup && hits.length > 0;
  const activeIndex = expanded && active < hits.length ? active : -1;
  const announcement = hasQuery && !pending ? resultCount(hits.length) : "";

  useEffect(() => {
    if (activeIndex >= 0) listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function choose(hit: SearchHit) {
    select({ kind: hit.kind, id: hit.id });
    setQuery("");
    setActive(-1);
    setOpen(false);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (NAV_KEYS.includes(e.key)) {
      // Shift+Home/End keep extending the text selection; with nothing to list the keys stay native.
      if (e.shiftKey || !hasQuery || hits.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActive(nextActiveIndex(e.key as ListNavKey, activeIndex, hits.length));
    } else if (e.key === "Enter") {
      // Without a highlighted option Enter takes the best match; never one from an outdated query.
      const hit = expanded && !pending ? (hits[activeIndex] ?? hits[0]) : undefined;
      if (hit) {
        e.preventDefault();
        choose(hit);
      }
    } else if (e.key === "Escape") {
      if (showPopup) {
        e.preventDefault();
        setOpen(false);
        setActive(-1);
      } else if (query) {
        e.preventDefault();
        setQuery("");
      }
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center rounded-xl bg-white shadow ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-sky-500">
        <label className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-3 pr-3">
          <Search className="size-4 shrink-0 text-slate-500" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
              setActive(-1);
            }}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded={expanded}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
            aria-label="Buscar línea o estación"
            placeholder="Buscar línea o estación"
            autoComplete="off"
            spellCheck={false}
            className="w-full bg-transparent text-sm outline-none placeholder:text-slate-500"
          />
        </label>
        {query && (
          <button
            type="button"
            onClick={() => {
              setQuery("");
              setActive(-1);
              inputRef.current?.focus();
            }}
            aria-label="Borrar búsqueda"
            className="mr-2 rounded-md p-1 text-slate-500 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
          >
            <X className="size-4" aria-hidden />
          </button>
        )}
      </div>

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>

      {showPopup && (
        <div className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
          {hits.length === 0 ? (
            <p className="px-3 py-2 text-sm text-slate-600">Sin resultados</p>
          ) : (
            <ul id={listId} ref={listRef} role="listbox" aria-label="Resultados de búsqueda" className="max-h-80 overflow-y-auto">
              {hits.map((h, i) => {
                const Icon = h.kind === "stop" ? MapPin : MODE_META[h.modes[0]].icon;
                return (
                  <li
                    key={h.id}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === activeIndex}
                    // Keep focus in the input so the click lands before the blur closes the list.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      choose(h);
                      // Pointer users expect the on-screen keyboard to go away; keyboard users keep focus.
                      inputRef.current?.blur();
                    }}
                    className={`flex cursor-pointer items-center gap-3 px-3 py-2 ${
                      i === activeIndex ? "bg-sky-100 ring-2 ring-inset ring-sky-500" : "hover:bg-slate-50"
                    }`}
                  >
                    <Icon className="size-4 shrink-0 text-slate-600" aria-hidden />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{h.name}</span>
                      <span className="block truncate text-xs text-slate-600">
                        {h.kind === "stop" ? `Líneas: ${h.detail}` : h.detail}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
          {ms !== null && (
            <p aria-hidden="true" className="border-t border-slate-100 px-3 py-1 text-right text-xs text-slate-500">
              {ms.toFixed(1)} ms
            </p>
          )}
        </div>
      )}
    </div>
  );
}
