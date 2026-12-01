-- Explicit privileges for community reports. Projects created with "Grant API access to new tables
-- automatically" turned off give the API roles nothing on new tables, so the server role is granted
-- exactly what the app uses, and the public roles are left with nothing even where the default
-- grants did apply. RLS stays on with no policies.

revoke all on table public.reports from anon, authenticated;
grant select, insert, update, delete on table public.reports to service_role;

notify pgrst, 'reload schema';
