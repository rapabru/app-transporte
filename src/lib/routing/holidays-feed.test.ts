// End to end: a feed goes through the ingestion (the same pipeline as npm run gtfs:ingest), and
// the next departures of a stop and the route planner (what the worker runs) are asked about a
// national holiday. With a projected calendar the holiday runs on Sunday's timetable; a valid
// feed is left alone, since it lists its own holidays in calendar_dates.
//
// The sample feed (data/gtfs/amba/sample) is in git and always runs; it is valid for 2026-2027,
// so it is projected by ingesting it as if today were 2028. The real trains feed of the City is
// not in git: those tests skip themselves when it is absent.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { amba } from "@/lib/connectors/amba";
import type { StaticFeed } from "@/lib/connectors/types";
import { ingestRegion } from "@/lib/gtfs/pipeline";
import { decodeNetwork } from "@/lib/model/network-file";
import type { NetworkBundle } from "@/lib/model/types";
import {
  activeServicesOn,
  decodeStopDepartures,
  nextDepartures,
  dataFileName,
  type StopDeparturesFile,
} from "@/lib/schedule/departures";
import { DEFAULT_TIME_ZONE, type CivilDate, zonedTimeToMs } from "@/lib/schedule/time";
import { createEngine } from "./engine";
import type { PackedRoutingBundle } from "./types";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
const TZ = DEFAULT_TIME_ZONE;

/** Ingests `feeds` as the AMBA region and loads what the app loads; `departuresOf` reads a stop's file. */
async function loadRegion(feeds: StaticFeed[], options: { sample?: boolean; today?: string }) {
  const out = mkdtempSync(join(tmpdir(), "transito-feriados-"));
  await ingestRegion({ ...amba, feeds }, { gtfsRoot, outRoot: out, ...options });
  const dir = join(out, "amba");
  const network: NetworkBundle = decodeNetwork(JSON.parse(readFileSync(join(dir, "network.json"), "utf8")));
  const routing = JSON.parse(readFileSync(join(dir, "routing.json"), "utf8")) as PackedRoutingBundle;
  const engine = createEngine(routing, { calendars: network.calendars, calendarDates: network.calendarDates });
  const departuresOf = (stopId: string) =>
    decodeStopDepartures(
      JSON.parse(readFileSync(join(dir, "departures", dataFileName(stopId)), "utf8")) as StopDeparturesFile,
    );
  const rawDepartures = (stopId: string) => readFileSync(join(dir, "departures", dataFileName(stopId)), "utf8");
  return { network, engine, departuresOf, rawDepartures, cleanup: () => rmSync(out, { recursive: true, force: true }) };
}

type Region = Awaited<ReturnType<typeof loadRegion>>;

const at = (day: CivilDate, hour: number, minute = 0) => zonedTimeToMs({ ...day, hour, minute }, TZ);

/** The journeys of a plan, as boarding and arrival times from the start of their day: comparable between days. */
function planOn(region: Region, from: string, to: string, day: CivilDate, hour: number) {
  const { journeys } = region.engine.plan({ from, to, departureMs: at(day, hour), timeZone: TZ });
  return journeys.map((j) => ({
    routes: j.legs.flatMap((l) => (l.type === "ride" ? [l.routeId] : [])),
    board: j.legs.find((l) => l.type === "ride")?.depart,
    arrive: j.arrive,
  }));
}

/** Service ids and times of the next departures, with the times as seconds from `day`'s 00:00. */
function departuresOn(region: Region, stopId: string, day: CivilDate, hour: number, limit = 6) {
  const start = at(day, 0);
  return nextDepartures(region.departuresOf(stopId), new Date(at(day, hour)), region.network.calendars, region.network.calendarDates, limit, TZ).map(
    (d) => [d.serviceId, (d.at - start) / 1000],
  );
}

const services = (region: Region, day: CivilDate) =>
  [...activeServicesOn(day, region.network.calendars, region.network.calendarDates)].sort();

describe("national holidays, AMBA sample feed", () => {
  const S = { laPlata: "amba:sample:la-plata", constitucion: "amba:sample:constitucion" };
  const LAB = "amba:sample:LAB";
  const FDS = "amba:sample:FDS";
  const holiday = { year: 2026, month: 8, day: 17 }; // Monday, San Martín
  const sunday = { year: 2026, month: 8, day: 16 };
  const monday = { year: 2026, month: 8, day: 24 };
  let projected: Region;
  let valid: Region;

  beforeAll(async () => {
    // As if today were in 2028: the 2026-2027 calendar has expired and is projected.
    projected = await loadRegion(
      amba.sampleFeeds.map((feed) => ({ ...feed, expiredCalendar: "project" as const })),
      { sample: true, today: "20280110" },
    );
    valid = await loadRegion(amba.sampleFeeds, { sample: true, today: "20261203" });
  }, 60_000);

  afterAll(() => {
    projected?.cleanup();
    valid?.cleanup();
  });

  it("marks the projected calendars, and only those", () => {
    expect(projected.network.validity).toMatchObject({ assumed: true, projectedFrom: { end: "20271231" } });
    expect(projected.network.calendars.length).toBeGreaterThan(0);
    expect(projected.network.calendars.every((c) => c.projected)).toBe(true);
    expect(valid.network.calendars.some((c) => c.projected)).toBe(false);
  });

  it("runs the Sunday services on the holiday when the calendar is projected", () => {
    expect(services(projected, holiday)).toEqual([FDS]);
    expect(services(projected, monday)).toEqual([LAB]);
  });

  it("shows the Sunday departures at a stop on the holiday", () => {
    const onHoliday = departuresOn(projected, S.laPlata, holiday, 8);
    expect(onHoliday.length).toBeGreaterThan(0);
    expect(onHoliday.every(([serviceId]) => serviceId === FDS)).toBe(true);
    expect(onHoliday).toEqual(departuresOn(projected, S.laPlata, sunday, 8));
    expect(onHoliday).not.toEqual(departuresOn(projected, S.laPlata, monday, 8));
  });

  it("plans the holiday on Sunday's timetable", () => {
    const onHoliday = planOn(projected, S.laPlata, S.constitucion, holiday, 8);
    expect(onHoliday.length).toBeGreaterThan(0);
    expect(onHoliday).toEqual(planOn(projected, S.laPlata, S.constitucion, sunday, 8));
    expect(onHoliday).not.toEqual(planOn(projected, S.laPlata, S.constitucion, monday, 8));
  });

  it("leaves a valid feed alone: the holiday runs on its own calendar", () => {
    expect(services(valid, holiday)).toEqual([LAB]);
    expect(departuresOn(valid, S.laPlata, holiday, 8)).toEqual(departuresOn(valid, S.laPlata, monday, 8));
    expect(planOn(valid, S.laPlata, S.constitucion, holiday, 8)).toEqual(planOn(valid, S.laPlata, S.constitucion, monday, 8));
  });

  it("writes the same departures files whether the calendar is projected or not", () => {
    for (const stop of projected.network.stops) expect(projected.rawDepartures(stop.id)).toBe(valid.rawDepartures(stop.id));
  });
});

// The real trains feed of the City (2020 calendar, projected): weekdays, Saturdays and Sundays
// each have their own service.
const trenes = amba.feeds.find((feed) => feed.id === "trenes")!;
const onDisk = existsSync(join(gtfsRoot, trenes.dir, "stop_times.txt"));

describe.skipIf(!onDisk)("national holidays, real trains feed", () => {
  const laPlata = "amba:trenes:217";
  const constitucion = "amba:trenes:93";
  const holiday = { year: 2026, month: 11, day: 23 }; // Monday, Soberanía Nacional (20/11 moved)
  const sunday = { year: 2026, month: 11, day: 22 };
  const monday = { year: 2026, month: 11, day: 30 };
  let region: Region;

  beforeAll(async () => {
    region = await loadRegion([trenes], { today: "20261203" });
  }, 120_000);

  afterAll(() => region?.cleanup());

  it("runs the Sunday service on a real holiday", () => {
    expect(services(region, holiday)).toEqual(services(region, sunday));
    expect(services(region, holiday)).not.toEqual(services(region, monday));
  });

  it("shows Sunday's Roca trains at La Plata and plans on them", () => {
    const onHoliday = departuresOn(region, laPlata, holiday, 8);
    expect(onHoliday.length).toBeGreaterThan(0);
    expect(onHoliday).toEqual(departuresOn(region, laPlata, sunday, 8));
    expect(onHoliday).not.toEqual(departuresOn(region, laPlata, monday, 8));

    const plan = planOn(region, laPlata, constitucion, holiday, 8);
    expect(plan.length).toBeGreaterThan(0);
    expect(plan).toEqual(planOn(region, laPlata, constitucion, sunday, 8));
  });
});
