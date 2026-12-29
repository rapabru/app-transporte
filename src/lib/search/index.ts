import MiniSearch from "minisearch";
import { districtOf } from "@/lib/display";
import type { Mode, NetworkBundle } from "@/lib/model/types";

export interface SearchDoc {
  id: string;
  kind: "stop" | "route";
  name: string;
  /** Extra searchable text: long name for routes, line names for stops. */
  detail: string;
  modes: Mode[];
  /**
   * Searchable but never shown: the line number of a branch ("60" for "60C"), so a search for
   * the number finds every branch by its exact term.
   */
  keywords?: string;
}

export interface SearchHit extends Omit<SearchDoc, "kind" | "keywords"> {
  /** "line": every branch of one line, listed once in place of its branches. */
  kind: SearchDoc["kind"] | "line";
  score: number;
  /** The branches of a "line" hit, by name. Their score is 0: they are listed, not ranked. */
  branches?: SearchHit[];
}

/** Lowercase and strip accents so "constitucion" finds "Constitución". */
export const foldTerm = (term: string) =>
  term.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * The line number of a branch: the CABA bus feed has no line "60", only its branches "60C",
 * "60F"… whose long name ("JNAMBA060") is no help either. Branch suffixes start with a letter but
 * take many shapes: "707AZU", "505R3", "96Ñ", "242R8_99".
 */
export function lineNumberOf(shortName: string): string | undefined {
  return /^(\d+)\s*[a-zñ][a-zñ0-9_]*$/i.exec(shortName.trim())?.[1];
}

/**
 * Who runs the line, from a CABA long name: "JNAMBA" (national), "JPBSAS" (province) or "JM" and
 * the district ("JMALBR506"). Municipal lines of two districts share numbers: the 506 of Almirante
 * Brown and the 506 of La Plata are different lines.
 */
const jurisdictionOf = (longName: string) => /^J[A-Z]{5}(?=\d)/.exec(longName)?.[0] ?? "";

export function toSearchDocs(bundle: NetworkBundle): SearchDoc[] {
  const routeById = new Map(bundle.routes.map((r) => [r.id, r]));
  return [
    ...bundle.routes.map<SearchDoc>((r) => {
      const doc: SearchDoc = {
        id: r.id,
        kind: "route",
        name: r.shortName || r.longName,
        detail: r.longName,
        modes: [r.mode],
      };
      const number = lineNumberOf(r.shortName);
      if (number) doc.keywords = number;
      return doc;
    }),
    ...bundle.stops.map<SearchDoc>((s) => ({
      id: s.id,
      kind: "stop",
      name: s.name,
      detail: [...new Set(s.routeIds.map((id) => routeById.get(id)?.shortName ?? ""))].join(", "),
      modes: s.modes,
    })),
  ];
}

/**
 * Index key of a document. A stop and a route of the same feed can share their raw id
 * ("209" is both a bus line and a stop in the CABA feed), so the kind is part of the key.
 */
const docKey = (doc: Pick<SearchDoc, "kind" | "id">) => `${doc.kind}|${doc.id}`;

/**
 * Lines rank above stops for a term shaped like a line name: one with a digit ("60", "152A") or
 * of up to two characters ("D", "PM"). A stop also carries the names of its lines, and one served
 * by many branches ("60C 60F 60G…" on Avenida Cabildo) adds a prefix match per branch: without
 * this a search for "60" lists those stops before any line 60. Words ("constitucion") keep the
 * plain ranking, so a station named like that stays above the lines that end there.
 */
export const ROUTE_BOOST = 3;

export const isLineLikeTerm = (term: string) => /\d/.test(term) || term.length <= 2;

/**
 * Words that say what kind of thing is wanted instead of naming it: "linea D", "subte D",
 * "colectivo 60". They are left out of the text; the mode words also filter by mode.
 * Compared after `foldTerm`.
 */
const QUERY_WORDS: Record<string, Mode[] | null> = {
  linea: null,
  lineas: null,
  ramal: null,
  ramales: null,
  estacion: null,
  estaciones: null,
  parada: null,
  paradas: null,
  subte: ["subte"],
  subtes: ["subte"],
  subterraneo: ["subte"],
  tren: ["tren"],
  trenes: ["tren"],
  ferrocarril: ["tren"],
  colectivo: ["colectivo", "interurbano"],
  colectivos: ["colectivo", "interurbano"],
  bondi: ["colectivo", "interurbano"],
  micro: ["colectivo", "interurbano"],
  omnibus: ["colectivo", "interurbano"],
};

export interface ParsedQuery {
  /** What is searched for. */
  text: string;
  /** Modes named in the query ("subte d" → subte), if any. */
  modes: Mode[];
}

/**
 * Splits the kind words off a query. A query made only of them ("subte") is searched as typed,
 * so it still finds whatever is named like that.
 */
export function parseQuery(query: string): ParsedQuery {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  const modes = new Set<Mode>();
  for (const word of words) {
    const meaning = QUERY_WORDS[foldTerm(word)];
    if (meaning === undefined) kept.push(word);
    else meaning?.forEach((m) => modes.add(m));
  }
  if (!kept.length) return { text: words.join(" "), modes: [] };
  return { text: kept.join(" "), modes: [...modes] };
}

/**
 * The line each branch belongs to, by index key of the branch. Only lines with two or more
 * branches of the same mode: a line with a single branch is listed as that branch.
 */
function lineGroups(docs: SearchDoc[]): Map<string, SearchHit> {
  const byLine = new Map<string, { number: string; jurisdiction: string; branches: SearchDoc[] }>();
  for (const doc of docs) {
    const number = doc.kind === "route" ? lineNumberOf(doc.name) : undefined;
    if (!number) continue;
    const jurisdiction = jurisdictionOf(doc.detail);
    const key = `${doc.modes[0]}:${number}:${jurisdiction}`;
    const line = byLine.get(key);
    if (line) line.branches.push(doc);
    else byLine.set(key, { number, jurisdiction, branches: [doc] });
  }
  const groups = [...byLine.values()].filter((line) => line.branches.length >= 2);
  const sharedNumbers = new Set<string>();
  const seenNumbers = new Set<string>();
  for (const { number, branches } of groups) {
    const id = `${branches[0].modes[0]}:${number}`;
    if (seenNumbers.has(id)) sharedNumbers.add(id);
    seenNumbers.add(id);
  }
  const byBranch = new Map<string, SearchHit>();
  for (const { number, jurisdiction, branches } of groups) {
    const plainId = `${branches[0].modes[0]}:${number}`;
    const shared = sharedNumbers.has(plainId);
    const district = shared ? districtOf(branches[0].detail) : null;
    branches.sort((a, b) => a.name.localeCompare(b.name, "es", { numeric: true }));
    const line: SearchHit = {
      id: shared ? `${plainId}:${jurisdiction}` : plainId,
      kind: "line",
      name: `Línea ${number}`,
      detail: `${branches.length} ramales${district ? ` · ${district}` : ""}`,
      modes: branches[0].modes,
      score: 0,
      branches: branches.map(({ id, kind, name, detail, modes }) => ({ id, kind, name, detail, modes, score: 0 })),
    };
    for (const branch of branches) byBranch.set(docKey(branch), line);
  }
  return byBranch;
}

const linesByIndex = new WeakMap<MiniSearch<SearchDoc>, Map<string, SearchHit>>();

export function createIndex(docs: SearchDoc[]) {
  const index = new MiniSearch<SearchDoc>({
    idField: "key",
    extractField: (doc, field) => (field === "key" ? docKey(doc) : (doc as unknown as Record<string, unknown>)[field]) as string,
    fields: ["name", "detail", "keywords"],
    storeFields: ["kind", "name", "detail", "modes"],
    processTerm: foldTerm,
    // AND across words: "la plata" must not surface everything that merely starts with "la".
    searchOptions: {
      prefix: true,
      fuzzy: 0.2,
      combineWith: "AND",
      boost: { name: 3, keywords: 3 },
      boostDocument: (_id, term, stored) => (stored?.kind === "route" && isLineLikeTerm(term) ? ROUTE_BOOST : 1),
      processTerm: foldTerm,
    },
  });
  index.addAll(docs);
  linesByIndex.set(index, lineGroups(docs));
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
  const parsed = parseQuery(query);
  const q = parsed.text;
  if (!q) return [];
  // A mode named in the query wins over the selected tabs: "subte d" asks for the subte.
  const wanted = parsed.modes.length ? parsed.modes : opts.modes;
  const modes = wanted?.length ? new Set(wanted) : null;
  const results = index.search(q, {
    ...(opts.exact ? { prefix: false, fuzzy: false } : {}),
    filter: modes ? (r) => (r.modes as Mode[]).some((m) => modes.has(m)) : undefined,
  });
  const lines = linesByIndex.get(index);
  const typed = foldTerm(q);
  const limit = opts.limit ?? 12;
  const hits: SearchHit[] = [];
  const listedLines = new Set<string>();
  for (const r of results) {
    if (hits.length >= limit) break;
    const line = r.kind === "route" ? lines?.get(r.id as string) : undefined;
    // A branch typed in full ("60C") is what was asked for: it keeps its own place.
    if (line && foldTerm(r.name as string) !== typed) {
      if (!listedLines.has(line.id)) {
        listedLines.add(line.id);
        hits.push({ ...line, score: r.score });
      }
      continue;
    }
    hits.push({
      id: (r.id as string).slice(`${r.kind}|`.length),
      kind: r.kind,
      name: r.name,
      detail: r.detail,
      modes: r.modes,
      score: r.score,
    });
  }
  return hits;
}
