"use client";

import { useState } from "react";
import { describeFailure, OFFLINE_MESSAGE, readApiFailure, type FailureTexts } from "@/lib/reports/errors";
import { REPORT_KIND_LABEL, type PublicReport } from "@/lib/reports/types";

// What each failure says on screen: our own words (see errors.ts), never raw server text.
const LOAD_TEXTS: FailureTexts = {
  fallback: "No se pudieron cargar los reportes. Probá de nuevo más tarde.",
  limited: "Demasiados intentos fallidos",
  unauthorized: "Token incorrecto",
};
const MODERATE_TEXTS: FailureTexts = {
  fallback: "No se pudo actualizar el reporte. Probá de nuevo.",
  limited: "Demasiados intentos fallidos",
  unauthorized: "Token incorrecto",
};

// The token lives only in this component's memory: it is never stored or put in a URL.
export default function AdminReports() {
  const [token, setToken] = useState("");
  const [reports, setReports] = useState<PublicReport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const auth = { Authorization: `Bearer ${token}` };

  async function load() {
    // An empty token can only fail, and every failure counts against the attempt limit.
    if (!token) return;
    setError(null);
    let res: Response;
    try {
      res = await fetch("/api/admin/reports", { headers: auth });
    } catch {
      setReports(null);
      setError(OFFLINE_MESSAGE);
      return;
    }
    if (!res.ok) {
      setReports(null);
      setError(describeFailure(await readApiFailure(res), LOAD_TEXTS));
      return;
    }
    setReports(((await res.json()) as { reports: PublicReport[] }).reports);
  }

  async function moderate(id: string, status: "approved" | "rejected") {
    setError(null);
    let res: Response;
    try {
      res = await fetch("/api/admin/reports", {
        method: "PATCH",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ id, status }),
      });
    } catch {
      setError(OFFLINE_MESSAGE);
      return;
    }
    if (res.ok) {
      setReports((rs) => rs?.filter((r) => r.id !== id) ?? null);
      return;
    }
    const failure = await readApiFailure(res);
    if (failure.status === 404) {
      // Someone else already handled it: drop it from the list instead of leaving a dead button.
      setReports((rs) => rs?.filter((r) => r.id !== id) ?? null);
      setError("Ese reporte ya no existe; lo sacamos de la lista.");
      return;
    }
    setError(describeFailure(failure, MODERATE_TEXTS));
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
          aria-label="Token de administración"
          autoComplete="off"
          className="flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm"
        />
        <button
          disabled={!token}
          className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          Entrar
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      {reports?.length === 0 && <p className="text-sm text-slate-500">No hay reportes pendientes.</p>}
      <ul className="space-y-2">
        {reports?.map((r) => (
          <li key={r.id} className="rounded-xl bg-white p-3 text-sm shadow-sm ring-1 ring-slate-200">
            <p className="font-medium">
              {REPORT_KIND_LABEL[r.kind]} · {r.region} · <span className="font-mono text-xs">{r.stopId}</span>
            </p>
            <p className="my-1 text-slate-700">{r.note || <em className="text-slate-500">sin detalle</em>}</p>
            <div className="flex gap-2">
              <button onClick={() => moderate(r.id, "approved")} className="rounded-lg bg-emerald-700 px-2 py-1 text-xs font-medium text-white">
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
