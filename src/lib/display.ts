// Small text helpers for what real feeds put on screen.

/**
 * "a <destino>" for a departure. Some feeds already write the "a " (the CABA buses say
 * "a Est. Lanus"), and some leave the headsign empty.
 */
export function formatHeadsign(headsign: string): string {
  const text = headsign.trim();
  if (!text) return "";
  return /^a\s/i.test(text) ? text : `a ${text}`;
}

/**
 * The first item for each key, in order. Train branches are separate routes with the same
 * name ("Roca" six times at Constitución); riders only need to see it once.
 */
export function uniqueBy<T>(items: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
