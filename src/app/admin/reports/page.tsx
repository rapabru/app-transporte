"use client";

import { useState } from "react";
import { REPORT_KIND_LABEL, type PublicReport } from "@/lib/reports/types";

// The token lives only in this component's memory: it is never stored or put in a URL.
export default function AdminReports() {
  const [token, setToken] = useState("");
  const [reports, setReports] = useState<PublicReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const auth = { Authorization: `Bearer ${token}` };

  async function load() {
    setError(null);
    const res = await fetch("/api/admin/reports", { headers: auth });
    if (!res.ok) {
      setReports(null);
      setError(res.status === 401 ? "Token incorrecto" : "No se pudo cargar");
      return;
    }
    setReports(((await res.json()) as { reports: PublicReport[] }).reports);
  }

  async function moderate(id: string, status: "approved" | "rejected") {
    const res = await fetch("/api/admin/reports", {
      method: "PATCH",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ id, status }),
    });
    if (res.ok) setReports((rs) => rs?.filter((r) => r.id !== id) ?? null);
    else setError("No se pudo actualizar");
  }

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <h1 className="text-lg font-semibold">Moderación de reportes</h1>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Token de administración"
          autoComplete="off"
          className="flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
        />
        <button className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-medium text-white">Entrar</button>
      </form>
      {error && <p className="text-sm text-red-600">{error}</p>}
      {reports?.length === 0 && <p className="text-sm text-slate-500">No hay reportes pendientes.</p>}
      <ul className="space-y-2">
        {reports?.map((r) => (
          <li key={r.id} className="rounded-xl bg-white p-3 text-sm shadow-sm ring-1 ring-slate-200">
            <p className="font-medium">
              {REPORT_KIND_LABEL[r.kind]} · {r.region} · <span className="font-mono text-xs">{r.stopId}</span>
            </p>
            <p className="my-1 text-slate-700">{r.note || <em className="text-slate-400">sin detalle</em>}</p>
            <div className="flex gap-2">
              <button onClick={() => moderate(r.id, "approved")} className="rounded-lg bg-emerald-600 px-2 py-1 text-xs font-medium text-white">
                Aprobar
              </button>
              <button onClick={() => moderate(r.id, "rejected")} className="rounded-lg bg-slate-200 px-2 py-1 text-xs font-medium text-slate-700">
                Rechazar
              </button>
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
