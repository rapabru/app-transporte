// Node-only: reads a region's GTFS feeds from disk as streams and writes the bundles the
// client downloads (network.json, shapes.json, stop-ids.json, routing.json, lines/<line>.json, departures/<stop>.json). Memory stays flat
// in the size of stop_times.txt: rows go straight into compact columns, and the big outputs
// are produced one stop or one pattern at a time.

import { closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { RegionConnector, StaticFeed } from "@/lib/connectors/types";
import { splitShapes } from "@/lib/map/route-lines";
import { encodeNetwork, encodeShapes } from "@/lib/model/network-file";
import { lineDestinations } from "@/lib/lines/destinations";
import { LineStopsBuilder } from "@/lib/lines/line-stops";
import type { NetworkValidity, RegionId } from "@/lib/model/types";
import { serializeRoutingBundle } from "@/lib/routing/build";
import { dataFileName, encodeStopDepartures } from "@/lib/schedule/departures";
import { forEachCsvRecordInFile } from "./csv-stream";
import { FeedBuilder, type FeedData, type FeedStats, GTFS_FILES, mergeFeedData } from "./normalize";
import { iterateStopDepartures, Timetable } from "./timetable";

/** `rows` is the size of the work just done: rows read for a file, timetable rows for an output. */
export type ProgressHandler = (message: string, rows: number) => void;

export interface IngestOptions {
  /** Directory holding `<feed.dir>/*.txt` for every feed (normally data/gtfs). */
  gtfsRoot: string;
  /** Directory that receives `<region>/` (normally public/data). */
  outRoot: string;
  /** Called with a Spanish one-liner as each file is read and each output is written. */
  onProgress?: ProgressHandler;
  /** YYYYMMDD that expired calendars are compared with; today in Buenos Aires by default. */
  today?: string;
  /** The feeds are the generated samples: the bundle says so, and the app warns riders. */
  sample?: boolean;
  /** Write departures/<stop>.json (default). Off when a bucket serves them (see departuresUrl.ts). */
  departures?: boolean;
}

/** Which feeds to ingest: the real ones when they are on disk ("auto"), or forced either way. */
export type FeedSource = "auto" | "real" | "sample";

export interface FeedSelection {
  feeds: StaticFeed[];
  kind: "real" | "sample";
  /** Real feeds that were wanted but are not on disk (only filled in "auto" mode). */
  missing: StaticFeed[];
}

/**
 * The feeds to ingest for a region. "auto" takes the real feeds only when every one of them
 * is on disk, so a region never mixes real and sample data; "real" insists on them.
 */
export function selectFeeds(connector: RegionConnector, gtfsRoot: string, source: FeedSource): FeedSelection {
  if (source === "sample" || connector.feeds.length === 0) {
    return { feeds: connector.sampleFeeds, kind: "sample", missing: [] };
  }
  const missing = connector.feeds.filter((feed) => !existsSync(join(gtfsRoot, feed.dir, "stop_times.txt")));
  if (missing.length === 0) return { feeds: connector.feeds, kind: "real", missing: [] };
  if (source === "real") {
    throw new Error(
      `[${connector.id}] faltan los feeds ${missing.map((f) => f.id).join(", ")}; ejecutá npm run gtfs:fetch`,
    );
  }
  return { feeds: connector.sampleFeeds, kind: "sample", missing };
}

export interface FeedReport {
  id: string;
  validity: NetworkValidity;
  warnings: string[];
  stats: FeedStats;
  routes: number;
  stops: number;
}

export interface RegionReport {
  region: RegionId;
  feeds: FeedReport[];
  /** Intersection of the feeds' validities. */
  validity: NetworkValidity;
  routes: number;
  stops: number;
  networkBytes: number;
  routingBytes: number;
  routingPatterns: number;
  departureFiles: number;
  largestStopFile: number;
}

const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1).replace(".", ",");
const count = (n: number) => n.toLocaleString("es-AR");

/** Writes text to a file through a ~1 MB buffer. */
class FileSink {
  private readonly fd: number;
  private buffer = "";
  bytes = 0;

  constructor(path: string) {
    this.fd = openSync(path, "w");
  }

  write(text: string): void {
    this.buffer += text;
    if (this.buffer.length >= 1 << 20) this.flush();
  }

  private flush(): void {
    if (this.buffer.length === 0) return;
    this.bytes += writeSync(this.fd, this.buffer);
    this.buffer = "";
  }

  close(): void {
    this.flush();
    closeSync(this.fd);
  }
}

interface FeedTarget {
  connector: RegionConnector;
  feed: StaticFeed;
  timetable?: Timetable;
}

/** Streams the files of a feed's directory into one FeedBuilder per target, in dependency order. */
async function loadFeedInto(targets: FeedTarget[], dir: string, onProgress?: ProgressHandler, today?: string): Promise<FeedData[]> {
  const builders = targets.map(({ connector, feed, timetable }) => new FeedBuilder(connector, feed, timetable, today));
  const label = targets.map(({ connector, feed }) => `${connector.id}/${feed.id}`).join(" y ");
  for (const file of GTFS_FILES) {
    const path = join(dir, `${file}.txt`);
    if (existsSync(path)) {
      const started = performance.now();
      const handlers = builders.map((builder) => builder.handlerFor(file));
      let rows = 0;
      await forEachCsvRecordInFile(path, (row) => {
        rows++;
        for (const handle of handlers) handle(row);
      });
      onProgress?.(`${label}: ${file}.txt, ${count(rows)} filas en ${seconds(started)} s`, rows);
    }
    for (const builder of builders) builder.endFile(file);
  }
  return builders.map((builder) => builder.finish());
}

export async function loadFeedDir(
  connector: RegionConnector,
  feed: StaticFeed,
  dir: string,
  timetable?: Timetable,
  onProgress?: ProgressHandler,
  today?: string,
): Promise<FeedData> {
  return (await loadFeedInto([{ connector, feed, timetable }], dir, onProgress, today))[0];
}

export interface LoadedRegion {
  connector: RegionConnector;
  timetable: Timetable;
  feeds: FeedData[];
}

/**
 * Reads every feed of `connectors`. A directory that several of them take next is read once for all:
 * La Plata's lines come out of the 29 million rows of the AMBA buses. Each region still gets its feeds in its own order.
 */
export async function loadRegions(
  connectors: RegionConnector[],
  { gtfsRoot, onProgress, today }: Pick<IngestOptions, "gtfsRoot" | "onProgress" | "today">,
): Promise<LoadedRegion[]> {
  const regions = connectors.map((connector): LoadedRegion => ({ connector, timetable: new Timetable(), feeds: [] }));
  const nextFeed = ({ connector, feeds }: LoadedRegion): StaticFeed | undefined => connector.feeds[feeds.length];
  for (const region of regions) {
    const { connector } = region;
    if (connector.feeds.length === 0) throw new Error(`[${connector.id}] no hay feeds para ingerir (ver selectFeeds)`);
    for (let feed = nextFeed(region); feed; feed = nextFeed(region)) {
      const dir = join(gtfsRoot, feed.dir);
      if (!existsSync(dir)) {
        const hint = feed.download ? "npm run gtfs:fetch" : "npm run gtfs:sample";
        throw new Error(`[${connector.id}/${feed.id}] no se encontró ${dir}; ejecutá ${hint}`);
      }
      const together = regions.filter((other) => nextFeed(other)?.dir === feed!.dir);
      const targets = together.map((other) => ({ connector: other.connector, feed: nextFeed(other)!, timetable: other.timetable }));
      const loaded = await loadFeedInto(targets, dir, onProgress, today);
      together.forEach((other, i) => other.feeds.push(loaded[i]));
    }
  }
  return regions;
}

/** Ingests every feed in `connector.feeds` and replaces `<outRoot>/<region>/`. */
export async function ingestRegion(connector: RegionConnector, options: IngestOptions): Promise<RegionReport> {
  return writeRegion((await loadRegions([connector], options))[0], options);
}

/** Replaces `<outRoot>/<region>/` with what was loaded. */
export function writeRegion({ connector, timetable, feeds }: LoadedRegion, options: Omit<IngestOptions, "gtfsRoot" | "today">): RegionReport {
  const { outRoot, onProgress, sample } = options;
  const noTimetable = connector.feeds.some((feed) => feed.noTimetable);
  const writeDepartures = !noTimetable && (options.departures ?? true);

  const { bundle } = mergeFeedData(connector.id, feeds);
  if (sample) bundle.sample = true;
  if (noTimetable) bundle.noTimetable = true;
  const destinations = lineDestinations(timetable, bundle.routes, bundle.stops);
  for (const route of bundle.routes) {
    const shown = destinations.get(route.id);
    if (shown) route.destinations = shown;
  }
  const outDir = join(outRoot, connector.id);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(writeDepartures ? join(outDir, "departures") : outDir, { recursive: true });

  let started = performance.now();
  const networkPath = join(outDir, "network.json");
  const split = splitShapes(bundle);
  writeFileSync(networkPath, JSON.stringify(encodeNetwork(split.bundle)));
  if (split.later.length > 0) writeFileSync(join(outDir, "shapes.json"), JSON.stringify(encodeShapes(split.later)));
  // Ids only: the server checks user-supplied stop ids against this small file instead of parsing the whole network.
  writeFileSync(join(outDir, "stop-ids.json"), JSON.stringify(bundle.stops.map((stop) => stop.id)));
  onProgress?.(`${connector.id}: network.json escrito en ${seconds(started)} s`, timetable.rowCount);

  started = performance.now();
  const routingPath = join(outDir, "routing.json");
  const routing = new FileSink(routingPath);
  const lineStops = new LineStopsBuilder();
  const { patterns } = serializeRoutingBundle(
    connector.id,
    bundle.stops,
    timetable,
    (text) => routing.write(text),
    (pattern, trip) => lineStops.add(pattern, trip),
  );
  routing.close();
  mkdirSync(join(outDir, "lines"));
  for (const [routeId, file] of lineStops.files((i) => bundle.stops[i].id)) {
    writeFileSync(join(outDir, "lines", dataFileName(routeId)), JSON.stringify(file));
  }
  onProgress?.(`${connector.id}: routing.json escrito en ${seconds(started)} s (${count(patterns)} patrones)`, timetable.rowCount);

  started = performance.now();
  let largest = 0;
  let departureFiles = 0;
  const departureStops = writeDepartures ? bundle.stops.map((s) => s.id) : [];
  for (const [stopId, list] of iterateStopDepartures(timetable, departureStops)) {
    const path = join(outDir, "departures", dataFileName(stopId));
    writeFileSync(path, JSON.stringify(encodeStopDepartures(list)));
    largest = Math.max(largest, statSync(path).size);
    departureFiles++;
  }
  onProgress?.(`${connector.id}: ${count(departureFiles)} archivos de salidas escritos en ${seconds(started)} s`, timetable.rowCount);

  return {
    region: connector.id,
    feeds: feeds.map((data, i) => ({
      id: connector.feeds[i].id,
      validity: data.validity,
      warnings: data.warnings,
      stats: data.stats,
      routes: data.routes.length,
      stops: data.stops.length,
    })),
    validity: bundle.validity!,
    routes: bundle.routes.length,
    stops: bundle.stops.length,
    networkBytes: statSync(networkPath).size,
    routingBytes: routing.bytes,
    routingPatterns: patterns,
    departureFiles,
    largestStopFile: largest,
  };
}
