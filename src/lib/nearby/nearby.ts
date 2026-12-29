// The stops around where the rider is. Worked out on the device: the position goes nowhere.

import type { Mode, Stop } from "@/lib/model/types";

export interface Place {
  lon: number;
  lat: number;
}

/** In a straight line, on a flat Earth: over a few kilometres the error is of centimetres. */
export const metersBetween = (a: Place, b: Place) =>
  Math.hypot((a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111_320);

/** A stop farther than this is not one to walk to. */
export const MAX_METERS = 1_500;
/** With no stop of any kind this close, the rider is not in the region. */
const REGION_METERS = 15_000;
const LIMIT = 10;

export interface NearbyStop {
  stop: Stop;
  meters: number;
}

export type Nearby =
  /** Nearest first; empty when there is none within walking distance. */
  | { inRegion: true; stops: NearbyStop[] }
  | { inRegion: false };

/** `modes` are those of the tabs: none means all. */
export function nearbyStops(stops: readonly Stop[], at: Place, modes: readonly Mode[]): Nearby {
  let inRegion = false;
  const near: NearbyStop[] = [];
  for (const stop of stops) {
    const meters = metersBetween(at, stop);
    if (meters <= REGION_METERS) inRegion = true;
    if (meters <= MAX_METERS && (modes.length === 0 || stop.modes.some((m) => modes.includes(m)))) near.push({ stop, meters });
  }
  if (!inRegion) return { inRegion };
  return { inRegion, stops: near.sort((a, b) => a.meters - b.meters).slice(0, LIMIT) };
}

/** The region whose centre is the nearest, if it is close enough for the rider to be in it. */
export function regionAt<T extends { center: [number, number] }>(regions: readonly T[], at: Place): T | undefined {
  const far = ({ center: [lon, lat] }: T) => metersBetween(at, { lon, lat });
  return regions.filter((r) => far(r) <= 40_000).sort((a, b) => far(a) - far(b))[0];
}

/** "80 m", "1,2 km". To the ten metres: no phone knows better where it is. */
export function distanceText(meters: number): string {
  if (meters < 1_000 - 5) return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  return `${(meters / 1_000).toLocaleString("es-AR", { maximumFractionDigits: 1 })} km`;
}
