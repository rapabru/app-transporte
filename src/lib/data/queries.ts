import { useQuery } from "@tanstack/react-query";
import type { NetworkBundle, RegionId } from "@/lib/model/types";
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
