import { NextResponse } from "next/server";
import { REGION_IDS } from "@/lib/connectors";
import type { RegionId } from "@/lib/model/types";
import { activeSource, arrivalsCache } from "@/lib/realtime";
import { getArrivals, scheduledResponse } from "@/lib/realtime/service";
import { getKnownStopIds, isStopIdShape } from "@/lib/server/known-stops";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: Request, { params }: { params: Promise<{ region: string }> }) {
  const { region } = await params;
  const stop = new URL(req.url).searchParams.get("stop");
  if (!REGION_IDS.includes(region as RegionId) || !stop || !isStopIdShape(stop)) {
    return NextResponse.json({ error: "region o stop inválidos" }, { status: 400 });
  }
  const source = activeSource();
  // The stop id picks the cache key and the upstream query, so it must name a real stop.
  const known = await getKnownStopIds(region as RegionId);
  // No list to check against: answer with the timetable and leave the source alone.
  if (!known) return NextResponse.json(scheduledResponse(source, stop), { headers: NO_STORE });
  if (!known.has(stop)) return NextResponse.json({ error: "Parada inexistente" }, { status: 404, headers: NO_STORE });
  const body = await getArrivals(source, arrivalsCache, region as RegionId, stop);
  return NextResponse.json(body, { headers: NO_STORE });
}
