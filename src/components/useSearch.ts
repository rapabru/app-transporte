"use client";

import { useEffect, useRef, useState } from "react";
import type { Mode, NetworkBundle } from "@/lib/model/types";
import { toSearchDocs, type SearchHit } from "@/lib/search";
import type { SearchRequest, SearchResponse } from "@/lib/search/phases";

/** Keys that move the highlighted option of the results list. */
export type ListNavKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

/**
 * Next highlighted option (-1 means none) for a list of `count` options.
 * Arrow keys wrap around: Down from the last option or from "none" lands on the first,
 * Up from the first option or from "none" lands on the last.
 */
export function nextActiveIndex(key: ListNavKey, current: number, count: number): number {
  if (count <= 0) return -1;
  switch (key) {
    case "ArrowDown":
      return current < 0 || current >= count - 1 ? 0 : current + 1;
    case "ArrowUp":
      return current <= 0 ? count - 1 : current - 1;
    case "Home":
      return 0;
    case "End":
      return count - 1;
  }
}

/** A stop and a route can share an id, so the kind is part of the key. */
export const hitKey = (hit: SearchHit) => `${hit.kind}|${hit.id}`;

export interface SearchOption {
  key: string;
  hit: SearchHit;
  /** Set on a branch listed under its open line. */
  line?: SearchHit;
}

/**
 * The options of the results list: the hits, with the branches of the open line (by `hitKey`)
 * right below it. A branch can also be a hit of its own ("60C" typed in full), so its key
 * carries the line's.
 */
export function listOptions(hits: SearchHit[], openLine: string | null): SearchOption[] {
  return hits.flatMap((hit) => {
    const key = hitKey(hit);
    const option: SearchOption = { key, hit };
    if (key !== openLine || !hit.branches) return [option];
    return [option, ...hit.branches.map((branch) => ({ key: `${key}>${hitKey(branch)}`, hit: branch, line: hit }))];
  });
}

/**
 * Where the answer for the current query stands:
 * - "idle": nothing to search.
 * - "waiting": the query was sent and has no answer yet; the hits on screen belong to an earlier one.
 * - "quick": the quick exact-term answer of a short query; the complete one is on its way.
 * - "final": the complete answer.
 */
export type SearchPhase = "idle" | "waiting" | "quick" | "final";

export interface SearchState {
  hits: SearchHit[];
  /** Time the worker spent on the answer being shown. */
  ms: number | null;
  phase: SearchPhase;
}

export const initialSearchState: SearchState = { hits: [], ms: null, phase: "idle" };

export type SearchEvent =
  | { type: "clear" }
  | { type: "sent" }
  | { type: "answer"; response: SearchResponse; currentId: number };

/** Next search state. Answers to anything but the latest query are dropped. */
export function nextSearchState(state: SearchState, event: SearchEvent): SearchState {
  switch (event.type) {
    case "clear":
      return initialSearchState;
    case "sent":
      return { ...state, phase: "waiting" };
    case "answer": {
      const { response, currentId } = event;
      // A late answer to an older query, or a quick answer that arrives after the complete one.
      if (response.id !== currentId || (state.phase === "final" && !response.final)) return state;
      return { hits: response.hits, ms: response.ms, phase: response.final ? "final" : "quick" };
    }
  }
}

/**
 * Debounce-free search backed by a Web Worker; stale responses are dropped by id. A one-character
 * query is answered twice: first with exact terms, then completely (see lib/search/phases.ts).
 */
export function useSearch(bundle: NetworkBundle | undefined, query: string, modes: Mode[]) {
  const worker = useRef<Worker | null>(null);
  const lastId = useRef(0);
  const [state, setState] = useState<SearchState>(initialSearchState);

  useEffect(() => {
    const w = new Worker(new URL("../lib/search/search.worker.ts", import.meta.url));
    w.onmessage = (e: MessageEvent<SearchResponse>) => {
      const currentId = lastId.current;
      setState((s) => nextSearchState(s, { type: "answer", response: e.data, currentId }));
    };
    worker.current = w;
    return () => w.terminate();
  }, []);

  useEffect(() => {
    if (!bundle) return;
    const msg: SearchRequest = { type: "load", region: bundle.region, docs: toSearchDocs(bundle) };
    worker.current?.postMessage(msg);
  }, [bundle]);

  useEffect(() => {
    const id = ++lastId.current;
    if (!bundle || !query.trim()) {
      // Clearing the results is what the empty query means; the worker is not asked.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState((s) => nextSearchState(s, { type: "clear" }));
      return;
    }
    setState((s) => nextSearchState(s, { type: "sent" }));
    const msg: SearchRequest = { type: "query", id, region: bundle.region, query, modes };
    worker.current?.postMessage(msg);
  }, [bundle, query, modes]);

  return state;
}
