import type { Calendar, CalendarDate } from "@/lib/model/types";
import { planJourneysAt, type DatedJourneys } from "./plan-day";
import { createRouter } from "./raptor";
import type { PackedRoutingBundle, Router, RoutingBundle } from "./types";

/** What the worker needs of the network to pick the services running on a day. */
export interface Schedule {
  calendars: Calendar[];
  calendarDates: CalendarDate[];
}

export interface PlanRequest {
  from: string;
  to: string;
  /** Route ids allowed on the trip; undefined means all. */
  allowedRoutes?: string[];
  departureMs: number;
  timeZone: string;
}

/**
 * The routing state of one region: kept apart from the worker plumbing so it can be tested
 * without a Worker. `plan` throws nothing for unknown stops; it just finds no journey.
 */
export function createEngine(bundle: RoutingBundle | PackedRoutingBundle, schedule: Schedule) {
  const router: Router = createRouter(bundle);
  return {
    plan(req: PlanRequest): DatedJourneys {
      return planJourneysAt(
        router,
        schedule,
        { from: req.from, to: req.to, allowedRoutes: req.allowedRoutes ? new Set(req.allowedRoutes) : undefined },
        req.departureMs,
        req.timeZone,
      );
    },
  };
}
