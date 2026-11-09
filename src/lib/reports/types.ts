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

/** Longest stop id accepted anywhere (matches the check on `reports.stop_id`). */
export const STOP_ID_MAX = 200;

/** How long the client address hash and rejected reports are kept. */
export const DEFAULT_RETENTION_DAYS = 30;
export const MIN_RETENTION_DAYS = 1;
export const MAX_RETENTION_DAYS = 3650;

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

/** What a retention purge did. */
export interface PurgeResult {
  /** Reports older than the retention whose client address hash was blanked. */
  anonymized: number;
  /** Rejected reports older than the retention that were deleted. */
  deleted: number;
}

export interface ReportStore {
  create(report: NewReport, ipHash: string): Promise<void>;
  listApproved(region: RegionId, stopId: string): Promise<PublicReport[]>;
  listPending(): Promise<PublicReport[]>;
  /** How many reports wait for moderation; bounds the queue. */
  countPending(): Promise<number>;
  setStatus(id: string, status: Exclude<ReportStatus, "pending">): Promise<boolean>;
  /**
   * Retention: deletes rejected reports older than `retentionDays` and blanks
   * the client address hash of every other report that old (the reports
   * themselves stay). Safe to repeat.
   */
  purge(retentionDays: number): Promise<PurgeResult>;
}
