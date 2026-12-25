import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { decodeNetwork, decodeShapes, type EncodedShapes, type NetworkFile } from "@/lib/model/network-file";
import type { EntrancesFile } from "@/lib/entrances/entrances";
import type { LineStopsFile } from "@/lib/lines/line-stops";
import type { Departure, NetworkBundle, RegionId } from "@/lib/model/types";
import { withDataVersion } from "@/lib/pwa/dataVersion";
import { departuresPath } from "./filesUrl";
import type { ArrivalsResponse } from "@/lib/realtime/types";
import { decodeStopDepartures, dataFileName, type StopDeparturesFile } from "@/lib/schedule/departures";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json() as Promise<T>;
}

/** Supabase Storage answers 400 for a missing object, and says 404 only in the body. */
async function isMissing(res: Response): Promise<boolean> {
  if (res.status === 404) return true;
  if (res.status !== 400) return false;
  const body = (await res.json().catch(() => null)) as { statusCode?: unknown } | null;
  return String(body?.statusCode) === "404";
}

/** Null when there is no such file, which is not a failure: nothing departs from the last stop of a line. */
async function getJsonIfAny<T>(url: string): Promise<T | null> {
  const res = await fetch(url);
  if (res.ok) return res.json() as Promise<T>;
  if (await isMissing(res)) return null;
  throw new Error(`${url}: ${res.status}`);
}

const networkKey = (region: RegionId) => ["network", region] as const;

/**
 * Ingest timestamp of the network.json already loaded for a region, or undefined when it is not
 * cached yet. Departures and routing files are requested under that version so a re-ingest can
 * never leave a new network.json next to old per-stop files (see public/sw.js).
 */
export function networkVersion(client: QueryClient, region: RegionId): string | undefined {
  return client.getQueryData<NetworkBundle>(networkKey(region))?.generatedAt;
}

export function useNetwork(region: RegionId) {
  return useQuery({
    queryKey: networkKey(region),
    queryFn: async () => decodeNetwork(await getJson<NetworkFile>(`/data/${region}/network.json`)),
    // Static GTFS only changes when the pipeline runs again.
    staleTime: Infinity,
  });
}

export function useStopDepartures(region: RegionId, stopId: string | null) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["departures", region, stopId],
    queryFn: async (): Promise<Departure[]> => {
      const file = await getJsonIfAny<StopDeparturesFile>(
        withDataVersion(departuresPath(region, dataFileName(stopId!)), networkVersion(client, region)),
      );
      return file ? decodeStopDepartures(file) : [];
    },
    enabled: !!stopId,
    staleTime: Infinity,
  });
}

/** The shapes that network.json leaves out (see splitShapes); none until `enabled`, and none if it brings them all. */
export function useMoreShapes(bundle: NetworkBundle | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["shapes", bundle?.region, bundle?.generatedAt],
    queryFn: async () => decodeShapes(await getJson<EncodedShapes>(withDataVersion(`/data/${bundle!.region}/shapes.json`, bundle!.generatedAt))),
    enabled: enabled && !!bundle?.moreShapes,
    staleTime: Infinity,
  });
}

/** The street entrances of the subway, which only the AMBA has. */
export function useEntrances(enabled: boolean) {
  return useQuery({
    queryKey: ["entrances"],
    queryFn: () => getJson<EntrancesFile>("/bocas/subte.json"),
    enabled,
    staleTime: Infinity,
  });
}

/** The stops of a line in order. A line without trips in the feed has no file and no directions. */
export function useLineStops(region: RegionId, routeId: string) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["line-stops", region, routeId],
    queryFn: async (): Promise<LineStopsFile> =>
      (await getJsonIfAny<LineStopsFile>(
        withDataVersion(`/data/${region}/lines/${dataFileName(routeId)}`, networkVersion(client, region)),
      )) ?? { directions: [] },
    staleTime: Infinity,
  });
}

/** Live arrivals for a stop. Polls every 20 s; the server coalesces upstream calls. */
export function useStopArrivals(region: RegionId, stopId: string | null) {
  return useQuery({
    queryKey: ["arrivals", region, stopId],
    queryFn: () => getJson<ArrivalsResponse>(`/api/realtime/${region}/arrivals?stop=${encodeURIComponent(stopId!)}`),
    enabled: !!stopId,
    refetchInterval: 20_000,
    // A failed poll must not clear the screen; the panel falls back to the timetable.
    retry: 0,
  });
}
