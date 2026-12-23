"use client";

import { ChevronDown, MapPin, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { districtOf, lineName, lineRoute } from "@/lib/display";
import { MODE_META } from "@/lib/model/modes";
import type { SearchHit } from "@/lib/search";
import type { NetworkBundle } from "@/lib/model/types";
import { useAppStore } from "@/lib/state/store";
import { listOptions, nextActiveIndex, useSearch, type ListNavKey, type SearchOption } from "./useSearch";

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
  // The highlighted option is tracked by key: when the complete answer of a one-character query
  // replaces the quick one, the same result stays highlighted if it is still listed.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // The line whose branches are listed below it. Opening a line never draws it on the map: a line
  // like the 60 has 19 branches.
  const [openLine, setOpenLine] = useState<string | null>(null);
  const { modes, select } = useAppStore();
  const { hits, ms, phase } = useSearch(bundle, query, modes);
  const options = listOptions(hits, openLine);
  // The index keeps the feed's codes, which are also searched; what is read here is their readable form.
  const lines = useMemo(() => {
    const agencies = new Map(bundle?.agencies.map((a) => [a.id, a.name]));
    return new Map(
      bundle?.routes.map((r) => [
        r.id,
        { name: lineName(r), detail: lineRoute(r) ?? [districtOf(r.longName), agencies.get(r.agencyId)].filter(Boolean).join(" · ") },
      ]),
    );
  }, [bundle]);
  const textOf = (hit: SearchHit) => {
    if (hit.kind === "stop") return { name: hit.name, detail: `Líneas: ${hit.detail}` };
    return (hit.kind === "route" && lines.get(hit.id)) || hit;
  };
  const openHit = options.find((o) => o.key === openLine)?.hit;

  const hasQuery = query.trim() !== "";
  // The hits on screen answer what is typed now (quickly or completely), not an earlier query.
  const fresh = phase === "quick" || phase === "final";
  // Until the complete answer arrives the number of results is not known yet. That includes the
  // render right after the first keystroke, before the query is sent ("idle" with text typed), so
  // neither the popup nor the live region flash "Sin resultados" for an instant.
  const pending = hasQuery && phase !== "final";
  // "No results" waits for the complete answer: a quick answer can be empty when the complete one is not.
  const showPopup = open && hasQuery && (hits.length > 0 || !pending);
  const expanded = showPopup && hits.length > 0;
  const activeIndex = expanded && activeKey !== null ? options.findIndex((o) => o.key === activeKey) : -1;
  // Announced once per query, with the complete answer, so screen readers do not hear two counts.
  const announcement = !hasQuery || pending ? "" : openHit ? `${openHit.name}, ${openHit.detail}` : resultCount(hits.length);

  useEffect(() => {
    if (activeIndex >= 0) listRef.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  function choose({ key, hit }: SearchOption) {
    if (hit.kind === "line") {
      setOpenLine(openLine === key ? null : key);
      setActiveKey(key);
      setOpen(true);
      return;
    }
    select({ kind: hit.kind, id: hit.id });
    setQuery("");
    setActiveKey(null);
    setOpenLine(null);
    setOpen(false);
  }

  function changeQuery(text: string) {
    setQuery(text);
    setActiveKey(null);
    setOpenLine(null);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    if (NAV_KEYS.includes(e.key)) {
      // Shift+Home/End keep extending the text selection; with nothing to list the keys stay native.
      if (e.shiftKey || !hasQuery || options.length === 0) return;
      e.preventDefault();
      setOpen(true);
      setActiveKey(options[nextActiveIndex(e.key as ListNavKey, activeIndex, options.length)].key);
    } else if (e.key === "Enter") {
      // Without a highlighted option Enter takes the best match on screen; never one from an
      // outdated query. A quick answer counts: it is what the person is looking at.
      const option = expanded && fresh ? (options[activeIndex] ?? options[0]) : undefined;
      if (option) {
        e.preventDefault();
        choose(option);
      }
    } else if (e.key === "Escape") {
      if (showPopup && openHit) {
        e.preventDefault();
        setActiveKey(openLine);
        setOpenLine(null);
      } else if (showPopup) {
        e.preventDefault();
        setOpen(false);
        setActiveKey(null);
      } else if (query) {
        e.preventDefault();
        changeQuery("");
      }
    }
  }

  return (
    <div className="relative">
      <div className="flex items-center rounded-xl bg-white shadow ring-1 ring-slate-200 focus-within:ring-2 focus-within:ring-sky-600">
        <label className="flex min-w-0 flex-1 items-center gap-2 py-2 pl-3 pr-3">
          <Search className="size-4 shrink-0 text-slate-500" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => {
              changeQuery(e.target.value);
              setOpen(true);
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
            className="w-full bg-transparent text-sm outline-hidden placeholder:text-slate-500"
          />
        </label>
        {query && (
          <button
            type="button"
            onClick={() => {
              changeQuery("");
              inputRef.current?.focus();
            }}
            aria-label="Borrar búsqueda"
            className="mr-2 rounded-md p-1 text-slate-500 hover:text-slate-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-600"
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
              {options.map((option, i) => {
                const { key, hit: h, line } = option;
                const text = textOf(h);
                const Icon = h.kind === "stop" ? MapPin : MODE_META[h.modes[0]].icon;
                return (
                  <li
                    key={key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === activeIndex}
                    // Keep focus in the input so the click lands before the blur closes the list.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      choose(option);
                      // Pointer users expect the on-screen keyboard to go away; keyboard users keep
                      // focus. Opening a line keeps the list, and so the keyboard, on screen.
                      if (h.kind !== "line") inputRef.current?.blur();
                    }}
                    className={`flex cursor-pointer items-center gap-3 py-2 pr-3 ${line ? "pl-9" : "pl-3"} ${
                      i === activeIndex ? "bg-sky-100 ring-2 ring-inset ring-sky-600" : "hover:bg-slate-50"
                    }`}
                  >
                    <Icon className="size-4 shrink-0 text-slate-600" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{text.name}</span>
                      <span className="block truncate text-xs text-slate-600">
                        {text.detail}
                      </span>
                    </span>
                    {h.kind === "line" && (
                      <ChevronDown
                        className={`size-4 shrink-0 text-slate-500 transition-transform ${key === openLine ? "rotate-180" : ""}`}
                        aria-hidden
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {ms !== null && (
            <p aria-hidden="true" className="border-t border-slate-100 px-3 py-1 text-right text-xs text-slate-500">
              {ms.toFixed(1)} ms{phase === "quick" && " · completando…"}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
