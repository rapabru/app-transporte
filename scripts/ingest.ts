// Static GTFS -> per-region bundles the client downloads:
//   public/data/<region>/network.json     routes, stops, shapes, calendars, validity
//   public/data/<region>/departures/<stop>.json  scheduled departures, one file per stop
//   public/data/<region>/routing.json     patterns and trips for the journey planner
//
//   npm run gtfs:ingest
//
// Stale or unverifiable calendars are reported, never fatal: the app still ships the
// timetable and warns the rider.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTORS } from "../src/lib/connectors";
import { parseCsv } from "../src/lib/gtfs/csv";
import { GTFS_FILES, type GtfsTables, mergeFeeds, normalizeFeed } from "../src/lib/gtfs/normalize";
import { classifyValidity, describeValidity, formatGtfsDate, todayInBuenosAires } from "../src/lib/gtfs/validity";
import { buildRoutingBundle } from "../src/lib/routing/build";
import { encodeStopDepartures, stopFileName } from "../src/lib/schedule/departures";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
const outRoot = join(process.cwd(), "public", "data");
const today = todayInBuenosAires();

const tally = { feeds: 0, valid: 0, expired: 0, upcoming: 0, assumed: 0, warnings: 0, regions: 0 };
const flagged: string[] = [];

console.log(`Ingesta GTFS. Fecha de hoy en Buenos Aires: ${formatGtfsDate(today)}.`);

for (const connector of Object.values(CONNECTORS)) {
  const feeds = connector.feeds.map((feed) => {
    const dir = join(gtfsRoot, feed.dir);
    if (!existsSync(dir)) throw new Error(`[${connector.id}/${feed.id}] no se encontró ${dir}; ejecutá npm run gtfs:sample`);
    const tables: GtfsTables = {};
    for (const file of GTFS_FILES) {
      const path = join(dir, `${file}.txt`);
      if (existsSync(path)) tables[file] = parseCsv(readFileSync(path, "utf8"));
    }
    const normalized = normalizeFeed(connector, feed, tables);

    const label = `${connector.id}/${feed.id}`;
    const flags = classifyValidity(normalized.validity, today);
    console.log(`[${label}] vigencia: ${describeValidity(normalized.validity, today)}`);
    for (const warning of normalized.warnings) console.warn(`[${label}] ADVERTENCIA: ${warning}`);
    tally.feeds++;
    tally.warnings += normalized.warnings.length;
    if (flags.expired) tally.expired++;
    if (flags.upcoming) tally.upcoming++;
    if (flags.assumed) tally.assumed++;
    if (!flags.expired && !flags.upcoming && !flags.assumed) tally.valid++;
    if (flags.expired || flags.upcoming || flags.assumed) flagged.push(label);
    return normalized;
  });

  const { bundle, departures, trips, stopTimes } = mergeFeeds(connector.id, feeds);
  if (feeds.length > 1) console.log(`[${connector.id}] vigencia combinada: ${describeValidity(bundle.validity!, today)}`);
  tally.regions++;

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
    `${connector.id}: ${bundle.routes.length} rutas, ${bundle.stops.length} paradas ` +
      `(network.json ${kb(statSync(networkPath).size)} KB, archivo de parada más grande ${kb(largest)} KB)`,
  );
}

console.log(
  `Resumen: ${tally.regions} región(es), ${tally.feeds} feed(s): ${tally.valid} vigente(s), ` +
    `${tally.expired} vencido(s), ${tally.upcoming} aún no vigente(s), ${tally.assumed} con calendario supuesto; ` +
    `${tally.warnings} advertencia(s).`,
);
if (flagged.length > 0) {
  console.warn(`Revisar la vigencia de: ${flagged.join(", ")}. La ingesta terminó igual.`);
}
