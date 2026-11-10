import type { Journey, Leg, PlanQuery, Router, RoutingBundle } from "./types";

const INF = Number.POSITIVE_INFINITY;
const WALK_SPEED_MS = 1.2; // metres per second
const MAX_WALK_M = 400;
/** Buffer to change vehicles; not applied at the origin. */
const MIN_TRANSFER_S = 60;
const CELL_DEG = 0.005; // ~500 m, so a 400 m radius only touches neighbouring cells

function haversine([lon1, lat1]: [number, number], [lon2, lat2]: [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

/** Walking links between nearby stops, found through a coarse grid so it scales past the sample data. */
function buildFootpaths(coords: [number, number][]): { to: number; seconds: number }[][] {
  const cell = (c: [number, number]) => [Math.floor(c[0] / CELL_DEG), Math.floor(c[1] / CELL_DEG)] as const;
  const grid = new Map<string, number[]>();
  coords.forEach((c, i) => {
    const [x, y] = cell(c);
    const key = `${x},${y}`;
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  });
  return coords.map((c, i) => {
    const [x, y] = cell(c);
    const out: { to: number; seconds: number }[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(`${x + dx},${y + dy}`) ?? []) {
          if (j === i) continue;
          const d = haversine(c, coords[j]);
          if (d <= MAX_WALK_M) out.push({ to: j, seconds: Math.ceil(d / WALK_SPEED_MS) });
        }
      }
    }
    return out;
  });
}

type Parent =
  | { kind: "ride"; pattern: number; trip: number; boardPos: number; alightPos: number }
  | { kind: "walk"; from: number };

/**
 * RAPTOR (Round-bAsed Public Transit Optimized Router). Each round adds one
 * vehicle, so the result is the Pareto set of (arrival time, transfers).
 *
 * A `plan` call works on a single timeline, the seconds since the start of one service
 * day (times may run past 86400), and only boards trips of `q.services`. On its own it
 * therefore misses trips of the previous evening that run past 24:00. Callers that want
 * them use `planAcrossServiceDays` (plan-day.ts), which plans once more on the previous
 * day's services and merges the two result sets. Even then, an itinerary that rides one of
 * yesterday's trips and transfers to one of today's is not found: each run sees one day.
 */
export function createRouter(bundle: RoutingBundle): Router {
  const stopIndex = new Map(bundle.stopIds.map((id, i) => [id, i]));
  const footpaths = buildFootpaths(bundle.stopCoords);
  const patternsAt: { pattern: number; pos: number }[][] = bundle.stopIds.map(() => []);
  bundle.patterns.forEach((p, pi) => p.stops.forEach((s, pos) => patternsAt[s].push({ pattern: pi, pos })));

  function plan(q: PlanQuery): Journey[] {
    const from = stopIndex.get(q.from);
    const to = stopIndex.get(q.to);
    if (from === undefined || to === undefined || from === to) return [];
    const maxRounds = (q.maxTransfers ?? 3) + 1;
    const n = bundle.stopIds.length;

    const tau: Float64Array[] = [new Float64Array(n).fill(INF)];
    const parent: (Parent | undefined)[][] = [new Array(n)];
    const best = new Float64Array(n).fill(INF);
    tau[0][from] = best[from] = q.departAt;

    // Round 0: walk from the origin.
    const walk = (k: number, sources: Iterable<number>) => {
      const improved: number[] = [];
      for (const p of [...sources]) {
        for (const { to: t, seconds } of footpaths[p]) {
          const arr = tau[k][p] + seconds;
          if (arr < best[t] && arr < best[to]) {
            tau[k][t] = best[t] = arr;
            parent[k][t] = { kind: "walk", from: p };
            improved.push(t);
          }
        }
      }
      return improved;
    };
    let marked = new Set<number>([from, ...walk(0, [from])]);

    for (let k = 1; k <= maxRounds && marked.size > 0; k++) {
      tau.push(Float64Array.from(tau[k - 1]));
      parent.push(new Array(n));

      const queue = new Map<number, number>();
      for (const p of marked) {
        for (const { pattern, pos } of patternsAt[p]) {
          if (q.allowedRoutes && !q.allowedRoutes.has(bundle.patterns[pattern].routeId)) continue;
          const prev = queue.get(pattern);
          if (prev === undefined || pos < prev) queue.set(pattern, pos);
        }
      }

      const rideMarked = new Set<number>();
      for (const [pi, startPos] of queue) {
        const pattern = bundle.patterns[pi];
        let trip = -1;
        let boardPos = -1;
        for (let pos = startPos; pos < pattern.stops.length; pos++) {
          const stop = pattern.stops[pos];
          if (trip >= 0) {
            const arr = pattern.trips[trip].times[pos];
            if (arr < Math.min(best[stop], best[to])) {
              tau[k][stop] = best[stop] = arr;
              parent[k][stop] = { kind: "ride", pattern: pi, trip, boardPos, alightPos: pos };
              rideMarked.add(stop);
            }
          }
          const ready = tau[k - 1][stop] + (k > 1 && stop !== from ? MIN_TRANSFER_S : 0);
          if (ready < INF && (trip < 0 || ready <= pattern.trips[trip].times[pos])) {
            const next = earliestTrip(bundle, pi, pos, ready, q.services);
            if (next >= 0 && (trip < 0 || next < trip)) {
              trip = next;
              boardPos = pos;
            }
          }
        }
      }
      marked = new Set([...rideMarked, ...walk(k, rideMarked)]);
    }

    // One journey per round that improves the arrival time at the destination.
    const journeys: Journey[] = [];
    let bestArrival = INF;
    for (let k = 1; k < tau.length; k++) {
      if (tau[k][to] < bestArrival) {
        bestArrival = tau[k][to];
        const legs = reconstruct(k, to);
        if (legs) journeys.push({ depart: q.departAt, arrive: tau[k][to], transfers: k - 1, legs });
      }
    }
    return journeys;

    function reconstruct(round: number, target: number): Leg[] | null {
      const legs: Leg[] = [];
      let k = round;
      let stop = target;
      while (stop !== from) {
        // A stop untouched in round k keeps its earlier-round parent.
        while (k > 0 && !parent[k][stop]) k--;
        const par = parent[k][stop];
        if (!par) return null;
        if (par.kind === "walk") {
          legs.push({
            type: "walk",
            fromStop: bundle.stopIds[par.from],
            toStop: bundle.stopIds[stop],
            depart: tau[k][par.from],
            arrive: tau[k][stop],
          });
          stop = par.from;
        } else {
          const pat = bundle.patterns[par.pattern];
          const times = pat.trips[par.trip].times;
          legs.push({
            type: "ride",
            routeId: pat.routeId,
            fromStop: bundle.stopIds[pat.stops[par.boardPos]],
            toStop: bundle.stopIds[stop],
            depart: times[par.boardPos],
            arrive: times[par.alightPos],
          });
          stop = pat.stops[par.boardPos];
          k--;
        }
      }
      return legs.reverse();
    }
  }

  return { plan };
}

/** Index of the earliest trip leaving `pos` at or after `time` on an active service, or -1. */
function earliestTrip(bundle: RoutingBundle, patternIdx: number, pos: number, time: number, services: Set<string>): number {
  const trips = bundle.patterns[patternIdx].trips;
  let lo = 0;
  let hi = trips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (trips[mid].times[pos] < time) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < trips.length; i++) if (services.has(trips[i].serviceId)) return i;
  return -1;
}
