import { randomUUID } from "node:crypto";
import {
  MAX_RETENTION_DAYS,
  MIN_RETENTION_DAYS,
  type PublicReport,
  type PurgeResult,
  type ReportStatus,
  type ReportStore,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

function assertRetention(days: number): void {
  if (!Number.isInteger(days) || days < MIN_RETENTION_DAYS || days > MAX_RETENTION_DAYS) {
    throw new RangeError(`retentionDays must be an integer between ${MIN_RETENTION_DAYS} and ${MAX_RETENTION_DAYS}`);
  }
}

interface MemoryRow extends PublicReport {
  status: ReportStatus;
  /** Blank ("") once purged, like the database column. */
  ipHash: string;
}

export function createMemoryStore(clock: () => number = () => Date.now()): ReportStore {
  const rows: MemoryRow[] = [];
  const pub = (r: MemoryRow): PublicReport => ({
    id: r.id,
    region: r.region,
    stopId: r.stopId,
    kind: r.kind,
    note: r.note,
    createdAt: r.createdAt,
  });
  return {
    async create(report, ipHash) {
      rows.push({ ...report, id: randomUUID(), createdAt: new Date(clock()).toISOString(), status: "pending", ipHash });
    },
    async listApproved(region, stopId) {
      return rows.filter((r) => r.status === "approved" && r.region === region && r.stopId === stopId).map(pub).reverse();
    },
    async listPending() {
      return rows.filter((r) => r.status === "pending").map(pub);
    },
    async countPending() {
      return rows.filter((r) => r.status === "pending").length;
    },
    async setStatus(id, status) {
      const row = rows.find((r) => r.id === id);
      if (!row) return false;
      row.status = status;
      return true;
    },
    async purge(retentionDays) {
      assertRetention(retentionDays);
      const cutoff = clock() - retentionDays * DAY_MS;
      const old = (r: MemoryRow) => Date.parse(r.createdAt) < cutoff;
      // Delete first, then blank what is left, so the two counts never overlap.
      let deleted = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].status === "rejected" && old(rows[i])) {
          rows.splice(i, 1);
          deleted++;
        }
      }
      let anonymized = 0;
      for (const r of rows) {
        if (old(r) && r.ipHash !== "") {
          r.ipHash = "";
          anonymized++;
        }
      }
      return { anonymized, deleted };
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

/** `purge_reports` returns one row `{ anonymized, deleted }`; PostgREST wraps a table result in an array. */
function toPurgeResult(body: unknown): PurgeResult {
  const row = (Array.isArray(body) ? body[0] : body) as Partial<Record<keyof PurgeResult, unknown>> | null | undefined;
  const anonymized = Number(row?.anonymized);
  const deleted = Number(row?.deleted);
  if (!Number.isFinite(anonymized) || !Number.isFinite(deleted)) throw new Error("supabase: unexpected purge result");
  return { anonymized, deleted };
}

/** PostgREST over fetch with the service role key (server only). */
export function createSupabaseStore(url: string, serviceKey: string, fetchImpl: typeof fetch = fetch): ReportStore {
  const root = `${url.replace(/\/$/, "")}/rest/v1`;
  const base = `${root}/reports`;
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
    async countPending() {
      // HEAD returns no rows: with `Prefer: count=exact` the total comes back as `Content-Range: */<total>`.
      const res = await fetchImpl(`${base}?select=id&status=eq.pending`, {
        method: "HEAD",
        headers: { ...headers, Prefer: "count=exact" },
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      const total = /\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1];
      if (total === undefined) throw new Error("supabase: content-range without a total");
      return Number(total);
    },
    async setStatus(id, status) {
      const res = await fetchImpl(`${base}?id=${q(id)}`, {
        method: "PATCH",
        headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      return ((await res.json()) as unknown[]).length > 0;
    },
    async purge(retentionDays) {
      assertRetention(retentionDays);
      const res = await fetchImpl(`${root}/rpc/purge_reports`, {
        method: "POST",
        headers,
        body: JSON.stringify({ retention: `${retentionDays} days` }),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`supabase ${res.status}`);
      return toPurgeResult(await res.json());
    },
  };
}
