// The on-disk form of a NetworkBundle (public/data/<region>/network.json) and the only place that
// turns one into the other. The client downloads the whole file, so the stops travel as columns:
// no repeated keys, no repeated region, id prefixes factored out and route ids as indices into
// `routes`. Everything else keeps the shape of NetworkBundle.
//
// decodeNetwork(encodeNetwork(bundle)) is deep-equal to `bundle`: nothing is rounded away.

import type { Mode, NetworkBundle, Stop } from "./types";

/** Bumped whenever the encoded layout changes. Files without `format` are plain NetworkBundles. */
export const NETWORK_FORMAT = 2;

/** Coordinates are stored as integer microdegrees (~0.1 m) whenever that loses nothing. */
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

export interface EncodedNetwork extends Omit<NetworkBundle, "stops"> {
  format: typeof NETWORK_FORMAT;
  stops: EncodedStops;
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

export function encodeNetwork(bundle: NetworkBundle): EncodedNetwork {
  const { stops, ...rest } = bundle;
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
  return { format: NETWORK_FORMAT, ...rest, stops: columns };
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
    ...(file.validity === undefined ? {} : { validity: file.validity }),
    agencies: file.agencies,
    routes: file.routes,
    stops,
    shapes: file.shapes,
    calendars: file.calendars,
    calendarDates: file.calendarDates,
  };
}
