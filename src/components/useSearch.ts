"use client";

import { useEffect, useRef, useState } from "react";
import type { Mode, NetworkBundle } from "@/lib/model/types";
import { toSearchDocs, type SearchHit } from "@/lib/search";
import type { SearchRequest, SearchResponse } from "@/lib/search/search.worker";

/** Debounce-free search backed by a Web Worker; stale responses are dropped by id. */
export function useSearch(bundle: NetworkBundle | undefined, query: string, modes: Mode[]) {
  const worker = useRef<Worker | null>(null);
  const lastId = useRef(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [ms, setMs] = useState<number | null>(null);

  useEffect(() => {
    const w = new Worker(new URL("../lib/search/search.worker.ts", import.meta.url));
    w.onmessage = (e: MessageEvent<SearchResponse>) => {
      if (e.data.id !== lastId.current) return;
      setHits(e.data.hits);
      setMs(e.data.ms);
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
      setHits([]);
      setMs(null);
      return;
    }
    const msg: SearchRequest = { type: "query", id, region: bundle.region, query, modes };
    worker.current?.postMessage(msg);
  }, [bundle, query, modes]);

  return { hits, ms };
}
