import type { NetworkValidity } from "@/lib/model/types";
import { argentineHolidayOn } from "@/lib/schedule/holidays";

/** Zone used when the bundle's agencies do not declare one (every region in Argentina shares it). */
export const DEFAULT_TIMEZONE = "America/Argentina/Buenos_Aires";

// YYYYMMDD with a plausible month and day; anything else is treated as "unknown", never as a date.
const YMD = /^\d{4}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/;
const isYmd = (value: unknown): value is string => typeof value === "string" && YMD.test(value);

function ymdIn(now: Date, timeZone: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
    const part = (type: string) => parts.find((p) => p.type === type)?.value;
    const [year, month, day] = [part("year"), part("month"), part("day")];
    return year && month && day ? `${year.padStart(4, "0")}${month}${day}` : null;
  } catch {
    return null; // not a valid IANA time zone name
  }
}

/**
 * The calendar date, as YYYYMMDD, on the wall clock of `timeZone`. The feed's service days are
 * defined in its agency's zone, so "today" must not come from the device's own zone.
 */
export function todayInZone(now: Date, timeZone: string = DEFAULT_TIMEZONE): string {
  return ymdIn(now, timeZone) ?? ymdIn(now, DEFAULT_TIMEZONE) ?? now.toISOString().slice(0, 10).replace(/-/g, "");
}

/** "20261109" -> "09/11/2026". */
export function formatYmd(ymd: string): string {
  return `${ymd.slice(6, 8)}/${ymd.slice(4, 6)}/${ymd.slice(0, 4)}`;
}

/** On a national holiday a projected timetable runs its Sunday (see activeServicesOn): say so. */
function holidayNote(todayYmd: string): string {
  const holiday = argentineHolidayOn({
    year: Number(todayYmd.slice(0, 4)),
    month: Number(todayYmd.slice(4, 6)),
    day: Number(todayYmd.slice(6, 8)),
  });
  if (!holiday) return "";
  const today = holiday.kind === "turistico" ? "Hoy es día no laborable con fines turísticos" : "Hoy es feriado";
  return ` ${today}: se usa el horario de domingo.`;
}

/**
 * Warning to show when the loaded timetable should not be trusted today, or null when it is valid
 * (or there is nothing to say). `todayYmd` is the date in the feed's own time zone.
 */
export function describeValidity(validity: NetworkValidity | null | undefined, todayYmd: string): string | null {
  if (!validity || !isYmd(todayYmd)) return null;
  const { start, end, assumed, projectedFrom } = validity;
  if (isYmd(end) && end < todayYmd) {
    return `Los horarios cargados vencieron el ${formatYmd(end)}. Las salidas pueden no coincidir con la realidad.`;
  }
  if (isYmd(start) && start > todayYmd) {
    return `Los horarios cargados rigen desde el ${formatYmd(start)}.`;
  }
  if (assumed && projectedFrom && isYmd(projectedFrom.start) && isYmd(projectedFrom.end)) {
    return (
      `Horarios de referencia: se repiten los de ${formatYmd(projectedFrom.start)} a ${formatYmd(projectedFrom.end)} ` +
      `según el día de la semana.${holidayNote(todayYmd)} Pueden no coincidir con el servicio actual.`
    );
  }
  if (assumed) {
    return "No se conoce la vigencia de los horarios de esta región; se asume que rigen todos los días.";
  }
  return null;
}
