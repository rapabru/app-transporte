// The on-disk form of a NetworkBundle (public/data/<region>/network.json) and the only place that
// turns one into the other. The client downloads the whole file, so the stops travel as columns
// (no repeated keys, no repeated region, id prefixes factored out and route ids as indices into
// `routes`) and each shape as an encoded polyline. Everything else keeps the shape of NetworkBundle.
//
// decodeNetwork(encodeNetwork(bundle)) is deep-equal to `bundle` for every bundle the ingest
// builds: stop coordinates keep all their decimals, and shapes are rounded to six decimals by the
// ingest itself (roundShapeLine) before they get here.

import type { Mode, NetworkBundle, Shape, Stop } from "./types";

/**
 * Bumped whenever the encoded layout changes. Files without `format` are plain NetworkBundles.
 * An optional field in the parts that keep the bundle's shape (Calendar.projected, for one) does
 * not bump it: files written before it simply lack it, and older clients ignore it.
 */
export const NETWORK_FORMAT = 3;

/** Coordinates are stored as integer microdegrees (~0.1 m). */
const MICRO = 1e6;

/**
 * Stop columns: entry `i` of every per-stop array describes stop `i`.
 *
 * `lat` and `lon` hold, for each stop, either an integer (its coordinate in microdegrees minus
 * the previous stop's, so neighbouring stops cost a few digits) or, for the rare coordinate with
 * more than six decimals, the coordinate itself, which is then never an integer. Either way the
 * value restarts the running microdegree total.
 */
export interface EncodedStops {
  /** Distinct id prefixes: everything up to and including the last ':' (`amba:colectivos:`). */
  idPrefixes: string[];
  /** Index into `idPrefixes`. */
  idPrefix: number[];
  /** The rest of the id, after its prefix. */
  idSuffix: string[];
  name: string[];
  lat: number[];
  lon: number[];
  /** Distinct `modes` lists. */
  modeSets: Mode[][];
  /** Index into `modeSets`. */
  modes: number[];
  /** Indices into the bundle's `routes`, in the stop's own order. */
  routes: number[][];
}

/**
 * Shape columns. Each line is Google's encoded polyline format with six decimals instead of five
 * ("polyline6"): lat/lon pairs, in that order, of zigzag- and base64-ish-coded microdegree deltas.
 */
export interface EncodedShapes {
  id: string[];
  line: string[];
}

export interface EncodedNetwork extends Omit<NetworkBundle, "stops" | "shapes"> {
  format: typeof NETWORK_FORMAT;
  stops: EncodedStops;
  shapes: EncodedShapes;
}

/** What network.json may hold: the current layout, or a plain bundle written before it existed. */
export type NetworkFile = EncodedNetwork | NetworkBundle;

/** Assigns each distinct key a dense index, in order of first appearance. */
function dictionary<T>(keyOf: (value: T) => string = String) {
  const values: T[] = [];
  const index = new Map<string, number>();
  return {
    values,
    idx(value: T): number {
      const key = keyOf(value);
      let i = index.get(key);
      if (i === undefined) index.set(key, (i = values.push(value) - 1));
      return i;
    },
  };
}

/** A shape's [lon, lat] points rounded to the precision network.json stores them with. */
export function roundShapeLine(points: [number, number][]): [number, number][] {
  return points.map(([lon, lat]) => [Math.round(lon * MICRO) / MICRO, Math.round(lat * MICRO) / MICRO]);
}

/** Appends one signed integer to a polyline: zigzag, then 5-bit groups, low first, offset by 63. */
function pushPolylineValue(chars: number[], value: number): void {
  let v = value < 0 ? ~(value << 1) : value << 1;
  while (v >= 0x20) {
    chars.push((0x20 | (v & 0x1f)) + 63);
    v >>>= 5;
  }
  chars.push(v + 63);
}

/** [lon, lat] points as a polyline6 string; points with more than six decimals are rounded. */
export function encodePolyline(points: [number, number][]): string {
  const chars: number[] = [];
  let lat = 0;
  let lon = 0;
  for (const point of points) {
    const y = Math.round(point[1] * MICRO);
    const x = Math.round(point[0] * MICRO);
    pushPolylineValue(chars, y - lat);
    pushPolylineValue(chars, x - lon);
    lat = y;
    lon = x;
  }
  let text = "";
  // In slices: String.fromCharCode with a whole long shape as arguments could overflow the stack.
  for (let i = 0; i < chars.length; i += 4096) text += String.fromCharCode(...chars.slice(i, i + 4096));
  return text;
}

/** The [lon, lat] points of a polyline6 string. */
export function decodePolyline(text: string): [number, number][] {
  const points: [number, number][] = [];
  let lat = 0;
  let lon = 0;
  let i = 0;
  while (i < text.length) {
    for (let axis = 0; axis < 2; axis++) {
      let result = 0;
      let shift = 0;
      let byte: number;
      do {
        byte = text.charCodeAt(i++) - 63;
        result |= (byte & 0x1f) << shift;
        shift += 5;
      } while (byte >= 0x20);
      const delta = result & 1 ? ~(result >>> 1) : result >>> 1;
      if (axis === 0) lat += delta;
      else lon += delta;
    }
    points.push([lon / MICRO, lat / MICRO]);
  }
  return points;
}

/** Delta-coded microdegrees, falling back to the raw value when it does not survive scaling. */
function encodeCoordinates(values: number[]): number[] {
  const out = new Array<number>(values.length);
  let previous = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    const micro = Math.round(v * MICRO);
    if (micro / MICRO === v) {
      out[i] = micro - previous;
    } else {
      // An integer always survives scaling, so a value stored as is can never be mistaken for a delta.
      out[i] = v;
    }
    previous = micro;
  }
  return out;
}

export const encodeShapes = (shapes: Shape[]): EncodedShapes => ({
  id: shapes.map((shape) => shape.id),
  line: shapes.map((shape) => encodePolyline(shape.coordinates)),
});

export const decodeShapes = (file: EncodedShapes): Shape[] =>
  file.id.map((id, i) => ({ id, coordinates: decodePolyline(file.line[i]) }));

export function encodeNetwork(bundle: NetworkBundle): EncodedNetwork {
  const { stops, shapes, ...rest } = bundle;
  const routeIndex = new Map(bundle.routes.map((route, i) => [route.id, i]));
  const prefixes = dictionary<string>();
  const modeSets = dictionary<Mode[]>((modes) => modes.join(","));
  const columns: EncodedStops = {
    idPrefixes: prefixes.values,
    idPrefix: [],
    idSuffix: [],
    name: [],
    lat: encodeCoordinates(stops.map((s) => s.lat)),
    lon: encodeCoordinates(stops.map((s) => s.lon)),
    modeSets: modeSets.values,
    modes: [],
    routes: [],
  };
  for (const stop of stops) {
    if (stop.region !== bundle.region) {
      throw new Error(`[${bundle.region}] la parada ${stop.id} es de la región ${stop.region}`);
    }
    const cut = stop.id.lastIndexOf(":") + 1;
    columns.idPrefix.push(prefixes.idx(stop.id.slice(0, cut)));
    columns.idSuffix.push(stop.id.slice(cut));
    columns.name.push(stop.name);
    columns.modes.push(modeSets.idx(stop.modes));
    columns.routes.push(
      stop.routeIds.map((id) => {
        const i = routeIndex.get(id);
        if (i === undefined) throw new Error(`[${bundle.region}] la parada ${stop.id} usa la línea ${id}, que no está en la red`);
        return i;
      }),
    );
  }
  return {
    format: NETWORK_FORMAT,
    ...rest,
    stops: columns,
    shapes: encodeShapes(shapes),
  };
}

/**
 * The bundle a network.json stands for. Plain bundles (files written before `format` existed, which
 * an offline client may still hold in its cache) pass through untouched.
 */
export function decodeNetwork(file: NetworkFile): NetworkBundle {
  if (!("format" in file)) return file;
  if (file.format !== NETWORK_FORMAT) throw new Error(`network.json: formato ${String(file.format)} desconocido`);
  const { idPrefixes, idPrefix, idSuffix, name, lat, lon, modeSets, modes, routes } = file.stops;
  const routeIds = file.routes.map((route) => route.id);
  const stops = new Array<Stop>(name.length);
  let microLat = 0;
  let microLon = 0;
  for (let i = 0; i < stops.length; i++) {
    let y = lat[i];
    if (Number.isInteger(y)) y = (microLat += y) / MICRO;
    else microLat = Math.round(y * MICRO);
    let x = lon[i];
    if (Number.isInteger(x)) x = (microLon += x) / MICRO;
    else microLon = Math.round(x * MICRO);
    const served = routes[i];
    const ids = new Array<string>(served.length);
    for (let k = 0; k < served.length; k++) ids[k] = routeIds[served[k]];
    stops[i] = {
      id: idPrefixes[idPrefix[i]] + idSuffix[i],
      region: file.region,
      name: name[i],
      lat: y,
      lon: x,
      modes: modeSets[modes[i]].slice(),
      routeIds: ids,
    };
  }
  return {
    region: file.region,
    generatedAt: file.generatedAt,
    ...(file.sample === undefined ? {} : { sample: file.sample }),
    ...(file.noTimetable === undefined ? {} : { noTimetable: file.noTimetable }),
    ...(file.validity === undefined ? {} : { validity: file.validity }),
    agencies: file.agencies,
    routes: file.routes,
    stops,
    shapes: decodeShapes(file.shapes),
    ...(file.moreShapes === undefined ? {} : { moreShapes: file.moreShapes }),
    calendars: file.calendars,
    calendarDates: file.calendarDates,
  };
}
