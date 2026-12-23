import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeNetwork, type NetworkFile } from "@/lib/model/network-file";
import type { NetworkBundle, RegionId } from "@/lib/model/types";
import { decodeStopDepartures, nextDepartures, dataFileName, type StopDeparturesFile } from "@/lib/schedule/departures";
import type { ArrivalsSource } from "../types";

// Every join below carries turbopackIgnore: Turbopack treats a path.join it can follow as a file
// reference, and with the region and stop id unknown it walks all of public/data (hundreds of
// thousands of departure files) at build time. These files are excluded from the functions
// anyway (next.config.ts), and the demo source is off in production.
const DATA_DIR = join(/* turbopackIgnore: true */ process.cwd(), "public", "data");

// Deterministic 0-239 s delay per route and minute, so it varies over time
// without a random source making tests and screenshots flaky.
function fakeDelay(routeId: string, now: Date): number {
  let h = Math.floor(now.getTime() / 60_000);
  for (const ch of routeId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 240;
}

const networks = new Map<RegionId, Promise<NetworkBundle>>();
function loadNetwork(region: RegionId) {
  let p = networks.get(region);
  if (!p) {
    p = readFile(join(/* turbopackIgnore: true */ DATA_DIR, region, "network.json"), "utf8").then((t) =>
      decodeNetwork(JSON.parse(t) as NetworkFile),
    );
    networks.set(region, p);
  }
  return p;
}

/** Demo source: the timetable plus a small fake delay. Not real data. */
export const mockSource: ArrivalsSource = {
  id: "mock",
  simulated: true,
  async fetchArrivals(region, stopId, now) {
    const [network, file] = await Promise.all([
      loadNetwork(region),
      readFile(join(/* turbopackIgnore: true */ DATA_DIR, region, "departures", dataFileName(stopId)), "utf8").then(
        (t) => JSON.parse(t) as StopDeparturesFile,
      ),
    ]);
    return nextDepartures(decodeStopDepartures(file), now, network.calendars, network.calendarDates, 8).map((d) => {
      const delaySec = fakeDelay(d.routeId, now);
      return { routeId: d.routeId, headsign: d.headsign, at: d.at + delaySec * 1000, delaySec };
    });
  },
};
