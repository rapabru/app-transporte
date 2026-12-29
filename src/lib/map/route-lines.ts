import type { Mode, NetworkBundle, Route, Shape } from "@/lib/model/types";
import { MODES } from "@/lib/model/types";

type Point = [number, number];

/** Stations of these modes, and their lines, stay on the map at every zoom. */
export const MAJOR_MODES: ReadonlySet<Mode> = new Set<Mode>(["subte", "tren"]);
/** Above this many stops the buses hide the city: their lines wait to be asked for, their stops for street zoom. */
export const DENSE_NETWORK_STOPS = 2000;

/** The modes whose lines the map draws for the chosen tabs (none chosen means all, except buses on a dense network). */
export function drawnModes(tabs: Mode[], stopCount: number): Mode[] {
  if (tabs.length > 0) return tabs;
  return stopCount > DENSE_NETWORK_STOPS ? MODES.filter((m) => MAJOR_MODES.has(m)) : [...MODES];
}

/** The same drawing with every stretch once, however many lines share it, in as few polylines as possible. */
export function mergeLines(lines: Point[][]): Point[][] {
  const ids = new Map<string, number>();
  const points: Point[] = [];
  const neighbours: Set<number>[] = [];
  const idOf = (point: Point) => {
    const key = `${point[0]},${point[1]}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = points.length;
      ids.set(key, id);
      points.push(point);
      neighbours.push(new Set());
    }
    return id;
  };
  for (const line of lines) {
    for (let i = 1; i < line.length; i++) {
      const a = idOf(line[i - 1]);
      const b = idOf(line[i]);
      if (a === b) continue;
      neighbours[a].add(b);
      neighbours[b].add(a);
    }
  }

  // Decided before walking: the walk removes the stretches it takes.
  const isCorner = neighbours.map((n) => n.size !== 2);
  const merged: Point[][] = [];
  const walk = (start: number) => {
    while (neighbours[start].size > 0) {
      const line = [points[start]];
      let at = start;
      do {
        const [next] = neighbours[at];
        neighbours[at].delete(next);
        neighbours[next].delete(at);
        line.push(points[next]);
        at = next;
      } while (!isCorner[at] && neighbours[at].size > 0);
      merged.push(line);
    }
  };
  for (let id = 0; id < points.length; id++) if (isCorner[id]) walk(id);
  // What is left are closed loops without corners.
  for (let id = 0; id < points.length; id++) walk(id);
  return merged;
}

/**
 * The bundle as network.json carries it, and the shapes left for shapes.json: on a dense network, those
 * of the lines that are not drawn on opening. They are most of the file, and it holds up the whole app.
 */
export function splitShapes(bundle: NetworkBundle): { bundle: NetworkBundle; later: Shape[] } {
  const first = new Set(drawnModes([], bundle.stops.length));
  const now = new Set(bundle.routes.flatMap((route) => (first.has(route.mode) ? route.shapeIds : [])));
  const later = bundle.shapes.filter((shape) => !now.has(shape.id));
  if (first.size === MODES.length || later.length === 0) return { bundle, later: [] };
  return { bundle: { ...bundle, shapes: bundle.shapes.filter((shape) => now.has(shape.id)), moreShapes: true }, later };
}

const BUSES: ReadonlySet<Mode> = new Set<Mode>(["colectivo", "interurbano"]);
/** How much a street is used, by the lines that share it: one, two or three, four or more. */
export const usageOf = (lines: number) => (lines >= 4 ? 3 : lines >= 2 ? 2 : 1);

/** The drawing cut into stretches of two points, by how much each is used. `lines` gives the line of each drawing: its branches are one. */
export function stretchesByUse(drawings: { line: string; points: Point[] }[]): Map<number, Point[][]> {
  const stretches = new Map<string, { points: Point[]; lines: Set<string> }>();
  for (const { line, points } of drawings) {
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1].join(), points[i].join()];
      const key = a < b ? `${a} ${b}` : `${b} ${a}`;
      const stretch = stretches.get(key);
      if (stretch) stretch.lines.add(line);
      else stretches.set(key, { points: [points[i - 1], points[i]], lines: new Set([line]) });
    }
  }
  const byUse = new Map<number, Point[][]>([[1, []], [2, []], [3, []]]);
  for (const { points, lines } of stretches.values()) byUse.get(usageOf(lines.size))!.push(points);
  return byUse;
}

/** Lines to draw per mode, merged by colour; those of the buses, also by how much each street is used. Each mode is worked out the first time it is asked for. */
export function routeLines(routes: Route[], allShapes: Shape[]): (modes: Mode[]) => GeoJSON.FeatureCollection {
  const shapes = new Map(allShapes.map((s) => [s.id, s.coordinates]));
  const byMode = new Map<Mode, GeoJSON.Feature[]>();
  const featuresOf = (mode: Mode) => {
    let features = byMode.get(mode);
    if (!features) {
      const byColor = new Map<string, { line: string; points: Point[] }[]>();
      for (const route of routes) {
        if (route.mode !== mode) continue;
        const lines = byColor.get(route.color) ?? [];
        for (const id of route.shapeIds) {
          const line = shapes.get(id);
          if (line) lines.push({ line: route.longName || route.id, points: line });
        }
        byColor.set(route.color, lines);
      }
      const feature = (properties: { color: string; use?: number }) => (coordinates: Point[]) => ({
        type: "Feature" as const,
        properties,
        geometry: { type: "LineString" as const, coordinates },
      });
      features = [...byColor].flatMap(([color, lines]) =>
        BUSES.has(mode)
          ? [...stretchesByUse(lines)].flatMap(([use, stretches]) => mergeLines(stretches).map(feature({ color, use })))
          : mergeLines(lines.map(({ points }) => points)).map(feature({ color })),
      );
      byMode.set(mode, features);
    }
    return features;
  };
  return (modes) => ({ type: "FeatureCollection", features: modes.flatMap(featuresOf) });
}
