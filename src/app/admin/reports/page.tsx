"use client";

import { useRef, useState } from "react";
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
  const [done, setDone] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const auth = { Authorization: `Bearer ${token}` };

  async function load() {
    // An empty token can only fail, and every failure counts against the attempt limit.
    if (!token) return;
    setError(null);
    setDone("");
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
    const pending = ((await res.json()) as { reports: PublicReport[] }).reports;
    setReports(pending);
    setDone(`${pending.length} ${pending.length === 1 ? "reporte pendiente" : "reportes pendientes"}.`);
  }

  function removeFromList(id: string) {
    setReports((rs) => rs?.filter((r) => r.id !== id) ?? null);
    // The buttons that had the focus go with the report.
    heading.current?.focus();
  }

  async function moderate(id: string, status: "approved" | "rejected") {
    setError(null);
    setDone("");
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
      removeFromList(id);
      setDone(status === "approved" ? "Reporte aprobado." : "Reporte rechazado.");
      return;
    }
    const failure = await readApiFailure(res);
    if (failure.status === 404) {
      // Someone else already handled it: drop it from the list instead of leaving a dead button.
      removeFromList(id);
      setError("Ese reporte ya no existe; lo sacamos de la lista.");
      return;
    }
    setError(describeFailure(failure, MODERATE_TEXTS));
  }

  return (
    <main className="mx-auto max-w-xl space-y-4 p-4">
      <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold focus:outline-hidden">Moderación de reportes</h1>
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
          className="flex-1 rounded-lg border border-slate-500 px-2 py-1.5 text-sm"
        />
        <button
          disabled={!token}
          className="rounded-lg bg-sky-700 px-3 py-1.5 text-sm font-medium text-white disabled:bg-slate-600"
        >
          Entrar
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <p role="status" className="min-h-5 text-sm text-slate-700">
        {done}
      </p>
      {reports?.length === 0 && <p className="text-sm text-slate-500">No hay reportes pendientes.</p>}
      <ul className="space-y-2">
        {reports?.map((r) => (
          <li key={r.id} className="rounded-xl bg-white p-3 text-sm shadow-sm ring-1 ring-slate-200">
            <p id={`reporte-${r.id}`} className="font-medium">
              {REPORT_KIND_LABEL[r.kind]} · {r.region} · <span className="font-mono text-xs">{r.stopId}</span>
            </p>
            <p className="my-1 text-slate-700">{r.note || <em className="text-slate-500">sin detalle</em>}</p>
            <div className="flex gap-2">
              <button onClick={() => moderate(r.id, "approved")} aria-describedby={`reporte-${r.id}`} className="min-h-6 rounded-lg bg-emerald-700 px-2 py-1 text-xs font-medium text-white">
                Aprobar
              </button>
              <button onClick={() => moderate(r.id, "rejected")} aria-describedby={`reporte-${r.id}`} className="min-h-6 rounded-lg bg-slate-200 px-2 py-1 text-xs font-medium text-slate-700">
                Rechazar
              </button>
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
