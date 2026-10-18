import type { Freshness } from "@/lib/model/types";

/** Live data older than this is shown as "última señal hace X". */
export const LIVE_MAX_AGE_MS = 60_000;
/** Beyond this the signal is considered lost and we fall back to the timetable. */
export const STALE_MAX_AGE_MS = 10 * 60_000;

export function classifyFreshness(updatedAt: number | null, now: number): Freshness {
  if (updatedAt === null) return { kind: "scheduled" };
  const age = now - updatedAt;
  if (age <= LIVE_MAX_AGE_MS) return { kind: "live", updatedAt };
  if (age <= STALE_MAX_AGE_MS) return { kind: "stale", updatedAt };
  return { kind: "scheduled" };
}
