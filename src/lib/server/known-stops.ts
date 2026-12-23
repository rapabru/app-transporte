import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { REGION_IDS } from "@/lib/connectors";
import { decodeNetwork, type NetworkFile } from "@/lib/model/network-file";
import type { NetworkBundle, RegionId } from "@/lib/model/types";
import { STOP_ID_MAX } from "@/lib/reports/types";
import { warnOnce } from "./warn-once";

type Env = Record<string, string | undefined>;

/** How long a loaded stop list is trusted. */
export const STOPS_TTL_MS = 10 * 60 * 1000;
/** After a failed load, how long before trying again: a broken source must not be hit on every request. */
export const STOPS_RETRY_MS = 30 * 1000;
const FETCH_TIMEOUT_MS = 8_000;

/** Cheap shape check for a stop id taken from a request, before looking it up. */
export function isStopIdShape(value: string): boolean {
  return value.length > 0 && value.length <= STOP_ID_MAX;
}

/**
 * Origin of this very site, from configuration only: `SITE_ORIGIN`, else
 * `https://$VERCEL_PROJECT_PRODUCTION_URL` (the project's own domain), else
 * `https://$VERCEL_URL` (the URL of this deployment, which is often behind
 * deployment protection and then answers 401).
 *
 * SSRF: this URL is used for a server-side fetch, so it must NEVER be derived
 * from the request (Host, X-Forwarded-Host/Proto, Origin, Referer...): anyone
 * could then aim the server at an address of their choosing. That is why this
 * module takes no request at all and reads environment variables only. With
 * neither variable set there is no fallback.
 */
export function siteOrigin(env: Env): string | null {
  const explicit = env.SITE_ORIGIN?.trim();
  const production = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  const deployment = env.VERCEL_URL?.trim();
  const raw = explicit || (production ? `https://${production}` : deployment ? `https://${deployment}` : "");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    // fall through
  }
  warnOnce("site-origin-invalid", "[reports] SITE_ORIGIN is not a valid http(s) origin: the stop list fallback is off.");
  return null;
}

/**
 * Files that list a region's stops, in order of preference: the compact id list the ingest
 * writes next to the network (a few hundred KB even for a whole city), then the full network
 * for data generated before that list existed. The network carries every shape, so parsing
 * it per instance every few minutes is what the compact file avoids.
 */
export const STOP_FILES = ["stop-ids.json", "network.json"] as const;

function toStopSet(data: unknown): Set<string> | null {
  const ids = new Set<string>();
  if (Array.isArray(data)) {
    for (const id of data) if (typeof id === "string") ids.add(id);
  } else {
    if (!data || typeof data !== "object") return null;
    let stops: unknown;
    try {
      stops = (decodeNetwork(data as NetworkFile) as Partial<NetworkBundle>).stops;
    } catch {
      // A broken or unknown layout vouches for nothing.
      return null;
    }
    if (!Array.isArray(stops)) return null;
    for (const stop of stops) if (typeof stop?.id === "string") ids.add(stop.id);
  }
  // A list without stops cannot vouch for anything: treat it as unavailable, not as "every stop is unknown".
  return ids.size > 0 ? ids : null;
}

export interface KnownStopsDeps {
  /** Reads a file as text (default: node:fs). */
  readFile?: (path: string) => Promise<string>;
  fetch?: typeof fetch;
  /** Default: `process.env`, read at call time. */
  env?: Env;
  cwd?: () => string;
  clock?: () => number;
}

interface Entry {
  ids: Set<string> | null;
  expiresAt: number;
}

/**
 * Stop ids that exist in each region, for validating ids that come from users.
 * Reads `public/data/<region>/stop-ids.json` from disk, or `network.json` when that
 * is missing; when neither is in the deployment (serverless output does not carry
 * `public/` unless it is traced), fetches them from the site itself in the same order,
 * see `siteOrigin`. Results are cached per
 * region, loads are shared between concurrent callers, an expired list keeps
 * being served while it reloads, and a failed refresh keeps serving the
 * previous list.
 */
export function createKnownStops(deps: KnownStopsDeps = {}) {
  const clock = deps.clock ?? (() => Date.now());
  const entries = new Map<RegionId, Entry>();
  const inflight = new Map<RegionId, Promise<Set<string> | null>>();

  async function load(region: RegionId): Promise<Set<string> | null> {
    const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
    const cwd = deps.cwd ?? (() => process.cwd());
    for (const file of STOP_FILES) {
      try {
        // turbopackIgnore keeps Turbopack from tracing this join: with the region unknown it walks all
        // of public/data at build time. The stop lists reach the functions through
        // outputFileTracingIncludes in next.config.ts instead.
        const path = join(/* turbopackIgnore: true */ cwd(), "public", "data", region, file);
        const fromDisk = toStopSet(JSON.parse(await read(path)));
        if (fromDisk) return fromDisk;
      } catch {
        // Not on disk (serverless output does not carry public/ unless traced): next candidate.
      }
    }
    const origin = siteOrigin(deps.env ?? process.env);
    if (!origin) {
      warnOnce(
        `known-stops-${region}`,
        `[reports] No stop list for ${region}: no file on disk and none of SITE_ORIGIN, VERCEL_PROJECT_PRODUCTION_URL or VERCEL_URL to fetch it from.`,
      );
      return null;
    }
    let answered = "no answer";
    for (const file of STOP_FILES) {
      try {
        const res = await (deps.fetch ?? fetch)(`${origin}/data/${region}/${file}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (res.ok) {
          const fromSite = toStopSet(await res.json());
          if (fromSite) return fromSite;
          answered = "an unusable list";
        } else {
          answered = `status ${res.status}`;
        }
      } catch {
        answered = "a failed request";
      }
    }
    warnOnce(`known-stops-${region}`, `[reports] No stop list for ${region}: ${origin} gave ${answered}.`);
    return null;
  }

  async function refresh(region: RegionId): Promise<Set<string> | null> {
    const fresh = await load(region);
    const ids = fresh ?? entries.get(region)?.ids ?? null;
    entries.set(region, { ids, expiresAt: clock() + (fresh ? STOPS_TTL_MS : STOPS_RETRY_MS) });
    return ids;
  }

  /** The region's stop ids, or null when no list is available (callers decide how to degrade). */
  return function getKnownStopIds(region: RegionId): Promise<Set<string> | null> {
    // Region comes from a request: never let an unchecked value reach a path or a URL.
    if (!REGION_IDS.includes(region)) return Promise.resolve(null);
    const entry = entries.get(region);
    if (entry && clock() < entry.expiresAt) return Promise.resolve(entry.ids);
    let pending = inflight.get(region);
    if (!pending) {
      pending = refresh(region)
        .catch(() => null)
        .finally(() => inflight.delete(region));
      inflight.set(region, pending);
    }
    // An expired list still vouches for the stops while the refresh runs: waiting would stall
    // every request behind the reload. Only a region with nothing loaded yet has to wait.
    if (entry?.ids) return Promise.resolve(entry.ids);
    return pending;
  };
}

export const getKnownStopIds = createKnownStops();
