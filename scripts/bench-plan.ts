// Route planner benchmark: loads a region's routing.json and network.json the way the routing
// worker does and times planJourneysAt end to end (service days, RAPTOR, result) per query.
//
//   node --import tsx scripts/bench-plan.ts [region] [rounds] [dataDir]   (default: amba, 15 rounds, public/data)
//
// Run `npm run gtfs:ingest` first so public/data holds the real network (with the feeds in
// data/gtfs); `npm test` rewrites it with the samples. The queries use stops of the real AMBA
// feeds: on another region, or on the samples, the ones whose stops are missing are skipped.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeNetwork } from "../src/lib/model/network-file";
import { createEngine } from "../src/lib/routing/engine";
import type { PackedRoutingBundle } from "../src/lib/routing/types";
import { DEFAULT_TIME_ZONE, formatClock, zonedTimeToMs } from "../src/lib/schedule/time";

interface Query {
  label: string;
  from: string;
  to: string;
  /** Wall-clock time in the agency's zone. */
  at: { year: number; month: number; day: number; hour: number; minute?: number };
  /** Only ride routes whose id starts with one of these, e.g. the trains. */
  routes?: string[];
}

// Wednesday 2 December 2026 (weekday timetable) and the small hours of Thursday the 3rd.
const wed = (hour: number, minute = 0) => ({ year: 2026, month: 12, day: 2, hour, minute });
const thu = (hour: number, minute = 0) => ({ year: 2026, month: 12, day: 3, hour, minute });
const LA_PLATA = "amba:trenes:217";
const CONSTITUCION = "amba:trenes:93";
const TIGRE = "amba:trenes:389";
const PLAZA_DE_MAYO = "amba:subte:1076";
const RETIRO_SUBTE = "amba:subte:1102";
const RETIRO_MITRE = "amba:trenes:332";
const EZEIZA_BUS = "amba:colectivos:6840112090";
const QUILMES_BUS = "amba:colectivos:6658102140";
const PILAR_BUS = "amba:colectivos:6805106486";

const QUERIES: Query[] = [
  { label: "La Plata → Constitución 08:00", from: LA_PLATA, to: CONSTITUCION, at: wed(8) },
  { label: "La Plata → Constitución 23:30", from: LA_PLATA, to: CONSTITUCION, at: wed(23, 30) },
  { label: "La Plata → Constitución 00:30", from: LA_PLATA, to: CONSTITUCION, at: thu(0, 30) },
  // Trains only: the last one has left, so the answer is the first trains of the next day.
  { label: "La Plata → Constitución 23:30 (trenes)", from: LA_PLATA, to: CONSTITUCION, at: wed(23, 30), routes: ["amba:trenes:"] },
  // Trains and subte: the 22:17 Roca waits the night for the first C, so the planner also looks
  // for the journey that leaves in the morning (a second run).
  { label: "La Plata → Retiro 22:00 (trenes y subte)", from: LA_PLATA, to: RETIRO_SUBTE, at: wed(22), routes: ["amba:trenes:", "amba:subte:"] },
  { label: "Tigre → Plaza de Mayo 08:00", from: TIGRE, to: PLAZA_DE_MAYO, at: wed(8) },
  { label: "Tigre → Plaza de Mayo 23:30", from: TIGRE, to: PLAZA_DE_MAYO, at: wed(23, 30) },
  { label: "Retiro → Ezeiza (colectivo) 18:30", from: RETIRO_MITRE, to: EZEIZA_BUS, at: wed(18, 30) },
  { label: "Retiro → Ezeiza (colectivo) 00:30", from: RETIRO_MITRE, to: EZEIZA_BUS, at: thu(0, 30) },
  { label: "Quilmes → Pilar (colectivos) 08:00", from: QUILMES_BUS, to: PILAR_BUS, at: wed(8) },
  { label: "Quilmes → Pilar (colectivos) 23:30", from: QUILMES_BUS, to: PILAR_BUS, at: wed(23, 30) },
];

const region = process.argv[2] ?? "amba";
const rounds = Number(process.argv[3] ?? 15);
const dir = join(process.argv[4] ?? join(process.cwd(), "public", "data"), region);

const ms = (n: number) => n.toFixed(1).replace(".", ",");
const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

let start = performance.now();
const network = decodeNetwork(JSON.parse(readFileSync(join(dir, "network.json"), "utf8")));
const routing = JSON.parse(readFileSync(join(dir, "routing.json"), "utf8")) as PackedRoutingBundle;
const loadMs = performance.now() - start;
start = performance.now();
const engine = createEngine(routing, { calendars: network.calendars, calendarDates: network.calendarDates });
const buildMs = performance.now() - start;
const timeZone = network.agencies[0]?.timezone ?? DEFAULT_TIME_ZONE;

const stopIds = new Set(routing.stopIds);
const queries = QUERIES.filter((q) => stopIds.has(q.from) && stopIds.has(q.to));
console.log(`Región ${region}: ${routing.stopIds.length} paradas, ${routing.patterns.length} patrones`);
console.log(`Leer los JSON: ${ms(loadMs)} ms · armar el router: ${ms(buildMs)} ms · ${rounds} vueltas`);
if (queries.length < QUERIES.length) console.log(`Sin las paradas de ${QUERIES.length - queries.length} consultas: se saltean.`);

const routesOf = (prefixes: string[]) =>
  network.routes.filter((r) => prefixes.some((prefix) => r.id.startsWith(prefix))).map((r) => r.id);
const request = (q: Query) => ({
  from: q.from,
  to: q.to,
  allowedRoutes: q.routes ? routesOf(q.routes) : undefined,
  departureMs: zonedTimeToMs(q.at, timeZone),
  timeZone,
});

// Warm-up round: the first queries pay for JIT compilation.
for (const q of queries) engine.plan(request(q));

// Queries take turns inside each round, so a burst of load on the machine hits all of them alike.
const times = queries.map((): number[] => []);
for (let r = 0; r < rounds; r++) {
  queries.forEach((q, i) => {
    const req = request(q);
    const t = performance.now();
    engine.plan(req);
    times[i].push(performance.now() - t);
  });
}

const width = Math.max(...queries.map((q) => q.label.length));
console.log(`\n${"consulta".padEnd(width)}  mediana     p95  resultado`);
queries.forEach((q, i) => {
  const sorted = [...times[i]].sort((a, b) => a - b);
  const result = engine.plan(request(q));
  const summary = result.journeys
    .map((j) => `${j.transfers}c→${formatClock(result.dayStart + j.arrive * 1000, timeZone)}`)
    .join(" ");
  const flag = result.nextDay ? " (día siguiente)" : "";
  console.log(
    `${q.label.padEnd(width)}  ${ms(percentile(sorted, 50)).padStart(7)}  ${ms(percentile(sorted, 95)).padStart(6)}  ${summary || "ninguno"}${flag}`,
  );
});
