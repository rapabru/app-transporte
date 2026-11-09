import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { REGION_IDS } from "@/lib/connectors";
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
 * `https://$VERCEL_URL`.
 *
 * SSRF: this URL is used for a server-side fetch, so it must NEVER be derived
 * from the request (Host, X-Forwarded-Host/Proto, Origin, Referer...): anyone
 * could then aim the server at an address of their choosing. That is why this
 * module takes no request at all and reads environment variables only. With
 * neither variable set there is no fallback.
 */
export function siteOrigin(env: Env): string | null {
  const explicit = env.SITE_ORIGIN?.trim();
  const vercel = env.VERCEL_URL?.trim();
  const raw = explicit || (vercel ? `https://${vercel}` : "");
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

function toStopSet(network: unknown): Set<string> | null {
  const stops = (network as Partial<NetworkBundle> | null)?.stops;
  if (!Array.isArray(stops)) return null;
  const ids = new Set<string>();
  for (const stop of stops) if (typeof stop?.id === "string") ids.add(stop.id);
  // A network without stops cannot vouch for anything: treat it as unavailable, not as "every stop is unknown".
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
 * Reads `public/data/<region>/network.json` from disk; when that is not in the
 * deployment (serverless output does not carry `public/` unless it is traced),
 * fetches it from the site itself, see `siteOrigin`. Results are cached per
 * region, loads are shared between concurrent callers, and a failed refresh
 * keeps serving the previous list.
 */
export function createKnownStops(deps: KnownStopsDeps = {}) {
  const clock = deps.clock ?? (() => Date.now());
  const entries = new Map<RegionId, Entry>();
  const inflight = new Map<RegionId, Promise<Set<string> | null>>();

  async function load(region: RegionId): Promise<Set<string> | null> {
    try {
      const read = deps.readFile ?? ((path: string) => readFile(path, "utf8"));
      const cwd = deps.cwd ?? (() => process.cwd());
      const fromDisk = toStopSet(JSON.parse(await read(join(cwd(), "public", "data", region, "network.json"))));
      if (fromDisk) return fromDisk;
    } catch {
      // Not on disk: try the site itself below.
    }
    try {
      const origin = siteOrigin(deps.env ?? process.env);
      if (!origin) {
        warnOnce(`known-stops-${region}`, `[reports] No stop list for ${region}: no file on disk and neither SITE_ORIGIN nor VERCEL_URL to fetch it from.`);
        return null;
      }
      const res = await (deps.fetch ?? fetch)(`${origin}/data/${region}/network.json`, {
        cache: "no-store",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (res.ok) return toStopSet(await res.json());
      warnOnce(`known-stops-${region}`, `[reports] No stop list for ${region}: ${origin} answered ${res.status}.`);
    } catch {
      warnOnce(`known-stops-${region}`, `[reports] No stop list for ${region}: the fallback fetch failed.`);
    }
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
      pending = refresh(region).finally(() => inflight.delete(region));
      inflight.set(region, pending);
    }
    return pending;
  };
}

export const getKnownStopIds = createKnownStops();
