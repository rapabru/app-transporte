/// <reference lib="webworker" />
// Keeps index building and queries off the main thread so typing never janks.

import type MiniSearch from "minisearch";
import { createIndex, search, type SearchDoc } from "./index";
import { createPhasedSearch, type SearchRequest, type SearchResponse } from "./phases";

export type { SearchRequest, SearchResponse } from "./phases";

const indexes = new Map<string, MiniSearch<SearchDoc>>();

// Short queries get a quick exact-term answer, then the complete one after a pause (see phases.ts).
const phased = createPhasedSearch({
  run: (request, exact) => {
    const index = indexes.get(request.region);
    return index ? search(index, request.query, { modes: request.modes, exact }) : [];
  },
  post: (response: SearchResponse) => self.postMessage(response),
});

self.onmessage = (event: MessageEvent<SearchRequest>) => {
  const msg = event.data;
  if (msg.type === "load") {
    if (!indexes.has(msg.region)) indexes.set(msg.region, createIndex(msg.docs));
    return;
  }
  phased.query(msg);
};
