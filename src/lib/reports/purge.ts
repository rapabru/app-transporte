import { adminJson } from "./admin";
import type { ReportStore } from "./types";

/**
 * Runs the retention purge and answers with its counts. Storage errors stay in
 * the server log; the answer never carries their details.
 */
export async function purgeResponse(store: ReportStore, retentionDays: number): Promise<Response> {
  try {
    return adminJson({ ok: true, retentionDays, ...(await store.purge(retentionDays)) });
  } catch (e) {
    console.error("[reports] purge failed:", e instanceof Error ? e.message : "unknown");
    return adminJson({ error: "No se pudo completar la operación" }, 502);
  }
}
