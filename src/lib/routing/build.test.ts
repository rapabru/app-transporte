import { describe, expect, it } from "vitest";
import { timetableFromObjects } from "@/lib/gtfs/timetable";
import type { Stop, StopTime, Trip } from "@/lib/model/types";
import {
  buildRoutingBundle,
  buildRoutingBundleFromTimetable,
  iterateRoutingPatterns,
  packRoutingBundle,
  serializeRoutingBundle,
} from "./build";
import type { RoutingBundle, RoutingPattern } from "./types";

/** The routing builder as it was before it worked on compact columns: the behaviour to preserve. */
function referenceRoutingBundle(region: "amba", stops: Stop[], trips: Trip[], stopTimes: StopTime[]): RoutingBundle {
  const stopIndex = new Map(stops.map((s, i) => [s.id, i]));
  const byTrip = new Map<string, StopTime[]>();
  for (const st of stopTimes) {
    if (!stopIndex.has(st.stopId)) continue;
    const list = byTrip.get(st.tripId);
    if (list) list.push(st);
    else byTrip.set(st.tripId, [st]);
  }
  const patterns = new Map<string, RoutingPattern>();
  for (const trip of trips) {
    const calls = byTrip.get(trip.id);
    if (!calls || calls.length < 2) continue;
    calls.sort((a, b) => a.sequence - b.sequence);
    const idx = calls.map((c) => stopIndex.get(c.stopId)!);
    const key = `${trip.routeId}|${idx.join(",")}`;
    let pattern = patterns.get(key);
    if (!pattern) patterns.set(key, (pattern = { routeId: trip.routeId, stops: idx, trips: [] }));
    pattern.trips.push({ serviceId: trip.serviceId, times: calls.map((c) => c.departure) });
  }
  for (const p of patterns.values()) p.trips.sort((a, b) => a.times[0] - b.times[0]);
  return {
    region,
    stopIds: stops.map((s) => s.id),
    stopCoords: stops.map((s) => [s.lon, s.lat]),
    patterns: [...patterns.values()],
  };
}

const stop = (id: string, lon = -58, lat = -34): Stop => ({
  id,
  region: "amba",
  name: id,
  lat,
  lon,
  modes: ["colectivo"],
  routeIds: [],
});
const trip = (id: string, routeId: string, serviceId = "LAB"): Trip => ({
  id,
  routeId,
  serviceId,
  headsign: "",
  directionId: 0,
});
const call = (tripId: string, stopId: string, sequence: number, departure: number): StopTime => ({
  tripId,
  stopId,
  sequence,
  departure,
});

const stops = [stop("A", -58.1, -34.1), stop("B", -58.2, -34.2), stop("C", -58.3, -34.3), stop("D", -58.4, -34.4)];

describe("buildRoutingBundle", () => {
  it("shares a pattern between trips with the same route and stops, sorted by first departure", () => {
    const trips = [trip("late", "R1"), trip("early", "R1"), trip("other-route", "R2"), trip("other-stops", "R1")];
    const stopTimes = [
      call("late", "A", 1, 9 * 3600),
      call("late", "B", 2, 9 * 3600 + 600),
      call("early", "A", 1, 8 * 3600),
      call("early", "B", 2, 8 * 3600 + 600),
      call("other-route", "A", 1, 7 * 3600),
      call("other-route", "B", 2, 7 * 3600 + 600),
      call("other-stops", "A", 1, 6 * 3600),
      call("other-stops", "C", 2, 6 * 3600 + 600),
    ];
    const bundle = buildRoutingBundle("amba", stops, trips, stopTimes);
    expect(bundle.region).toBe("amba");
    expect(bundle.stopIds).toEqual(["A", "B", "C", "D"]);
    expect(bundle.stopCoords).toEqual([
      [-58.1, -34.1],
      [-58.2, -34.2],
      [-58.3, -34.3],
      [-58.4, -34.4],
    ]);
    expect(bundle.patterns).toEqual([
      {
        routeId: "R1",
        stops: [0, 1],
        trips: [
          { serviceId: "LAB", times: [8 * 3600, 8 * 3600 + 600] },
          { serviceId: "LAB", times: [9 * 3600, 9 * 3600 + 600] },
        ],
      },
      { routeId: "R2", stops: [0, 1], trips: [{ serviceId: "LAB", times: [7 * 3600, 7 * 3600 + 600] }] },
      { routeId: "R1", stops: [0, 2], trips: [{ serviceId: "LAB", times: [6 * 3600, 6 * 3600 + 600] }] },
    ]);
  });

  it("orders each trip's calls by stop_sequence whatever the order of the rows", () => {
    const bundle = buildRoutingBundle(
      "amba",
      stops,
      [trip("t", "R")],
      [call("t", "C", 3, 300), call("t", "A", 1, 100), call("t", "B", 2, 200)],
    );
    expect(bundle.patterns).toEqual([{ routeId: "R", stops: [0, 1, 2], trips: [{ serviceId: "LAB", times: [100, 200, 300] }] }]);
  });

  it("keeps file order between calls with the same sequence, and between trips leaving at the same time", () => {
    const bundle = buildRoutingBundle(
      "amba",
      stops,
      [trip("first", "R", "S1"), trip("second", "R", "S2")],
      [
        call("first", "A", 1, 100),
        call("first", "B", 1, 150),
        call("first", "C", 2, 200),
        call("second", "A", 1, 100),
        call("second", "B", 1, 150),
        call("second", "C", 2, 200),
      ],
    );
    expect(bundle.patterns).toHaveLength(1);
    expect(bundle.patterns[0].stops).toEqual([0, 1, 2]);
    expect(bundle.patterns[0].trips.map((t) => t.serviceId)).toEqual(["S1", "S2"]);
  });

  it("leaves out trips with fewer than two calls and calls at unknown stops", () => {
    const bundle = buildRoutingBundle(
      "amba",
      stops,
      [trip("one", "R"), trip("none", "R"), trip("ghost", "R"), trip("ok", "R")],
      [
        call("one", "A", 1, 100),
        call("ghost", "A", 1, 100),
        call("ghost", "fantasma", 2, 200),
        call("ok", "A", 1, 100),
        call("ok", "fantasma", 2, 150),
        call("ok", "B", 3, 200),
        call("sin-viaje", "A", 1, 100),
        call("sin-viaje", "B", 2, 200),
      ],
    );
    expect(bundle.patterns).toEqual([{ routeId: "R", stops: [0, 1], trips: [{ serviceId: "LAB", times: [100, 200] }] }]);
  });

  it("returns no patterns for no trips", () => {
    expect(buildRoutingBundle("amba", stops, [], []).patterns).toEqual([]);
    expect(buildRoutingBundle("amba", [], [], []).stopIds).toEqual([]);
  });
});

describe("compact routing against the original algorithm", () => {
  /** Small deterministic PRNG so failures are reproducible. */
  function prng(seed: number) {
    let a = seed;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomDataset(seed: number) {
    const rnd = prng(seed);
    const int = (n: number) => Math.floor(rnd() * n);
    const stopList = Array.from({ length: 3 + int(10) }, (_, i) => stop(`s${i}`, -58 - i / 10, -34 - i / 10));
    const tripList = Array.from({ length: int(30) }, (_, i) => trip(`t${i}`, `r${int(4)}`, `svc${int(3)}`));
    const rows: StopTime[] = [];
    for (const t of tripList) {
      const calls = int(8);
      let sequence = int(3);
      for (let k = 0; k < calls; k++) {
        // Sometimes repeat a sequence number, sometimes call at a stop that is not in the network.
        if (rnd() > 0.15) sequence += 1 + int(3);
        const stopId = rnd() < 0.1 ? `fantasma${int(3)}` : stopList[int(stopList.length)].id;
        rows.push(call(t.id, stopId, sequence, int(6) * 600 + int(3)));
      }
    }
    if (rnd() < 0.5) rows.push(call("sin-viaje", stopList[0].id, 1, 100));
    // Rows come in any order within and across trips.
    if (rnd() < 0.7) rows.sort(() => rnd() - 0.5);
    return { stops: stopList, trips: tripList, stopTimes: rows };
  }

  it("builds exactly the same bundle on 400 random datasets", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const { stops: s, trips, stopTimes } = randomDataset(seed);
      const expected = referenceRoutingBundle("amba", s, trips, stopTimes);
      const actual = buildRoutingBundle("amba", s, trips, stopTimes);
      expect(JSON.stringify(actual), `seed ${seed}`).toBe(JSON.stringify(expected));
    }
  });

  it("streams the same bytes as JSON.stringify of the bundle, even with tiny column chunks", () => {
    for (let seed = 1; seed <= 150; seed++) {
      const { stops: s, trips, stopTimes } = randomDataset(seed);
      const expected = JSON.stringify(
        packRoutingBundle(
          referenceRoutingBundle("amba", s, trips, stopTimes),
          trips.map((t) => t.serviceId),
        ),
      );
      const index = new Map(s.map((x, i) => [x.id, i]));
      const timetable = timetableFromObjects(trips, stopTimes, (id) => index.get(id) ?? -1, { chunkBits: 2 });
      let streamed = "";
      const pieces: number[] = [];
      const { patterns } = serializeRoutingBundle("amba", s, timetable, (text) => {
        streamed += text;
        pieces.push(text.length);
      });
      expect(streamed, `seed ${seed}`).toBe(expected);
      expect(patterns).toBe(JSON.parse(expected).patterns.length);
      // Pattern by pattern, not as one string.
      if (patterns > 1) expect(pieces.length).toBeGreaterThan(2);
    }
  });

  it("stores each distinct set of travel times once, and trips as start deltas", () => {
    const pattern = {
      routeId: "R",
      stops: [0, 1, 2],
      trips: [
        { serviceId: "A", times: [100, 160, 300] },
        { serviceId: "B", times: [400, 460, 600] },
        { serviceId: "A", times: [700, 790, 900] },
      ],
    };
    const packed = packRoutingBundle({ region: "amba", stopIds: ["x", "y", "z"], stopCoords: [], patterns: [pattern] });
    expect(packed.services).toEqual(["A", "B"]);
    expect(packed.patterns[0]).toEqual({
      routeId: "R",
      stops: [0, 1, 2],
      profiles: [
        [0, 60, 200],
        [0, 90, 200],
      ],
      trips: [100, 0, 0, 300, 0, 1, 300, 1, 0],
    });
  });

  it("serializes an empty timetable like JSON.stringify", () => {
    const timetable = timetableFromObjects([], [], () => -1);
    let out = "";
    serializeRoutingBundle("amba", stops, timetable, (text) => (out += text));
    expect(out).toBe(JSON.stringify(packRoutingBundle(referenceRoutingBundle("amba", stops, [], []))));
  });

  it("produces patterns lazily, one at a time", () => {
    const { stops: s, trips, stopTimes } = randomDataset(7);
    const index = new Map(s.map((x, i) => [x.id, i]));
    const timetable = timetableFromObjects(trips, stopTimes, (id) => index.get(id) ?? -1);
    const all = [...iterateRoutingPatterns(timetable)];
    const iterator = iterateRoutingPatterns(timetable);
    expect(iterator.next().value).toEqual(all[0]);
    expect(buildRoutingBundleFromTimetable("amba", s, timetable).patterns).toEqual(all);
  });
});
