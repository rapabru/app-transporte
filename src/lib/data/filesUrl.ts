// Where the large files are served from, when it is not the app itself:
//
//   NEXT_PUBLIC_FILES_URL                the Worker that publishes the R2 bucket (see worker/). It
//                                        serves the basemap and the per-stop departure files.
//   NEXT_PUBLIC_DEPARTURES_BASE_URL      a public bucket with only the departure files. It wins over
//                                        the other one, so each can be moved on its own.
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

/** Base URL that serves `<region>/departures/<file>`, or null when the app serves them from /data. */
export function departuresBase(departuresUrl: string | undefined, filesUrl: string | undefined): string | null {
  const files = parseBaseUrl(filesUrl);
  return parseBaseUrl(departuresUrl) ?? (files && `${files}/data`);
}

// Both variables are inlined at build time, so each has to be written out in full.
export const FILES_BASE = parseBaseUrl(process.env.NEXT_PUBLIC_FILES_URL);
export const DEPARTURES_BASE = departuresBase(process.env.NEXT_PUBLIC_DEPARTURES_BASE_URL, process.env.NEXT_PUBLIC_FILES_URL);

export function departuresPath(region: RegionId, file: string, base: string | null = DEPARTURES_BASE): string {
  return base ? `${base}/${region}/departures/${file}` : `/data/${region}/departures/${file}`;
}
