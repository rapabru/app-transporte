"use client";

import { useEffect, useRef, useState } from "react";
import type { Mode, NetworkBundle } from "@/lib/model/types";
import { toSearchDocs, type SearchHit } from "@/lib/search";
import type { SearchRequest, SearchResponse } from "@/lib/search/search.worker";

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

/** Debounce-free search backed by a Web Worker; stale responses are dropped by id. */
export function useSearch(bundle: NetworkBundle | undefined, query: string, modes: Mode[]) {
  const worker = useRef<Worker | null>(null);
  const lastId = useRef(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [ms, setMs] = useState<number | null>(null);
  // True from posting a query until its answer arrives: "no results" is not yet known.
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const w = new Worker(new URL("../lib/search/search.worker.ts", import.meta.url));
    w.onmessage = (e: MessageEvent<SearchResponse>) => {
      if (e.data.id !== lastId.current) return;
      setHits(e.data.hits);
      setMs(e.data.ms);
      setPending(false);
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
      setHits([]);
      setMs(null);
      setPending(false);
      return;
    }
    setPending(true);
    const msg: SearchRequest = { type: "query", id, region: bundle.region, query, modes };
    worker.current?.postMessage(msg);
  }, [bundle, query, modes]);

  return { hits, ms, pending };
}
