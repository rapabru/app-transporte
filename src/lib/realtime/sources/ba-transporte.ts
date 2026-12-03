import type { RegionId } from "@/lib/model/types";
import { getKnownStopIds } from "@/lib/server/known-stops";
import { warnOnce } from "@/lib/server/warn-once";
import type { Arrival, ArrivalsSource } from "../types";
import { decodeTripUpdates, STOP_NO_DATA, STOP_SKIPPED, TRIP_CANCELED, TRIP_DELETED, type StopTimeEvent } from "./gtfs-rt";

/**
 * Live arrivals from the Buenos Aires City transport API (API Transporte). It needs a
 * client_id and client_secret, which the API takes as URL query parameters: the URL is
 * therefore a secret, and it never goes into an error, a log line or a response.
 *
 * Each feed is downloaded whole at most once per `FEED_TTL_MS` per instance, indexed by
 * stop, and every stop asked for in that window is answered from the index. The per-stop
 * cache in `getArrivals` sits on top of this.
 *
 * Feeds:
 * - subte: `/subtes/forecastGTFS`, JSON (Header.timestamp, Entity[].Linea with Route_Id,
 *   Direction_ID and Estaciones[] of stop_id, stop_name, arrival/departure {time, delay}).
 * - colectivos: `/colectivos/tripUpdates`, GTFS-Realtime protobuf.
 *
 * Ids follow the static GTFS of the same open-data portal, as the ingest writes them
 * (`<region>:<feed>:<raw id>`, see FeedBuilder in src/lib/gtfs/normalize.ts):
 * - stops: `amba:colectivos:<stop_id>`; subte platforms (`1076N`, `1094E`...) fold into
 *   their station (`amba:subte:1076`), as the ingest does with parent_station.
 * - routes: `amba:subte:<Route_Id>` (`LineaA`, `PM-Civico`) and `amba:colectivos:<route_id>`.
 * Whether the live ids really match the static ones cannot be checked without
 * credentials, so every load counts the live stops that are not in the region's
 * stop list and warns once per feed.
 */

export const BA_TRANSPORTE_BASE_URL = "https://apitransporte.buenosaires.gob.ar";
/** One download per feed per this window, however many stops are asked for. */
export const FEED_TTL_MS = 15_000;
export const FETCH_TIMEOUT_MS = 8_000;
/** A whole-city feed is a few MB; anything far beyond that is not a feed. */
export const MAX_FEED_BYTES = 32 * 1024 * 1024;
export const MAX_ARRIVALS_PER_STOP = 8;
/** A prediction this far in the past still shows ("ahora"): the vehicle may be at the stop. */
export const PAST_GRACE_MS = 30_000;

export type BaFeedId = "subte" | "colectivos";

interface FeedSpec {
  path: string;
  format: "json" | "protobuf";
}

/** Trains (`/trenes/tripUpdates`) are left out: the region does not flag them as live (hasLiveFeed). */
export const BA_FEEDS: Record<BaFeedId, FeedSpec> = {
  subte: { path: "/subtes/forecastGTFS", format: "json" },
  colectivos: { path: "/colectivos/tripUpdates", format: "protobuf" },
};

export interface BaCredentials {
  clientId: string;
  clientSecret: string;
}

export interface BaTransporteDeps {
  fetch?: typeof fetch;
  clock?: () => number;
  /** Default: the stop list the API routes validate against. */
  knownStopIds?: (region: RegionId) => Promise<Set<string> | null>;
  baseUrl?: string;
}

/** One live prediction, already in the app's ids. */
interface LiveCall {
  stopId: string;
  arrival: Arrival;
}

/** What parsing a feed yields, before indexing. */
export interface ParsedFeed {
  calls: LiveCall[];
  /** Every stop id the feed mentions (in app ids), with or without a usable time. */
  stopIds: Set<string>;
  /** Predictions dropped because they name no stop. */
  withoutStop: number;
}

interface FeedIndex {
  /** Predictions per stop, sorted by time. */
  byStop: Map<string, Arrival[]>;
}

const REGION: RegionId = "amba";

function prefixed(feed: BaFeedId, raw: string): string {
  return `${REGION}:${feed}:${raw}`;
}

/** Subte platforms are `<station>` plus N/S/E/O; the app shows one stop per station. */
export function subteStationId(raw: string): string {
  const platform = /^(\d+)[NSEO]$/.exec(raw);
  return prefixed("subte", platform ? platform[1] : raw);
}

/** Which live feed covers a stop of the app, from its id. */
export function feedForStop(stopId: string): BaFeedId | null {
  const [region, feed] = stopId.split(":", 2);
  if (region !== REGION) return null;
  return feed === "subte" || feed === "colectivos" ? feed : null;
}

// ---------------------------------------------------------------- subte (JSON)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function idText(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * `/subtes/forecastGTFS`. Stations the feed has no forecast for carry `time: 0` or a time
 * equal to Header.timestamp (as observed by other consumers); those are skipped. The JSON
 * has no headsign, so the trip's last station stands in for it.
 */
export function parseSubteForecast(data: unknown): ParsedFeed {
  if (!isRecord(data) || !Array.isArray(data.Entity)) {
    throw new Error("forecastGTFS: unexpected response (no Entity list)");
  }
  const headerTime = isRecord(data.Header) ? (finite(data.Header.timestamp) ?? 0) : 0;
  const out: ParsedFeed = { calls: [], stopIds: new Set(), withoutStop: 0 };
  for (const entity of data.Entity) {
    const line = isRecord(entity) ? entity.Linea : undefined;
    if (!isRecord(line) || !Array.isArray(line.Estaciones)) continue;
    const route = idText(line.Route_Id);
    if (!route) continue;
    const stations = line.Estaciones.filter(isRecord);
    const last = stations[stations.length - 1];
    const headsign = typeof last?.stop_name === "string" ? last.stop_name.trim() : "";
    for (const station of stations) {
      const raw = idText(station.stop_id);
      if (!raw) {
        out.withoutStop++;
        continue;
      }
      const stopId = subteStationId(raw);
      out.stopIds.add(stopId);
      const event = [station.arrival, station.departure].find((e): e is Record<string, unknown> => {
        if (!isRecord(e)) return false;
        const time = finite(e.time);
        return time !== undefined && time > 0 && !(headerTime > 0 && Math.abs(time - headerTime) <= 1);
      });
      if (!event) continue;
      out.calls.push({
        stopId,
        arrival: {
          routeId: prefixed("subte", route),
          headsign,
          at: (event.time as number) * 1000,
          delaySec: finite(event.delay) ?? 0,
        },
      });
    }
  }
  return out;
}

// ------------------------------------------------------- colectivos (GTFS-RT)

function eventTime(e: StopTimeEvent | undefined): number | undefined {
  return e?.time !== undefined && e.time > 0 ? e.time : undefined;
}

/**
 * GTFS-Realtime TripUpdates. A stop needs an absolute time (a bare delay would need the
 * static timetable of that very trip). GTFS-RT carries no headsign: it stays empty.
 */
export function parseTripUpdatesFeed(feed: BaFeedId, bytes: Uint8Array): ParsedFeed {
  const decoded = decodeTripUpdates(bytes);
  const out: ParsedFeed = { calls: [], stopIds: new Set(), withoutStop: 0 };
  for (const trip of decoded.tripUpdates) {
    if (trip.scheduleRelationship === TRIP_CANCELED || trip.scheduleRelationship === TRIP_DELETED) continue;
    if (!trip.routeId) continue;
    const routeId = prefixed(feed, trip.routeId);
    for (const update of trip.stopTimeUpdates) {
      if (!update.stopId) {
        out.withoutStop++;
        continue;
      }
      const stopId = prefixed(feed, update.stopId);
      out.stopIds.add(stopId);
      if (update.scheduleRelationship === STOP_SKIPPED || update.scheduleRelationship === STOP_NO_DATA) continue;
      const time = eventTime(update.arrival) ?? eventTime(update.departure);
      if (time === undefined) continue;
      const delaySec = update.arrival?.delay ?? update.departure?.delay ?? trip.delay ?? 0;
      out.calls.push({ stopId, arrival: { routeId, headsign: "", at: time * 1000, delaySec } });
    }
  }
  return out;
}

function indexByStop(parsed: ParsedFeed): FeedIndex {
  const byStop = new Map<string, Arrival[]>();
  for (const { stopId, arrival } of parsed.calls) {
    let list = byStop.get(stopId);
    if (!list) byStop.set(stopId, (list = []));
    list.push(arrival);
  }
  for (const list of byStop.values()) list.sort((a, b) => a.at - b.at);
  return { byStop };
}

// ------------------------------------------------------------------- source

/** Removes both credentials (raw and URL-encoded) from any text before it can leave this module. */
function redact(text: string, creds: BaCredentials): string {
  let out = text;
  for (const secret of [creds.clientSecret, creds.clientId]) {
    for (const form of new Set([secret, encodeURIComponent(secret)])) {
      if (form) out = out.split(form).join("***");
    }
  }
  return out;
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}

/**
 * The BA Transporte source for these credentials. Each call makes an independent source
 * with its own feed cache; `baTransporteFromEnv` keeps one per process.
 */
export function createBaTransporteSource(creds: BaCredentials, deps: BaTransporteDeps = {}): ArrivalsSource {
  const clock = deps.clock ?? (() => Date.now());
  const base = (deps.baseUrl ?? BA_TRANSPORTE_BASE_URL).replace(/\/+$/, "");
  const knownStopIds = deps.knownStopIds ?? getKnownStopIds;
  const feeds = new Map<BaFeedId, { startedAt: number; index: Promise<FeedIndex> }>();

  /** An error safe to show anywhere, logged once per feed and kind of failure. */
  function failure(feed: BaFeedId, kind: string, reason: string): Error {
    const message = redact(`[ba-transporte] ${feed}: ${reason}`, creds);
    warnOnce(`ba-transporte-${feed}-${kind}`, message);
    return new Error(message);
  }

  async function download(feed: BaFeedId): Promise<Uint8Array> {
    const url = new URL(base + BA_FEEDS[feed].path);
    url.searchParams.set("client_id", creds.clientId);
    url.searchParams.set("client_secret", creds.clientSecret);
    let res: Response;
    try {
      res = await (deps.fetch ?? fetch)(url, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    } catch (err) {
      // The underlying error may quote the URL: only its kind goes out.
      throw isTimeout(err)
        ? failure(feed, "timeout", `no answer in ${FETCH_TIMEOUT_MS / 1000} s`)
        : failure(feed, "network", "request failed");
    }
    if (!res.ok) {
      void res.body?.cancel().catch(() => {});
      const hint = res.status === 401 || res.status === 403 ? " (check BA_TRANSPORTE_CLIENT_ID / BA_TRANSPORTE_CLIENT_SECRET)" : "";
      throw failure(feed, `http-${res.status}`, `HTTP ${res.status}${hint}`);
    }
    const declared = Number(res.headers.get("content-length"));
    if (declared > MAX_FEED_BYTES) {
      void res.body?.cancel().catch(() => {});
      throw failure(feed, "too-large", `response of ${declared} bytes is over the ${MAX_FEED_BYTES} byte limit`);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      throw isTimeout(err)
        ? failure(feed, "timeout", `no answer in ${FETCH_TIMEOUT_MS / 1000} s`)
        : failure(feed, "network", "response cut short");
    }
    if (bytes.length > MAX_FEED_BYTES) {
      throw failure(feed, "too-large", `response of ${bytes.length} bytes is over the ${MAX_FEED_BYTES} byte limit`);
    }
    return bytes;
  }

  function parse(feed: BaFeedId, bytes: Uint8Array): ParsedFeed {
    try {
      if (BA_FEEDS[feed].format === "protobuf") return parseTripUpdatesFeed(feed, bytes);
      let data: unknown;
      try {
        data = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        // JSON.parse quotes the start of the body, which could echo the request URL.
        throw new Error("response is not JSON");
      }
      return parseSubteForecast(data);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "unreadable";
      throw failure(feed, "invalid", `invalid response: ${detail}`);
    }
  }

  /** Warns once per feed when the live ids do not match the static stop list. */
  async function checkStopIds(feed: BaFeedId, parsed: ParsedFeed): Promise<void> {
    if (parsed.withoutStop > 0) {
      warnOnce(
        `ba-transporte-${feed}-no-stop-id`,
        `[ba-transporte] ${feed}: ${parsed.withoutStop} predictions name no stop_id and are dropped.`,
      );
    }
    const known = await knownStopIds(REGION).catch(() => null);
    if (!known || parsed.stopIds.size === 0) return;
    const unknown = [...parsed.stopIds].filter((id) => !known.has(id));
    if (unknown.length === 0) return;
    warnOnce(
      `ba-transporte-${feed}-unknown-stops`,
      `[ba-transporte] ${feed}: ${unknown.length} of ${parsed.stopIds.size} stops in the live feed are not in ` +
        `stop-ids.json (e.g. ${unknown.slice(0, 5).join(", ")}); their arrivals never reach a stop of the app. ` +
        `Check how the live stop ids map to the static GTFS.`,
    );
  }

  async function load(feed: BaFeedId): Promise<FeedIndex> {
    const parsed = parse(feed, await download(feed));
    await checkStopIds(feed, parsed);
    return indexByStop(parsed);
  }

  /** The feed's index, downloading it at most once per TTL. A failure is kept for the TTL too. */
  function feedIndex(feed: BaFeedId): Promise<FeedIndex> {
    const hit = feeds.get(feed);
    if (hit && clock() - hit.startedAt < FEED_TTL_MS) return hit.index;
    const index = load(feed);
    // Callers handle the rejection; this only keeps an unobserved one from being reported as unhandled.
    index.catch(() => {});
    feeds.set(feed, { startedAt: clock(), index });
    return index;
  }

  return {
    id: "ba-transporte",
    simulated: false,
    async fetchArrivals(region, stopId, now) {
      const feed = region === REGION ? feedForStop(stopId) : null;
      // No live feed for this stop: rejecting makes getArrivals answer with the timetable.
      if (!feed) throw new Error(`[ba-transporte] no live feed for ${region}/${stopId}`);
      const index = await feedIndex(feed);
      const from = now.getTime() - PAST_GRACE_MS;
      return (index.byStop.get(stopId) ?? []).filter((a) => a.at >= from).slice(0, MAX_ARRIVALS_PER_STOP);
    },
  };
}

type Env = Record<string, string | undefined>;

let shared: { key: string; source: ArrivalsSource } | null = null;

/**
 * The source configured by `BA_TRANSPORTE_CLIENT_ID` and `BA_TRANSPORTE_CLIENT_SECRET`
 * (and optionally `BA_TRANSPORTE_BASE_URL`), one per process so the feed cache lasts
 * between requests. Without both credentials it warns once (naming the variables, never
 * their values) and returns null: live arrivals stay off.
 */
export function baTransporteFromEnv(env: Env): ArrivalsSource | null {
  const clientId = env.BA_TRANSPORTE_CLIENT_ID?.trim() ?? "";
  const clientSecret = env.BA_TRANSPORTE_CLIENT_SECRET?.trim() ?? "";
  if (!clientId || !clientSecret) {
    const missing = [!clientId && "BA_TRANSPORTE_CLIENT_ID", !clientSecret && "BA_TRANSPORTE_CLIENT_SECRET"].filter(Boolean);
    warnOnce(
      "ba-transporte-credentials",
      `[realtime] REALTIME_SOURCE=ba-transporte but ${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set: live arrivals are off.`,
    );
    return null;
  }
  const baseUrl = env.BA_TRANSPORTE_BASE_URL?.trim() || BA_TRANSPORTE_BASE_URL;
  if (!isHttpsUrl(baseUrl)) {
    warnOnce("ba-transporte-base-url", "[realtime] BA_TRANSPORTE_BASE_URL is not an https URL: live arrivals are off.");
    return null;
  }
  const key = JSON.stringify([clientId, clientSecret, baseUrl]);
  if (shared?.key !== key) shared = { key, source: createBaTransporteSource({ clientId, clientSecret }, { baseUrl }) };
  return shared.source;
}

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.search && !url.hash;
  } catch {
    return false;
  }
}
