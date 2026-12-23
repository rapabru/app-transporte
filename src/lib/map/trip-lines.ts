import type { NetworkBundle, Shape } from "@/lib/model/types";
import type { Journey } from "@/lib/routing/types";

type Point = [number, number];

/** A shape this far (metres, on average) from the stops is not the way the vehicle goes. */
const MAX_MEAN_OFFSET_M = 250;
const METRES_PER_DEGREE = 111_320;
/** Metres of offset that one more metre of way is worth: only enough to decide between ways that fit the stops alike. */
const LENGTH_WEIGHT = 0.01;

/**
 * The stretch of `line` that calls at `stops`, in that order, and how far the stops are from it
 * (mean, in metres). Null when the line does not go through them in that order. Every stop counts,
 * not only the ends: a line that crosses itself or goes out and back along the same street passes
 * near the ends more than once.
 */
export function cutLine(line: Point[], stops: Point[]): { line: Point[]; offset: number } | null {
  if (line.length < 2 || stops.length < 2) return null;
  const kx = METRES_PER_DEGREE * Math.cos((stops[0][1] * Math.PI) / 180);
  const segments = line.length - 1;
  const travelled = new Float64Array(line.length);
  for (let i = 1; i < line.length; i++) {
    travelled[i] = travelled[i - 1] + Math.hypot((line[i][0] - line[i - 1][0]) * kx, (line[i][1] - line[i - 1][1]) * METRES_PER_DEGREE);
  }
  const travelledAt = (s: number, along: number) => travelled[s] + (travelled[s + 1] - travelled[s]) * along;
  /** Nearest point of segment `s` to `stop`, no earlier than `from` along it: how far along (0 to 1) and at what distance. */
  const project = (stop: Point, s: number, from: number) => {
    const [ax, ay] = [(line[s][0] - stop[0]) * kx, (line[s][1] - stop[1]) * METRES_PER_DEGREE];
    const dx = (line[s + 1][0] - line[s][0]) * kx;
    const dy = (line[s + 1][1] - line[s][1]) * METRES_PER_DEGREE;
    const length2 = dx * dx + dy * dy;
    const along = Math.min(1, Math.max(from, length2 === 0 ? 0 : -(ax * dx + ay * dy) / length2));
    return { along, distance: Math.hypot(ax + along * dx, ay + along * dy) };
  };

  // Best total distance with stop i on segment s, over every way of placing the stops before it no later along the line.
  let cost = new Float64Array(segments);
  let at = new Float64Array(segments);
  const cameFrom: Int32Array[] = [];
  const places: Float64Array[] = [];
  stops.forEach((stop, i) => {
    const nextCost = new Float64Array(segments);
    const nextAt = new Float64Array(segments);
    const from = new Int32Array(segments).fill(-1);
    let earlier = -1;
    for (let s = 0; s < segments; s++) {
      if (s > 0 && (earlier < 0 || cost[s - 1] < cost[earlier])) earlier = s - 1;
      const fresh = project(stop, s, 0);
      nextCost[s] = i === 0 ? fresh.distance - LENGTH_WEIGHT * travelledAt(s, fresh.along) : earlier < 0 ? Infinity : cost[earlier] + fresh.distance;
      nextAt[s] = fresh.along;
      from[s] = earlier;
      if (i > 0) {
        const same = project(stop, s, at[s]);
        if (cost[s] + same.distance <= nextCost[s]) {
          nextCost[s] = cost[s] + same.distance;
          nextAt[s] = same.along;
          from[s] = s;
        }
      }
    }
    cost = nextCost;
    at = nextAt;
    cameFrom.push(from);
    places.push(nextAt);
  });

  const total = cost.map((c, s) => c + LENGTH_WEIGHT * travelledAt(s, at[s]));
  let end = 0;
  for (let s = 1; s < segments; s++) if (total[s] < total[end]) end = s;
  let start = end;
  for (let i = stops.length - 1; i > 0; i--) start = cameFrom[i][start];
  const pointAt = (s: number, along: number): Point => [
    line[s][0] + (line[s + 1][0] - line[s][0]) * along,
    line[s][1] + (line[s + 1][1] - line[s][1]) * along,
  ];
  const startAlong = places[0][start];
  const endAlong = places[stops.length - 1][end];
  const length = travelledAt(end, endAlong) - travelledAt(start, startAlong);
  if (length <= 0) return null;
  return {
    line: [pointAt(start, startAlong), ...line.slice(start + 1, end + 1), pointAt(end, endAlong)],
    offset: (total[end] - LENGTH_WEIGHT * length) / stops.length,
  };
}

/**
 * A journey as the map draws it: a line per leg (`kind` "ride", along the route's own drawing, or
 * "walk") and a point (`kind` "stop") wherever the traveller starts, changes or arrives.
 */
export function tripGeoJson(bundle: NetworkBundle, shapes: Shape[], journey: Journey): GeoJSON.FeatureCollection {
  const wanted = new Set(journey.legs.flatMap((leg) => (leg.type === "ride" ? leg.stops : [leg.fromStop, leg.toStop])));
  const coords = new Map<string, Point>();
  for (const s of bundle.stops) if (wanted.has(s.id)) coords.set(s.id, [s.lon, s.lat]);
  const pointsOf = (ids: string[]) =>
    ids.flatMap((id) => {
      const at = coords.get(id);
      return at ? [at] : [];
    });

  const features: GeoJSON.Feature[] = [];
  const ends = new Set<string>();
  for (const leg of journey.legs) {
    ends.add(leg.fromStop).add(leg.toStop);
    const stops = pointsOf(leg.type === "ride" ? leg.stops : [leg.fromStop, leg.toStop]);
    if (stops.length < 2) continue;
    let coordinates = stops;
    let color = "#475569";
    if (leg.type === "ride") {
      const route = bundle.routes.find((r) => r.id === leg.routeId);
      color = route?.color ?? color;
      const cuts = (route?.shapeIds ?? []).flatMap((id) => {
        const shape = shapes.find((s) => s.id === id);
        return (shape && cutLine(shape.coordinates, stops)) ?? [];
      });
      const best = cuts.sort((a, b) => a.offset - b.offset)[0];
      if (best && best.offset <= MAX_MEAN_OFFSET_M) coordinates = best.line;
    }
    features.push({ type: "Feature", properties: { kind: leg.type, color }, geometry: { type: "LineString", coordinates } });
  }
  for (const id of ends) {
    const at = coords.get(id);
    if (at) features.push({ type: "Feature", properties: { kind: "stop" }, geometry: { type: "Point", coordinates: at } });
  }
  return { type: "FeatureCollection", features };
}
