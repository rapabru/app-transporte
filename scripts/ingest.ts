// Static GTFS -> per-region bundles the client downloads:
//   public/data/<region>/network.json     routes, stops, shapes, calendars, validity
//   public/data/<region>/shapes.json      bus shapes of a big network, downloaded after the app opens
//   public/data/<region>/stop-ids.json    stop ids only, for server-side validation
//   public/data/<region>/departures/<stop>.json  scheduled departures, one file per stop
//   public/data/<region>/routing.json     patterns and trips for the journey planner
//   public/data/<region>/lines/<line>.json  the stops of a line in order, one file per line
//
//   npm run gtfs:ingest              real feeds where they are on disk, samples elsewhere
//   npm run gtfs:ingest -- --sample  samples only
//   npm run gtfs:ingest -- --real    real feeds or fail (npm run gtfs:fetch downloads them)
//
// GTFS_SOURCE=auto|real|sample does the same as the flags.
//
//   --build  skips departures/ when NEXT_PUBLIC_DEPARTURES_BASE_URL or NEXT_PUBLIC_FILES_URL is set: the
//            deploy then does not carry them (npm run data:upload puts them in the bucket).
//
// Files are streamed, so a multi-gigabyte stop_times.txt is fine. Stale or unverifiable
// calendars are reported, never fatal: the app still ships the timetable and warns the rider.

import { join } from "node:path";
import { CONNECTORS } from "../src/lib/connectors";
import { departuresBases } from "../src/lib/data/filesUrl";
import { type FeedSource, loadRegions, type ProgressHandler, selectFeeds, writeRegion } from "../src/lib/gtfs/pipeline";
import { classifyValidity, describeValidity, formatGtfsDate, todayInBuenosAires } from "../src/lib/gtfs/validity";

const gtfsRoot = join(process.cwd(), "data", "gtfs");
const outRoot = join(process.cwd(), "public", "data");
const today = todayInBuenosAires();
const remoteDepartures =
  process.argv.includes("--build") && departuresBases(process.env.NEXT_PUBLIC_DEPARTURES_BASE_URL, process.env.NEXT_PUBLIC_FILES_URL).length > 0;

function feedSource(): FeedSource {
  if (process.argv.includes("--sample")) return "sample";
  if (process.argv.includes("--real")) return "real";
  const env = process.env.GTFS_SOURCE;
  if (env === "sample" || env === "real" || env === "auto") return env;
  if (env) throw new Error(`GTFS_SOURCE=${env} no es válido: usá auto, real o sample`);
  return "auto";
}

/** Only files this big are worth a progress line; the samples read in milliseconds. */
const PROGRESS_MIN_ROWS = 500_000;

const tally = { regions: 0, feeds: 0, valid: 0, expired: 0, upcoming: 0, assumed: 0, warnings: 0 };
const flagged: string[] = [];
const kb = (bytes: number) => (bytes / 1024).toFixed(0);

async function main() {
  const source = feedSource();
  console.log(`Ingesta GTFS (${source}). Fecha de hoy en Buenos Aires: ${formatGtfsDate(today)}.`);
  if (remoteDepartures) console.log("Las salidas por parada se sirven desde el bucket: no se escriben en public/data.");

  const onProgress: ProgressHandler = (message, rows) => {
    if (rows >= PROGRESS_MIN_ROWS) console.log(`  ${message}`);
  };
  const selections = Object.values(CONNECTORS).map((connector) => ({ connector, selection: selectFeeds(connector, gtfsRoot, source) }));
  const loaded = await loadRegions(selections.map(({ connector, selection }) => ({ ...connector, feeds: selection.feeds })), { gtfsRoot, today, onProgress });

  for (const { connector, selection } of selections) {
    if (selection.missing.length > 0) {
      console.warn(
        `[${connector.id}] faltan los feeds reales ${selection.missing.map((f) => f.id).join(", ")}: ` +
          "se usan los de ejemplo (npm run gtfs:fetch los descarga).",
      );
    } else if (selection.kind === "sample") {
      console.log(`[${connector.id}] datos de ejemplo.`);
    }
    // Taken out of the list, so the timetable of a region already written can be freed.
    const report = writeRegion(loaded.shift()!, { outRoot, sample: selection.kind === "sample", departures: !remoteDepartures, onProgress });

    for (const feed of report.feeds) {
      const label = `${connector.id}/${feed.id}`;
      const flags = classifyValidity(feed.validity, today);
      console.log(`[${label}] vigencia: ${describeValidity(feed.validity, today)}`);
      for (const warning of feed.warnings) console.warn(`[${label}] ADVERTENCIA: ${warning}`);
      tally.feeds++;
      tally.warnings += feed.warnings.length;
      if (flags.expired) tally.expired++;
      if (flags.upcoming) tally.upcoming++;
      if (flags.assumed) tally.assumed++;
      if (flags.expired || flags.upcoming || flags.assumed) flagged.push(label);
      else tally.valid++;
    }
    if (report.feeds.length > 1) {
      console.log(`[${connector.id}] vigencia combinada: ${describeValidity(report.validity, today)}`);
    }
    tally.regions++;

    console.log(
      `${connector.id}: ${report.routes} rutas, ${report.stops} paradas ` +
        `(network.json ${kb(report.networkBytes)} KB, archivo de parada más grande ${kb(report.largestStopFile)} KB)`,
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
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
