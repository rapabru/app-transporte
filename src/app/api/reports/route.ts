import { NextResponse } from "next/server";
import { REGION_IDS } from "@/lib/connectors";
import type { RegionId } from "@/lib/model/types";
import { hashIp, maxPending, publicReportStore, reportLimiterFor } from "@/lib/reports";
import { parseNewReport } from "@/lib/reports/validate";
import { readJsonLimited } from "@/lib/server/body";
import { clientIp } from "@/lib/server/client-ip";
import { getKnownStopIds, isStopIdShape } from "@/lib/server/known-stops";
import { warnOnce } from "@/lib/server/warn-once";

export const dynamic = "force-dynamic";

/** A report is a few short fields; anything bigger is not a report. */
const MAX_BODY_BYTES = 4096;

/**
 * Approved reports for one stop. `enabled` tells the page whether reporting is on at all, so it
 * does not offer a form that can only answer "not enabled".
 */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const region = params.get("region");
  const stop = params.get("stop");
  if (!region || !REGION_IDS.includes(region as RegionId) || !stop || !isStopIdShape(stop)) {
    return NextResponse.json({ error: "region o stop inválidos" }, { status: 400 });
  }
  // Reports off (no store, or no valid IP salt in production): nothing to show.
  const store = publicReportStore();
  if (!store) return NextResponse.json({ reports: [], enabled: false });
  // An unknown stop, or no stop list to check against, has nothing to show either; storage is not queried for it.
  const known = await getKnownStopIds(region as RegionId);
  if (!known?.has(stop)) return NextResponse.json({ reports: [], enabled: true });
  try {
    return NextResponse.json({ reports: await store.listApproved(region as RegionId, stop), enabled: true });
  } catch (error) {
    warnOnce("reports-list", `[reports] could not read the reports: ${error instanceof Error ? error.message : "unknown error"}`);
    return NextResponse.json({ error: "No se pudieron cargar los reportes" }, { status: 502 });
  }
}

/** New reports enter as pending and are invisible until a moderator approves them. */
export async function POST(req: Request) {
  const store = publicReportStore();
  if (!store) return NextResponse.json({ error: "Los reportes no están habilitados" }, { status: 503 });
  const body = await readJsonLimited(req, MAX_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json(
      { error: body.status === 413 ? "El reporte es demasiado largo" : "Cuerpo inválido" },
      { status: body.status },
    );
  }
  const parsed = parseNewReport(body.value);
  if ("error" in parsed) return NextResponse.json(parsed, { status: 400 });

  // Only real stops: free-form ids would let anyone fill the queue with junk.
  const known = await getKnownStopIds(parsed.region);
  if (!known) {
    return NextResponse.json(
      { error: "No pudimos verificar la parada en este momento; probá de nuevo más tarde" },
      { status: 503 },
    );
  }
  if (!known.has(parsed.stopId)) return NextResponse.json({ error: "Parada inexistente" }, { status: 400 });

  const ip = clientIp(req);
  const ipHash = hashIp(ip);
  const limit = await reportLimiterFor(ip).hit(ipHash);
  if (!limit.ok) {
    const { retryAfterSec } = limit;
    return NextResponse.json(
      { error: "Llegaste al límite de reportes por hora", retryAfterSec },
      { status: 429, headers: { "Retry-After": String(retryAfterSec) } },
    );
  }
  try {
    // Soft cap: the count and the insert are not one atomic step, so a burst
    // can overshoot it slightly. After the rate limit on purpose, so refused
    // clients cannot make us query storage without bound.
    if ((await store.countPending()) >= maxPending()) {
      return NextResponse.json(
        { error: "Hay demasiados reportes pendientes de revisión; probá de nuevo más tarde" },
        { status: 503 },
      );
    }
    await store.create(parsed, ipHash);
  } catch {
    return NextResponse.json({ error: "No se pudo guardar el reporte" }, { status: 502 });
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
