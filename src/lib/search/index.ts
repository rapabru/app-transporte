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
      detail: s.routeIds.map((id) => routeById.get(id)?.shortName ?? "").join(" "),
      modes: s.modes,
    })),
  ];
}

export function createIndex(docs: SearchDoc[]) {
  const index = new MiniSearch<SearchDoc>({
    fields: ["name", "detail"],
    storeFields: ["kind", "name", "detail", "modes"],
    processTerm: foldTerm,
    // AND across words: "la plata" must not surface everything that merely starts with "la".
    searchOptions: { prefix: true, fuzzy: 0.2, combineWith: "AND", boost: { name: 3 }, processTerm: foldTerm },
  });
  index.addAll(docs);
  return index;
}

export function search(
  index: MiniSearch<SearchDoc>,
  query: string,
  opts: { modes?: Mode[]; limit?: number } = {},
): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const modes = opts.modes?.length ? new Set(opts.modes) : null;
  return index
    .search(q, {
      filter: modes ? (r) => (r.modes as Mode[]).some((m) => modes.has(m)) : undefined,
    })
    .slice(0, opts.limit ?? 12)
    .map((r) => ({
      id: r.id as string,
      kind: r.kind,
      name: r.name,
      detail: r.detail,
      modes: r.modes,
      score: r.score,
    }));
}
