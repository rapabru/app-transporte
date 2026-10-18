import { useQuery } from "@tanstack/react-query";
import type { NetworkBundle, RegionId } from "@/lib/model/types";
import type { RoutingBundle } from "@/lib/routing/types";
import type { ArrivalsResponse } from "@/lib/realtime/types";
import { decodeStopDepartures, stopFileName, type StopDeparturesFile } from "@/lib/schedule/departures";

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json() as Promise<T>;
}

export function useNetwork(region: RegionId) {
  return useQuery({
    queryKey: ["network", region],
    queryFn: () => getJson<NetworkBundle>(`/data/${region}/network.json`),
    // Static GTFS only changes when the pipeline runs again.
    staleTime: Infinity,
  });
}

export function useStopDepartures(region: RegionId, stopId: string | null) {
  return useQuery({
    queryKey: ["departures", region, stopId],
    queryFn: async () =>
      decodeStopDepartures(
        await getJson<StopDeparturesFile>(`/data/${region}/departures/${stopFileName(stopId!)}`),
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
  return useQuery({
    queryKey: ["routing", region],
    queryFn: () => getJson<RoutingBundle>(`/data/${region}/routing.json`),
    enabled,
    staleTime: Infinity,
  });
}
