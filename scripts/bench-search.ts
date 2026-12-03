// Search benchmark: builds the search index from a region's network.json, the way the Web
// Worker does, and measures how long each query takes while someone types.
//
//   node --import tsx scripts/bench-search.ts [region] [rounds]   (default: amba, 20 rounds)
//
// Reads public/data/<region>/network.json, so run `npm run gtfs:ingest` first (with the real
// feeds in data/gtfs it measures the real network). The target is under 50 ms per query.
//
// One-character queries are answered in two phases (src/lib/search/phases.ts): the quick
// exact-term answer is measured on its own, and so is the complete one that follows the pause.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeNetwork } from "../src/lib/model/network-file";
import type { Mode } from "../src/lib/model/types";
import { createIndex, search, toSearchDocs } from "../src/lib/search";
import { FULL_SEARCH_PAUSE_MS, isShortQuery } from "../src/lib/search/phases";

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

const short = prefixes.filter((q) => isShortQuery(q.text));

// Warm-up round: the first queries pay for JIT compilation.
for (const q of prefixes) search(index, q.text, { modes: q.modes });
for (const q of short) search(index, q.text, { modes: q.modes, exact: true });

const time = (run: () => unknown) => {
  const start = performance.now();
  run();
  return performance.now() - start;
};
const stats = (times: number[]) => {
  const sorted = [...times].sort((a, b) => a - b);
  return { p50: percentile(sorted, 50), p95: percentile(sorted, 95), max: sorted[sorted.length - 1] };
};
const line = ({ p50, p95, max }: ReturnType<typeof stats>) => `p50 ${ms(p50)} ms · p95 ${ms(p95)} ms · máx ${ms(max)} ms`;

const all: number[] = [];
// What the person sees first: the quick answer for short queries, the complete one otherwise.
const first: number[] = [];
const shortQuick: number[] = [];
const shortFull: number[] = [];
const perQuery = new Map<string, number[]>();
const perShortQuick = new Map<string, number[]>();
for (let round = 0; round < rounds; round++) {
  for (const q of prefixes) {
    const key = q.modes ? `${q.text} [${q.modes.join(",")}]` : q.text;
    const elapsed = time(() => search(index, q.text, { modes: q.modes }));
    all.push(elapsed);
    perQuery.set(key, [...(perQuery.get(key) ?? []), elapsed]);
    if (!isShortQuery(q.text)) {
      first.push(elapsed);
      continue;
    }
    shortFull.push(elapsed);
    const quick = time(() => search(index, q.text, { modes: q.modes, exact: true }));
    shortQuick.push(quick);
    first.push(quick);
    perShortQuick.set(key, [...(perShortQuick.get(key) ?? []), quick]);
  }
}

const { p95 } = stats(all);
console.log(`${all.length} consultas completas (${prefixes.length} prefijos × ${rounds} rondas): ${line(stats(all))}`);
const firstStats = stats(first);
console.log(`Primera respuesta (la rápida en las de 1 carácter): ${line(firstStats)}`);
if (short.length) {
  const fullStats = stats(shortFull);
  console.log(`Consultas de 1 carácter (${short.length} × ${rounds} rondas):`);
  console.log(`  fase 1, término exacto: ${line(stats(shortQuick))}`);
  console.log(`  fase 2, completa:       ${line(fullStats)}`);
  for (const [query, times] of [...perShortQuick.entries()].sort()) {
    const full = stats(perQuery.get(query) ?? []);
    console.log(`  "${query}": fase 1 ${line(stats(times))} · completa p95 ${ms(full.p95)} ms`);
  }
  // The complete search of a short query starts after the pause and cannot be interrupted: a
  // second key pressed while it runs waits for it. That happens when the gap between the first
  // and the second key falls between the pause and the pause plus the search.
  const slowestFull = Math.max(...[...perShortQuick.keys()].map((q) => stats(perQuery.get(q) ?? []).p95));
  console.log(`La segunda tecla espera la fase 2 si llega en esta ventana (fase 2 más lenta, p95: ${ms(slowestFull)} ms):`);
  for (const pause of [100, 150, 200, FULL_SEARCH_PAUSE_MS].filter((v, i, list) => list.indexOf(v) === i).sort((x, y) => x - y)) {
    const mark = pause === FULL_SEARCH_PAUSE_MS ? " (en uso)" : "";
    console.log(`  pausa ${pause} ms${mark}: entre ${pause} y ${Math.round(pause + slowestFull)} ms después de la primera, hasta ${ms(slowestFull)} ms de espera`);
  }
}

const slowest = [...perQuery.entries()]
  .map(([query, times]) => ({ query, p95: percentile([...times].sort((a, b) => a - b), 95) }))
  .sort((a, b) => b.p95 - a.p95)
  .slice(0, 5);
console.log("Las más lentas (p95):");
for (const { query, p95: q95 } of slowest) console.log(`  "${query}": ${ms(q95)} ms`);

const ok = p95 < TARGET_MS && firstStats.p95 < TARGET_MS;
console.log(
  ok
    ? `OK: p95 debajo de ${TARGET_MS} ms`
    : `FUERA DEL OBJETIVO: p95 ${ms(p95)} ms (completa) / ${ms(firstStats.p95)} ms (primera respuesta), objetivo < ${TARGET_MS} ms`,
);
process.exitCode = ok ? 0 : 1;
