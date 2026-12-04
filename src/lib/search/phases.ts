// Two-phase answers for very short queries, kept apart from the Web Worker so it can be tested
// with a fake clock.
//
// A one-character query matches by prefix a large share of the index (with the real AMBA network,
// "1" is the start of ~22.000 documents and takes ~50 ms), while its exact term answers in under a
// millisecond. So a short query is answered twice under the same id: first with exact terms
// (`final: false`), then, after a pause with no newer query, with the normal search (`final: true`).
// A newer query cancels the pending second phase: the worker is a single thread and a full search
// that has already started cannot be interrupted, so someone typing fast must never queue one.

import type { Mode } from "@/lib/model/types";
import { parseQuery, type SearchDoc, type SearchHit } from "./index";

export type SearchRequest =
  | { type: "load"; region: string; docs: SearchDoc[] }
  | { type: "query"; id: number; region: string; query: string; modes: Mode[] };

export type QueryRequest = Extract<SearchRequest, { type: "query" }>;

/**
 * `final: false` is the quick exact-term answer to a short query; the complete one follows with
 * the same id unless a newer query arrives first. `ms` is the time spent on this answer alone.
 */
export type SearchResponse = { type: "results"; id: number; hits: SearchHit[]; ms: number; final: boolean };

/**
 * Queries up to this many characters are answered in two phases. Counted on the searched text,
 * without kind words: "linea 1" searches "1".
 */
export const SHORT_QUERY_MAX_LENGTH = 1;

/**
 * Quiet time after a short query before its complete search runs. The second key waits only when
 * it lands while that search runs, between the pause and the pause plus the search (~50 ms on a
 * laptop with the AMBA network, several times that on a slow phone). 150 ms keeps fast typists
 * (under 150 ms between keys) clear of it and lets the search end before the next key of someone
 * typing at an average pace or on a phone (~250 ms or more). `npm run bench:search` prints the
 * window for other pauses.
 */
export const FULL_SEARCH_PAUSE_MS = 150;

export const isShortQuery = (query: string) => {
  const length = parseQuery(query).text.length;
  return length > 0 && length <= SHORT_QUERY_MAX_LENGTH;
};

export interface Timer {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimer: Timer = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface PhasedSearchOptions {
  /** Runs one search; `exact` asks for exact terms only. */
  run: (request: QueryRequest, exact: boolean) => SearchHit[];
  post: (response: SearchResponse) => void;
  timer?: Timer;
  now?: () => number;
  pauseMs?: number;
}

export function createPhasedSearch({
  run,
  post,
  timer = realTimer,
  now = () => performance.now(),
  pauseMs = FULL_SEARCH_PAUSE_MS,
}: PhasedSearchOptions) {
  let pending: unknown;
  let hasPending = false;

  const answer = (request: QueryRequest, exact: boolean) => {
    const start = now();
    const hits = run(request, exact);
    post({ type: "results", id: request.id, hits, ms: now() - start, final: !exact });
  };

  const cancel = () => {
    if (!hasPending) return;
    timer.clear(pending);
    hasPending = false;
  };

  return {
    query(request: QueryRequest) {
      cancel();
      if (!isShortQuery(request.query)) {
        answer(request, false);
        return;
      }
      answer(request, true);
      hasPending = true;
      pending = timer.set(() => {
        hasPending = false;
        answer(request, false);
      }, pauseMs);
    },
    cancel,
  };
}
