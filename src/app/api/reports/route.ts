import { NextResponse } from "next/server";
import { REGION_IDS } from "@/lib/connectors";
import type { RegionId } from "@/lib/model/types";
import { clientIpHash, reportLimiter, reportStore } from "@/lib/reports";
import { parseNewReport } from "@/lib/reports/validate";

export const dynamic = "force-dynamic";

/** Approved reports for one stop. */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const region = params.get("region");
  const stop = params.get("stop");
  if (!region || !REGION_IDS.includes(region as RegionId) || !stop) {
    return NextResponse.json({ error: "region o stop inválidos" }, { status: 400 });
  }
  const store = reportStore();
  if (!store) return NextResponse.json({ reports: [] });
  try {
    return NextResponse.json({ reports: await store.listApproved(region as RegionId, stop) });
  } catch {
    return NextResponse.json({ reports: [] });
  }
}

/** New reports enter as pending and are invisible until a moderator approves them. */
export async function POST(req: Request) {
  const store = reportStore();
  if (!store) return NextResponse.json({ error: "Los reportes no están habilitados" }, { status: 503 });
  const body: unknown = await req.json().catch(() => null);
  const parsed = parseNewReport(body);
  if ("error" in parsed) return NextResponse.json(parsed, { status: 400 });
  const ipHash = clientIpHash(req);
  if (!reportLimiter(ipHash)) {
    return NextResponse.json({ error: "Llegaste al límite de reportes por hora" }, { status: 429 });
  }
  try {
    await store.create(parsed, ipHash);
  } catch {
    return NextResponse.json({ error: "No se pudo guardar el reporte" }, { status: 502 });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
