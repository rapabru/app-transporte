import { reportStore } from "@/lib/reports";
import { adminJson, guardAdmin } from "@/lib/reports/admin";

export const dynamic = "force-dynamic";

const NO_STORAGE = "Sin almacenamiento configurado";
const FAILED = "No se pudo completar la operación";

/** Storage errors stay in the server log; the answer never carries their details. */
function logFailure(e: unknown): void {
  console.error("[reports] admin storage error:", e instanceof Error ? e.message : "unknown");
}

export async function GET(req: Request) {
  const denied = await guardAdmin(req);
  if (denied) return denied;
  const store = reportStore();
  if (!store) return adminJson({ error: NO_STORAGE }, 503);
  try {
    return adminJson({ reports: await store.listPending() });
  } catch (e) {
    logFailure(e);
    return adminJson({ error: FAILED }, 502);
  }
}

export async function PATCH(req: Request) {
  const denied = await guardAdmin(req);
  if (denied) return denied;
  const store = reportStore();
  if (!store) return adminJson({ error: NO_STORAGE }, 503);
  const body = (await req.json().catch(() => null)) as { id?: unknown; status?: unknown } | null;
  if (typeof body?.id !== "string" || (body.status !== "approved" && body.status !== "rejected")) {
    return adminJson({ error: "Pedido inválido" }, 400);
  }
  if (!/^[0-9a-f-]{36}$/i.test(body.id)) return adminJson({ error: "No existe" }, 404);
  try {
    const found = await store.setStatus(body.id, body.status);
    return found ? adminJson({ ok: true }) : adminJson({ error: "No existe" }, 404);
  } catch (e) {
    logFailure(e);
    return adminJson({ error: FAILED }, 502);
  }
}
