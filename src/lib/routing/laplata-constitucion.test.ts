// End to end: GTFS feed -> ingestion (the same pipeline as npm run gtfs:ingest) -> routing.json
// and network.json -> routing engine (what the worker runs). Covers the La Plata <-> Constitución
// trip on the Roca line, and on to Retiro with a change to the subte C.
//
// The sample feed (data/gtfs/amba/sample) is in git and always runs. The real feeds of the City
// (data/gtfs/amba/trenes and subte) are not: those tests skip themselves when the folders are absent.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { amba } from "@/lib/connectors/amba";
import type { StaticFeed } from "@/lib/connectors/types";
import { ingestRegion } from "@/lib/gtfs/pipeline";
import { decodeNetwork } from "@/lib/model/network-file";
import type { NetworkBundle } from "@/lib/model/types";
import { DEFAULT_TIME_ZONE, formatClock, zonedTimeToMs } from "@/lib/schedule/time";
import { createEngine } from "./engine";
import type { DatedJourneys } from "./plan-day";
import type { Journey, PackedRoutingBundle } from "./types";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
const TZ = DEFAULT_TIME_ZONE;
const MINUTE = 60;
const HOUR = 3600;

/** Ingests `feeds` as the AMBA region into a temporary directory and loads what the app loads. */
async function loadRegion(feeds: StaticFeed[], options: { sample?: boolean; today?: string } = {}) {
  const out = mkdtempSync(join(tmpdir(), "transito-laplata-"));
  try {
    await ingestRegion({ ...amba, feeds }, { gtfsRoot, outRoot: out, departures: false, ...options });
    const network: NetworkBundle = decodeNetwork(JSON.parse(readFileSync(join(out, "amba", "network.json"), "utf8")));
    const routing = JSON.parse(readFileSync(join(out, "amba", "routing.json"), "utf8")) as PackedRoutingBundle;
    const engine = createEngine(routing, { calendars: network.calendars, calendarDates: network.calendarDates });
    const timeZone = network.agencies[0]?.timezone ?? TZ;
    return { network, engine, timeZone };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

type Region = Awaited<ReturnType<typeof loadRegion>>;

/** Plans like the route planner does: an instant in the agency's zone, every route allowed. */
function plan(region: Region, from: string, to: string, wall: { year: number; month: number; day: number; hour: number; minute?: number }) {
  const departureMs = zonedTimeToMs(wall, region.timeZone);
  return { ...region.engine.plan({ from, to, departureMs, timeZone: region.timeZone }), departureMs };
}

const rides = (journey: Journey) => journey.legs.filter((leg) => leg.type === "ride");
const fastest = (journeys: Journey[]) => journeys.reduce((a, b) => (b.arrive < a.arrive ? b : a));
const clock = (result: DatedJourneys, seconds: number, timeZone: string) =>
  formatClock(result.dayStart + seconds * 1000, timeZone);
const shortNameOf = (network: NetworkBundle, routeId: string) => network.routes.find((r) => r.id === routeId)?.shortName;

/**
 * What every journey must satisfy whatever the feed: it leaves the origin no earlier than asked,
 * its legs chain stop to stop and never go back in time, it ends at the destination, and the
 * transfer count matches the vehicles boarded.
 */
function expectWellFormed(result: DatedJourneys & { departureMs: number }, from: string, to: string, maxTransfers: number) {
  expect(result.journeys.length).toBeGreaterThan(0);
  const departAt = Math.floor((result.departureMs - result.dayStart) / 1000);
  for (const journey of result.journeys) {
    const { legs } = journey;
    expect(journey.depart).toBe(departAt);
    expect(legs.length).toBeGreaterThan(0);
    expect(legs[0].fromStop).toBe(from);
    expect(legs[legs.length - 1].toStop).toBe(to);
    expect(legs[0].depart).toBeGreaterThanOrEqual(journey.depart);
    for (let i = 0; i < legs.length; i++) {
      expect(legs[i].arrive).toBeGreaterThan(legs[i].depart);
      if (i > 0) {
        expect(legs[i].fromStop).toBe(legs[i - 1].toStop);
        expect(legs[i].depart).toBeGreaterThanOrEqual(legs[i - 1].arrive);
      }
    }
    expect(legs[legs.length - 1].arrive).toBe(journey.arrive);
    expect(journey.transfers).toBe(rides(journey).length - 1);
    expect(journey.transfers).toBeLessThanOrEqual(maxTransfers);
  }
}

describe("La Plata <-> Constitución and Retiro, AMBA sample feed", () => {
  const S = {
    laPlata: "amba:sample:la-plata",
    constitucion: "amba:sample:constitucion",
    retiro: "amba:sample:retiro",
    roca: "amba:sample:ROCA-LP",
    subteC: "amba:sample:SUBTE-C",
  };
  // Wednesday 18 November 2026, a weekday inside the sample calendar (2026-2027).
  const weekday = (hour: number, minute = 0) => ({ year: 2026, month: 11, day: 18, hour, minute });
  // Saturday 21 November 2026, on the weekend timetable.
  const saturday = (hour: number, minute = 0) => ({ year: 2026, month: 11, day: 21, hour, minute });
  let region: Region;

  beforeAll(async () => {
    region = await loadRegion(amba.sampleFeeds, { sample: true });
  }, 30_000);

  it("has the stops and lines the cases rely on", () => {
    const stopIds = new Set(region.network.stops.map((s) => s.id));
    for (const id of [S.laPlata, S.constitucion, S.retiro]) expect(stopIds.has(id)).toBe(true);
    expect(shortNameOf(region.network, S.roca)).toBe("Roca");
    expect(shortNameOf(region.network, S.subteC)).toBe("C");
  });

  it("goes from La Plata to Constitución on one Roca train", () => {
    const result = plan(region, S.laPlata, S.constitucion, weekday(8));
    expectWellFormed(result, S.laPlata, S.constitucion, 0);
    expect(result.journeys).toHaveLength(1);
    const [journey] = result.journeys;
    expect(journey.legs).toEqual([expect.objectContaining({ type: "ride", routeId: S.roca })]);
    // Trains every 20 minutes on weekdays, 8 hops of 9 minutes.
    const ride = journey.legs[0];
    expect(ride.depart - journey.depart).toBeLessThan(20 * MINUTE);
    expect(ride.arrive - ride.depart).toBe(72 * MINUTE);
    // The times count from the start of the service day in Buenos Aires, whatever the host's zone.
    expect(region.timeZone).toBe(TZ);
    expect(clock(result, journey.depart, TZ)).toBe("08:00");
  });

  it("comes back from Constitución to La Plata on one Roca train", () => {
    const result = plan(region, S.constitucion, S.laPlata, weekday(18, 30));
    expectWellFormed(result, S.constitucion, S.laPlata, 0);
    const [journey] = result.journeys;
    expect(rides(journey).map((leg) => leg.routeId)).toEqual([S.roca]);
    expect(journey.arrive - journey.depart).toBeLessThan(72 * MINUTE + 20 * MINUTE);
  });

  it("runs on the weekend timetable too", () => {
    const result = plan(region, S.laPlata, S.constitucion, saturday(10));
    expectWellFormed(result, S.laPlata, S.constitucion, 0);
    // Weekend trains every 30 minutes.
    expect(result.journeys[0].legs[0].depart - result.journeys[0].depart).toBeLessThan(30 * MINUTE);
  });

  it("goes from La Plata to Retiro on the Roca and then the subte C, changing at Constitución", () => {
    const result = plan(region, S.laPlata, S.retiro, weekday(8));
    expectWellFormed(result, S.laPlata, S.retiro, 1);
    const journey = fastest(result.journeys);
    const legs = rides(journey);
    expect(legs.map((leg) => leg.routeId)).toEqual([S.roca, S.subteC]);
    expect(legs[0].toStop).toBe(S.constitucion);
    expect(legs[1].fromStop).toBe(S.constitucion);
    // At least the one-minute change buffer, and not a long wait: the subte runs every 4 minutes.
    expect(legs[1].depart - legs[0].arrive).toBeGreaterThanOrEqual(MINUTE);
    expect(legs[1].depart - legs[0].arrive).toBeLessThanOrEqual(5 * MINUTE);
    expect(journey.arrive - journey.depart).toBeLessThan(2 * HOUR);
  });

  it("comes back from Retiro to La Plata on the subte C and then the Roca", () => {
    const result = plan(region, S.retiro, S.laPlata, weekday(18, 30));
    expectWellFormed(result, S.retiro, S.laPlata, 1);
    const legs = rides(fastest(result.journeys));
    expect(legs.map((leg) => leg.routeId)).toEqual([S.subteC, S.roca]);
    expect(legs[0].toStop).toBe(S.constitucion);
  });

  it("offers the first Roca of the next morning after the last one has left", () => {
    // Weekday trains leave La Plata every 20 minutes from 04:30 to 22:50.
    const result = plan(region, S.laPlata, S.constitucion, weekday(23, 30));
    expectWellFormed(result, S.laPlata, S.constitucion, 0);
    expect(result.nextDay).toBe(true);
    expect(result.serviceDate).toEqual({ year: 2026, month: 11, day: 19 });
    const [ride] = rides(result.journeys[0]);
    expect(ride.routeId).toBe(S.roca);
    expect(clock(result, ride.depart, TZ)).toBe("04:30");
    expect(ride.depart).toBe(28 * HOUR + 30 * MINUTE);
  });

  it("keeps the same day while a train is left, and in the small hours", () => {
    const evening = plan(region, S.laPlata, S.constitucion, weekday(22, 40));
    expect(evening.nextDay).toBe(false);
    expect(clock(evening, rides(evening.journeys[0])[0].depart, TZ)).toBe("22:50");
    const smallHours = plan(region, S.laPlata, S.constitucion, weekday(1, 30));
    expect(smallHours.nextDay).toBe(false);
    expect(clock(smallHours, rides(smallHours.journeys[0])[0].depart, TZ)).toBe("04:30");
  });
});

// The real feeds: trains (and the subte, for Retiro) of the City's open data. Only the trains are
// loaded for La Plata <-> Constitución, never the 1.4 GB bus feed. Their 2020 calendar has expired
// and the ingestion projects its week pattern onto `today` (StaticFeed.expiredCalendar = "project").
const feedById = (id: string) => amba.feeds.find((feed) => feed.id === id)!;
const onDisk = (feed: StaticFeed) => existsSync(join(gtfsRoot, feed.dir, "stop_times.txt"));
const trenes = feedById("trenes");
const subte = feedById("subte");
// Monday 30 November 2026. `today` only decides that the calendar has expired: the projection
// repeats the feed's week pattern on every date, so planning on this Monday rides its weekday timetable.
const TODAY = "20261130";
const realWeekday = (hour: number, minute = 0) => ({ year: 2026, month: 11, day: 30, hour, minute });

const R = {
  laPlata: "amba:trenes:217",
  constitucion: "amba:trenes:93",
  /** Línea C stations; the ingestion folds their platforms (1102E, 1102O...) into the station. */
  constitucionSubte: "amba:subte:1094",
  retiro: "amba:subte:1102",
};

describe.skipIf(!onDisk(trenes))("La Plata <-> Constitución, real trains feed", () => {
  let region: Region;

  beforeAll(async () => {
    region = await loadRegion([trenes], { today: TODAY });
  }, 60_000);

  it("projects the expired calendar instead of running no trains", () => {
    expect(region.network.validity).toMatchObject({ assumed: true, projectedFrom: { end: "20200430" } });
    expect(region.network.calendars.length).toBeGreaterThan(0);
  });

  for (const [label, from, to, wall] of [
    ["from La Plata to Constitución", R.laPlata, R.constitucion, realWeekday(8)],
    ["from Constitución to La Plata", R.constitucion, R.laPlata, realWeekday(18, 30)],
  ] as const) {
    it(`goes ${label} on one Roca train`, () => {
      const result = plan(region, from, to, wall);
      expectWellFormed(result, from, to, 2);
      const journey = fastest(result.journeys);
      expect(journey.transfers).toBe(0);
      expect(rides(journey).map((leg) => shortNameOf(region.network, leg.routeId))).toEqual(["Roca"]);
      // A Roca train at least every half hour, and about 1 h 10 min end to end.
      expect(journey.legs[0].depart - journey.depart).toBeLessThan(45 * MINUTE);
      expect(journey.arrive - journey.legs[0].depart).toBeGreaterThan(50 * MINUTE);
      expect(journey.arrive - journey.legs[0].depart).toBeLessThan(2 * HOUR);
    });
  }

  it("after the last train, offers the first Roca of the next morning", () => {
    // Monday 23:59: no train leaves La Plata for Constitución until Tuesday morning.
    const night = plan(region, R.laPlata, R.constitucion, realWeekday(23, 59));
    expectWellFormed(night, R.laPlata, R.constitucion, 3);
    expect(night.nextDay).toBe(true);
    expect(night.serviceDate).toEqual({ year: 2026, month: 12, day: 1 });
    const first = night.journeys.find((journey) => journey.transfers === 0)!;
    expect(rides(first).map((leg) => shortNameOf(region.network, leg.routeId))).toEqual(["Roca"]);
    const boardsAt = night.dayStart + first.legs[0].depart * 1000;
    expect(formatClock(boardsAt, TZ) >= "04:00" && formatClock(boardsAt, TZ) < "06:00").toBe(true);

    // The same train as someone asking on Tuesday at 01:30, which is already Tuesday's service day.
    const smallHours = plan(region, R.laPlata, R.constitucion, { year: 2026, month: 12, day: 1, hour: 1, minute: 30 });
    expect(smallHours.nextDay).toBe(false);
    const sameDay = smallHours.journeys.find((journey) => journey.transfers === 0)!;
    expect(smallHours.dayStart + sameDay.legs[0].depart * 1000).toBe(boardsAt);
  });
});

describe.skipIf(!onDisk(trenes) || !onDisk(subte))("La Plata <-> Retiro, real trains and subte feeds", () => {
  let region: Region;

  beforeAll(async () => {
    region = await loadRegion([trenes, subte], { today: TODAY });
  }, 60_000);

  for (const [label, from, to, wall, order] of [
    ["from La Plata to Retiro on the Roca and then the subte C", R.laPlata, R.retiro, realWeekday(8), ["Roca", "C"]],
    ["from Retiro to La Plata on the subte C and then the Roca", R.retiro, R.laPlata, realWeekday(18, 30), ["C", "Roca"]],
  ] as const) {
    it(`goes ${label}`, () => {
      const result = plan(region, from, to, wall);
      expectWellFormed(result, from, to, 3);
      const journey = fastest(result.journeys);
      expect(rides(journey).map((leg) => shortNameOf(region.network, leg.routeId))).toEqual(order);
      // Constitución's train and subte stations are a short walk apart, and that is the only walk.
      const walks = journey.legs.filter((leg) => leg.type === "walk");
      expect(walks).toHaveLength(1);
      expect([walks[0].fromStop, walks[0].toStop].sort()).toEqual([R.constitucion, R.constitucionSubte].sort());
      expect(walks[0].arrive - walks[0].depart).toBeLessThan(10 * MINUTE);
      expect(journey.arrive - journey.depart).toBeLessThan(2 * HOUR + 30 * MINUTE);
    });
  }

  it("at night, rides the last Roca of the day and the first subte C of the next morning", () => {
    // Monday 22:00: the 22:17 Roca reaches Constitución after the subte has closed. Starting
    // there tonight and taking Tuesday's first C beats waiting for Tuesday's first Roca.
    const night = plan(region, R.laPlata, R.retiro, realWeekday(22));
    expectWellFormed(night, R.laPlata, R.retiro, 3);
    expect(night.nextDay).toBe(true);
    expect(night.serviceDate).toEqual({ year: 2026, month: 12, day: 1 });
    const journey = fastest(night.journeys);
    const [roca, subteC] = rides(journey);
    expect([roca, subteC].map((leg) => shortNameOf(region.network, leg.routeId))).toEqual(["Roca", "C"]);
    expect(roca).not.toHaveProperty("dayOffset");
    expect(subteC).toMatchObject({ dayOffset: 24 * HOUR });
    expect(formatClock(night.dayStart + roca.depart * 1000, TZ) < "23:00").toBe(true);
    expect(formatClock(night.dayStart + subteC.depart * 1000, TZ) >= "05:00").toBe(true);

    // Asking on Tuesday at 01:30 only finds Tuesday's trains and subte, which get there later.
    const morning = plan(region, R.laPlata, R.retiro, { year: 2026, month: 12, day: 1, hour: 1, minute: 30 });
    expect(morning.nextDay).toBe(false);
    const morningArrival = morning.dayStart + fastest(morning.journeys).arrive * 1000;
    expect(night.dayStart + journey.arrive * 1000).toBeLessThan(morningArrival);
  });

  it("next to the journey that waits the night at Constitución, offers the one that leaves in the morning", () => {
    // Wednesday 2 December, 22:00: the 22:17 Roca waits six hours at Constitución for the 05:30 C;
    // Thursday's 04:23 Roca makes the 05:42 C and gets there 13 minutes later.
    const night = plan(region, R.laPlata, R.retiro, { year: 2026, month: 12, day: 2, hour: 22 });
    expectWellFormed(night, R.laPlata, R.retiro, 3);
    expect(night.nextDay).toBe(true);
    expect(night.serviceDate).toEqual({ year: 2026, month: 12, day: 3 });
    const rideTimes = (journey: Journey) =>
      rides(journey).map((leg) => `${shortNameOf(region.network, leg.routeId)} ${clock(night, leg.depart, TZ)} ${leg.type === "ride" && leg.dayOffset ? "+1" : "0"}`);
    expect(night.journeys.map(rideTimes)).toEqual([
      ["Roca 22:17 0", "C 05:30 +1"],
      ["Roca 04:23 +1", "C 05:42 +1"],
    ]);
    expect(night.journeys.map((journey) => clock(night, journey.arrive, TZ))).toEqual(["05:42", "05:55"]);
  });
});
