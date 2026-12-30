import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { RegionConnector } from "@/lib/connectors/types";
import { cordoba } from "@/lib/connectors/cordoba";
import { laplata } from "@/lib/connectors/laplata";
import { decodeNetwork, NETWORK_FORMAT, type NetworkFile } from "@/lib/model/network-file";
import { amba } from "@/lib/connectors/amba";
import type { LineStopsFile } from "@/lib/lines/line-stops";
import { dataFileName } from "@/lib/schedule/departures";
import { ingestRegion, loadRegions, selectFeeds, writeRegion } from "./pipeline";

describe("ingestRegion on the sample feeds", () => {
  const out = mkdtempSync(join(tmpdir(), "transito-ingest-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("writes a compact stop list that matches the network's stops, and the validity", async () => {
    await ingestRegion({ ...laplata, feeds: laplata.sampleFeeds }, { gtfsRoot: join(process.cwd(), "data", "gtfs"), outRoot: out });
    const dir = join(out, "laplata");
    const file = JSON.parse(readFileSync(join(dir, "network.json"), "utf8")) as NetworkFile;
    expect(file).toMatchObject({ format: NETWORK_FORMAT });
    const network = decodeNetwork(file);
    const ids = JSON.parse(readFileSync(join(dir, "stop-ids.json"), "utf8")) as string[];

    expect(ids.length).toBeGreaterThan(0);
    expect(ids).toEqual(network.stops.map((stop) => stop.id));
    expect(network.validity).toMatchObject({ assumed: false });
    expect(JSON.parse(readFileSync(join(dir, "routing.json"), "utf8")).region).toBe("laplata");

    const known = new Set(ids);
    for (const route of network.routes) {
      const { directions } = JSON.parse(readFileSync(join(dir, "lines", dataFileName(route.id)), "utf8")) as LineStopsFile;
      expect(directions.length).toBeGreaterThan(0);
      for (const { stops } of directions) {
        expect(stops.length).toBeGreaterThan(1);
        expect(stops.every((id) => known.has(id))).toBe(true);
      }
    }
  });
});

describe("loadRegions", () => {
  const out = mkdtempSync(join(tmpdir(), "transito-together-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("reads a directory that two regions share once, and leaves the same files as reading it for each", async () => {
    const gtfsRoot = join(process.cwd(), "data", "gtfs");
    const all: RegionConnector = { ...amba, feeds: amba.sampleFeeds };
    const some: RegionConnector = {
      ...laplata,
      feeds: [{ ...amba.sampleFeeds[0], includeRoute: (route) => route.route_type === "2" }, ...laplata.sampleFeeds.map((feed) => ({ ...feed, id: "otro" }))],
    };
    const read: string[] = [];
    const loaded = await loadRegions([all, some], { gtfsRoot, onProgress: (message) => read.push(message) });
    for (const region of loaded) writeRegion(region, { outRoot: join(out, "juntas") });
    expect(read.filter((message) => message.includes("stop_times.txt")).map((message) => message.split(":")[0])).toEqual(["amba/sample y laplata/sample", "laplata/otro"]);
    for (const connector of [all, some]) await ingestRegion(connector, { gtfsRoot, outRoot: join(out, "aparte") });

    const files = readdirSync(join(out, "aparte"), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => relative(join(out, "aparte"), join(f.parentPath, f.name)));
    expect(files.length).toBeGreaterThan(20);
    const text = (root: string, file: string) => readFileSync(join(out, root, file), "utf8").replace(/"generatedAt":"[^"]+"/, "");
    for (const file of files) expect(text("juntas", file), file).toBe(text("aparte", file));
    expect(loaded[1].feeds[0].routes.length).toBeLessThan(loaded[0].feeds[0].routes.length);
  });
});

describe("a feed without a timetable", () => {
  const out = mkdtempSync(join(tmpdir(), "transito-no-timetable-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("leaves the lines and their stops, says so, and writes no departures", async () => {
    const feeds = [{ ...cordoba.sampleFeeds[0], noTimetable: true as const }];
    await ingestRegion({ ...cordoba, feeds }, { gtfsRoot: join(process.cwd(), "data", "gtfs"), outRoot: out });
    const dir = join(out, "cordoba");
    const network = decodeNetwork(JSON.parse(readFileSync(join(dir, "network.json"), "utf8")) as NetworkFile);
    expect(network.noTimetable).toBe(true);
    expect(network.stops.length).toBeGreaterThan(5);
    expect(existsSync(join(dir, "departures"))).toBe(false);
    expect(existsSync(join(dir, "lines", dataFileName(network.routes[0].id)))).toBe(true);
  });
});

describe("selectFeeds", () => {
  const root = mkdtempSync(join(tmpdir(), "transito-feeds-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const putFeed = (dir: string) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, "stop_times.txt"), "");
  };

  it("falls back to the samples while a real feed is missing, and never mixes them", () => {
    putFeed("amba/colectivos");
    const selection = selectFeeds(amba, root, "auto");
    expect(selection.kind).toBe("sample");
    expect(selection.feeds).toBe(amba.sampleFeeds);
    expect(selection.missing.map((f) => f.id)).toEqual(["trenes", "subte"]);
    expect(() => selectFeeds(amba, root, "real")).toThrow(/trenes.*gtfs:fetch/);
  });

  it("takes the real feeds once all of them are on disk, unless samples are forced", () => {
    putFeed("amba/colectivos");
    putFeed("amba/trenes");
    putFeed("amba/subte");
    expect(selectFeeds(amba, root, "auto")).toEqual({ feeds: amba.feeds, kind: "real", missing: [] });
    expect(selectFeeds(amba, root, "sample").feeds).toBe(amba.sampleFeeds);
  });

  it("uses the samples of regions without real feeds", () => {
    expect(selectFeeds({ ...cordoba, feeds: [] }, root, "real")).toEqual({ feeds: cordoba.sampleFeeds, kind: "sample", missing: [] });
  });

  it("takes the lines of La Plata from the feeds that AMBA downloads", () => {
    expect(selectFeeds(laplata, root, "auto")).toEqual({ feeds: laplata.feeds, kind: "real", missing: [] });
  });
});
