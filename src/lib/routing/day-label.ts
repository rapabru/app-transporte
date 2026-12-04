import { DEFAULT_TIME_ZONE, weekdayOf, zonedCivilDate, type CivilDate } from "@/lib/schedule/time";

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
const MONTHS = [
  "enero",
  "febrero",
  "marzo",
  "abril",
  "mayo",
  "junio",
  "julio",
  "agosto",
  "septiembre",
  "octubre",
  "noviembre",
  "diciembre",
];
const RELATIVE = ["hoy", "mañana", "pasado mañana"];

/**
 * A service date the way a passenger reads it at the instant `nowMs` in the agency's zone:
 * `relative` is "hoy", "mañana" or "pasado mañana" when it applies (null otherwise) and `date`
 * spells the day out, e.g. "martes 1 de diciembre". Built by hand so it never depends on the
 * browser's locale data.
 */
export function serviceDayLabel(
  date: CivilDate,
  nowMs: number,
  timeZone: string = DEFAULT_TIME_ZONE,
): { relative: string | null; date: string } {
  const today = zonedCivilDate(nowMs, timeZone);
  const days = Math.round(
    (Date.UTC(date.year, date.month - 1, date.day) - Date.UTC(today.year, today.month - 1, today.day)) / 86_400_000,
  );
  return {
    relative: RELATIVE[days] ?? null,
    date: `${WEEKDAYS[weekdayOf(date)]} ${date.day} de ${MONTHS[date.month - 1]}`,
  };
}
