// National holidays of Argentina (feriados nacionales). The timetable needs them because the public
// feeds are years old: their calendars are projected onto today (see gtfs/calendar-projection), and
// a projected week pattern knows nothing about this year's holidays. On a holiday the lines run
// their "domingos y feriados" timetable, so departures.ts runs the projected Sunday on these dates.
//
// What is computed, valid every year since Ley 27.399 (2017):
// - Fixed holidays (feriados inamovibles), Carnival Monday and Tuesday and Good Friday, which
//   hang off Easter Sunday.
// - Movable holidays (feriados trasladables) moved by art. 6 of the law: Tuesday and Wednesday to
//   the Monday before, Thursday and Friday to the Monday after. Saturday and Sunday stay where they
//   are; Decreto 614/2025 lets the government move those too, case by case, so that only shows up
//   through the yearly table below.
//
// What is decreed every year and so has to be listed by hand (DECREED): the days "con fines
// turísticos" (art. 7, up to three bridge days on a Monday or Friday), one-off national holidays
// and any movable holiday the government put elsewhere. Years missing from the table get only the
// computed holidays. Jueves Santo and the religious days of arts. 2 and 3 are días no laborables,
// not holidays, and are left out.
//
// Source of the tables: the official calendar at argentina.gob.ar/jefatura/feriados-nacionales-<year>.

import { addDays, type CivilDate, toGtfsDate, weekdayOf } from "./time";

export type HolidayKind =
  /** Ley 27.399 art. 1, never moved; includes Carnival and Good Friday. */
  | "inamovible"
  /** Ley 27.399 art. 1, moved by art. 6 (or by decree when it falls on a weekend). */
  | "trasladable"
  /** Bridge day "con fines turísticos" (art. 7), decreed every year. */
  | "turistico"
  /** One-off national holiday set by decree. */
  | "extraordinario";

export interface Holiday {
  /** YYYYMMDD. */
  date: string;
  name: string;
  kind: HolidayKind;
}

interface DecreedYear {
  /** Movable holidays that the government moved elsewhere than art. 6 would: law date -> actual date (YYYYMMDD). */
  moved?: Record<string, string>;
  /** Bridge days and one-off holidays of the year. */
  extra: Holiday[];
}

const TOURISM_DAY = "Día no laborable con fines turísticos";

/**
 * Per-year decisions of the government. Add a year when its calendar is published (the bridge
 * days must be set 50 days before the previous year ends, but have come out later than that).
 */
const DECREED: Record<number, DecreedYear> = {
  2025: {
    // Sunday 12 October was moved to Friday 10 October (Decreto 614/2025, art. 1).
    moved: { "20251012": "20251010" },
    // Decreto 1027/2024.
    extra: [
      { date: "20250502", name: TOURISM_DAY, kind: "turistico" },
      { date: "20250815", name: TOURISM_DAY, kind: "turistico" },
      { date: "20251121", name: TOURISM_DAY, kind: "turistico" },
    ],
  },
  2026: {
    extra: [
      // Resolución 164/2025 de la Jefatura de Gabinete.
      { date: "20260323", name: TOURISM_DAY, kind: "turistico" },
      { date: "20260710", name: TOURISM_DAY, kind: "turistico" },
      { date: "20261207", name: TOURISM_DAY, kind: "turistico" },
      // Decreto 1103/2026. The 10th (City of Buenos Aires and Córdoba) and the 11th (Province of
      // Buenos Aires) were holidays only in those districts, not national ones.
      { date: "20261109", name: "Visita de Su Santidad el Papa León XIV", kind: "extraordinario" },
    ],
  },
};

/** Easter Sunday of `year` in the Gregorian calendar (anonymous Gregorian computus, Meeus/Jones/Butcher). */
export function easterSunday(year: number): CivilDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return { year, month: Math.floor(n / 31), day: (n % 31) + 1 };
}

/**
 * Where art. 6 of Ley 27.399 puts a movable holiday: Tuesday and Wednesday go to the Monday
 * before, Thursday and Friday to the Monday after, any other day stays.
 */
export function movedHoliday(day: CivilDate): CivilDate {
  switch (weekdayOf(day)) {
    case 2: // Tuesday
      return addDays(day, -1);
    case 3: // Wednesday
      return addDays(day, -2);
    case 4: // Thursday
      return addDays(day, 4);
    case 5: // Friday
      return addDays(day, 3);
    default:
      return day;
  }
}

const FIXED: [month: number, day: number, name: string][] = [
  [1, 1, "Año Nuevo"],
  [3, 24, "Día Nacional de la Memoria por la Verdad y la Justicia"],
  [4, 2, "Día del Veterano y de los Caídos en la Guerra de Malvinas"],
  [5, 1, "Día del Trabajador"],
  [5, 25, "Día de la Revolución de Mayo"],
  [6, 20, "Paso a la Inmortalidad del General Don Manuel Belgrano"],
  [7, 9, "Día de la Independencia"],
  [12, 8, "Día de la Inmaculada Concepción de María"],
  [12, 25, "Navidad"],
];

const MOVABLE: [month: number, day: number, name: string][] = [
  [6, 17, "Paso a la Inmortalidad del General Don Martín Miguel de Güemes"],
  [8, 17, "Paso a la Inmortalidad del General Don José de San Martín"],
  [10, 12, "Día del Respeto a la Diversidad Cultural"],
  [11, 20, "Día de la Soberanía Nacional"],
];

function computeHolidays(year: number): Holiday[] {
  const decreed = DECREED[year];
  const out: Holiday[] = FIXED.map(([month, day, name]) => ({
    date: toGtfsDate({ year, month, day }),
    name,
    kind: "inamovible" as const,
  }));
  const easter = easterSunday(year);
  out.push(
    { date: toGtfsDate(addDays(easter, -48)), name: "Carnaval", kind: "inamovible" },
    { date: toGtfsDate(addDays(easter, -47)), name: "Carnaval", kind: "inamovible" },
    { date: toGtfsDate(addDays(easter, -2)), name: "Viernes Santo", kind: "inamovible" },
  );
  for (const [month, day, name] of MOVABLE) {
    const lawDate = toGtfsDate({ year, month, day });
    const date = decreed?.moved?.[lawDate] ?? toGtfsDate(movedHoliday({ year, month, day }));
    out.push({ date, name, kind: "trasladable" });
  }
  if (decreed) out.push(...decreed.extra);
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

const byYear = new Map<number, { list: Holiday[]; byDate: Map<string, Holiday> }>();

function yearOf(year: number) {
  let entry = byYear.get(year);
  if (!entry) {
    const list = computeHolidays(year);
    const byDate = new Map<string, Holiday>();
    for (const h of list) if (!byDate.has(h.date)) byDate.set(h.date, h);
    byYear.set(year, (entry = { list, byDate }));
  }
  return entry;
}

/**
 * National holidays of `year`, sorted by date. Two holidays may share a date (2 April and Good
 * Friday did in 2021); both are listed.
 */
export function argentineHolidays(year: number): Holiday[] {
  return yearOf(year).list.map((h) => ({ ...h }));
}

/** The national holiday on `day`, if there is one (the first listed when two share the date). */
export function argentineHolidayOn(day: CivilDate): Holiday | undefined {
  const h = yearOf(day.year).byDate.get(toGtfsDate(day));
  return h && { ...h };
}

export function isArgentineHoliday(day: CivilDate): boolean {
  return yearOf(day.year).byDate.has(toGtfsDate(day));
}
