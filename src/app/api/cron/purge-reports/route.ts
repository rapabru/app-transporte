import { reportStore } from "@/lib/reports";
import { adminJson } from "@/lib/reports/admin";
import { isCronRequest } from "@/lib/reports/cron";
import { purgeResponse } from "@/lib/reports/purge";
import { DEFAULT_RETENTION_DAYS } from "@/lib/reports/types";

export const dynamic = "force-dynamic";

/**
 * Daily retention purge with the default retention, called by Vercel Cron
 * (see vercel.json). The schedule is 06:17 UTC, 03:17 in Argentina, when
 * traffic is lowest; on the Hobby plan it may fire anywhere within that hour.
 * Without a usable `CRON_SECRET` it answers 401 and purges nothing.
 */
export async function GET(req: Request) {
  if (!isCronRequest(req)) return adminJson({ error: "No autorizado" }, 401);
  const store = reportStore();
  if (!store) return adminJson({ error: "Sin almacenamiento configurado" }, 503);
  return purgeResponse(store, DEFAULT_RETENTION_DAYS, ({ anonymized, deleted }) => {
    console.info(`[reports] cron purge: anonymized ${anonymized}, deleted ${deleted}`);
  });
}
