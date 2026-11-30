// Calendar coverage of a feed: which dates its timetable is good for, and whether
// that is real data or a guess. Pure functions so the ingest script, the tests and
// (later) the client can share them.

import type { CalendarDate, NetworkValidity } from "@/lib/model/types";

/** Neutral validity: no calendar information at all, nothing assumed. */
export const NO_VALIDITY: NetworkValidity = { start: null, end: null, assumed: false };

/** Range of the calendar synthesized for feeds that ship neither calendar.txt nor calendar_dates.txt. */
export const SYNTHETIC_CALENDAR_START = "19700101";
export const SYNTHETIC_CALENDAR_END = "20991231";

const BUENOS_AIRES = "America/Argentina/Buenos_Aires";

/** A plausible YYYYMMDD string. Calendar rows with anything else are ignored when computing coverage. */
export function isGtfsDate(value: string): boolean {
  if (!/^\d{8}$/.test(value)) return false;
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

/**
 * Coverage of one feed: earliest start and latest end among the `calendar` rows and the
 * dates `calendar_dates` adds (type 1; removals do not extend coverage). Null/null when
 * the feed carries no usable dates. `assumed` is set by the caller when it had to invent
 * the calendar.
 */
export function computeValidity(
  calendars: readonly { start: string; end: string }[],
  calendarDates: readonly Pick<CalendarDate, "date" | "exceptionType">[],
  assumed = false,
): NetworkValidity {
  let start: string | null = null;
  let end: string | null = null;
  for (const c of calendars) {
    if (isGtfsDate(c.start) && (start === null || c.start < start)) start = c.start;
    if (isGtfsDate(c.end) && (end === null || c.end > end)) end = c.end;
  }
  for (const d of calendarDates) {
    if (d.exceptionType !== 1 || !isGtfsDate(d.date)) continue;
    if (start === null || d.date < start) start = d.date;
    if (end === null || d.date > end) end = d.date;
  }
  return { start, end, assumed };
}

/**
 * Conservative combination for a region with several feeds: it is only valid on the days
 * every feed is (latest start, earliest end), and assumed as soon as one feed is. A feed
 * without dates does not narrow the range, but it still marks the result as assumed when
 * it was synthesized.
 */
export function mergeValidity(parts: readonly NetworkValidity[]): NetworkValidity {
  let start: string | null = null;
  let end: string | null = null;
  let assumed = false;
  let projectedFrom: NetworkValidity["projectedFrom"];
  for (const p of parts) {
    if (p.start !== null && (start === null || p.start > start)) start = p.start;
    if (p.end !== null && (end === null || p.end < end)) end = p.end;
    if (p.assumed) assumed = true;
    if (p.projectedFrom) {
      projectedFrom = projectedFrom
        ? {
            start: p.projectedFrom.start < projectedFrom.start ? p.projectedFrom.start : projectedFrom.start,
            end: p.projectedFrom.end > projectedFrom.end ? p.projectedFrom.end : projectedFrom.end,
          }
        : { ...p.projectedFrom };
    }
  }
  return projectedFrom ? { start, end, assumed, projectedFrom } : { start, end, assumed };
}

export interface ValidityFlags {
  /** The last service date is before today. */
  expired: boolean;
  /** The first service date is after today. */
  upcoming: boolean;
  /** The calendar was synthesized, so the dates are a guess. */
  assumed: boolean;
}

/** Compares a validity with a YYYYMMDD date (see todayInBuenosAires). */
export function classifyValidity(validity: NetworkValidity, today: string): ValidityFlags {
  return {
    expired: validity.end !== null && validity.end < today,
    upcoming: validity.start !== null && validity.start > today,
    assumed: validity.assumed,
  };
}

/**
 * Today's date in Buenos Aires as YYYYMMDD. The process timezone is deliberately ignored:
 * CI runs in UTC, where "today" flips three hours before it does for the riders.
 */
export function todayInBuenosAires(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: BUENOS_AIRES,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}${part("month")}${part("day")}`;
}

/** YYYYMMDD -> DD/MM/YYYY for log messages; anything else is returned untouched. */
export function formatGtfsDate(value: string): string {
  return /^\d{8}$/.test(value) ? `${value.slice(6, 8)}/${value.slice(4, 6)}/${value.slice(0, 4)}` : value;
}

/** One-line Spanish description of a validity, for the ingest log. */
export function describeValidity(validity: NetworkValidity, today: string): string {
  const flags = classifyValidity(validity, today);
  const range =
    validity.start !== null && validity.end !== null
      ? `del ${formatGtfsDate(validity.start)} al ${formatGtfsDate(validity.end)}`
      : validity.end !== null
        ? `hasta el ${formatGtfsDate(validity.end)}`
        : validity.start !== null
          ? `desde el ${formatGtfsDate(validity.start)}`
          : "sin fechas";
  const notes: string[] = [];
  if (flags.expired) notes.push(`VENCIDO: el calendario terminó el ${formatGtfsDate(validity.end!)} (hoy es ${formatGtfsDate(today)})`);
  if (flags.upcoming) {
    notes.push(`AÚN NO VIGENTE: el calendario empieza el ${formatGtfsDate(validity.start!)} (hoy es ${formatGtfsDate(today)})`);
  }
  if (flags.assumed && validity.projectedFrom) {
    const from = validity.projectedFrom;
    notes.push(
      `CALENDARIO PROYECTADO: se repite la semana tipo del ${formatGtfsDate(from.start)} al ${formatGtfsDate(from.end)} en todas las fechas`,
    );
  } else if (flags.assumed) {
    notes.push("CALENDARIO SUPUESTO: no hay fechas reales, se asumió servicio todos los días");
  }
  if (notes.length === 0) return validity.start === null && validity.end === null ? "sin datos de vigencia" : `vigente ${range}`;
  return validity.start === null && validity.end === null ? notes.join("; ") : `${notes.join("; ")} [${range}]`;
}
