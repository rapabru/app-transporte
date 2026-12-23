import type { Mode, Route } from "@/lib/model/types";

export interface RouteFilter {
  liveOnly: boolean;
  /** Modes the traveller does not want to ride. */
  avoidModes: Mode[];
}

/** Ids of the routes a plan may ride, or undefined when nothing is filtered out. */
export function allowedRoutes(
  routes: Pick<Route, "id" | "mode" | "hasLiveFeed">[],
  { liveOnly, avoidModes }: RouteFilter,
): string[] | undefined {
  if (!liveOnly && avoidModes.length === 0) return undefined;
  return routes.filter((r) => (!liveOnly || r.hasLiveFeed) && !avoidModes.includes(r.mode)).map((r) => r.id);
}
