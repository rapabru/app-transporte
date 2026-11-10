// Node-only: reads a region's GTFS feeds from disk as streams and writes the bundles the
// client downloads (network.json, stop-ids.json, routing.json, departures/<stop>.json). Memory stays flat
// in the size of stop_times.txt: rows go straight into compact columns, and the big outputs
// are produced one stop or one pattern at a time.

import { closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { RegionConnector, StaticFeed } from "@/lib/connectors/types";
import type { NetworkValidity, RegionId } from "@/lib/model/types";
import { serializeRoutingBundle } from "@/lib/routing/build";
import { encodeStopDepartures, stopFileName } from "@/lib/schedule/departures";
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

/** Streams one feed's files into a FeedBuilder, in dependency order. */
export async function loadFeedDir(
  connector: RegionConnector,
  feed: StaticFeed,
  dir: string,
  timetable?: Timetable,
  onProgress?: ProgressHandler,
): Promise<FeedData> {
  const builder = new FeedBuilder(connector, feed, timetable);
  for (const file of GTFS_FILES) {
    const path = join(dir, `${file}.txt`);
    if (existsSync(path)) {
      const started = performance.now();
      const handle = builder.handlerFor(file);
      let rows = 0;
      await forEachCsvRecordInFile(path, (row) => {
        rows++;
        handle(row);
      });
      onProgress?.(`${connector.id}/${feed.id}: ${file}.txt, ${count(rows)} filas en ${seconds(started)} s`, rows);
    }
    builder.endFile(file);
  }
  return builder.finish();
}

/** Ingests every feed of a region and replaces `<outRoot>/<region>/`. */
export async function ingestRegion(connector: RegionConnector, options: IngestOptions): Promise<RegionReport> {
  const { gtfsRoot, outRoot, onProgress } = options;
  const timetable = new Timetable();
  const feeds: FeedData[] = [];
  for (const feed of connector.feeds) {
    const dir = join(gtfsRoot, feed.dir);
    if (!existsSync(dir)) throw new Error(`[${connector.id}/${feed.id}] no se encontró ${dir}; ejecutá npm run gtfs:sample`);
    feeds.push(await loadFeedDir(connector, feed, dir, timetable, onProgress));
  }

  const { bundle } = mergeFeedData(connector.id, feeds);
  const outDir = join(outRoot, connector.id);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "departures"), { recursive: true });

  let started = performance.now();
  const networkPath = join(outDir, "network.json");
  writeFileSync(networkPath, JSON.stringify(bundle));
  // Ids only: the server checks user-supplied stop ids against this small file instead of parsing the whole network.
  writeFileSync(join(outDir, "stop-ids.json"), JSON.stringify(bundle.stops.map((stop) => stop.id)));
  onProgress?.(`${connector.id}: network.json escrito en ${seconds(started)} s`, timetable.rowCount);

  started = performance.now();
  const routingPath = join(outDir, "routing.json");
  const routing = new FileSink(routingPath);
  const { patterns } = serializeRoutingBundle(connector.id, bundle.stops, timetable, (text) => routing.write(text));
  routing.close();
  onProgress?.(`${connector.id}: routing.json escrito en ${seconds(started)} s (${count(patterns)} patrones)`, timetable.rowCount);

  started = performance.now();
  let largest = 0;
  let departureFiles = 0;
  for (const [stopId, list] of iterateStopDepartures(timetable, bundle.stops.map((s) => s.id))) {
    const path = join(outDir, "departures", stopFileName(stopId));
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
