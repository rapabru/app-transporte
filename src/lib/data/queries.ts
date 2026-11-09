import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { NetworkBundle, RegionId } from "@/lib/model/types";
import { withDataVersion } from "@/lib/pwa/dataVersion";
import type { RoutingBundle } from "@/lib/routing/types";
import type { ArrivalsResponse } from "@/lib/realtime/types";
import { decodeStopDepartures, stopFileName, type StopDeparturesFile } from "@/lib/schedule/departures";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json() as Promise<T>;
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
    queryFn: () => getJson<NetworkBundle>(`/data/${region}/network.json`),
    // Static GTFS only changes when the pipeline runs again.
    staleTime: Infinity,
  });
}

export function useStopDepartures(region: RegionId, stopId: string | null) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["departures", region, stopId],
    queryFn: async () =>
      decodeStopDepartures(
        await getJson<StopDeparturesFile>(
          withDataVersion(`/data/${region}/departures/${stopFileName(stopId!)}`, networkVersion(client, region)),
        ),
      ),
    enabled: !!stopId,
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

export function useRouting(region: RegionId, enabled: boolean) {
  const client = useQueryClient();
  return useQuery({
    queryKey: ["routing", region],
    queryFn: () => getJson<RoutingBundle>(withDataVersion(`/data/${region}/routing.json`, networkVersion(client, region))),
    enabled,
    staleTime: Infinity,
  });
}
