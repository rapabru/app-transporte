-- Community reports. Every access goes through the Next.js server with the
-- service role key, so RLS is enabled with no policies: the anon key can do nothing.
create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  region text not null check (region in ('amba', 'laplata', 'cordoba')),
  stop_id text not null,
  kind text not null check (kind in ('demora', 'sin_servicio', 'parada_danada', 'otro')),
  note text not null check (char_length(note) <= 280),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  -- Salted hash, never the raw address.
  ip_hash text not null,
  created_at timestamptz not null default now()
);

create index if not exists reports_stop_status_idx on public.reports (region, stop_id, status, created_at desc);
create index if not exists reports_pending_idx on public.reports (created_at) where status = 'pending';

alter table public.reports enable row level security;
