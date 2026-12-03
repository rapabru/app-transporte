import MiniSearch from "minisearch";
import type { Mode, NetworkBundle } from "@/lib/model/types";

export interface SearchDoc {
  id: string;
  kind: "stop" | "route";
  name: string;
  /** Extra searchable text: long name for routes, line names for stops. */
  detail: string;
  modes: Mode[];
}

export interface SearchHit extends SearchDoc {
  score: number;
}

/** Lowercase and strip accents so "constitucion" finds "Constitución". */
export const foldTerm = (term: string) =>
  term.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function toSearchDocs(bundle: NetworkBundle): SearchDoc[] {
  const routeById = new Map(bundle.routes.map((r) => [r.id, r]));
  return [
    ...bundle.routes.map<SearchDoc>((r) => ({
      id: r.id,
      kind: "route",
      name: r.shortName || r.longName,
      detail: r.longName,
      modes: [r.mode],
    })),
    ...bundle.stops.map<SearchDoc>((s) => ({
      id: s.id,
      kind: "stop",
      name: s.name,
      detail: [...new Set(s.routeIds.map((id) => routeById.get(id)?.shortName ?? ""))].join(" "),
      modes: s.modes,
    })),
  ];
}

/**
 * Index key of a document. A stop and a route of the same feed can share their raw id
 * ("209" is both a bus line and a stop in the CABA feed), so the kind is part of the key.
 */
const docKey = (doc: Pick<SearchDoc, "kind" | "id">) => `${doc.kind}|${doc.id}`;

export function createIndex(docs: SearchDoc[]) {
  const index = new MiniSearch<SearchDoc>({
    idField: "key",
    extractField: (doc, field) => (field === "key" ? docKey(doc) : (doc as unknown as Record<string, unknown>)[field]) as string,
    fields: ["name", "detail"],
    storeFields: ["kind", "name", "detail", "modes"],
    processTerm: foldTerm,
    // AND across words: "la plata" must not surface everything that merely starts with "la".
    searchOptions: { prefix: true, fuzzy: 0.2, combineWith: "AND", boost: { name: 3 }, processTerm: foldTerm },
  });
  index.addAll(docs);
  return index;
}

export interface SearchOptions {
  modes?: Mode[];
  limit?: number;
  /**
   * Exact terms only: no prefix and no typo matching. A one-character query matches by prefix
   * a large share of the index (every street number that starts with "1"), which is slow on the
   * real networks; its exact term answers in well under a millisecond.
   */
  exact?: boolean;
}

export function search(index: MiniSearch<SearchDoc>, query: string, opts: SearchOptions = {}): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const modes = opts.modes?.length ? new Set(opts.modes) : null;
  return index
    .search(q, {
      ...(opts.exact ? { prefix: false, fuzzy: false } : {}),
      filter: modes ? (r) => (r.modes as Mode[]).some((m) => modes.has(m)) : undefined,
    })
    .slice(0, opts.limit ?? 12)
    .map((r) => ({
      id: (r.id as string).slice(`${r.kind}|`.length),
      kind: r.kind,
      name: r.name,
      detail: r.detail,
      modes: r.modes,
      score: r.score,
    }));
}
