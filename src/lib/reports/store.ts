import { randomUUID } from "node:crypto";
import type { PublicReport, ReportStatus, ReportStore } from "./types";

export function createMemoryStore(): ReportStore {
  const rows: (PublicReport & { status: ReportStatus })[] = [];
  const pub = (r: PublicReport & { status: ReportStatus }): PublicReport => ({
    id: r.id,
    region: r.region,
    stopId: r.stopId,
    kind: r.kind,
    note: r.note,
    createdAt: r.createdAt,
  });
  return {
    async create(report) {
      rows.push({ ...report, id: randomUUID(), createdAt: new Date().toISOString(), status: "pending" });
    },
    async listApproved(region, stopId) {
      return rows.filter((r) => r.status === "approved" && r.region === region && r.stopId === stopId).map(pub).reverse();
    },
    async listPending() {
      return rows.filter((r) => r.status === "pending").map(pub);
    },
    async setStatus(id, status) {
      const row = rows.find((r) => r.id === id);
      if (!row) return false;
      row.status = status;
      return true;
    },
  };
}

interface Row {
  id: string;
  region: PublicReport["region"];
  stop_id: string;
  kind: PublicReport["kind"];
  note: string;
  created_at: string;
}

const COLUMNS = "id,region,stop_id,kind,note,created_at";
const toPublic = (r: Row): PublicReport => ({
  id: r.id,
  region: r.region,
  stopId: r.stop_id,
  kind: r.kind,
  note: r.note,
  createdAt: r.created_at,
});

/** PostgREST over fetch with the service role key (server only). */
export function createSupabaseStore(url: string, serviceKey: string, fetchImpl: typeof fetch = fetch): ReportStore {
  const base = `${url.replace(/\/$/, "")}/rest/v1/reports`;
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" };
  const q = (v: string) => `eq.${encodeURIComponent(v)}`;

  async function list(query: string): Promise<PublicReport[]> {
    const res = await fetchImpl(`${base}?select=${COLUMNS}&${query}`, { headers, cache: "no-store" });
    if (!res.ok) throw new Error(`supabase ${res.status}`);
    return ((await res.json()) as Row[]).map(toPublic);
  }

  return {
    async create(r, ipHash) {
      const res = await fetchImpl(base, {
        method: "POST",
        headers: { ...headers, Prefer: "return=minimal" },
        body: JSON.stringify({ region: r.region, stop_id: r.stopId, kind: r.kind, note: r.note, ip_hash: ipHash }),
      });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
    },
    listApproved: (region, stopId) =>
      list(`region=${q(region)}&stop_id=${q(stopId)}&status=eq.approved&order=created_at.desc&limit=20`),
    listPending: () => list("status=eq.pending&order=created_at.asc&limit=100"),
    async setStatus(id, status) {
      const res = await fetchImpl(`${base}?id=${q(id)}`, {
        method: "PATCH",
        headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      return ((await res.json()) as unknown[]).length > 0;
    },
  };
}
