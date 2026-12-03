import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { amba } from "@/lib/connectors/amba";
import type { RegionConnector } from "@/lib/connectors/types";
import { mergeFeedData, type FeedData } from "@/lib/gtfs/normalize";
import { loadFeedDir } from "@/lib/gtfs/pipeline";
import { Timetable } from "@/lib/gtfs/timetable";
import {
  decodeNetwork,
  decodePolyline,
  encodeNetwork,
  encodePolyline,
  NETWORK_FORMAT,
  roundShapeLine,
  type NetworkFile,
} from "./network-file";
import type { NetworkBundle, Shape, Stop } from "./types";

const GTFS_ROOT = join(process.cwd(), "data", "gtfs");

/** The region's bundle as the ingest builds it, before it is written. */
async function buildBundle(connector: RegionConnector): Promise<NetworkBundle> {
  const timetable = new Timetable();
  const feeds: FeedData[] = [];
  for (const feed of connector.feeds) {
    feeds.push(await loadFeedDir(connector, feed, join(GTFS_ROOT, feed.dir), timetable, undefined, "20260601"));
  }
  return mergeFeedData(connector.id, feeds).bundle;
}

/** What the client gets: the file goes through JSON on its way. */
const overTheWire = (bundle: NetworkBundle) =>
  decodeNetwork(JSON.parse(JSON.stringify(encodeNetwork(bundle))) as NetworkFile);

/** What the client got before the columnar layout: the bundle itself, through JSON. */
const plainCopy = (bundle: NetworkBundle) => JSON.parse(JSON.stringify(bundle)) as NetworkBundle;

const stop = (over: Partial<Stop>): Stop => ({
  id: "amba:colectivos:1",
  region: "amba",
  name: "Parada",
  lat: -34.6,
  lon: -58.4,
  modes: ["colectivo"],
  routeIds: [],
  ...over,
});

function tinyBundle(stops: Stop[], shapes: Shape[] = []): NetworkBundle {
  return {
    region: "amba",
    generatedAt: "2026-01-01T00:00:00.000Z",
    sample: true,
    agencies: [],
    routes: ["amba:colectivos:10", "amba:subte:A"].map((id, i) => ({
      id,
      region: "amba",
      agencyId: "amba:colectivos:1",
      shortName: String(i),
      longName: "",
      mode: i === 0 ? "colectivo" : "subte",
      gtfsType: i === 0 ? 3 : 1,
      color: "#000000",
      textColor: "#ffffff",
      hasLiveFeed: false,
      shapeIds: [],
    })),
    stops,
    shapes,
    calendars: [],
    calendarDates: [],
  };
}

describe("network.json layout", () => {
  it("round-trips the AMBA sample network exactly", async () => {
    const bundle = await buildBundle({ ...amba, feeds: amba.sampleFeeds });
    expect(bundle.stops.length).toBeGreaterThan(0);
    expect(overTheWire(bundle)).toStrictEqual(plainCopy(bundle));
  });

  it("keeps odd coordinates, ids and route orders as they are", () => {
    const bundle = tinyBundle([
      // More than six decimals: stored as is, and the next delta starts from it.
      stop({ id: "amba:colectivos:a", lat: -34.60312512345678, lon: -58.37019444 }),
      stop({ id: "amba:colectivos:b", lat: -34.603126, lon: -58.370194 }),
      stop({ id: "amba:subte:x:y", lat: -35, lon: -58, modes: ["subte", "colectivo"], routeIds: ["amba:subte:A", "amba:colectivos:10"] }),
      stop({ id: "sinprefijo", lat: 0.1 + 0.2, lon: -58.1234565, routeIds: ["amba:colectivos:10"] }),
    ]);
    const file = encodeNetwork(bundle);
    expect(file.format).toBe(NETWORK_FORMAT);
    expect(file.stops.idPrefixes).toEqual(["amba:colectivos:", "amba:subte:x:", ""]);
    expect(file.stops.routes).toEqual([[], [], [1, 0], [0]]);
    expect(overTheWire(bundle)).toStrictEqual(plainCopy(bundle));
  });

  it("encodes shapes as standard polylines, with six decimals", () => {
    // Google's documented example, (38.5, -120.2) (40.7, -120.95) (43.252, -126.453) at five decimals,
    // is the same integers as these points at six.
    const points: [number, number][] = [
      [-12.02, 3.85],
      [-12.095, 4.07],
      [-12.6453, 4.3252],
    ];
    expect(encodePolyline(points)).toBe("_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    expect(decodePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@")).toEqual(points);
    expect(decodePolyline(encodePolyline([]))).toEqual([]);
  });

  it("round-trips shapes once they are rounded to six decimals, as the ingest does", () => {
    const raw: [number, number][] = [
      [-58.37019444123, -34.6031251234],
      [-58.370194, -34.603126],
      [-58.370194, -34.603126],
      [-179.999999, 89.999999],
      [179.999999, -89.999999],
    ];
    const line = roundShapeLine(raw);
    expect(line[0]).toEqual([-58.370194, -34.603125]);
    const bundle = tinyBundle([], [
      { id: "amba:colectivos:s1", coordinates: line },
      { id: "amba:subte:s2", coordinates: [] },
    ]);
    expect(overTheWire(bundle)).toStrictEqual(plainCopy(bundle));
    // Unrounded points come back rounded.
    expect(decodePolyline(encodePolyline(raw))).toEqual(line);
  });

  it("does not share mode lists between decoded stops", () => {
    const decoded = overTheWire(tinyBundle([stop({ id: "amba:colectivos:a" }), stop({ id: "amba:colectivos:b" })]));
    expect(decoded.stops[0].modes).not.toBe(decoded.stops[1].modes);
  });

  it("refuses stops of another region and routes that are not in the network", () => {
    expect(() => encodeNetwork(tinyBundle([stop({ region: "laplata" })]))).toThrow(/región laplata/);
    expect(() => encodeNetwork(tinyBundle([stop({ routeIds: ["amba:colectivos:99"] })]))).toThrow(/colectivos:99/);
  });

  it("passes a plain bundle written before the layout existed through untouched", () => {
    const old = plainCopy(tinyBundle([stop({})]));
    expect(decodeNetwork(old)).toBe(old);
  });

  it("keeps the mark of projected calendars, and reads files written before it as real calendars", () => {
    const days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean] = [true, true, true, true, true, false, false];
    const bundle = {
      ...tinyBundle([]),
      calendars: [
        { serviceId: "amba:colectivos:3", days, start: "19700101", end: "20991231", projected: true as const },
        { serviceId: "amba:subte:LAB", days, start: "20260101", end: "20271231" },
      ],
    };
    expect(overTheWire(bundle).calendars).toEqual(bundle.calendars);
    // A network.json of the same format written before the mark existed: no calendar is projected.
    const before = { ...encodeNetwork(bundle), calendars: bundle.calendars.map(({ serviceId, start, end }) => ({ serviceId, days, start, end })) };
    expect(decodeNetwork(JSON.parse(JSON.stringify(before)) as NetworkFile).calendars.some((c) => c.projected)).toBe(false);
  });

  it("rejects a layout it does not know", () => {
    const file = { ...encodeNetwork(tinyBundle([])), format: 99 } as unknown as NetworkFile;
    expect(() => decodeNetwork(file)).toThrow(/formato 99/);
  });
});

// The real feeds are not in the repository (npm run gtfs:fetch); with them on disk this reads
// every AMBA file, which takes a minute or two.
const realFeeds = existsSync(join(GTFS_ROOT, "amba", "colectivos", "stop_times.txt"));

describe.skipIf(!realFeeds)("network.json layout, real AMBA feeds", () => {
  it("round-trips the real network exactly", { timeout: 600_000 }, async () => {
    const bundle = await buildBundle(amba);
    const text = JSON.stringify(encodeNetwork(bundle));
    const started = performance.now();
    const decoded = decodeNetwork(JSON.parse(text) as NetworkFile);
    const ms = performance.now() - started;
    console.info(`network.json (AMBA real): ${(text.length / 1e6).toFixed(2)} MB, JSON.parse + decodeNetwork ${ms.toFixed(0)} ms`);
    expect(decoded).toStrictEqual(plainCopy(bundle));
  });
});
