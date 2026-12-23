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
    expect(fast.legs[2]).toMatchObject({ routeId: "R2", fromStop: "B2", toStop: "D", stops: ["B2", "C", "D"] });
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

  it("leaves out journeys that do not arrive before arriveBefore", () => {
    const plan = (arriveBefore: number) =>
      router.plan({ ...base, from: "A", to: "D", arriveBefore }).map((j) => [j.transfers, j.arrive]);
    expect(plan(t(9, 30) + 1)).toEqual([[0, t(9, 30)], [1, t(8, 40)]]);
    expect(plan(t(9, 30))).toEqual([[1, t(8, 40)]]);
    expect(plan(t(8, 40))).toEqual([]);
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
        { type: "ride", routeId: "L", fromStop: "B", toStop: "C", stops: ["B", "C"], depart: t(8, 30), arrive: t(9) },
      ]);
      // From A at 8:05 the express still arrives first.
      expect(r.plan({ from: "A", to: "C", departAt: t(8, 5), services })[0].arrive).toBe(t(8, 30));
      // Every leg starts after the previous one ends.
      for (const j of r.plan({ from: "A", to: "C", departAt: t(7), services })) {
        j.legs.forEach((leg, i) => i > 0 && expect(leg.depart).toBeGreaterThanOrEqual(j.legs[i - 1].arrive));
      }
    }
  });

  it("walks once after each ride, never on from the end of another walk", () => {
    // O is 11 km away from the rest. P, Q and R lie on a line ~333 m apart, so P-Q and Q-R are
    // walkable and P-R (667 m) is not. FAST reaches P at 8:10, SLOW reaches Q at 9:00.
    const coordsOf: Record<string, [number, number]> = {
      O: [-58, -34.4],
      P: [-58, -34.5],
      Q: [-58, -34.503],
      R: [-58, -34.506],
    };
    const stopIds = Object.keys(coordsOf);
    const fast = { routeId: "FAST", stops: [0, 1], trips: [{ serviceId: "S", times: [t(8), t(8, 10)] }] };
    const slow = { routeId: "SLOW", stops: [0, 2], trips: [{ serviceId: "S", times: [t(8), t(9)] }] };
    // Both orders of the patterns: which ride's stop the walks start from first must not matter.
    for (const patterns of [[fast, slow], [slow, fast]]) {
      const r = createRouter({ region: "amba", stopIds, stopCoords: stopIds.map((id) => coordsOf[id]), patterns });
      const js = r.plan({ from: "O", to: "R", departAt: t(7, 55), services: new Set(["S"]) });
      const order = patterns.map((p) => p.routeId).join(",");
      expect(js.map((j) => j.legs.map((l) => (l.type === "walk" ? `walk ${l.fromStop}-${l.toStop}` : l.routeId))), order).toEqual([
        ["SLOW", "walk Q-R"],
      ]);
      const walk = js[0].legs[1];
      expect(walk.arrive - walk.depart, order).toBeLessThan(5 * 60);
      expect(walk.depart, order).toBe(js[0].legs[0].arrive);
    }
  });

  describe("several service days in one run", () => {
    // X -> Y -> Z, 11 km apart. The trips run on service "S"; the days differ only in the offset.
    const days: RoutingBundle = {
      region: "amba",
      stopIds: ["X", "Y", "Z"],
      stopCoords: [[-58, -34.5], [-58, -34.6], [-58, -34.7]],
      patterns: [
        { routeId: "XY", stops: [0, 1], trips: [{ serviceId: "S", times: [t(23), t(23, 30)] }] },
        { routeId: "YZ", stops: [1, 2], trips: [{ serviceId: "S", times: [t(0, 10), t(0, 40)] }, { serviceId: "S", times: [t(6), t(6, 30)] }] },
        { routeId: "XZ", stops: [0, 2], trips: [{ serviceId: "N", times: [t(23, 10), t(25)] }] },
      ],
    };
    const DAY = t(24);
    const services = new Set(["S"]);
    const q = { from: "X", to: "Z", departAt: t(22), services };

    for (const [label, r] of [["expanded", createRouter(days)], ["packed", createRouter(packRoutingBundle(days))]] as const) {
      it(`changes to a trip of the next day, moved by its offset (${label})`, () => {
        expect(r.plan(q)).toEqual([]);
        const js = r.plan({ ...q, otherDays: [{ offset: DAY, services }] });
        expect(js).toHaveLength(1);
        expect(js[0]).toMatchObject({ depart: t(22), arrive: t(24, 40), transfers: 1 });
        expect(js[0].legs).toEqual([
          { type: "ride", routeId: "XY", fromStop: "X", toStop: "Y", stops: ["X", "Y"], depart: t(23), arrive: t(23, 30) },
          { type: "ride", routeId: "YZ", fromStop: "Y", toStop: "Z", stops: ["Y", "Z"], depart: t(24, 10), arrive: t(24, 40), dayOffset: DAY },
        ]);
      });

      it(`uses the offset it is given, e.g. a 25-hour day (${label})`, () => {
        const [j] = r.plan({ ...q, otherDays: [{ offset: DAY + 3600, services }] });
        expect(j.legs[1]).toMatchObject({ depart: t(25, 10), arrive: t(25, 40), dayOffset: DAY + 3600 });
      });

      it(`changes from a trip of the day before to one of the query's day (${label})`, () => {
        // 23:00 of the day before is -01:00 here: ready at -01:30 at Y, today's 00:10 goes on.
        const js = r.plan({ ...q, departAt: -t(1, 30), otherDays: [{ offset: -DAY, services }] });
        expect(js[0].legs).toEqual([
          { type: "ride", routeId: "XY", fromStop: "X", toStop: "Y", stops: ["X", "Y"], depart: -t(1), arrive: -t(0, 30), dayOffset: -DAY },
          { type: "ride", routeId: "YZ", fromStop: "Y", toStop: "Z", stops: ["Y", "Z"], depart: t(0, 10), arrive: t(0, 40) },
        ]);
      });

      it(`rides a fallback day only when nothing else gets there (${label})`, () => {
        const tomorrow = [{ offset: DAY, services, fallback: true }];
        expect(r.plan({ ...q, otherDays: tomorrow }).map((j) => j.arrive)).toEqual([t(24, 40)]);
        // The direct XZ of the query's day arrives at 25:00, later than 24:40, and still wins:
        // the journey on the fallback day is not returned next to it, though it has a transfer more.
        const js = r.plan({ ...q, services: new Set(["S", "N"]), otherDays: tomorrow });
        expect(js.map((j) => [j.transfers, j.arrive])).toEqual([[0, t(25)]]);
        // Without the fallback flag the faster one is there too.
        const plain = r.plan({ ...q, services: new Set(["S", "N"]), otherDays: [{ offset: DAY, services }] });
        expect(plain.map((j) => [j.transfers, j.arrive])).toEqual([[0, t(25)], [1, t(24, 40)]]);
      });
    }

    describe("two days' trips that arrive at the same time", () => {
      // One line X -> Y. Today's "T" trip and yesterday's "Y" trip (moved back a day) both reach Y at 00:50.
      const line = (today: [number, number], yesterday: [number, number]): RoutingBundle => ({
        region: "amba",
        stopIds: ["X", "Y"],
        stopCoords: [[-58, -34.5], [-58, -34.6]],
        patterns: [{ routeId: "L", stops: [0, 1], trips: [{ serviceId: "T", times: today }, { serviceId: "Y", times: yesterday }] }],
      });
      const tie = { from: "X", to: "Y", departAt: t(0, 10), services: new Set(["T"]), otherDays: [{ offset: -DAY, services: new Set(["Y"]) }] };

      for (const [label, pack] of [["expanded", (b: RoutingBundle) => b], ["packed", packRoutingBundle]] as const) {
        it(`keeps the one that leaves later when it is yesterday's (${label})`, () => {
          // Today's leaves at 00:15, yesterday's at 24:30 (00:30 here): today's day is scanned first.
          const js = createRouter(pack(line([t(0, 15), t(0, 50)], [t(24, 30), t(24, 50)]))).plan(tie);
          expect(js).toHaveLength(1);
          expect(js[0].legs).toEqual([
            { type: "ride", routeId: "L", fromStop: "X", toStop: "Y", stops: ["X", "Y"], depart: t(0, 30), arrive: t(0, 50), dayOffset: -DAY },
          ]);
        });

        it(`keeps the one that leaves later when it is today's (${label})`, () => {
          const js = createRouter(pack(line([t(0, 30), t(0, 50)], [t(24, 15), t(24, 50)]))).plan(tie);
          expect(js).toHaveLength(1);
          expect(js[0].legs).toEqual([{ type: "ride", routeId: "L", fromStop: "X", toStop: "Y", stops: ["X", "Y"], depart: t(0, 30), arrive: t(0, 50) }]);
        });
      }

      it("passes the later boarding on to the next vehicle", () => {
        // Both reach Y at 00:50 and the same Z bus goes on at 01:00: the journey rides yesterday's 00:30.
        const bundle = line([t(0, 15), t(0, 50)], [t(24, 30), t(24, 50)]);
        const r = createRouter({
          ...bundle,
          stopIds: ["X", "Y", "Z"],
          stopCoords: [...bundle.stopCoords, [-58, -34.7]],
          patterns: [...bundle.patterns, { routeId: "YZ", stops: [1, 2], trips: [{ serviceId: "T", times: [t(1), t(1, 20)] }] }],
        });
        const [journey] = r.plan({ ...tie, to: "Z" });
        expect(journey.legs.map((l) => [l.type === "ride" && l.routeId, l.depart])).toEqual([
          ["L", t(0, 30)],
          ["YZ", t(1)],
        ]);
      });
    });

    it("ignores days with no services and boards nothing that left before the departure", () => {
      const r = createRouter(days);
      expect(r.plan({ ...q, otherDays: [{ offset: DAY, services: new Set() }] })).toEqual([]);
      // On a day that starts two hours later, its 00:10 is 02:10 here; from 01:00 that is still ahead...
      const late = r.plan({ ...q, from: "Y", departAt: t(1), otherDays: [{ offset: t(2), services }] });
      expect(late[0].legs[0]).toMatchObject({ depart: t(2, 10), dayOffset: t(2) });
      // ...and from 02:20 it has left, so the 06:00 of that day (08:00 here) is next.
      const later = r.plan({ ...q, from: "Y", departAt: t(2, 20), services: new Set(), otherDays: [{ offset: t(2), services }] });
      expect(later[0].legs[0]).toMatchObject({ depart: t(8), arrive: t(8, 30) });
    });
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
