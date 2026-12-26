// Which entrances belong to a station. The City and the timetables name some stations differently
// ("C. Pellegrini", "Carlos Pellegrini"), so they are matched by line and by distance.

import type { Route, Stop } from "@/lib/model/types";
import type { Entrance } from "./entrances";

/** The farthest entrance is 186 m from its station, and the next station of its line is 420 m away or more. */
const MAX_METERS = 300;

type Place = Pick<Stop, "lon" | "lat">;
const meters = (a: Place, b: Place) =>
  Math.hypot((a.lon - b.lon) * 111_320 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111_320);

function linesOf(stop: Stop, routes: Route[]): Set<string> {
  return new Set(routes.filter((r) => r.mode === "subte" && stop.routeIds.includes(r.id)).map((r) => r.shortName));
}

/** The station of an entrance, if the timetables have it. */
export function stationOf(entrance: Entrance, stops: Stop[], routes: Route[]): Stop | undefined {
  const near = stops
    .filter((s) => s.modes.includes("subte") && meters(s, entrance) <= MAX_METERS && linesOf(s, routes).has(entrance.line))
    .sort((a, b) => meters(a, entrance) - meters(b, entrance));
  return near[0];
}

/** Those with a lift first, and last the ones nobody can go in by. */
export function entrancesOf(station: Stop, entrances: Entrance[], stops: Stop[], routes: Route[]): Entrance[] {
  const rank = (e: Entrance) => (e.exitOnly || e.closed ? 2 : e.lift ? 0 : 1);
  return entrances
    .filter((e) => meters(station, e) <= MAX_METERS && stationOf(e, stops, routes)?.id === station.id)
    .sort((a, b) => rank(a) - rank(b));
}
