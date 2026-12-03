// Search benchmark: builds the search index from a region's network.json, the way the Web
// Worker does, and measures how long each query takes while someone types.
//
//   node --import tsx scripts/bench-search.ts [region] [rounds]   (default: amba, 20 rounds)
//
// Reads public/data/<region>/network.json, so run `npm run gtfs:ingest` first (with the real
// feeds in data/gtfs it measures the real network). The target is under 50 ms per query.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeNetwork } from "../src/lib/model/network-file";
import type { Mode } from "../src/lib/model/types";
import { createIndex, search, toSearchDocs } from "../src/lib/search";

const TARGET_MS = 50;

/** What people type, letter by letter: every prefix of each query is measured. */
const QUERIES: { text: string; modes?: Mode[] }[] = [
  { text: "constitucion" },
  { text: "retiro" },
  { text: "plaza de mayo" },
  { text: "la plata" },
  { text: "av corrientes" },
  { text: "60" },
  { text: "152" },
  { text: "sarmiento" },
  { text: "constitusion" }, // typo: fuzzy match
  { text: "once", modes: ["subte", "tren"] },
];

const region = process.argv[2] ?? "amba";
const rounds = Number(process.argv[3] ?? 20);

const ms = (n: number) => n.toFixed(2).replace(".", ",");
const percentile = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];

const file = join(process.cwd(), "public", "data", region, "network.json");
let t = performance.now();
const bundle = decodeNetwork(JSON.parse(readFileSync(file, "utf8")));
const loadMs = performance.now() - t;

t = performance.now();
const docs = toSearchDocs(bundle);
const index = createIndex(docs);
const indexMs = performance.now() - t;

console.log(`Región ${region}: ${bundle.stops.length} paradas, ${bundle.routes.length} líneas, ${docs.length} documentos`);
console.log(`Leer y decodificar network.json: ${ms(loadMs)} ms · armar el índice: ${ms(indexMs)} ms`);

const prefixes = QUERIES.flatMap(({ text, modes }) =>
  Array.from({ length: text.length }, (_, i) => ({ text: text.slice(0, i + 1), modes })),
).filter((q) => q.text.trim());

// Warm-up round: the first queries pay for JIT compilation.
for (const q of prefixes) search(index, q.text, { modes: q.modes });

const all: number[] = [];
const perQuery = new Map<string, number[]>();
for (let round = 0; round < rounds; round++) {
  for (const q of prefixes) {
    const start = performance.now();
    search(index, q.text, { modes: q.modes });
    const elapsed = performance.now() - start;
    all.push(elapsed);
    const key = q.modes ? `${q.text} [${q.modes.join(",")}]` : q.text;
    perQuery.set(key, [...(perQuery.get(key) ?? []), elapsed]);
  }
}

all.sort((a, b) => a - b);
const p50 = percentile(all, 50);
const p95 = percentile(all, 95);
const max = all[all.length - 1];
console.log(`${all.length} consultas (${prefixes.length} prefijos × ${rounds} rondas): p50 ${ms(p50)} ms · p95 ${ms(p95)} ms · máx ${ms(max)} ms`);

const slowest = [...perQuery.entries()]
  .map(([query, times]) => ({ query, p95: percentile([...times].sort((a, b) => a - b), 95) }))
  .sort((a, b) => b.p95 - a.p95)
  .slice(0, 5);
console.log("Las más lentas (p95):");
for (const { query, p95: q95 } of slowest) console.log(`  "${query}": ${ms(q95)} ms`);

const ok = p95 < TARGET_MS;
console.log(ok ? `OK: p95 debajo de ${TARGET_MS} ms` : `FUERA DEL OBJETIVO: p95 ${ms(p95)} ms ≥ ${TARGET_MS} ms`);
process.exitCode = ok ? 0 : 1;
