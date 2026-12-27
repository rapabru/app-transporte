// Where the large files are served from, when it is not the app itself:
//
//   NEXT_PUBLIC_FILES_URL                the Worker that publishes the R2 bucket (see worker/). It
//                                        serves the basemap and the per-stop departure files.
//   NEXT_PUBLIC_DEPARTURES_BASE_URL      a public bucket with only the departure files. It wins over
//                                        the other one, so each can be moved on its own. With both, the
//                                        departures come from the other one when this one fails.
//
// The departures are most of the generated data (hundreds of MB for the AMBA). Without a bucket
// they are served from the app's own /data, like network.json, routing.json and lines/ always are.

import type { RegionId } from "@/lib/model/types";

/** A base URL without its trailing slash, or null. Only https URLs are accepted (http for localhost). */
export function parseBaseUrl(value: string | undefined | null): string | null {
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

/** Base URLs that serve `<region>/departures/<file>`, in the order to ask them. None when the app serves them from /data. */
export function departuresBases(departuresUrl: string | undefined, filesUrl: string | undefined): string[] {
  const files = parseBaseUrl(filesUrl);
  const bases = [parseBaseUrl(departuresUrl), files && `${files}/data`].filter((base) => base !== null);
  return [...new Set(bases)];
}

// Both variables are inlined at build time, so each has to be written out in full.
export const FILES_BASE = parseBaseUrl(process.env.NEXT_PUBLIC_FILES_URL);
export const DEPARTURES_BASES = departuresBases(process.env.NEXT_PUBLIC_DEPARTURES_BASE_URL, process.env.NEXT_PUBLIC_FILES_URL);

export function departuresPaths(region: RegionId, file: string, bases: string[] = DEPARTURES_BASES): string[] {
  return (bases.length > 0 ? bases : ["/data"]).map((base) => `${base}/${region}/departures/${file}`);
}
