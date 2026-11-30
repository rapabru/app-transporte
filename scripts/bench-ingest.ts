// Ingest benchmark: builds a large synthetic GTFS feed and measures how long the ingest
// takes and how much memory it needs, with Node's default heap settings.
//
//   node --import tsx scripts/bench-ingest.ts [rows]        (default: 5,000,000 stop_times rows)
//
// The feed mimics the real CABA bus feed: many routes, trips grouped in stop_times.txt,
// shapes, and neither calendar.txt nor feed_info.txt. Data goes to $BENCH_DIR (default:
// <tmpdir>/transito-bench) and is removed afterwards unless --keep is given.
//
// Generation and ingest each run in their own process so the reported peak RSS belongs to
// the ingest alone. Internal modes: --generate <dir> <rows>, --ingest <dir>.

import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";
import { formatGtfsTime } from "../src/lib/gtfs/csv";
import type { RegionConnector } from "../src/lib/connectors/types";

const DEFAULT_ROWS = 5_000_000;
const RESULT_MARKER = "BENCH_RESULT ";

const mb = (bytes: number) => bytes / 1024 / 1024;
const fmt = (n: number) => n.toLocaleString("es-AR");
const secs = (ms: number) => (ms / 1000).toFixed(1).replace(".", ",");

/** Small deterministic PRNG, so every run builds the same feed. */
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Appends text to a file through a ~1 MB buffer, so generating gigabytes never holds them. */
class FileSink {
  private fd: number;
  private buffer = "";
  bytes = 0;
  constructor(path: string) {
    this.fd = openSync(path, "w");
  }
  write(text: string) {
    this.buffer += text;
    if (this.buffer.length >= 1 << 20) this.flush();
  }
  flush() {
    if (this.buffer.length === 0) return;
    this.bytes += writeSync(this.fd, this.buffer);
    this.buffer = "";
  }
  close() {
    this.flush();
    closeSync(this.fd);
  }
}

interface FeedShape {
  rows: number;
  trips: number;
  routes: number;
  stops: number;
  patterns: number;
  shapePoints: number;
  bytes: number;
}

function generateFeed(dir: string, targetRows: number): FeedShape {
  mkdirSync(dir, { recursive: true });
  const rnd = mulberry32(20260109);
  const stopCount = Math.min(40_000, Math.max(200, Math.round(targetRows / 100)));
  const avgLength = 40;
  const routeCount = Math.min(1052, Math.max(10, Math.round(targetRows / avgLength / 80)));
  const patternCount = routeCount * 2;

  const open = (name: string, header: string) => {
    const sink = new FileSink(join(dir, `${name}.txt`));
    sink.write(`${header}\n`);
    return sink;
  };

  const agency = open("agency", "agency_id,agency_name,agency_url,agency_timezone");
  for (let i = 0; i < 3; i++) agency.write(`ag${i},Empresa ${i},https://empresa${i}.example,America/Argentina/Buenos_Aires\n`);
  agency.close();

  const routes = open("routes", "route_id,agency_id,route_short_name,route_long_name,route_type,route_color,route_text_color");
  for (let r = 0; r < routeCount; r++) {
    routes.write(`L${r + 1},ag${r % 3},${r + 1},Línea ${r + 1} - Cabecera A / Cabecera B,3,${((r * 2654435) % 0xffffff).toString(16).padStart(6, "0")},ffffff\n`);
  }
  routes.close();

  const stops = open("stops", "stop_id,stop_name,stop_lat,stop_lon,location_type");
  for (let s = 0; s < stopCount; s++) {
    const lat = (-34.8 + rnd() * 0.3).toFixed(6);
    const lon = (-58.7 + rnd() * 0.4).toFixed(6);
    stops.write(`P${s},"Parada ${s}, esquina ${Math.floor(rnd() * 9000)}",${lat},${lon},0\n`);
  }
  stops.close();

  // One stop sequence per route direction; trips of that direction reuse it.
  const patterns = Array.from({ length: patternCount }, (_, p) => {
    const length = 20 + Math.floor(rnd() * 41);
    const offset = Math.floor(rnd() * stopCount);
    const stride = 1 + 2 * Math.floor(rnd() * 20); // odd, so a sequence never repeats a stop
    return { route: Math.floor(p / 2), direction: p % 2, length, offset, stride };
  });
  const avgPatternLength = patterns.reduce((sum, p) => sum + p.length, 0) / patternCount;
  const tripsPerPattern = Math.max(1, Math.ceil(targetRows / avgPatternLength / patternCount));
  const services = ["LAB", "SAB", "DOM"];

  const shapes = open("shapes", "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence");
  let shapePoints = 0;
  for (let p = 0; p < patternCount; p++) {
    const pat = patterns[p];
    const points = pat.length * 3;
    for (let i = 0; i < points; i++) {
      const s = (pat.offset + Math.floor(i / 3) * pat.stride) % stopCount;
      // Cheap deterministic coordinates near the stop; shapes only need to be plausible.
      const lat = (-34.8 + ((s * 7919) % 3000) / 10000 + (i % 3) * 0.0001).toFixed(6);
      const lon = (-58.7 + ((s * 104729) % 4000) / 10000 + (i % 3) * 0.0001).toFixed(6);
      shapes.write(`S${pat.route + 1}-${pat.direction},${lat},${lon},${i + 1}\n`);
      shapePoints++;
    }
  }
  shapes.close();

  const trips = open("trips", "route_id,service_id,trip_id,trip_headsign,direction_id,shape_id");
  const stopTimes = open("stop_times", "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type");
  let rows = 0;
  let tripTotal = 0;
  for (let k = 0; rows < targetRows; k++) {
    for (let p = 0; p < patternCount && rows < targetRows; p++) {
      const pat = patterns[p];
      const tripId = `L${pat.route + 1}-${pat.direction}-${k}`;
      trips.write(
        `L${pat.route + 1},${services[(k + p) % 3]},${tripId},Cabecera ${pat.direction === 0 ? "B" : "A"},${pat.direction},S${pat.route + 1}-${pat.direction}\n`,
      );
      tripTotal++;
      const start = 4 * 3600 + Math.floor((k / tripsPerPattern) * 19 * 3600) + (p % 60) * 20;
      for (let i = 0; i < pat.length; i++) {
        const t = formatGtfsTime(start + i * 55);
        const s = (pat.offset + i * pat.stride) % stopCount;
        stopTimes.write(`${tripId},${t},${t},P${s},${i + 1},0,0\n`);
        rows++;
      }
    }
  }
  trips.close();
  stopTimes.close();

  let bytes = 0;
  for (const name of readdirSync(dir)) bytes += statSync(join(dir, name)).size;
  return { rows, trips: tripTotal, routes: routeCount, stops: stopCount, patterns: patternCount, shapePoints, bytes };
}

/** The region the benchmark ingests: the real AMBA connector, pointed at the synthetic feed. */
async function benchConnector(): Promise<RegionConnector> {
  const { CONNECTORS } = await import("../src/lib/connectors");
  return { ...CONNECTORS.amba, feeds: [{ id: "bench", dir: "bench" }], sampleFeeds: [] };
}

async function runIngest(root: string) {
  const { ingestRegion } = await import("../src/lib/gtfs/pipeline");
  const connector = await benchConnector();
  let peakHeap = 0;
  const sampler = setInterval(() => {
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }, 50);
  const started = performance.now();
  const phases: [string, number][] = [];
  const report = await ingestRegion(connector, {
    gtfsRoot: join(root, "gtfs"),
    outRoot: join(root, "out"),
    onProgress: (message) => phases.push([message, performance.now() - started]),
  });
  const elapsedMs = performance.now() - started;
  clearInterval(sampler);
  peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  const out = join(root, "out", connector.id);
  const dirBytes = (d: string) => readdirSync(d).reduce((sum, n) => sum + statSync(join(d, n)).size, 0);
  const result = {
    elapsedMs,
    // ru_maxrss: peak resident set size of this process, in KB.
    maxRssMb: mb(process.resourceUsage().maxRSS * 1024),
    peakHeapUsedMb: mb(peakHeap),
    heapLimitMb: mb(getHeapStatistics().heap_size_limit),
    networkMb: mb(statSync(join(out, "network.json")).size),
    routingMb: mb(statSync(join(out, "routing.json")).size),
    departureFiles: readdirSync(join(out, "departures")).length,
    departuresMb: mb(dirBytes(join(out, "departures"))),
    routes: report.routes,
    stops: report.stops,
    validity: report.validity,
    phases,
  };
  console.log(`${RESULT_MARKER}${JSON.stringify(result)}`);
}

function child(args: string[]) {
  // Same Node flags and loader as this process (and no heap override), pointed at this script.
  const res = spawnSync(process.execPath, [...process.execArgv, process.argv[1], ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 1 << 28,
  });
  return res;
}

async function main() {
  const args = process.argv.slice(2);

  if (args[0] === "--generate") {
    const shape = generateFeed(join(args[1], "gtfs", "bench"), Number(args[2]));
    console.log(`${RESULT_MARKER}${JSON.stringify(shape)}`);
    return;
  }
  if (args[0] === "--ingest") {
    await runIngest(args[1]);
    return;
  }

  const keep = args.includes("--keep");
  const rows = Number(args.find((a) => /^\d[\d_]*$/.test(a))?.replace(/_/g, "") ?? DEFAULT_ROWS);
  const root = join(process.env.BENCH_DIR ?? join(tmpdir(), "transito-bench"), `rows-${rows}`);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(root, { recursive: true });

  console.log(`Benchmark de ingesta GTFS sintético (${fmt(rows)} filas de stop_times)`);
  console.log(`Directorio de trabajo: ${root}`);
  console.log(`Heap de Node por defecto: ${mb(getHeapStatistics().heap_size_limit).toFixed(0)} MB`);

  const parse = (stdout: string) => JSON.parse(stdout.split("\n").find((l) => l.startsWith(RESULT_MARKER))!.slice(RESULT_MARKER.length));

  const g0 = performance.now();
  const gen = child(["--generate", root, String(rows)]);
  if (gen.status !== 0) throw new Error("falló la generación del feed sintético");
  const shape: FeedShape = parse(gen.stdout);
  const genSeconds = secs(performance.now() - g0);
  console.log(
    `Feed: ${fmt(shape.rows)} filas de stop_times, ${fmt(shape.trips)} viajes, ${fmt(shape.routes)} rutas, ` +
      `${fmt(shape.stops)} paradas, ${fmt(shape.shapePoints)} puntos de shape, ${mb(shape.bytes).toFixed(0)} MB en disco ` +
      `(generado en ${genSeconds} s)`,
  );

  const ing = child(["--ingest", root]);
  if (ing.status !== 0 || !ing.stdout.includes(RESULT_MARKER)) {
    console.log(`La ingesta terminó con error (código ${ing.status}, señal ${ing.signal ?? "ninguna"}).`);
    if (!keep) rmSync(root, { recursive: true, force: true });
    process.exitCode = 1;
    return;
  }
  const r = parse(ing.stdout);
  console.log(`Ingesta: ${secs(r.elapsedMs)} s | RSS máximo: ${r.maxRssMb.toFixed(0)} MB | heap usado máximo (muestreado): ${r.peakHeapUsedMb.toFixed(0)} MB`);
  console.log(
    `Salida: network.json ${r.networkMb.toFixed(1)} MB, routing.json ${r.routingMb.toFixed(1)} MB, ` +
      `${fmt(r.departureFiles)} archivos de salidas (${r.departuresMb.toFixed(1)} MB); ${fmt(r.routes)} rutas, ${fmt(r.stops)} paradas`,
  );
  console.log(`Vigencia resultante: ${JSON.stringify(r.validity)}`);
  for (const [message, at] of r.phases as [string, number][]) console.log(`  ${secs(at).padStart(6)} s  ${message}`);

  if (!keep && existsSync(root)) rmSync(root, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
