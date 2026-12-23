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

/** Lines to draw per mode, merged by colour. Each mode is worked out the first time it is asked for. */
export function routeLines(routes: Route[], allShapes: Shape[]): (modes: Mode[]) => GeoJSON.FeatureCollection {
  const shapes = new Map(allShapes.map((s) => [s.id, s.coordinates]));
  const byMode = new Map<Mode, GeoJSON.Feature[]>();
  const featuresOf = (mode: Mode) => {
    let features = byMode.get(mode);
    if (!features) {
      const byColor = new Map<string, Point[][]>();
      for (const route of routes) {
        if (route.mode !== mode) continue;
        const lines = byColor.get(route.color) ?? [];
        for (const id of route.shapeIds) {
          const line = shapes.get(id);
          if (line) lines.push(line);
        }
        byColor.set(route.color, lines);
      }
      features = [...byColor].flatMap(([color, lines]) =>
        mergeLines(lines).map((coordinates) => ({
          type: "Feature" as const,
          properties: { color },
          geometry: { type: "LineString" as const, coordinates },
        })),
      );
      byMode.set(mode, features);
    }
    return features;
  };
  return (modes) => ({ type: "FeatureCollection", features: modes.flatMap(featuresOf) });
}
