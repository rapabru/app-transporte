import { repairAccents } from "./accents";

/** Lowercase inside a name. "la", "las" and "los" only after "de": on their own they open one ("La Pampa", "Las Heras"). */
const LINKS = new Set(["al", "de", "del", "en", "y"]);
const ARTICLES = new Set(["el", "la", "las", "lo", "los"]);
/** Kept in capitals: roman numerals, route codes ("RP39") and acronyms, which have no other sign of being one. */
const CAPITALS = /^(?:[IVX]{2,}|R[NP]?\d+|KM\d+|YPF|UTN|UNLP|INTA|SRL|SA|RN|RP|TC|II|LP|AU\d+)$/;

/**
 * "AVENIDA DE LOS INCAS" as "Avenida de los Incas". A name that already has lowercase letters stays as it is.
 */
export function properCase(name: string): string {
  if (/\p{Ll}/u.test(name)) return name;
  let previous = "";
  const cased = name.replace(/[\p{L}\d]+/gu, (word, at: number) => {
    const lower = word.toLowerCase();
    const before = name.slice(0, at);
    // After a dash or a parenthesis, or between dots and apostrophes ("U. ILLIA", "O'BRIEN"), a word starts a name.
    const opens = before.trim() === "" || /(?:[-(/'´]\s*|\.)$/.test(before);
    const initial = name[at + word.length] === ".";
    const after = name.slice(at + word.length);
    const isLink =
      !opens &&
      !initial &&
      (LINKS.has(lower) ||
        (ARTICLES.has(lower) && previous === "de") ||
        // Not the letter of a street: "CALLE 137 A Y CALLE 2".
        (lower === "a" && /^\s+\p{L}{2}/u.test(after) && !/\d$/.test(previous)) ||
        (lower === "e" && /^\s+H?[IÍ]/.test(after)));
    previous = lower;
    if (isLink) return lower;
    if (CAPITALS.test(word)) return word;
    if (/^\d/.test(word)) return word.replace(/BIS$/, " bis").replace(/^(\d+)(RO|DO|TO)$/, (_, n, end) => n + end.toLowerCase());
    return lower === "bis" ? lower : word[0] + lower.slice(1);
  });
  return repairAccents(cased);
}
