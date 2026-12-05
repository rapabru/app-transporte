import { adminJson } from "./admin";
import type { PurgeResult, ReportStore } from "./types";

/**
 * Runs the retention purge and answers with its counts. Storage errors stay in
 * the server log; the answer never carries their details. `onPurged` sees the
 * counts of a purge that succeeded, so a caller can log them.
 */
export async function purgeResponse(
  store: ReportStore,
  retentionDays: number,
  onPurged?: (result: PurgeResult) => void,
): Promise<Response> {
  try {
    const result = await store.purge(retentionDays);
    onPurged?.(result);
    return adminJson({ ok: true, retentionDays, ...result });
  } catch (e) {
    console.error("[reports] purge failed:", e instanceof Error ? e.message : "unknown");
    return adminJson({ error: "No se pudo completar la operación" }, 502);
  }
}
