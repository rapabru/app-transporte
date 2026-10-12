import { describe, expect, it } from "vitest";
import type { RegionConnector } from "@/lib/connectors/types";
import { laplata } from "@/lib/connectors/laplata";
import { parseCsv, parseGtfsTime } from "./csv";
import { buildDepartureIndex, normalizeFeed, type GtfsTables } from "./normalize";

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
