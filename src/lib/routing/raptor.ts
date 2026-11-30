import type { Journey, Leg, PackedRoutingBundle, PlanQuery, Router, RoutingBundle } from "./types";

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

/** Walking links between nearby stops, as adjacency lists packed in typed arrays. */
interface Footpaths {
  /** The links of stop i are entries [start[i], start[i + 1]). */
  start: Int32Array;
  to: Int32Array;
  seconds: Int32Array;
}

/** Found through a coarse grid so it scales to tens of thousands of stops. */
function buildFootpaths(coords: [number, number][]): Footpaths {
  const cell = (c: [number, number]) => [Math.floor(c[0] / CELL_DEG), Math.floor(c[1] / CELL_DEG)] as const;
  const grid = new Map<string, number[]>();
  coords.forEach((c, i) => {
    const [x, y] = cell(c);
    const key = `${x},${y}`;
    const list = grid.get(key);
    if (list) list.push(i);
    else grid.set(key, [i]);
  });
  const start = new Int32Array(coords.length + 1);
  const to: number[] = [];
  const seconds: number[] = [];
  coords.forEach((c, i) => {
    start[i] = to.length;
    const [x, y] = cell(c);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(`${x + dx},${y + dy}`) ?? []) {
          if (j === i) continue;
          const d = haversine(c, coords[j]);
          if (d <= MAX_WALK_M) {
            to.push(j);
            seconds.push(Math.ceil(d / WALK_SPEED_MS));
          }
        }
      }
    }
  });
  start[coords.length] = to.length;
  return { start, to: Int32Array.from(to), seconds: Int32Array.from(seconds) };
}

/**
 * A pattern ready for scanning. A trip's departure from position `pos` is
 * `first[trip] + profiles[profile[trip]][pos]`; the times are never spelled out per trip.
 */
interface CompiledPattern {
  routeId: string;
  stops: Int32Array;
  profiles: Int32Array[];
  /** Per trip, sorted by first departure. */
  first: Int32Array;
  profile: Int32Array;
  service: Int32Array;
}

interface CompiledNetwork {
  stopIds: string[];
  stopCoords: [number, number][];
  services: string[];
  patterns: CompiledPattern[];
}

function compilePacked(bundle: PackedRoutingBundle): CompiledNetwork {
  return {
    stopIds: bundle.stopIds,
    stopCoords: bundle.stopCoords,
    services: bundle.services,
    patterns: bundle.patterns.map((p) => {
      const count = p.trips.length / 3;
      const first = new Int32Array(count);
      const profile = new Int32Array(count);
      const service = new Int32Array(count);
      let time = 0;
      for (let t = 0; t < count; t++) {
        time += p.trips[3 * t];
        first[t] = time;
        profile[t] = p.trips[3 * t + 1];
        service[t] = p.trips[3 * t + 2];
      }
      return {
        routeId: p.routeId,
        stops: Int32Array.from(p.stops),
        profiles: p.profiles.map((offsets) => Int32Array.from(offsets)),
        first,
        profile,
        service,
      };
    }),
  };
}

function compileExpanded(bundle: RoutingBundle): CompiledNetwork {
  const services: string[] = [];
  const serviceIndex = new Map<string, number>();
  return {
    stopIds: bundle.stopIds,
    stopCoords: bundle.stopCoords,
    services,
    patterns: bundle.patterns.map((p) => {
      const count = p.trips.length;
      const first = new Int32Array(count);
      const service = new Int32Array(count);
      const profile = new Int32Array(count);
      const profiles: Int32Array[] = [];
      const profileIndex = new Map<string, number>();
      p.trips.forEach((trip, t) => {
        let s = serviceIndex.get(trip.serviceId);
        if (s === undefined) serviceIndex.set(trip.serviceId, (s = services.push(trip.serviceId) - 1));
        const offsets = trip.times.map((time) => time - trip.times[0]);
        const key = offsets.join(",");
        let k = profileIndex.get(key);
        if (k === undefined) profileIndex.set(key, (k = profiles.push(Int32Array.from(offsets)) - 1));
        first[t] = trip.times[0];
        service[t] = s;
        profile[t] = k;
      });
      return { routeId: p.routeId, stops: Int32Array.from(p.stops), profiles, first, profile, service };
    }),
  };
}

/**
 * The pattern cut into patterns whose trips never overtake each other. RAPTOR scans a
 * pattern assuming that a trip leaving a stop earlier also reaches every later stop earlier;
 * real feeds break that (an express that leaves after a local and passes it), and the scan
 * would then board a trip that already left. Each trip, in order of first departure, joins
 * the first group whose last trip it never overtakes, or starts a new one.
 */
function splitOvertaking(pattern: CompiledPattern): CompiledPattern[] {
  const { profiles } = pattern;
  // How much later than a trip on profile `a` one on profile `b` must start to stay behind it everywhere.
  const gap = new Map<number, number>();
  const minGap = (a: number, b: number) => {
    const key = a * profiles.length + b;
    let g = gap.get(key);
    if (g === undefined) {
      g = Number.NEGATIVE_INFINITY;
      for (let pos = 0; pos < pattern.stops.length; pos++) g = Math.max(g, profiles[a][pos] - profiles[b][pos]);
      gap.set(key, g);
    }
    return g;
  };

  const groups: number[][] = [];
  const count = pattern.first.length;
  for (let t = 0; t < count; t++) {
    const group = groups.find((g) => {
      const last = g[g.length - 1];
      return pattern.first[t] - pattern.first[last] >= minGap(pattern.profile[last], pattern.profile[t]);
    });
    if (group) group.push(t);
    else groups.push([t]);
  }
  if (groups.length === 1) return [pattern];
  return groups.map((trips) => ({
    ...pattern,
    first: Int32Array.from(trips, (t) => pattern.first[t]),
    profile: Int32Array.from(trips, (t) => pattern.profile[t]),
    service: Int32Array.from(trips, (t) => pattern.service[t]),
  }));
}

const isPacked = (bundle: RoutingBundle | PackedRoutingBundle): bundle is PackedRoutingBundle =>
  (bundle as PackedRoutingBundle).version === 2;

const departure = (p: CompiledPattern, trip: number, pos: number) => p.first[trip] + p.profiles[p.profile[trip]][pos];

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
export function createRouter(input: RoutingBundle | PackedRoutingBundle): Router {
  const compiled = isPacked(input) ? compilePacked(input) : compileExpanded(input);
  const bundle = { ...compiled, patterns: compiled.patterns.flatMap(splitOvertaking) };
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
    const active = Uint8Array.from(bundle.services, (id) => (q.services.has(id) ? 1 : 0));

    const tau: Float64Array[] = [new Float64Array(n).fill(INF)];
    const parent: (Parent | undefined)[][] = [new Array(n)];
    const best = new Float64Array(n).fill(INF);
    tau[0][from] = best[from] = q.departAt;

    // Round 0: walk from the origin.
    const walk = (k: number, sources: Iterable<number>) => {
      const improved: number[] = [];
      for (const p of [...sources]) {
        for (let e = footpaths.start[p]; e < footpaths.start[p + 1]; e++) {
          const t = footpaths.to[e];
          const arr = tau[k][p] + footpaths.seconds[e];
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
            const arr = departure(pattern, trip, pos);
            if (arr < Math.min(best[stop], best[to])) {
              tau[k][stop] = best[stop] = arr;
              parent[k][stop] = { kind: "ride", pattern: pi, trip, boardPos, alightPos: pos };
              rideMarked.add(stop);
            }
          }
          const ready = tau[k - 1][stop] + (k > 1 && stop !== from ? MIN_TRANSFER_S : 0);
          if (ready < INF && (trip < 0 || ready <= departure(pattern, trip, pos))) {
            const next = earliestTrip(pattern, pos, ready, active);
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
          legs.push({
            type: "ride",
            routeId: pat.routeId,
            fromStop: bundle.stopIds[pat.stops[par.boardPos]],
            toStop: bundle.stopIds[stop],
            depart: departure(pat, par.trip, par.boardPos),
            arrive: departure(pat, par.trip, par.alightPos),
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

/**
 * Index of the earliest trip leaving `pos` at or after `time` on an active service, or -1.
 * Trips are sorted by first departure and never overtake each other (see splitOvertaking),
 * so they are sorted at every position too.
 */
function earliestTrip(pattern: CompiledPattern, pos: number, time: number, active: Uint8Array): number {
  let lo = 0;
  let hi = pattern.first.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (departure(pattern, mid, pos) < time) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < pattern.first.length; i++) if (active[pattern.service[i]]) return i;
  return -1;
}
