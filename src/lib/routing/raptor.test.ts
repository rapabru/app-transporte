import { describe, expect, it } from "vitest";
import { packRoutingBundle } from "./build";
import { createRouter } from "./raptor";
import type { RoutingBundle } from "./types";

const t = (h: number, m = 0) => h * 3600 + m * 60;
// Stops on a line ~1.1 km apart (0.01 deg of latitude), except B2 which is 110 m from B.
const coords: Record<string, [number, number]> = {
  A: [-58, -34.5],
  B: [-58, -34.51],
  B2: [-58, -34.511],
  C: [-58, -34.52],
  D: [-58, -34.53],
  FAR: [-58, -34.9],
};
const ids = Object.keys(coords);
const ix = (id: string) => ids.indexOf(id);

const bundle: RoutingBundle = {
  region: "amba",
  stopIds: ids,
  stopCoords: ids.map((id) => coords[id]),
  patterns: [
    // R1: A -> B, two departures.
    { routeId: "R1", stops: [ix("A"), ix("B")], trips: [
      { serviceId: "S", times: [t(8), t(8, 10)] },
      { serviceId: "S", times: [t(9), t(9, 10)] },
    ] },
    // R2: B2 -> C -> D, reached from B on foot.
    { routeId: "R2", stops: [ix("B2"), ix("C"), ix("D")], trips: [{ serviceId: "S", times: [t(8, 20), t(8, 30), t(8, 40)] }] },
    // Direct but slow: A -> D, leaves later and arrives later than the transfer.
    { routeId: "SLOW", stops: [ix("A"), ix("D")], trips: [{ serviceId: "S", times: [t(8), t(9, 30)] }] },
    // Only runs on another service day.
    { routeId: "HOLIDAY", stops: [ix("A"), ix("D")], trips: [{ serviceId: "H", times: [t(8), t(8, 15)] }] },
  ],
};

const router = createRouter(bundle);
const base = { departAt: t(7, 55), services: new Set(["S"]) };

describe("RAPTOR", () => {
  it("returns the Pareto set of (arrival, transfers)", () => {
    const js = router.plan({ ...base, from: "A", to: "D" });
    expect(js.map((j) => [j.transfers, j.arrive])).toEqual([
      [0, t(9, 30)], // direct, slow
      [1, t(8, 40)], // ride + walk + ride, faster
    ]);
  });

  it("builds legs with a walking transfer between nearby stops", () => {
    const fast = router.plan({ ...base, from: "A", to: "D" })[1];
    expect(fast.legs.map((l) => l.type)).toEqual(["ride", "walk", "ride"]);
    expect(fast.legs[0]).toMatchObject({ routeId: "R1", fromStop: "A", toStop: "B", depart: t(8), arrive: t(8, 10) });
    expect(fast.legs[2]).toMatchObject({ routeId: "R2", fromStop: "B2", toStop: "D" });
  });

  it("ignores trips of services that are not running", () => {
    const js = router.plan({ ...base, from: "A", to: "D" });
    expect(js.some((j) => j.legs.some((l) => l.type === "ride" && l.routeId === "HOLIDAY"))).toBe(false);
    const holiday = router.plan({ ...base, services: new Set(["H"]), from: "A", to: "D" });
    expect(holiday[0].arrive).toBe(t(8, 15));
  });

  it("restricts to allowed routes (live-only filter)", () => {
    const js = router.plan({ ...base, from: "A", to: "D", allowedRoutes: new Set(["SLOW"]) });
    expect(js).toHaveLength(1);
    expect(js[0].transfers).toBe(0);
    expect(router.plan({ ...base, from: "A", to: "D", allowedRoutes: new Set(["R1"]) })).toEqual([]);
  });

  it("does not board trips that left before the traveller is ready", () => {
    const js = router.plan({ ...base, departAt: t(8, 5), from: "A", to: "B" });
    expect(js[0].arrive).toBe(t(9, 10));
  });

  it("honours maxTransfers", () => {
    const js = router.plan({ ...base, from: "A", to: "D", maxTransfers: 0 });
    expect(js.map((j) => j.transfers)).toEqual([0]);
  });

  it("returns nothing for unreachable, unknown or identical stops", () => {
    expect(router.plan({ ...base, from: "A", to: "FAR" })).toEqual([]);
    expect(router.plan({ ...base, from: "A", to: "nope" })).toEqual([]);
    expect(router.plan({ ...base, from: "A", to: "A" })).toEqual([]);
  });

  it("needs a minute to change vehicles", () => {
    const tight: RoutingBundle = {
      region: "amba",
      stopIds: ["X", "Y", "Z"],
      stopCoords: [[-58, -34.5], [-58, -34.6], [-58, -34.7]],
      patterns: [
        { routeId: "R1", stops: [0, 1], trips: [{ serviceId: "S", times: [t(8), t(8, 10)] }] },
        { routeId: "R2", stops: [1, 2], trips: [{ serviceId: "S", times: [t(8, 10), t(8, 20)] }, { serviceId: "S", times: [t(8, 30), t(8, 40)] }] },
      ],
    };
    const js = createRouter(tight).plan({ from: "X", to: "Z", departAt: t(7, 55), services: new Set(["S"]) });
    expect(js[0].arrive).toBe(t(8, 40));
  });

  it("plans the same on the routing.json form as on the expanded bundle", () => {
    const packed = createRouter(packRoutingBundle(bundle));
    for (const [from, to] of [["A", "D"], ["A", "C"], ["B", "D"], ["D", "A"], ["A", "FAR"]]) {
      for (const departAt of [t(7), t(7, 55), t(8, 1), t(8, 59), t(10)]) {
        for (const services of [new Set(["S"]), new Set(["H"]), new Set(["S", "H"]), new Set<string>()]) {
          const q = { from, to, departAt, services };
          expect(packed.plan(q), `${from}->${to} ${departAt} ${[...services]}`).toEqual(router.plan(q));
        }
      }
    }
  });

  it("never boards a trip that already left when a faster trip overtakes a slower one", () => {
    // One pattern: the local leaves A at 8:00 and reaches C at 9:00; the express leaves at
    // 8:10 and reaches C at 8:30. At B the local passes at 8:30, the express at 8:20.
    const overtaking: RoutingBundle = {
      region: "amba",
      stopIds: ["A", "B", "C"],
      stopCoords: [[-58, -34.5], [-58, -34.6], [-58, -34.7]],
      patterns: [
        { routeId: "L", stops: [0, 1, 2], trips: [
          { serviceId: "S", times: [t(8), t(8, 30), t(9)] },
          { serviceId: "S", times: [t(8, 10), t(8, 20), t(8, 30)] },
        ] },
      ],
    };
    const services = new Set(["S"]);
    for (const r of [createRouter(overtaking), createRouter(packRoutingBundle(overtaking))]) {
      // Ready at B at 8:25: the express (8:20) is gone, the local (8:30) is the one to take.
      const fromB = r.plan({ from: "B", to: "C", departAt: t(8, 25), services });
      expect(fromB.map((j) => j.legs[0])).toEqual([
        { type: "ride", routeId: "L", fromStop: "B", toStop: "C", depart: t(8, 30), arrive: t(9) },
      ]);
      // From A at 8:05 the express still arrives first.
      expect(r.plan({ from: "A", to: "C", departAt: t(8, 5), services })[0].arrive).toBe(t(8, 30));
      // Every leg starts after the previous one ends.
      for (const j of r.plan({ from: "A", to: "C", departAt: t(7), services })) {
        j.legs.forEach((leg, i) => i > 0 && expect(leg.depart).toBeGreaterThanOrEqual(j.legs[i - 1].arrive));
      }
    }
  });

  describe("timeline past midnight", () => {
    // planAcrossServiceDays relies on the router working with times beyond 24:00, and with a
    // departAt before the start of the day (a service day can begin after local midnight).
    const night: RoutingBundle = {
      region: "amba",
      stopIds: ["X", "Y"],
      stopCoords: [[-58, -34.5], [-58, -34.6]],
      patterns: [
        { routeId: "N", stops: [0, 1], trips: [
          { serviceId: "S", times: [t(0, 10), t(0, 30)] },
          { serviceId: "S", times: [t(24, 30), t(24, 50)] },
          { serviceId: "S", times: [t(25, 10), t(25, 30)] },
        ] },
      ],
    };
    const services = new Set(["S"]);

    it("boards trips that run past 24:00 when the query clock is also past 24:00", () => {
      const js = createRouter(night).plan({ from: "X", to: "Y", departAt: t(24, 40), services });
      expect(js).toHaveLength(1);
      expect(js[0]).toMatchObject({ depart: t(24, 40), arrive: t(25, 30) });
      expect(js[0].legs[0]).toMatchObject({ depart: t(25, 10), arrive: t(25, 30) });
    });

    it("lets a query that starts before the day's first second board its first trip", () => {
      const js = createRouter(night).plan({ from: "X", to: "Y", departAt: -t(0, 30), services });
      expect(js[0].legs[0]).toMatchObject({ depart: t(0, 10), arrive: t(0, 30) });
    });
  });
});
