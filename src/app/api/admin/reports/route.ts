import { NextResponse } from "next/server";
import { isAdmin, reportStore } from "@/lib/reports";

export const dynamic = "force-dynamic";

const deny = () => NextResponse.json({ error: "No autorizado" }, { status: 401 });

export async function GET(req: Request) {
  if (!isAdmin(req)) return deny();
  const store = reportStore();
  if (!store) return NextResponse.json({ error: "Sin almacenamiento configurado" }, { status: 503 });
  return NextResponse.json({ reports: await store.listPending() }, { headers: { "Cache-Control": "no-store" } });
}

export async function PATCH(req: Request) {
  if (!isAdmin(req)) return deny();
  const store = reportStore();
  if (!store) return NextResponse.json({ error: "Sin almacenamiento configurado" }, { status: 503 });
  const body = (await req.json().catch(() => null)) as { id?: unknown; status?: unknown } | null;
  if (typeof body?.id !== "string" || (body.status !== "approved" && body.status !== "rejected")) {
    return NextResponse.json({ error: "Pedido inválido" }, { status: 400 });
  }
  if (!/^[0-9a-f-]{36}$/i.test(body.id)) return NextResponse.json({ error: "No existe" }, { status: 404 });
  const found = await store.setStatus(body.id, body.status);
  return found ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "No existe" }, { status: 404 });
}
