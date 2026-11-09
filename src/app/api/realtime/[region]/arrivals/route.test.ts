import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Arrival, ArrivalsSource } from "@/lib/realtime/types";
import { GET } from "./route";

const state = vi.hoisted(() => ({
  ids: null as Set<string> | null,
  source: null as ArrivalsSource | null,
}));

vi.mock("@/lib/server/known-stops", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/known-stops")>()),
  getKnownStopIds: async () => state.ids,
}));
vi.mock("@/lib/realtime", async () => {
  const { createTtlCache } = await import("@/lib/realtime/cache");
  return { activeSource: () => state.source, arrivalsCache: createTtlCache(15_000) };
});

const arrival: Arrival = { routeId: "r", headsign: "h", at: Date.now() + 60_000, delaySec: 30 };

function makeSource(simulated = false) {
  const fetchArrivals = vi.fn(async () => [arrival]);
  return { source: { id: "t", simulated, fetchArrivals } as ArrivalsSource, fetchArrivals };
}

const call = (region: string, stop?: string) =>
  GET(new Request(`http://localhost/api/realtime/${region}/arrivals${stop === undefined ? "" : `?stop=${encodeURIComponent(stop)}`}`), {
    params: Promise.resolve({ region }),
  });

beforeEach(() => {
  state.ids = new Set(["amba:s:1"]);
  state.source = null;
});

describe("GET /api/realtime/[region]/arrivals", () => {
  it("answers 404 for an unknown stop without asking the source", async () => {
    const { source, fetchArrivals } = makeSource();
    state.source = source;
    const res = await call("amba", "amba:made-up");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Parada inexistente" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(fetchArrivals).not.toHaveBeenCalled();
  });

  it("asks the source for a real stop", async () => {
    const { source, fetchArrivals } = makeSource();
    state.source = source;
    const res = await call("amba", "amba:s:1");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { freshness: { kind: string }; arrivals: unknown[] };
    expect(body.freshness.kind).toBe("live");
    expect(body.arrivals).toHaveLength(1);
    expect(fetchArrivals).toHaveBeenCalledTimes(1);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("answers the plain scheduled object, without asking the source, when there is no stop list", async () => {
    const { source, fetchArrivals } = makeSource();
    state.source = source;
    state.ids = null;
    const res = await call("amba", "amba:anything");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      stopId: "amba:anything",
      arrivals: [],
      freshness: { kind: "scheduled" },
      simulated: false,
    });
    expect(fetchArrivals).not.toHaveBeenCalled();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps the usual scheduled answer when there is a stop list but no source", async () => {
    const res = await call("amba", "amba:s:1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ stopId: "amba:s:1", arrivals: [], freshness: { kind: "scheduled" } });
  });

  it("rejects a bad region, a missing stop and a stop longer than 200 characters", async () => {
    expect((await call("mendoza", "amba:s:1")).status).toBe(400);
    expect((await call("amba")).status).toBe(400);
    expect((await call("amba", "")).status).toBe(400);
    expect((await call("amba", "a".repeat(201))).status).toBe(400);
  });
});
