import { lineCode } from "@/lib/display";
import { MODE_META } from "@/lib/model/modes";
import type { Route } from "@/lib/model/types";
import { DEFAULT_TIME_ZONE, formatClock } from "@/lib/schedule/time";
import { serviceDayLabel } from "./day-label";
import type { DatedJourneys } from "./plan-day";
import type { Journey, Leg } from "./types";

type Ride = Extract<Leg, { type: "ride" }>;

const rides = (journey: Journey) => journey.legs.filter((leg): leg is Ride => leg.type === "ride");
const onNextDay = (leg: Ride) => (leg.dayOffset ?? 0) > 0;

export function transfersLabel(transfers: number): string {
  if (transfers === 0) return "directo";
  return transfers === 1 ? "1 combinación" : `${transfers} combinaciones`;
}

/** Minutes from one moment to another as the clocks on screen show them, which leave the seconds out. */
export const minutesBetween = (from: number, to: number): number => Math.floor(to / 60) - Math.floor(from / 60);

/** "45 min", "1 h", "1 h 5 min". */
export function durationText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return [hours > 0 && `${hours} h`, (minutes % 60 > 0 || hours === 0) && `${minutes % 60} min`].filter(Boolean).join(" ");
}

/** The latest moment to set off and still catch the first vehicle: the planner walks at once and waits at the stop. */
export function leaveTime(journey: Journey): number {
  const first = journey.legs.findIndex((leg) => leg.type === "ride");
  if (first < 0) return journey.depart;
  return journey.legs.slice(0, first).reduce((time, walk) => time - (walk.arrive - walk.depart), journey.legs[first].depart);
}

/** The minutes on foot of some legs. Each walk is rounded on its own, so that the total is the sum of what the steps say. */
export const walkMinutes = (legs: Leg[]): number =>
  legs.reduce((sum, leg) => sum + (leg.type === "walk" ? Math.max(1, Math.round((leg.arrive - leg.depart) / 60)) : 0), 0);

/**
 * What sets each journey apart from the others, or null: "más rápido" (earliest arrival),
 * "menos combinaciones" (fewest transfers, when that is not the fastest one) and "sale más tarde"
 * for one that another beats on both arrival and transfers: it is only there because it leaves later.
 */
export function journeyTags(journeys: Journey[]): (string | null)[] {
  if (journeys.length < 2) return journeys.map(() => null);
  const pick = (better: (a: Journey, b: Journey) => number) =>
    journeys.reduce((best, journey, i) => (better(journey, journeys[best]) < 0 ? i : best), 0);
  const fastest = pick((a, b) => a.arrive - b.arrive || a.transfers - b.transfers);
  const fewest = pick((a, b) => a.transfers - b.transfers || a.arrive - b.arrive);
  return journeys.map((journey, i) => {
    if (i === fastest) return "más rápido";
    if (i === fewest) return "menos combinaciones";
    const beaten = journeys.some(
      (other, j) => j !== i && other.arrive <= journey.arrive && other.transfers <= journey.transfers,
    );
    return beaten ? "sale más tarde" : null;
  });
}

/**
 * Whether a journey rides the trips of the day after its departure's service day: not at all,
 * from some vehicle on ("continues": it leaves tonight and goes on tomorrow), or from the first.
 */
export function journeyDays(journey: Journey): "same" | "continues" | "next" {
  const all = rides(journey);
  if (all.length > 0 && onNextDay(all[0])) return "next";
  return all.some(onNextDay) ? "continues" : "same";
}

export interface DayNotices {
  /** Every journey leaves on the next service day: the card says that nothing is left today. */
  allNextDay: boolean;
  /** Per journey, what to say about the next day when the card does not say it for all, or null. */
  notes: (string | null)[];
}

/**
 * The next-day notices of a planner result. When every journey leaves on the following service
 * day, a single notice covers them all (`allNextDay`). Otherwise each journey that rides the
 * following day gets its own note, naming the first vehicle of that day and when it leaves:
 * "El viaje sigue mañana, jueves 3 de diciembre: el subte C sale a las 05:30."
 */
export function dayNotices(
  result: DatedJourneys,
  routes: ReadonlyMap<string, Pick<Route, "mode" | "shortName" | "longName">>,
  nowMs: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): DayNotices {
  const days = result.journeys.map(journeyDays);
  const allNextDay = days.length > 0 && days.every((day) => day === "next");
  const label = serviceDayLabel(result.serviceDate, nowMs, timeZone);
  const when = label.relative ? `${label.relative}, ${label.date}` : `el ${label.date}`;
  const notes = result.journeys.map((journey, i) => {
    const leg = rides(journey).find(onNextDay);
    if (allNextDay || !leg) return null;
    const route = routes.get(leg.routeId);
    const vehicle = route ? `el ${MODE_META[route.mode].label.toLowerCase()} ${lineCode(route)}` : "el primer tramo";
    const at = formatClock(result.dayStart + leg.depart * 1000, timeZone);
    return `El viaje ${days[i] === "next" ? "empieza" : "sigue"} ${when}: ${vehicle} sale a las ${at}.`;
  });
  return { allNextDay, notes };
}
