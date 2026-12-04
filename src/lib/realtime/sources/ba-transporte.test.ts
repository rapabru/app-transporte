import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { resetWarnOnce } from "@/lib/server/warn-once";
import { createTtlCache } from "../cache";
import { activeSource } from "../index";
import { getArrivals } from "../service";
import type { Arrival } from "../types";
import { encodeFeed } from "./__fixtures__/encode-gtfs-rt";
import {
  BA_TRANSPORTE_BASE_URL,
  createBaTransporteSource,
  FEED_TTL_MS,
  parseSubteForecast,
  subteStationId,
  type BaTransporteDeps,
} from "./ba-transporte";
import { STOP_SKIPPED, TRIP_CANCELED } from "./gtfs-rt";

const T = 1_764_763_200; // Header.timestamp of the fixtures, in seconds
const NOW = new Date(T * 1000);
const creds = { clientId: "id-4f1c9e", clientSecret: "s3cr3t/+&value" };
const forecast: unknown = JSON.parse(readFileSync(join(__dirname, "__fixtures__", "subte-forecastGTFS.json"), "utf8"));

const busFeed = encodeFeed(T, [
  {
    tripId: "t1",
    routeId: "1234",
    delay: 90,
    stops: [
      { stopId: "691100952", arrival: { time: T + 120, delay: 60 } },
      { stopId: "628117050", arrival: { time: T + 300 } }, // no own delay: the trip's
      { stopId: "6490106165", departure: { time: T + 400 } },
    ],
  },
  { tripId: "t2", routeId: "1234", stops: [{ stopId: "691100952", arrival: { time: T - 600 } }] }, // already gone
  { tripId: "t3", routeId: "99", stops: [{ stopId: "691100952", arrival: { time: T + 60 } }] },
  { tripId: "t4", routeId: "1234", relationship: TRIP_CANCELED, stops: [{ stopId: "691100952", arrival: { time: T + 30 } }] },
  { tripId: "t5", routeId: "1234", stops: [{ stopId: "691100952", relationship: STOP_SKIPPED, arrival: { time: T + 40 } }] },
]);

const KNOWN = new Set([
  "amba:subte:1073",
  "amba:subte:1074",
  "amba:subte:1075",
  "amba:subte:1076",
  "amba:subte:1059",
  "amba:colectivos:691100952",
  "amba:colectivos:628117050",
  "amba:colectivos:6490106165",
]);

function okBody(url: URL): Response {
  if (url.pathname === "/subtes/forecastGTFS") return new Response(JSON.stringify(forecast));
  if (url.pathname === "/colectivos/tripUpdates") return new Response(busFeed.slice().buffer as ArrayBuffer);
  return new Response("not found", { status: 404 });
}

function setup(respond: (url: URL) => Response | Promise<Response> = okBody, extra: BaTransporteDeps = {}) {
  let t = T * 1000;
  const calls: URL[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    return respond(url);
  });
  const source = createBaTransporteSource(creds, {
    fetch: fetchMock as unknown as typeof fetch,
    clock: () => t,
    knownStopIds: async () => KNOWN,
    ...extra,
  });
  return { source, calls, fetchMock, advance: (ms: number) => (t += ms) };
}

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  resetWarnOnce();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
});

const warnings = (): string[] => warn.mock.calls.map((c) => c.map(String).join(" "));

describe("subte forecastGTFS", () => {
  it("folds platforms into their station, as the static ingest does", () => {
    expect(subteStationId("1073N")).toBe("amba:subte:1073");
    expect(subteStationId("1094E")).toBe("amba:subte:1094");
    expect(subteStationId("1094O")).toBe("amba:subte:1094");
    expect(subteStationId("1076")).toBe("amba:subte:1076");
  });

  it("parses the documented layout, skipping placeholder times and stations without stop_id", () => {
    const parsed = parseSubteForecast(forecast);
    expect(parsed.withoutStop).toBe(1);
    expect(parsed.stopIds).toContain("amba:subte:9999");
    // Plaza de Mayo northbound has time 0 and Perú the header's own timestamp: no forecast.
    expect(parsed.calls.find((c) => c.stopId === "amba:subte:1075")).toBeUndefined();
    expect(parsed.calls.filter((c) => c.stopId === "amba:subte:1076")).toHaveLength(1);
  });

  it("answers a station with the trains of both directions, headed by their last station", async () => {
    const { source, calls } = setup();
    const arrivals = await source.fetchArrivals("amba", "amba:subte:1073", NOW);
    expect(arrivals).toEqual<Arrival[]>([
      { routeId: "amba:subte:LineaA", headsign: "San Pedrito", at: (T + 180) * 1000, delaySec: 30 },
      { routeId: "amba:subte:LineaA", headsign: "Plaza de Mayo", at: (T + 300) * 1000, delaySec: -15 },
    ]);
    expect(source.simulated).toBe(false);
    expect(calls[0].origin + calls[0].pathname).toBe(`${BA_TRANSPORTE_BASE_URL}/subtes/forecastGTFS`);
    expect(calls[0].searchParams.get("client_id")).toBe(creds.clientId);
    expect(calls[0].searchParams.get("client_secret")).toBe(creds.clientSecret);
  });

  it("rejects a response without the Entity list", async () => {
    const { source } = setup(() => new Response(JSON.stringify({ Header: {} })));
    await expect(source.fetchArrivals("amba", "amba:subte:1073", NOW)).rejects.toThrow(/no Entity list/);
  });
});

describe("colectivos tripUpdates", () => {
  it("turns the trip updates of a stop into arrivals", async () => {
    const { source, calls } = setup();
    const arrivals = await source.fetchArrivals("amba", "amba:colectivos:691100952", NOW);
    expect(arrivals).toEqual<Arrival[]>([
      { routeId: "amba:colectivos:99", headsign: "", at: (T + 60) * 1000, delaySec: 0 },
      { routeId: "amba:colectivos:1234", headsign: "", at: (T + 120) * 1000, delaySec: 60 },
    ]);
    expect(calls[0].pathname).toBe("/colectivos/tripUpdates");
    expect(await source.fetchArrivals("amba", "amba:colectivos:628117050", NOW)).toEqual([
      { routeId: "amba:colectivos:1234", headsign: "", at: (T + 300) * 1000, delaySec: 90 },
    ]);
    expect((await source.fetchArrivals("amba", "amba:colectivos:6490106165", NOW))[0].at).toBe((T + 400) * 1000);
    expect(await source.fetchArrivals("amba", "amba:colectivos:1", NOW)).toEqual([]);
  });

  it("rejects truncated or non-protobuf bodies", async () => {
    const { source } = setup(() => new Response(busFeed.slice(0, busFeed.length - 3).buffer as ArrayBuffer));
    await expect(source.fetchArrivals("amba", "amba:colectivos:691100952", NOW)).rejects.toThrow(/invalid response: protobuf/);
  });

  it("does not touch the network for stops without a live feed", async () => {
    const { source, fetchMock } = setup();
    await expect(source.fetchArrivals("amba", "amba:trenes:217", NOW)).rejects.toThrow(/no live feed/);
    await expect(source.fetchArrivals("laplata", "laplata:micros:1", NOW)).rejects.toThrow(/no live feed/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("one request per feed per TTL", () => {
  it("serves many stops from a single download", async () => {
    const { source, calls, advance } = setup();
    const stops = [...KNOWN].filter((s) => s.includes("colectivos"));
    await Promise.all(Array.from({ length: 60 }, (_, i) => source.fetchArrivals("amba", stops[i % stops.length], NOW)));
    await source.fetchArrivals("amba", "amba:subte:1073", NOW);
    advance(FEED_TTL_MS - 1);
    await source.fetchArrivals("amba", "amba:colectivos:1", NOW);
    await source.fetchArrivals("amba", "amba:subte:1076", NOW);
    expect(calls.map((u) => u.pathname)).toEqual(["/colectivos/tripUpdates", "/subtes/forecastGTFS"]);
    advance(1);
    await source.fetchArrivals("amba", "amba:colectivos:691100952", NOW);
    expect(calls).toHaveLength(3);
  });

  it("keeps a failure for the TTL too, so a broken upstream is not hammered", async () => {
    const { source, calls, advance } = setup(() => new Response("", { status: 503 }));
    for (const stop of ["amba:colectivos:1", "amba:colectivos:2", "amba:colectivos:3"]) {
      await expect(source.fetchArrivals("amba", stop, NOW)).rejects.toThrow(/HTTP 503/);
    }
    expect(calls).toHaveLength(1);
    advance(FEED_TTL_MS);
    await expect(source.fetchArrivals("amba", "amba:colectivos:1", NOW)).rejects.toThrow();
    expect(calls).toHaveLength(2);
  });

  it("stays at one download behind the per-stop cache of getArrivals", async () => {
    const { source, calls } = setup();
    const cache = createTtlCache<Arrival[]>(15_000, () => T * 1000);
    const stops = Array.from({ length: 40 }, (_, i) => `amba:colectivos:${i}`).concat("amba:colectivos:691100952");
    const out = await Promise.all(stops.map((s) => getArrivals(source, cache, "amba", s, NOW)));
    expect(calls).toHaveLength(1);
    expect(out.at(-1)).toMatchObject({ freshness: { kind: "live" }, simulated: false });
    expect(out.at(-1)!.arrivals).toHaveLength(2);
  });
});

describe("live ids that the static GTFS does not know", () => {
  it("counts them and warns once per feed", async () => {
    const { source, advance } = setup();
    await source.fetchArrivals("amba", "amba:subte:1073", NOW);
    advance(FEED_TTL_MS);
    await source.fetchArrivals("amba", "amba:subte:1073", NOW);
    await source.fetchArrivals("amba", "amba:colectivos:691100952", NOW);
    const unknown = warnings().filter((w) => w.includes("not in stop-ids.json"));
    // subte: 9999 is the only unknown station of the six; colectivos: all three are known.
    expect(unknown).toEqual([expect.stringContaining("subte: 1 of 6 stops")]);
    expect(unknown[0]).toContain("amba:subte:9999");
    expect(warnings().filter((w) => w.includes("name no stop_id"))).toHaveLength(1);
  });

  it("skips the check when no stop list is available", async () => {
    const { source } = setup(okBody, { knownStopIds: async () => null });
    await source.fetchArrivals("amba", "amba:subte:1073", NOW);
    expect(warnings().filter((w) => w.includes("not in stop-ids.json"))).toEqual([]);
  });
});

describe("credentials never leak", () => {
  const leaks = (text: string) =>
    [creds.clientId, creds.clientSecret, encodeURIComponent(creds.clientSecret)].some((s) => text.includes(s));

  const failures: [string, (url: URL) => Response | Promise<Response>][] = [
    ["a network error that quotes the URL", (url) => Promise.reject(new TypeError(`fetch failed for ${url.href}`))],
    ["a timeout", () => Promise.reject(new DOMException(`timed out`, "TimeoutError"))],
    ["a 401 whose body echoes the URL", (url) => new Response(`bad credentials: ${url.href}`, { status: 401 })],
    ["an HTML page that echoes the URL", (url) => new Response(`<html>${url.href}</html>`)],
    ["a protobuf feed cut short", () => new Response(busFeed.slice(0, 7).buffer as ArrayBuffer)],
  ];

  for (const [what, respond] of failures) {
    it(`not in errors, logs or responses after ${what}`, async () => {
      const spies = (["log", "info", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
      try {
        const { source } = setup(respond);
        for (const stop of ["amba:subte:1073", "amba:colectivos:691100952"]) {
          const err = await source.fetchArrivals("amba", stop, NOW).then(
            () => null,
            (e: unknown) => e,
          );
          expect(err).toBeInstanceOf(Error);
          const e = err as Error;
          expect(leaks(`${e.message} ${e.stack ?? ""} ${String(e.cause ?? "")}`)).toBe(false);
          const body = await getArrivals(source, createTtlCache<Arrival[]>(1_000), "amba", stop, NOW);
          expect(leaks(JSON.stringify(body))).toBe(false);
          expect(body.freshness.kind).toBe("scheduled");
        }
        const logged = [...warn.mock.calls, ...spies.flatMap((s) => s.mock.calls)].map((c) => c.map(String).join(" ")).join("\n");
        expect(logged).toContain("[ba-transporte]");
        expect(leaks(logged)).toBe(false);
      } finally {
        for (const s of spies) s.mockRestore();
      }
    });
  }
});

describe("activation through environment variables", () => {
  it("is off with a single warning when a credential is missing, naming the variable but not any value", () => {
    const env = { NODE_ENV: "production", REALTIME_SOURCE: "ba-transporte", BA_TRANSPORTE_CLIENT_ID: creds.clientId };
    expect(activeSource(env)).toBeNull();
    expect(activeSource(env)).toBeNull();
    expect(activeSource({ REALTIME_SOURCE: "ba-transporte" })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warnings()[0]).toContain("BA_TRANSPORTE_CLIENT_SECRET");
    expect(warnings()[0]).not.toContain(creds.clientId);
  });

  it("is the real source with both credentials, one instance per process", () => {
    const env = {
      NODE_ENV: "production",
      REALTIME_SOURCE: "ba-transporte",
      BA_TRANSPORTE_CLIENT_ID: creds.clientId,
      BA_TRANSPORTE_CLIENT_SECRET: creds.clientSecret,
    };
    const source = activeSource(env);
    expect(source).toMatchObject({ id: "ba-transporte", simulated: false });
    expect(activeSource({ ...env })).toBe(source);
    expect(warn).not.toHaveBeenCalled();
  });

  it("refuses a base URL that is not https", () => {
    const env = {
      REALTIME_SOURCE: "ba-transporte",
      BA_TRANSPORTE_CLIENT_ID: "a",
      BA_TRANSPORTE_CLIENT_SECRET: "b",
      BA_TRANSPORTE_BASE_URL: "http://example.com",
    };
    expect(activeSource(env)).toBeNull();
    expect(warnings()[0]).toContain("BA_TRANSPORTE_BASE_URL");
  });

  it("leaves the defaults alone: credentials do nothing unless REALTIME_SOURCE asks for them", () => {
    const withCreds = { BA_TRANSPORTE_CLIENT_ID: "a", BA_TRANSPORTE_CLIENT_SECRET: "b" };
    expect(activeSource({ NODE_ENV: "production", ...withCreds })).toBeNull();
    expect(activeSource({ NODE_ENV: "development", ...withCreds })?.id).toBe("mock");
    expect(warn).not.toHaveBeenCalled();
  });
});
