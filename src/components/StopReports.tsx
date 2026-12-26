"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState } from "react";
import type { RegionId } from "@/lib/model/types";
import { describeFailure, OFFLINE_MESSAGE, readApiFailure, type FailureTexts } from "@/lib/reports/errors";
import { DEFAULT_TIME_ZONE } from "@/lib/schedule/time";
import { NOTE_MAX, REPORT_KINDS, REPORT_KIND_LABEL, type PublicReport, type ReportKind } from "@/lib/reports/types";

const SEND_TEXTS: FailureTexts = {
  fallback: "No se pudo enviar el reporte. Probá de nuevo más tarde.",
  limited: "Llegaste al límite de reportes por hora",
};

export default function StopReports({ region, stopId }: { region: RegionId; stopId: string }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ReportKind>("demora");
  const [note, setNote] = useState("");

  const reports = useQuery({
    queryKey: ["reports", region, stopId],
    queryFn: async () => {
      const res = await fetch(`/api/reports?region=${region}&stop=${encodeURIComponent(stopId)}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { reports: PublicReport[]; enabled?: boolean };
      return { reports: body.reports, enabled: body.enabled !== false };
    },
    staleTime: 60_000,
    retry: 0,
  });

  const send = useMutation({
    mutationFn: async () => {
      let res: Response;
      try {
        res = await fetch("/api/reports", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ region, stopId, kind, note }),
        });
      } catch {
        throw new Error(OFFLINE_MESSAGE);
      }
      // Whatever goes wrong, the message is one we chose (see errors.ts): never a raw error or server detail.
      if (!res.ok) throw new Error(describeFailure(await readApiFailure(res), SEND_TEXTS));
    },
    onSuccess: () => setNote(""),
  });

  // The form goes away with the button that was pressed: the focus stays with the answer that takes its place.
  const thanks = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (send.isSuccess) thanks.current?.focus();
  }, [send.isSuccess]);

  // Reporting is off on this server (no storage or no valid secret): nothing to show or to send.
  // While the answer is pending we do not know yet, so show nothing rather than flash a form
  // that is about to disappear. If the request fails (offline) the form stays and says so on send.
  if (reports.isPending || (reports.data && !reports.data.enabled)) return null;
  const list = reports.data?.reports;

  return (
    <div className="mt-4 border-t border-slate-100 pt-3">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Reportes de la comunidad</h3>
        <button onClick={() => { setOpen(!open); send.reset(); }} aria-expanded={open} className="min-h-6 text-xs font-medium text-sky-700 hover:underline">
          {!open ? "Reportar" : send.isSuccess ? "Cerrar" : "Cancelar"}
        </button>
      </div>

      {reports.isError && (
        <p role="alert" className="mt-2 text-sm text-red-700">
          No se pudieron cargar los reportes.{" "}
          <button onClick={() => void reports.refetch()} className="min-h-6 font-medium underline">
            Reintentar
          </button>
        </p>
      )}
      {list && list.length > 0 && (
        <ul className="mt-2 space-y-1">
          {list.map((r) => (
            <li key={r.id} className="text-sm">
              <span className="font-medium">{REPORT_KIND_LABEL[r.kind]}</span>
              {r.note && <span className="text-slate-600"> · {r.note}</span>}
              <span className="ml-1 text-xs text-slate-500">{new Date(r.createdAt).toLocaleDateString("es-AR", { timeZone: DEFAULT_TIME_ZONE })}</span>
            </li>
          ))}
        </ul>
      )}
      {list?.length === 0 && !open && <p className="mt-2 text-sm text-slate-500">Sin reportes.</p>}

      {open &&
        (send.isSuccess ? (
          <p ref={thanks} tabIndex={-1} className="mt-2 text-sm text-emerald-700 focus:outline-hidden">Gracias. Tu reporte se publica cuando lo revisemos.</p>
        ) : (
          <form
            className="mt-2 space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!send.isPending) send.mutate();
            }}
          >
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as ReportKind)}
              className="w-full rounded-lg border border-slate-500 px-2 py-1.5 text-sm"
              aria-label="Tipo de reporte"
            >
              {REPORT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {REPORT_KIND_LABEL[k]}
                </option>
              ))}
            </select>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={NOTE_MAX}
              rows={2}
              placeholder="Detalle (opcional)"
              aria-label="Detalle (opcional)"
              className="w-full rounded-lg border border-slate-500 px-2 py-1.5 text-sm placeholder:text-slate-500"
            />
            {send.isError && (
              <p role="alert" className="text-sm text-red-600">
                {send.error.message}
              </p>
            )}
            <button
              // Not disabled: that would drop the focus, and with it the place to try again from.
              aria-disabled={send.isPending}
              className="w-full rounded-lg bg-sky-700 px-2 py-1.5 text-xs font-medium text-white hover:bg-sky-800 aria-disabled:bg-slate-600"
            >
              {send.isPending ? "Enviando…" : "Enviar reporte"}
            </button>
          </form>
        ))}
    </div>
  );
}
