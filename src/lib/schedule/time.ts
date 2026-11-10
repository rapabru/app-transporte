// Time zone helpers. GTFS times are wall-clock times of the agency's zone, so "which
// day is it" and "what time is it" must be answered in that zone, never in the zone
// of the browser (or server) that happens to run the code.

/** Zone assumed when a feed does not say (every region the app covers is in Argentina). */
export const DEFAULT_TIME_ZONE = "America/Argentina/Buenos_Aires";

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** A calendar date, with no time of day or zone attached. */
export interface CivilDate {
  year: number;
  /** 1-12. */
  month: number;
  day: number;
}

export interface ZonedDateParts extends CivilDate {
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday ... 6 = Saturday, as in Date#getDay. */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    // Fixed locale and h23, so the parts never depend on the browser's language or 12/24 h setting.
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

const zoneValidity = new Map<string, boolean>();

/** Whether `timeZone` is an IANA zone name this runtime knows. */
export function isValidTimeZone(timeZone: string): boolean {
  let valid = zoneValidity.get(timeZone);
  if (valid === undefined) {
    try {
      formatterFor(timeZone);
      valid = true;
    } catch {
      valid = false; // Intl throws a RangeError for unknown names.
    }
    zoneValidity.set(timeZone, valid);
  }
  return valid;
}

/**
 * Zone to use for a feed's `agency_timezone`: the value itself when it is a valid IANA
 * name, otherwise the default. The other helpers throw on a bad name, which in a render
 * would take the whole screen down over one malformed feed.
 */
export function resolveTimeZone(timeZone: string | null | undefined): string {
  return timeZone && isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
}

/** Day of the week of a calendar date: 0 = Sunday ... 6 = Saturday, as in Date#getDay. */
export function weekdayOf({ year, month, day }: CivilDate): number {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/** Calendar date and wall-clock time at the instant `date`, as read in `timeZone`. */
export function zonedDateParts(date: Date | number, timeZone: string = DEFAULT_TIME_ZONE): ZonedDateParts {
  const parts: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  const { year, month, day } = parts;
  return {
    year,
    month,
    day,
    hour: parts.hour % 24, // some engines print midnight as 24 even with h23
    minute: parts.minute,
    second: parts.second,
    weekday: weekdayOf({ year, month, day }),
  };
}

/** The calendar date at the instant `date` in `timeZone`. */
export function zonedCivilDate(date: Date | number, timeZone: string = DEFAULT_TIME_ZONE): CivilDate {
  const { year, month, day } = zonedDateParts(date, timeZone);
  return { year, month, day };
}

/** Wall-clock seconds since local midnight at the instant `date` in `timeZone` (0-86399). */
export function zonedSecondsOfDay(date: Date | number, timeZone: string = DEFAULT_TIME_ZONE): number {
  const { hour, minute, second } = zonedDateParts(date, timeZone);
  return hour * 3600 + minute * 60 + second;
}

/** UTC offset of `timeZone` at the instant `ms`, in ms (east is positive). */
function offsetAt(ms: number, timeZone: string): number {
  const p = zonedDateParts(ms, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/**
 * Instant (ms) at which the clocks in `timeZone` read the given date and time. A wall
 * time repeated by a DST fall-back resolves to its first occurrence, in every zone; one
 * skipped by a spring-forward resolves to a nearby valid instant.
 */
export function zonedTimeToMs(
  wall: CivilDate & { hour?: number; minute?: number; second?: number },
  timeZone: string = DEFAULT_TIME_ZONE,
): number {
  const wallAsUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour ?? 0, wall.minute ?? 0, wall.second ?? 0);
  // The offsets in force a day before and a day after bracket any single DST jump, so they are
  // the two possible readings of this wall time. A candidate is a real instant when the zone's
  // own offset there agrees with the one assumed. Both agreeing means the clocks read this time
  // twice (fall-back): take the first. That is not a matter of which offset is larger, which is
  // what a single guess-then-correct pass gets wrong in zones east of UTC.
  const before = offsetAt(wallAsUtc - MS_PER_DAY, timeZone);
  const after = offsetAt(wallAsUtc + MS_PER_DAY, timeZone);
  const real = [wallAsUtc - before, wallAsUtc - after].filter((t) => offsetAt(t, timeZone) === wallAsUtc - t);
  if (real.length > 0) return Math.min(...real);
  // Skipped by a spring-forward: guess the offset at the wall time read as UTC, then correct
  // once with the offset found there; the result is a valid instant next to the gap.
  const guess = wallAsUtc - offsetAt(wallAsUtc, timeZone);
  return wallAsUtc - offsetAt(guess, timeZone);
}

/**
 * Instant (ms) at which the clocks in `timeZone` read `secondsOfDay` (seconds since midnight)
 * on the date `dayOffset` days after the date of `now` in that zone: 0 is "today" and 1 is
 * "tomorrow", as the agency's passengers count them.
 */
export function zonedInstantOn(
  now: Date | number,
  dayOffset: number,
  secondsOfDay: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): number {
  const day = addDays(zonedCivilDate(now, timeZone), dayOffset);
  return zonedTimeToMs(
    { ...day, hour: Math.floor(secondsOfDay / 3600), minute: Math.floor((secondsOfDay % 3600) / 60), second: secondsOfDay % 60 },
    timeZone,
  );
}

/**
 * Instant (ms) that GTFS time 00:00:00 of the service day `day` falls on. The spec
 * measures service-day times from "noon minus 12 hours", which is local midnight except
 * on the days the clocks change; adding `seconds * 1000` to this gives the true instant
 * of a stop time, also on those days.
 */
export function serviceDayStart(day: CivilDate, timeZone: string = DEFAULT_TIME_ZONE): number {
  return zonedTimeToMs({ ...day, hour: 12 }, timeZone) - 12 * MS_PER_HOUR;
}

/** The calendar date `days` after `day` (before, when negative); pure calendar arithmetic. */
export function addDays(day: CivilDate, days: number): CivilDate {
  const d = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** GTFS date string (YYYYMMDD), as used by calendar.txt and calendar_dates.txt. */
export function toGtfsDate({ year, month, day }: CivilDate): string {
  return `${year}${String(month).padStart(2, "0")}${String(day).padStart(2, "0")}`;
}

/** Calendar days from the date of `from` to the date of `to`, both read in `timeZone`; 1 is "the next day". */
export function dayDifference(
  from: Date | number,
  to: Date | number,
  timeZone: string = DEFAULT_TIME_ZONE,
): number {
  const a = zonedDateParts(from, timeZone);
  const b = zonedDateParts(to, timeZone);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / MS_PER_DAY);
}

/**
 * "HH:mm" (24 h, zero-padded) of the instant `date` in `timeZone`. Built from numeric
 * parts rather than a locale format: the browser's es-AR can answer "02:05 p. m.", and
 * the screens need one clock style. An invalid instant gives "--:--" instead of throwing.
 */
export function formatClock(date: Date | number, timeZone: string = DEFAULT_TIME_ZONE): string {
  const ms = typeof date === "number" ? date : date.getTime();
  if (!Number.isFinite(ms)) return "--:--";
  const { hour, minute } = zonedDateParts(ms, timeZone);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Seconds since midnight for an "HH:mm" or "HH:mm:ss" string (the value of an `<input type="time">`), or null if it is not a valid time. */
export function parseClock(text: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!match) return null;
  const [hour, minute, second] = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  if (hour > 23 || minute > 59 || second > 59) return null;
  return hour * 3600 + minute * 60 + second;
}
