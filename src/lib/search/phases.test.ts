import { describe, expect, it } from "vitest";
import { createIndex, search, type SearchDoc } from "./index";
import { createPhasedSearch, isShortQuery, type QueryRequest, type SearchResponse, type Timer } from "./phases";

/** A clock that only moves when the test says so. */
function fakeTimer() {
  let now = 0;
  let nextHandle = 1;
  const tasks = new Map<number, { at: number; callback: () => void }>();
  const timer: Timer = {
    set(callback, ms) {
      const handle = nextHandle++;
      tasks.set(handle, { at: now + ms, callback });
      return handle;
    },
    clear(handle) {
      tasks.delete(handle as number);
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = [...tasks.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      tasks.delete(due[0]);
      now = due[1].at;
      due[1].callback();
    }
    now = until;
  };
  return { timer, advance, now: () => now, pendingCount: () => tasks.size };
}

const docs: SearchDoc[] = [
  { id: "r:1", kind: "route", name: "1", detail: "Plaza Italia - Barracas", modes: ["colectivo"] },
  { id: "s:1", kind: "stop", name: "Calle 1", detail: "", modes: ["colectivo"] },
  { id: "s:2", kind: "stop", name: "Avenida Rivadavia 1500", detail: "", modes: ["colectivo"] },
  { id: "s:3", kind: "stop", name: "Calle 12", detail: "", modes: ["colectivo"] },
  { id: "s:4", kind: "stop", name: "Retiro", detail: "", modes: ["tren"] },
];
const index = createIndex(docs);

const request = (id: number, query: string): QueryRequest => ({ type: "query", id, region: "test", query, modes: [] });

function setup(pauseMs = 200) {
  const clock = fakeTimer();
  const responses: SearchResponse[] = [];
  const runs: { query: string; exact: boolean }[] = [];
  const phased = createPhasedSearch({
    run: (req, exact) => {
      runs.push({ query: req.query, exact });
      return search(index, req.query, { modes: req.modes, exact });
    },
    post: (r) => responses.push(r),
    timer: clock.timer,
    now: clock.now,
    pauseMs,
  });
  return { clock, responses, runs, phased };
}

const names = (r: SearchResponse) => r.hits.map((h) => h.name).sort();

describe("exact search", () => {
  it("matches whole terms only: no prefix, no typos", () => {
    expect(search(index, "1", { exact: true }).map((h) => h.name).sort()).toEqual(["1", "Calle 1"]);
    expect(search(index, "1").map((h) => h.name)).toContain("Avenida Rivadavia 1500");
    expect(search(index, "retirp", { exact: true })).toEqual([]);
  });
});

describe("isShortQuery", () => {
  it("is true for one character, ignoring surrounding spaces", () => {
    expect(isShortQuery("1")).toBe(true);
    expect(isShortQuery(" a ")).toBe(true);
    expect(isShortQuery("12")).toBe(false);
    expect(isShortQuery("  ")).toBe(false);
  });
});

describe("phased search", () => {
  it("answers a short query at once with exact terms, not final", () => {
    const { responses, runs, phased } = setup();
    phased.query(request(1, "1"));
    expect(runs).toEqual([{ query: "1", exact: true }]);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ id: 1, final: false });
    expect(names(responses[0])).toEqual(["1", "Calle 1"]);
  });

  it("sends the complete answer with the same id after the pause", () => {
    const { clock, responses, phased } = setup(200);
    phased.query(request(1, "1"));
    clock.advance(199);
    expect(responses).toHaveLength(1);
    clock.advance(1);
    expect(responses).toHaveLength(2);
    expect(responses[1]).toMatchObject({ id: 1, final: true });
    expect(names(responses[1])).toEqual(["1", "Avenida Rivadavia 1500", "Calle 1", "Calle 12"]);
  });

  it("cancels the pending complete search when a newer query arrives", () => {
    const { clock, responses, runs, phased } = setup(200);
    phased.query(request(1, "1"));
    clock.advance(120);
    phased.query(request(2, "12"));
    expect(clock.pendingCount()).toBe(0);
    clock.advance(1000);
    // The full search of "1" never ran: only its quick answer, then "12" in one phase.
    expect(runs).toEqual([
      { query: "1", exact: true },
      { query: "12", exact: false },
    ]);
    expect(responses.map((r) => [r.id, r.final])).toEqual([
      [1, false],
      [2, true],
    ]);
  });

  it("restarts the pause for each new short query", () => {
    const { clock, responses, phased } = setup(200);
    phased.query(request(1, "1"));
    clock.advance(150);
    phased.query(request(2, "r"));
    clock.advance(150);
    expect(responses.map((r) => [r.id, r.final])).toEqual([
      [1, false],
      [2, false],
    ]);
    clock.advance(50);
    expect(responses.map((r) => [r.id, r.final])).toEqual([
      [1, false],
      [2, false],
      [2, true],
    ]);
  });

  it("answers longer queries once, completely, without a timer", () => {
    const { clock, responses, phased } = setup();
    phased.query(request(1, "calle"));
    expect(clock.pendingCount()).toBe(0);
    expect(responses).toHaveLength(1);
    expect(responses[0]).toMatchObject({ id: 1, final: true });
  });

  it("reports the time of each phase on its own", () => {
    const clock = fakeTimer();
    const responses: SearchResponse[] = [];
    const phased = createPhasedSearch({
      run: (_req, exact) => {
        clock.advance(exact ? 1 : 50);
        return [];
      },
      post: (r) => responses.push(r),
      timer: clock.timer,
      now: clock.now,
      pauseMs: 200,
    });
    phased.query(request(1, "1"));
    clock.advance(200);
    expect(responses.map((r) => r.ms)).toEqual([1, 50]);
  });
});

describe("short queries with kind words", () => {
  it("counts only the searched text", () => {
    expect(isShortQuery("linea 1")).toBe(true);
    expect(isShortQuery("subte d")).toBe(true);
    expect(isShortQuery("subte")).toBe(false);
    expect(isShortQuery("linea 60")).toBe(false);
  });
});
