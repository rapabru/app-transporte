import { describe, expect, it } from "vitest";
import type { RegionConnector } from "@/lib/connectors/types";
import { laplata } from "@/lib/connectors/laplata";
import { activeServices } from "@/lib/schedule/departures";
import { parseCsv, parseGtfsTime } from "./csv";
import {
  buildDepartureIndex,
  mergeFeeds,
  normalizeFeed,
  parseCoordinate,
  parseInteger,
  type GtfsTables,
} from "./normalize";
import { classifyValidity } from "./validity";

const csv = (s: string) => parseCsv(s.trim());

const tables: GtfsTables = {
  agency: csv(`agency_id,agency_name,agency_url,agency_timezone
costera-criolla,Costera Criolla,https://x,America/Argentina/Buenos_Aires
locales,Locales,https://y,America/Argentina/Buenos_Aires`),
  routes: csv(`route_id,agency_id,route_short_name,route_long_name,route_type,route_color
COSTERA,costera-criolla,Costera,"La Plata - Constitución, Autopista",3,dc2626
OESTE,locales,Oeste,Terminal - Plaza Moreno,3,`),
  stops: csv(`stop_id,stop_name,stop_lat,stop_lon,location_type
a,Terminal,-34.9,-57.9,0
b,Constitución,-34.6,-58.3,0
c,Plaza Moreno,-34.92,-57.95,0
e,Entrada,-34.9,-57.9,2
x,Sin servicio,-34.9,-57.9,0`),
  trips: csv(`route_id,service_id,trip_id,trip_headsign,direction_id
COSTERA,LAB,t1,Constitución,0
OESTE,LAB,t2,Plaza Moreno,0`),
  stop_times: csv(`trip_id,arrival_time,departure_time,stop_id,stop_sequence
t1,23:50:00,23:50:00,a,1
t1,24:30:00,24:30:00,b,2
t2,08:00:00,08:00:00,a,1
t2,,,c,2
t2,08:10:00,08:10:00,c,3`),
};

const feedOf = (overrides: GtfsTables, tablesBase: GtfsTables = tables) =>
  normalizeFeed(laplata, { id: "t", dir: "" }, { ...tablesBase, ...overrides });

describe("parseCsv", () => {
  it("handles quoted commas, escaped quotes and BOM", () => {
    expect(parseCsv('﻿a,b\n"x, y","say ""hi"""\n')).toEqual([{ a: "x, y", b: 'say "hi"' }]);
  });
  it("parses times past midnight", () => {
    expect(parseGtfsTime("25:10:00")).toBe(90600);
    expect(Number.isNaN(parseGtfsTime(""))).toBe(true);
  });
});

describe("normalizeFeed", () => {
  const feed = normalizeFeed(laplata, { id: "t", dir: "" }, tables);

  it("namespaces ids by region and feed", () => {
    expect(feed.routes.map((r) => r.id)).toEqual(["laplata:t:COSTERA", "laplata:t:OESTE"]);
  });

  it("lets the region connector classify interurban lines", () => {
    const modes = Object.fromEntries(feed.routes.map((r) => [r.shortName, r.mode]));
    expect(modes).toEqual({ Costera: "interurbano", Oeste: "colectivo" });
  });

  it("drops entrances and stops without service, and derives modes per stop", () => {
    const terminal = feed.stops.find((s) => s.name === "Terminal")!;
    expect(feed.stops.map((s) => s.name).sort()).toEqual(["Constitución", "Plaza Moreno", "Terminal"]);
    expect(terminal.modes.sort()).toEqual(["colectivo", "interurbano"]);
  });

  it("builds shapes from stops when shapes.txt is missing", () => {
    const costera = feed.routes.find((r) => r.shortName === "Costera")!;
    expect(costera.shapeIds).toHaveLength(1);
    expect(feed.shapes.find((s) => s.id === costera.shapeIds[0])!.coordinates).toEqual([
      [-57.9, -34.9],
      [-58.3, -34.6],
    ]);
  });

  it("defaults missing route colors", () => {
    expect(feed.routes[1].color).toBe("#64748b");
  });

  it("rejects feeds missing required files", () => {
    const connector: RegionConnector = { ...laplata };
    expect(() => normalizeFeed(connector, { id: "t", dir: "" }, { ...tables, stops: [] })).toThrow(/stops\.txt/);
  });

  it("reports a clean feed without warnings or discarded rows", () => {
    expect(feed.warnings.filter((w) => !/calendar/.test(w))).toEqual([]);
    expect(feed.stats).toMatchObject({
      invalidStops: 0,
      invalidShapePoints: 0,
      droppedShapes: 0,
      tripsWithoutRoute: 0,
      stopTimesWithoutTrip: 0,
      stopTimesBadSequence: 0,
      stopTimesWithoutStop: 0,
    });
  });
});

describe("buildDepartureIndex", () => {
  const feed = normalizeFeed(laplata, { id: "t", dir: "" }, tables);
  const index = buildDepartureIndex(feed.trips, feed.stopTimes);

  it("skips the terminus and untimed stops, sorted by time", () => {
    expect(index["laplata:t:a"].map((d) => d.time)).toEqual([8 * 3600, 23 * 3600 + 50 * 60]);
    expect(index["laplata:t:b"]).toBeUndefined();
    expect(index["laplata:t:c"]).toBeUndefined();
  });
});

describe("calendar", () => {
  const calendar = csv(`service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
LAB,1,1,1,1,1,0,0,20260105,20261231
FDS,0,0,0,0,0,1,1,20260101,20271231`);
  const dates = csv(`service_id,date,exception_type
LAB,20260302,1
LAB,20260303,2
FDS,20260310,1`);

  it("with calendar.txt keeps the rows as they are and computes coverage from them", () => {
    const feed = feedOf({ calendar });
    expect(feed.calendars).toEqual([
      { serviceId: "laplata:t:LAB", days: [true, true, true, true, true, false, false], start: "20260105", end: "20261231" },
      { serviceId: "laplata:t:FDS", days: [false, false, false, false, false, true, true], start: "20260101", end: "20271231" },
    ]);
    expect(feed.validity).toEqual({ start: "20260101", end: "20271231", assumed: false });
    expect(feed.stats.synthesizedCalendars).toBe(0);
    // FDS is declared but unused, LAB is used: nothing is left uncovered.
    expect(feed.stats.servicesWithoutCalendar).toBe(0);
  });

  it("with calendar.txt and calendar_dates.txt widens coverage with the added dates", () => {
    const feed = feedOf({ calendar, calendar_dates: csv(`service_id,date,exception_type
LAB,20250915,1
LAB,20280101,1
LAB,20240101,2`) });
    expect(feed.validity).toEqual({ start: "20250915", end: "20280101", assumed: false });
  });

  it("with only calendar_dates.txt synthesizes nothing and takes coverage from its additions", () => {
    const feed = feedOf({ calendar_dates: dates });
    expect(feed.calendars).toEqual([]);
    expect(feed.calendarDates).toEqual([
      { serviceId: "laplata:t:LAB", date: "20260302", exceptionType: 1 },
      { serviceId: "laplata:t:LAB", date: "20260303", exceptionType: 2 },
      { serviceId: "laplata:t:FDS", date: "20260310", exceptionType: 1 },
    ]);
    expect(feed.validity).toEqual({ start: "20260302", end: "20260310", assumed: false });
    expect(feed.stats.synthesizedCalendars).toBe(0);
    expect(feed.warnings.some((w) => /sintetiz/.test(w))).toBe(false);
    // The type 1 exception is what switches the service on for that date.
    expect(activeServices(new Date(2026, 2, 2), feed.calendars, feed.calendarDates).has("laplata:t:LAB")).toBe(true);
    expect(activeServices(new Date(2026, 2, 3), feed.calendars, feed.calendarDates).has("laplata:t:LAB")).toBe(false);
  });

  it("with neither file synthesizes a calendar per service used by a trip, and flags it as assumed", () => {
    const feed = feedOf({
      trips: csv(`route_id,service_id,trip_id,trip_headsign,direction_id
COSTERA,LAB,t1,Constitución,0
OESTE,LAB,t2,Plaza Moreno,0
OESTE,FDS,t3,Plaza Moreno,0`),
    });
    const allDays = [true, true, true, true, true, true, true];
    expect(feed.calendars).toEqual([
      { serviceId: "laplata:t:LAB", days: allDays, start: "19700101", end: "20991231" },
      { serviceId: "laplata:t:FDS", days: allDays, start: "19700101", end: "20991231" },
    ]);
    expect(feed.calendarDates).toEqual([]);
    expect(feed.validity).toEqual({ start: null, end: null, assumed: true });
    expect(feed.stats.synthesizedCalendars).toBe(2);
    expect(feed.warnings.some((w) => /ATENCIÓN/.test(w) && /calendar\.txt/.test(w) && /supuesta/.test(w))).toBe(true);
  });

  it("makes the synthesized services active, so departures and routing have service again", () => {
    const feed = feedOf({});
    const today = new Date(2026, 10, 9);
    expect(activeServices(today, feed.calendars, feed.calendarDates)).toEqual(new Set(["laplata:t:LAB"]));
    // Any weekday, any year in range.
    expect(activeServices(new Date(2040, 6, 14), feed.calendars, feed.calendarDates).size).toBe(1);
  });

  it("only synthesizes services of trips that were kept", () => {
    const feed = feedOf({
      trips: csv(`route_id,service_id,trip_id,trip_headsign,direction_id
COSTERA,LAB,t1,Constitución,0
NO_EXISTE,GHOST,t9,Nada,0`),
    });
    expect(feed.calendars.map((c) => c.serviceId)).toEqual(["laplata:t:LAB"]);
  });

  it("treats an empty calendar.txt like a missing one", () => {
    const feed = feedOf({ calendar: [], calendar_dates: [] });
    expect(feed.validity.assumed).toBe(true);
    expect(feed.calendars).toHaveLength(1);
  });

  it("warns about services that no calendar activates", () => {
    const feed = feedOf({
      calendar: csv(`service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
OTRO,1,1,1,1,1,1,1,20260101,20261231`),
    });
    expect(feed.stats.servicesWithoutCalendar).toBe(1);
    expect(feed.warnings.some((w) => /service_id/.test(w))).toBe(true);
  });

  it("ignores calendar rows with unusable dates when computing coverage", () => {
    const feed = feedOf({
      calendar: csv(`service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
LAB,1,1,1,1,1,0,0,,sin-fecha`),
    });
    expect(feed.validity).toEqual({ start: null, end: null, assumed: false });
  });
});

describe("validity", () => {
  const calendarWith = (start: string, end: string) =>
    csv(`service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
LAB,1,1,1,1,1,1,1,${start},${end}`);
  const today = "20261109";

  it("detects an expired feed", () => {
    const feed = feedOf({ calendar: calendarWith("20240101", "20251231") });
    expect(feed.validity).toEqual({ start: "20240101", end: "20251231", assumed: false });
    expect(classifyValidity(feed.validity, today)).toEqual({ expired: true, upcoming: false, assumed: false });
  });

  it("detects a feed that has not started yet", () => {
    const feed = feedOf({ calendar: calendarWith("20270101", "20271231") });
    expect(classifyValidity(feed.validity, today)).toEqual({ expired: false, upcoming: true, assumed: false });
  });

  it("detects an assumed feed", () => {
    const feed = feedOf({});
    expect(classifyValidity(feed.validity, today)).toEqual({ expired: false, upcoming: false, assumed: true });
  });

  it("combines two feeds conservatively in mergeFeeds", () => {
    const a = feedOf({ calendar: calendarWith("20260101", "20271231") });
    const b = normalizeFeed(laplata, { id: "u", dir: "" }, { ...tables, calendar: calendarWith("20260601", "20261231") });
    const { bundle } = mergeFeeds("laplata", [a, b]);
    expect(bundle.validity).toEqual({ start: "20260601", end: "20261231", assumed: false });
  });

  it("marks the region as assumed when any feed is, without widening the real range", () => {
    const real = feedOf({ calendar: calendarWith("20260101", "20261231") });
    const guessed = normalizeFeed(laplata, { id: "g", dir: "" }, tables);
    const { bundle } = mergeFeeds("laplata", [real, guessed]);
    expect(bundle.validity).toEqual({ start: "20260101", end: "20261231", assumed: true });
  });

  it("is expired for the whole region when one feed is expired", () => {
    const old = feedOf({ calendar: calendarWith("20240101", "20251231") });
    const current = normalizeFeed(laplata, { id: "u", dir: "" }, { ...tables, calendar: calendarWith("20260101", "20271231") });
    const { bundle } = mergeFeeds("laplata", [old, current]);
    expect(classifyValidity(bundle.validity!, today).expired).toBe(true);
  });

  it("writes validity into the bundle even for a single feed", () => {
    const { bundle } = mergeFeeds("laplata", [feedOf({ calendar: calendarWith("20260101", "20261231") })]);
    expect(bundle.validity).toEqual({ start: "20260101", end: "20261231", assumed: false });
    expect(JSON.parse(JSON.stringify(bundle)).validity).toEqual(bundle.validity);
  });
});

describe("coordinates", () => {
  it("parses only plain in-range decimals", () => {
    expect(parseCoordinate("-34.6", 90)).toBe(-34.6);
    expect(parseCoordinate(" 12 ", 90)).toBe(12);
    expect(parseCoordinate("90", 90)).toBe(90);
    expect(parseCoordinate("-180", 180)).toBe(-180);
    expect(parseCoordinate(".5", 90)).toBe(0.5);
    expect(parseCoordinate("1e1", 90)).toBe(10);
    for (const bad of ["", " ", "abc", "NaN", "Infinity", "-Infinity", "0x10", "1,5", "91", "-90.0001", "--1", undefined]) {
      expect(Number.isNaN(parseCoordinate(bad, 90))).toBe(true);
    }
    expect(Number.isNaN(parseCoordinate("180.5", 180))).toBe(true);
  });

  it("parses integers that fit 32 bits", () => {
    expect(parseInteger("12")).toBe(12);
    expect(parseInteger("12.0")).toBe(12);
    expect(parseInteger("-3")).toBe(-3);
    for (const bad of ["", "1.5", "x", "3000000000", undefined]) expect(Number.isNaN(parseInteger(bad))).toBe(true);
  });

  const stopsWith = (rows: string) =>
    csv(`stop_id,stop_name,stop_lat,stop_lon,location_type
a,Terminal,-34.9,-57.9,0
b,Constitución,-34.6,-58.3,0
${rows}`);
  const tripsAll = csv(`route_id,service_id,trip_id,trip_headsign,direction_id
COSTERA,LAB,t1,Constitución,0`);
  // t1 calls at a, b and every extra stop, so each bad stop would otherwise have service.
  const timesFor = (extra: string[]) =>
    csv(
      `trip_id,arrival_time,departure_time,stop_id,stop_sequence\n` +
        ["a", "b", ...extra].map((s, i) => `t1,08:${String(i).padStart(2, "0")}:00,08:${String(i).padStart(2, "0")}:00,${s},${i + 1}`).join("\n"),
    );

  it("drops stops with empty, non-numeric, infinite or out-of-range coordinates, and counts them", () => {
    const bad = [
      "e1,Sin lat,,-58,0",
      "e2,Texto,abc,-58,0",
      "e3,Infinito,Infinity,-58,0",
      "e4,Lat alta,91,-58,0",
      "e5,Lon baja,-34,-181,0",
      "e6,Nan,NaN,NaN,0",
    ];
    const feed = feedOf(
      {
        stops: stopsWith(bad.join("\n")),
        stop_times: timesFor(["e1", "e2", "e3", "e4", "e5", "e6"]),
        trips: tripsAll,
      },
    );
    expect(feed.stops.map((s) => s.name)).toEqual(["Terminal", "Constitución"]);
    expect(feed.stops.every((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))).toBe(true);
    expect(feed.stats.invalidStops).toBe(6);
    expect(feed.warnings.some((w) => /^6 parada/.test(w) && /coordenadas inválidas/.test(w))).toBe(true);
  });

  it("keeps stops on the exact limits of the valid range", () => {
    const feed = feedOf({
      stops: stopsWith("n,Polo,-90,180,0\ns,Otro,90,-180,0"),
      stop_times: timesFor(["n", "s"]),
      trips: tripsAll,
    });
    expect(feed.stops.map((s) => s.name)).toEqual(["Terminal", "Constitución", "Polo", "Otro"]);
    expect(feed.stats.invalidStops).toBe(0);
  });

  it("treats a stops.txt without coordinate columns as all-invalid instead of failing", () => {
    const feed = feedOf({
      stops: csv(`stop_id,stop_name,location_type
a,Terminal,0
b,Constitución,0`),
    });
    expect(feed.stops).toEqual([]);
    expect(feed.stats.invalidStops).toBe(2);
    // The rest of the feed is still produced.
    expect(feed.routes).toHaveLength(2);
    expect(feed.stats.stopTimesWithoutStop).toBeGreaterThan(0);
  });

  it("does not count entrances without coordinates as invalid stops", () => {
    const feed = feedOf({ stops: stopsWith("ent,Entrada,,,2") });
    expect(feed.stats.invalidStops).toBe(0);
  });

  it("drops invalid shape points, counts them, and sorts the rest by sequence", () => {
    const feed = feedOf({
      shapes: csv(`shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
s1,-34.9,-57.9,3
s1,-34.8,-58.0,1
s1,,-58.1,2
s1,-34.7,-181,4
s1,-34.6,-58.3,5
s1,-34.6,-58.3,x`),
    });
    expect(feed.shapes).toEqual([
      {
        id: "laplata:t:s1",
        coordinates: [
          [-58.0, -34.8],
          [-57.9, -34.9],
          [-58.3, -34.6],
        ],
      },
    ]);
    expect(feed.stats.invalidShapePoints).toBe(3);
    expect(feed.warnings.some((w) => /^3 punto/.test(w))).toBe(true);
  });

  it("drops shapes left with fewer than two points and falls back to stop-derived shapes", () => {
    const feed = feedOf({
      shapes: csv(`shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
s1,-34.9,-57.9,1
s1,,-58.1,2
s2,abc,abc,1`),
    });
    expect(feed.stats.droppedShapes).toBe(1);
    expect(feed.stats.invalidShapePoints).toBe(2);
    expect(feed.shapes.map((s) => s.id).sort()).toEqual(["laplata:t:COSTERA:dir0", "laplata:t:OESTE:dir0"]);
    expect(feed.routes.find((r) => r.shortName === "Costera")!.shapeIds).toEqual(["laplata:t:COSTERA:dir0"]);
  });
});

describe("dangling references", () => {
  it("drops trips on routes that do not exist instead of leaving dangling route ids", () => {
    const feed = feedOf({
      trips: csv(`route_id,service_id,trip_id,trip_headsign,direction_id
COSTERA,LAB,t1,Constitución,0
OESTE,LAB,t2,Plaza Moreno,0
FANTASMA,LAB,t3,Ninguna,0`),
      stop_times: csv(`trip_id,arrival_time,departure_time,stop_id,stop_sequence
t1,23:50:00,23:50:00,a,1
t1,24:30:00,24:30:00,b,2
t2,08:00:00,08:00:00,a,1
t2,08:10:00,08:10:00,c,2
t3,09:00:00,09:00:00,x,1
t3,09:10:00,09:10:00,a,2`),
    });
    expect(feed.trips.map((t) => t.id)).toEqual(["laplata:t:t1", "laplata:t:t2"]);
    expect(feed.stats.tripsWithoutRoute).toBe(1);
    expect(feed.stats.stopTimesWithoutTrip).toBe(2);
    // "x" is only served by the dropped trip, so it must not appear as a stop.
    expect(feed.stops.map((s) => s.name).sort()).toEqual(["Constitución", "Plaza Moreno", "Terminal"]);
    const knownRoutes = new Set(feed.routes.map((r) => r.id));
    for (const stop of feed.stops) for (const routeId of stop.routeIds) expect(knownRoutes.has(routeId)).toBe(true);
    expect(feed.warnings.some((w) => /route_id no existe/.test(w))).toBe(true);
  });

  it("tolerates stop_times that reference missing trips and missing stops", () => {
    const feed = feedOf({
      stop_times: csv(`trip_id,arrival_time,departure_time,stop_id,stop_sequence
t1,23:50:00,23:50:00,a,1
t1,24:00:00,24:00:00,fantasma,2
t1,24:30:00,24:30:00,b,3
t9,10:00:00,10:00:00,a,1
t2,08:00:00,08:00:00,a,1
t2,08:10:00,08:10:00,c,2`),
    });
    expect(feed.stats.stopTimesWithoutTrip).toBe(1);
    expect(feed.stats.stopTimesWithoutStop).toBe(1);
    expect(feed.stops.map((s) => s.name).sort()).toEqual(["Constitución", "Plaza Moreno", "Terminal"]);

    const { departures, bundle } = mergeFeeds("laplata", [feed]);
    // No departure files for a stop that is not in the network...
    expect(Object.keys(departures).every((id) => bundle.stops.some((s) => s.id === id))).toBe(true);
    // ...but the ghost call still keeps "a" and the trip's real stops boardable.
    expect(departures["laplata:t:a"].map((d) => d.time)).toEqual([8 * 3600, 23 * 3600 + 50 * 60]);
  });

  it("drops stop_times with an unusable stop_sequence", () => {
    const feed = feedOf({
      stop_times: csv(`trip_id,arrival_time,departure_time,stop_id,stop_sequence
t1,23:50:00,23:50:00,a,1
t1,24:30:00,24:30:00,b,
t1,24:40:00,24:40:00,b,x
t2,08:00:00,08:00:00,a,1
t2,08:10:00,08:10:00,c,2`),
    });
    expect(feed.stats.stopTimesBadSequence).toBe(2);
    expect(feed.stopTimes.every((st) => Number.isInteger(st.sequence))).toBe(true);
  });
});

describe("route to shape links", () => {
  it("scales linearly with shapes and trips (20k x 20k well under a second)", () => {
    const n = 20_000;
    const big: GtfsTables = {
      agency: csv(`agency_id,agency_name,agency_timezone
ag,Agencia,America/Argentina/Buenos_Aires`),
      routes: csv(`route_id,agency_id,route_short_name,route_long_name,route_type
R1,ag,1,Una,3
R2,ag,2,Dos,3`),
      stops: csv(`stop_id,stop_name,stop_lat,stop_lon,location_type
p,P,-34.6,-58.4,0
q,Q,-34.7,-58.5,0`),
      trips: Array.from({ length: n }, (_, i) => ({
        route_id: i % 2 === 0 ? "R1" : "R2",
        service_id: "LAB",
        trip_id: `t${i}`,
        trip_headsign: "x",
        direction_id: "0",
        shape_id: `s${i}`,
      })),
      stop_times: Array.from({ length: n * 2 }, (_, i) => ({
        trip_id: `t${i >> 1}`,
        arrival_time: "08:00:00",
        departure_time: "08:00:00",
        stop_id: i % 2 === 0 ? "p" : "q",
        stop_sequence: String((i % 2) + 1),
      })),
      shapes: Array.from({ length: n * 2 }, (_, i) => ({
        shape_id: `s${i >> 1}`,
        shape_pt_lat: String(-34.6 - (i % 2) * 0.1),
        shape_pt_lon: String(-58.4 - (i % 2) * 0.1),
        shape_pt_sequence: String((i % 2) + 1),
      })),
    };
    let best = Infinity;
    let feed = normalizeFeed(laplata, { id: "big", dir: "" }, big);
    for (let run = 0; run < 3; run++) {
      const started = performance.now();
      feed = normalizeFeed(laplata, { id: "big", dir: "" }, big);
      best = Math.min(best, performance.now() - started);
    }
    expect(feed.shapes).toHaveLength(n);
    expect(feed.routes[0].shapeIds).toHaveLength(n / 2);
    expect(feed.routes[1].shapeIds).toHaveLength(n / 2);
    expect(best).toBeLessThan(1000);
  });

  it("links each route to the distinct shapes its trips use, in first-use order", () => {
    const feed = feedOf({
      trips: csv(`route_id,service_id,trip_id,trip_headsign,direction_id,shape_id
COSTERA,LAB,t1,Constitución,0,sB
COSTERA,LAB,t3,Constitución,0,sA
COSTERA,LAB,t4,Constitución,0,sB
COSTERA,LAB,t5,Constitución,0,sFalta
OESTE,LAB,t2,Plaza Moreno,0,sA`),
      stop_times: csv(`trip_id,arrival_time,departure_time,stop_id,stop_sequence
t1,08:00:00,08:00:00,a,1
t1,08:30:00,08:30:00,b,2`),
      shapes: csv(`shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
sA,-34.9,-57.9,1
sA,-34.6,-58.3,2
sB,-34.9,-57.9,1
sB,-34.7,-58.1,2`),
    });
    expect(feed.routes.find((r) => r.shortName === "Costera")!.shapeIds).toEqual(["laplata:t:sB", "laplata:t:sA"]);
    expect(feed.routes.find((r) => r.shortName === "Oeste")!.shapeIds).toEqual(["laplata:t:sA"]);
  });
});
