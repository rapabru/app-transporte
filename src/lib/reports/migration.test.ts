import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_RETENTION_DAYS, STOP_ID_MAX } from "./types";

// The SQL cannot run in the unit tests, so these checks only keep it aligned
// with the code that depends on it.
const sql = readFileSync(
  new URL("../../../supabase/migrations/20261109000000_reports_hardening.sql", import.meta.url),
  "utf8",
);
const code = sql
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
const flat = code.replace(/\s+/g, " ");

describe("reports hardening migration", () => {
  it("limits stop_id to the same length the API accepts", () => {
    expect(flat).toContain(`check (char_length(stop_id) between 1 and ${STOP_ID_MAX})`);
  });

  it("defines purge_reports with the parameter name and default the server relies on", () => {
    expect(flat).toContain(`purge_reports(retention interval default interval '${DEFAULT_RETENTION_DAYS} days')`);
    expect(flat).toContain("returns table (anonymized bigint, deleted bigint)");
  });

  it("blanks ip_hash with an empty string, which keeps the NOT NULL column valid", () => {
    expect(flat).toContain("set ip_hash = ''");
    expect(flat).not.toMatch(/alter column ip_hash drop not null/i);
  });

  it("deletes only rejected reports", () => {
    expect(flat).toMatch(/delete from public\.reports where status = 'rejected' and created_at < cutoff/);
  });

  it("is callable only by the service role", () => {
    expect(flat).toContain(
      "revoke execute on function public.purge_reports(interval) from public, anon, authenticated",
    );
    // Whoever is granted execute, it is the service role and nobody else.
    const grantees = [...flat.matchAll(/grant execute on function public\.purge_reports\(interval\) to ([^;]*);/g)];
    expect(grantees.map((m) => m[1])).toEqual(["service_role"]);
  });

  it("pins the search path and keeps balanced dollar quoting", () => {
    expect(flat).toContain("set search_path = ''");
    expect((code.match(/\$\$/g) ?? []).length % 2).toBe(0);
  });

  it("documents how to schedule the purge", () => {
    expect(sql).toContain("cron.schedule");
    expect(sql).toContain("/api/admin/reports/purge");
  });
});
