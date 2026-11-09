-- Hardening for community reports. Builds on 20261108000000_reports.sql: every
-- access still goes through the Next.js server with the service role key.

-- 1. Stop ids: the API accepts 1 to 200 characters; the table now enforces it too.
do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'reports_stop_id_length'
      and conrelid = 'public.reports'::regclass
  ) then
    alter table public.reports
      add constraint reports_stop_id_length check (char_length(stop_id) between 1 and 200);
  end if;
end
$$;

-- 2. Retention. The client address hash only serves abuse control, so it should
-- not outlive that purpose: after the retention period it is blanked (the
-- column is NOT NULL, so "blank" is the empty string) and the report itself
-- stays. Rejected reports have no further use once reviewed and are deleted.
comment on column public.reports.ip_hash is
  'Salted hash of the client address. Blanked ('''') by purge_reports() once the retention period has passed.';

-- Lets the purge find old rows without scanning the whole table.
create index if not exists reports_created_at_idx on public.reports (created_at);

create or replace function public.purge_reports(retention interval default interval '30 days')
returns table (anonymized bigint, deleted bigint)
language plpgsql
set search_path = ''
as $$
declare
  cutoff timestamptz;
  n_deleted bigint;
  n_anonymized bigint;
begin
  if retention is null or retention <= interval '0' then
    raise exception 'retention must be a positive interval' using errcode = '22023';
  end if;
  cutoff := now() - retention;

  -- Delete first, then blank what is left, so the two counts never overlap.
  delete from public.reports
  where status = 'rejected' and created_at < cutoff;
  get diagnostics n_deleted = row_count;

  -- Only rows that still hold a hash, so running it again changes nothing.
  update public.reports
  set ip_hash = ''
  where created_at < cutoff and ip_hash <> '';
  get diagnostics n_anonymized = row_count;

  return query select n_anonymized, n_deleted;
end;
$$;

comment on function public.purge_reports(interval) is
  'Retention: deletes rejected reports older than the interval and blanks ip_hash on every other report that old. Returns (anonymized, deleted).';

-- Only the server (service role) may run it; the API roles must not.
revoke execute on function public.purge_reports(interval) from public, anon, authenticated;
grant execute on function public.purge_reports(interval) to service_role;

-- 3. Scheduling. Nothing here runs the purge by itself; pick one:
--
--   a) pg_cron (Database > Extensions > pg_cron), every day at 03:17 UTC:
--        select cron.schedule('purge-reports', '17 3 * * *', $$select public.purge_reports('30 days')$$);
--      and to stop it:
--        select cron.unschedule('purge-reports');
--
--   b) Any scheduled task that calls the app: POST /api/admin/reports/purge with
--      the header "Authorization: Bearer <ADMIN_TOKEN>" and, optionally, the
--      JSON body {"retentionDays": 30}. It answers the same counts.
--
--   c) By hand: select * from public.purge_reports();

notify pgrst, 'reload schema';
