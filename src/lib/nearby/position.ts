import type { Place } from "./nearby";

export interface Position extends Place {
  /** Radius in metres of the circle the device believes it is in. */
  accuracy: number;
}

export type PositionProblem = "denied" | "unavailable";

const TIMEOUT_MS = 15_000;
/** A position of a moment ago is as good, and it is there at once. */
const MAX_AGE_MS = 30_000;

/** Asks the browser where the device is; the first time, the browser asks the rider. */
export function askPosition(): Promise<Position> {
  return new Promise((resolve, reject: (problem: PositionProblem) => void) => {
    // It is missing on a page without https.
    if (!navigator.geolocation) return reject("unavailable");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lon: coords.longitude, lat: coords.latitude, accuracy: coords.accuracy }),
      (error) => reject(error.code === error.PERMISSION_DENIED ? "denied" : "unavailable"),
      { enableHighAccuracy: true, timeout: TIMEOUT_MS, maximumAge: MAX_AGE_MS },
    );
  });
}
