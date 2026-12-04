import { describe, expect, it } from "vitest";
import type { SearchHit } from "@/lib/search";
import type { SearchResponse } from "@/lib/search/phases";
import { initialSearchState, listOptions, nextActiveIndex, nextSearchState, type SearchState } from "./useSearch";

describe("nextActiveIndex", () => {
  it("moves down one option and wraps from the last to the first", () => {
    expect(nextActiveIndex("ArrowDown", 0, 3)).toBe(1);
    expect(nextActiveIndex("ArrowDown", 1, 3)).toBe(2);
    expect(nextActiveIndex("ArrowDown", 2, 3)).toBe(0);
  });

  it("moves up one option and wraps from the first to the last", () => {
    expect(nextActiveIndex("ArrowUp", 2, 3)).toBe(1);
    expect(nextActiveIndex("ArrowUp", 1, 3)).toBe(0);
    expect(nextActiveIndex("ArrowUp", 0, 3)).toBe(2);
  });

  it("enters the list from 'no option highlighted'", () => {
    expect(nextActiveIndex("ArrowDown", -1, 3)).toBe(0);
    expect(nextActiveIndex("ArrowUp", -1, 3)).toBe(2);
  });

  it("jumps to the ends with Home and End from anywhere", () => {
    for (const current of [-1, 0, 1, 2]) {
      expect(nextActiveIndex("Home", current, 3)).toBe(0);
      expect(nextActiveIndex("End", current, 3)).toBe(2);
    }
  });

  it("stays on the only option and highlights nothing when the list is empty", () => {
    for (const key of ["ArrowDown", "ArrowUp", "Home", "End"] as const) {
      expect(nextActiveIndex(key, 0, 1)).toBe(0);
      expect(nextActiveIndex(key, -1, 1)).toBe(0);
      expect(nextActiveIndex(key, 0, 0)).toBe(-1);
    }
  });
});

const hit = (name: string): SearchHit => ({ id: name, kind: "stop", name, detail: "", modes: ["colectivo"], score: 1 });
const answer = (id: number, names: string[], final: boolean, ms = 1): SearchResponse => ({
  type: "results",
  id,
  hits: names.map(hit),
  ms,
  final,
});
const shown = (s: SearchState) => [s.phase, s.hits.map((h) => h.name), s.ms];

describe("nextSearchState", () => {
  it("shows the quick answer, then replaces it with the complete one of the same query", () => {
    let s = nextSearchState(initialSearchState, { type: "sent" });
    expect(s.phase).toBe("waiting");
    s = nextSearchState(s, { type: "answer", response: answer(1, ["Calle 1"], false, 0.2), currentId: 1 });
    expect(shown(s)).toEqual(["quick", ["Calle 1"], 0.2]);
    s = nextSearchState(s, { type: "answer", response: answer(1, ["Calle 1", "Calle 12"], true, 48), currentId: 1 });
    expect(shown(s)).toEqual(["final", ["Calle 1", "Calle 12"], 48]);
  });

  it("drops answers to older queries, quick or complete", () => {
    let s = nextSearchState(initialSearchState, { type: "sent" });
    s = nextSearchState(s, { type: "answer", response: answer(1, ["Calle 1"], false), currentId: 1 });
    // "12" was typed: id 2 is the current query now.
    s = nextSearchState(s, { type: "sent" });
    const before = s;
    s = nextSearchState(s, { type: "answer", response: answer(1, ["Calle 1", "Calle 12"], true), currentId: 2 });
    expect(s).toBe(before);
    expect(s.phase).toBe("waiting");
    s = nextSearchState(s, { type: "answer", response: answer(2, ["Calle 12"], true), currentId: 2 });
    expect(shown(s)).toEqual(["final", ["Calle 12"], 1]);
  });

  it("keeps the earlier hits on screen while the next query is waiting", () => {
    let s = nextSearchState(initialSearchState, { type: "answer", response: answer(1, ["Retiro"], true), currentId: 1 });
    s = nextSearchState(s, { type: "sent" });
    expect(shown(s)).toEqual(["waiting", ["Retiro"], 1]);
  });

  it("never goes back from the complete answer to the quick one", () => {
    let s = nextSearchState(initialSearchState, { type: "answer", response: answer(1, ["A", "B"], true), currentId: 1 });
    s = nextSearchState(s, { type: "answer", response: answer(1, ["A"], false), currentId: 1 });
    expect(shown(s)).toEqual(["final", ["A", "B"], 1]);
  });

  it("clears everything when the query is emptied", () => {
    const s = nextSearchState(
      nextSearchState(initialSearchState, { type: "answer", response: answer(1, ["A"], true), currentId: 1 }),
      { type: "clear" },
    );
    expect(s).toEqual(initialSearchState);
  });
});

describe("listOptions", () => {
  const branch = (name: string): SearchHit => ({ id: `r:${name}`, kind: "route", name, detail: "JNAMBA060", modes: ["colectivo"], score: 0 });
  const line: SearchHit = {
    id: "colectivo:60",
    kind: "line",
    name: "Línea 60",
    detail: "2 ramales",
    modes: ["colectivo"],
    score: 9,
    branches: [branch("60C"), branch("60F")],
  };
  const keys = (hits: SearchHit[], open: string | null) => listOptions(hits, open).map((o) => o.key);

  it("lists a closed line as one option", () => {
    expect(keys([line, hit("Cabildo")], null)).toEqual(["line|colectivo:60", "stop|Cabildo"]);
  });

  it("lists the branches of the open line right below it", () => {
    const options = listOptions([line, hit("Cabildo")], "line|colectivo:60");
    expect(options.map((o) => [o.hit.name, o.line?.name])).toEqual([
      ["Línea 60", undefined],
      ["60C", "Línea 60"],
      ["60F", "Línea 60"],
      ["Cabildo", undefined],
    ]);
  });

  it("keeps keys apart when a branch is also a result of its own", () => {
    const k = keys([branch("60C"), line], "line|colectivo:60");
    expect(k).toEqual(["route|r:60C", "line|colectivo:60", "line|colectivo:60>route|r:60C", "line|colectivo:60>route|r:60F"]);
    expect(new Set(k).size).toBe(k.length);
  });

  it("ignores an open line that is no longer listed", () => {
    expect(keys([hit("Retiro")], "line|colectivo:60")).toEqual(["stop|Retiro"]);
  });
});
