// Static GTFS -> per-region bundles the client downloads:
//   public/data/<region>/network.json     routes, stops, shapes, calendars
//   public/data/<region>/departures/<stop>.json  scheduled departures, one file per stop
//   public/data/<region>/routing.json     patterns and trips for the journey planner
//
//   npm run gtfs:ingest

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTORS } from "../src/lib/connectors";
import { parseCsv } from "../src/lib/gtfs/csv";
import { GTFS_FILES, type GtfsTables, mergeFeeds, normalizeFeed } from "../src/lib/gtfs/normalize";
import { buildRoutingBundle } from "../src/lib/routing/build";
import { encodeStopDepartures, stopFileName } from "../src/lib/schedule/departures";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
const outRoot = join(process.cwd(), "public", "data");

for (const connector of Object.values(CONNECTORS)) {
  const feeds = connector.feeds.map((feed) => {
    const dir = join(gtfsRoot, feed.dir);
    if (!existsSync(dir)) throw new Error(`[${connector.id}/${feed.id}] ${dir} not found; run npm run gtfs:sample`);
    const tables: GtfsTables = {};
    for (const file of GTFS_FILES) {
      const path = join(dir, `${file}.txt`);
      if (existsSync(path)) tables[file] = parseCsv(readFileSync(path, "utf8"));
    }
    return normalizeFeed(connector, feed, tables);
  });

  const { bundle, departures, trips, stopTimes } = mergeFeeds(connector.id, feeds);
  const outDir = join(outRoot, connector.id);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "departures"), { recursive: true });
  const networkPath = join(outDir, "network.json");
  writeFileSync(networkPath, JSON.stringify(bundle));
  writeFileSync(
    join(outDir, "routing.json"),
    JSON.stringify(buildRoutingBundle(connector.id, bundle.stops, trips, stopTimes)),
  );

  let largest = 0;
  for (const [stopId, list] of Object.entries(departures)) {
    const path = join(outDir, "departures", stopFileName(stopId));
    writeFileSync(path, JSON.stringify(encodeStopDepartures(list)));
    largest = Math.max(largest, statSync(path).size);
  }

  const kb = (bytes: number) => (bytes / 1024).toFixed(0);
  console.log(
    `${connector.id}: ${bundle.routes.length} routes, ${bundle.stops.length} stops ` +
      `(network ${kb(statSync(networkPath).size)} KB, largest stop file ${kb(largest)} KB)`,
  );
}
