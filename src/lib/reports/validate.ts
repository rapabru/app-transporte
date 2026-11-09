import { REGION_IDS } from "@/lib/connectors";
import type { RegionId } from "@/lib/model/types";
import { NOTE_MAX, REPORT_KINDS, STOP_ID_MAX, type NewReport, type ReportKind } from "./types";

/** Returns a clean report or a Spanish error message for the client. */
export function parseNewReport(input: unknown): NewReport | { error: string } {
  if (typeof input !== "object" || input === null) return { error: "Cuerpo inválido" };
  const { region, stopId, kind, note } = input as Record<string, unknown>;
  if (typeof region !== "string" || !REGION_IDS.includes(region as RegionId)) return { error: "Región inválida" };
  if (typeof stopId !== "string" || stopId.length === 0 || stopId.length > STOP_ID_MAX) return { error: "Parada inválida" };
  if (typeof kind !== "string" || !REPORT_KINDS.includes(kind as ReportKind)) return { error: "Tipo inválido" };
  if (typeof note !== "string") return { error: "Nota inválida" };
  // Strip control characters and collapse whitespace; React escapes on render.
  const clean = note.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (clean.length > NOTE_MAX) return { error: `La nota admite hasta ${NOTE_MAX} caracteres` };
  if (kind === "otro" && clean.length < 5) return { error: "Contanos qué pasa (mínimo 5 caracteres)" };
  return { region: region as RegionId, stopId, kind: kind as ReportKind, note: clean };
}
