// Where the per-stop departure files are served from. They are most of the generated data
// (hundreds of MB for the AMBA), so production can serve them from a public bucket instead of
// the app's own /data, while network.json, routing.json and lines/ stay with the app.

import type { RegionId } from "@/lib/model/types";

/**
 * The base URL that serves `<region>/departures/<file>`, without a trailing slash, or null to
 * use `/data/<region>/departures/<file>`. Only https URLs are accepted (http for localhost).
 */
export function parseDeparturesBase(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    if (url.search || url.hash || url.username || url.password) return null;
    return url.href.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

/** NEXT_PUBLIC_DEPARTURES_BASE_URL, inlined at build time. */
export const DEPARTURES_BASE = parseDeparturesBase(process.env.NEXT_PUBLIC_DEPARTURES_BASE_URL);

export function departuresPath(region: RegionId, file: string, base: string | null = DEPARTURES_BASE): string {
  return base ? `${base}/${region}/departures/${file}` : `/data/${region}/departures/${file}`;
}
