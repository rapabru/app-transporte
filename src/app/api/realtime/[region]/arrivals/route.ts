import { NextResponse } from "next/server";
import { REGION_IDS } from "@/lib/connectors";
import type { RegionId } from "@/lib/model/types";
import { activeSource, arrivalsCache } from "@/lib/realtime";
import { getArrivals } from "@/lib/realtime/service";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ region: string }> }) {
  const { region } = await params;
  const stop = new URL(req.url).searchParams.get("stop");
  if (!REGION_IDS.includes(region as RegionId) || !stop) {
    return NextResponse.json({ error: "region o stop inválidos" }, { status: 400 });
  }
  const body = await getArrivals(activeSource(), arrivalsCache, region as RegionId, stop);
  return NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
}
