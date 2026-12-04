import { reportStore } from "@/lib/reports";
import { adminJson, guardAdmin } from "@/lib/reports/admin";
import { DEFAULT_RETENTION_DAYS, MAX_RETENTION_DAYS, MIN_RETENTION_DAYS } from "@/lib/reports/types";

export const dynamic = "force-dynamic";

/** The optional JSON body `{ "retentionDays": n }`; null when it is present but not usable. */
async function readRetentionDays(req: Request): Promise<number | null> {
  const text = await req.text();
  if (text.trim() === "") return DEFAULT_RETENTION_DAYS;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  const days = (body as { retentionDays?: unknown } | null)?.retentionDays;
  if (days === undefined) return DEFAULT_RETENTION_DAYS;
  return typeof days === "number" && Number.isInteger(days) && days >= MIN_RETENTION_DAYS && days <= MAX_RETENTION_DAYS
    ? days
    : null;
}

/**
 * Applies the retention policy: blanks the client address hash of reports
 * older than the retention and deletes the old rejected ones. Meant for a
 * scheduled task (see the migration for the pg_cron alternative). Same access
 * rules and attempt limit as the rest of the admin API.
 */
export async function POST(req: Request) {
  const denied = await guardAdmin(req);
  if (denied) return denied;
  const store = reportStore();
  if (!store) return adminJson({ error: "Sin almacenamiento configurado" }, 503);
  const retentionDays = await readRetentionDays(req);
  if (retentionDays === null) {
    return adminJson(
      { error: `retentionDays debe ser un número entero de días entre ${MIN_RETENTION_DAYS} y ${MAX_RETENTION_DAYS}` },
      400,
    );
  }
  try {
    return adminJson({ ok: true, retentionDays, ...(await store.purge(retentionDays)) });
  } catch (e) {
    console.error("[reports] purge failed:", e instanceof Error ? e.message : "unknown");
    return adminJson({ error: "No se pudo completar la operación" }, 502);
  }
}
