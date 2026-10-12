/// <reference lib="webworker" />
// Keeps index building and queries off the main thread so typing never janks.

import type MiniSearch from "minisearch";
import type { Mode } from "@/lib/model/types";
import { createIndex, search, type SearchDoc, type SearchHit } from "./index";

export type SearchRequest =
  | { type: "load"; region: string; docs: SearchDoc[] }
  | { type: "query"; id: number; region: string; query: string; modes: Mode[] };

export type SearchResponse = { type: "results"; id: number; hits: SearchHit[]; ms: number };

const indexes = new Map<string, MiniSearch<SearchDoc>>();

self.onmessage = (event: MessageEvent<SearchRequest>) => {
  const msg = event.data;
  if (msg.type === "load") {
    if (!indexes.has(msg.region)) indexes.set(msg.region, createIndex(msg.docs));
    return;
  }
  const start = performance.now();
  const index = indexes.get(msg.region);
  const hits = index ? search(index, msg.query, { modes: msg.modes }) : [];
  const response: SearchResponse = { type: "results", id: msg.id, hits, ms: performance.now() - start };
  self.postMessage(response);
};
