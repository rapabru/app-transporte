import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { cordoba } from "@/lib/connectors/cordoba";
import { laplata } from "@/lib/connectors/laplata";
import { decodeNetwork, NETWORK_FORMAT, type NetworkFile } from "@/lib/model/network-file";
import { amba } from "@/lib/connectors/amba";
import type { LineStopsFile } from "@/lib/lines/line-stops";
import { dataFileName } from "@/lib/schedule/departures";
import { ingestRegion, selectFeeds } from "./pipeline";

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
    expect(selectFeeds(cordoba, root, "real")).toEqual({ feeds: cordoba.sampleFeeds, kind: "sample", missing: [] });
  });

  it("takes the lines of La Plata from the feeds that AMBA downloads", () => {
    expect(selectFeeds(laplata, root, "auto")).toEqual({ feeds: laplata.feeds, kind: "real", missing: [] });
  });
});
