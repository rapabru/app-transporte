import type { RegionId } from "@/lib/model/types";

export const REPORT_KINDS = ["demora", "sin_servicio", "parada_danada", "otro"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const REPORT_KIND_LABEL: Record<ReportKind, string> = {
  demora: "Demora",
  sin_servicio: "Sin servicio",
  parada_danada: "Parada dañada",
  otro: "Otro",
};

export type ReportStatus = "pending" | "approved" | "rejected";

export const NOTE_MAX = 280;

export interface NewReport {
  region: RegionId;
  stopId: string;
  kind: ReportKind;
  note: string;
}

/** What clients may see: no hash, no status. */
export interface PublicReport extends NewReport {
  id: string;
  createdAt: string;
}

export interface ReportStore {
  create(report: NewReport, ipHash: string): Promise<void>;
  listApproved(region: RegionId, stopId: string): Promise<PublicReport[]>;
  listPending(): Promise<PublicReport[]>;
  setStatus(id: string, status: Exclude<ReportStatus, "pending">): Promise<boolean>;
}
