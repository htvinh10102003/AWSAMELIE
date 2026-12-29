-- Extension tu tick trong Chrome tung nhan vien (29/12/2026).
-- Cookie/CSRF khong roi may nhan vien; Edge chi luu device token hash + job.
create table if not exists public.nhanh_extension_devices (
  id uuid primary key default gen_random_uuid(),
  business_id bigint not null default 176023,
  user_id uuid not null,
  user_email text,
  device_name text,
  token_hash text not null unique,
  extension_version text,
  status text not null default 'active' check (status in ('active','revoked')),
  ready boolean not null default false,
  has_nhanh_tab boolean not null default false,
  has_add_return_tab boolean not null default false,
  has_captured_csrf boolean not null default false,
  referer_app_id integer,
  paired_at timestamptz not null default now(),
  last_seen_at timestamptz,
  last_ready_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists uq_nhanh_ext_device_active_user
  on public.nhanh_extension_devices (business_id, user_id) where status='active';
create index if not exists idx_nhanh_ext_device_user
  on public.nhanh_extension_devices (user_id, paired_at desc);

create table if not exists public.nhanh_extension_jobs (
  id uuid primary key default gen_random_uuid(),
  business_id bigint not null default 176023,
  user_id uuid not null,
  user_email text,
  device_id uuid references public.nhanh_extension_devices(id) on delete set null,
  tick_job_id uuid references public.nhanh_return_tick_jobs(id) on delete set null,
  action text not null check (action in ('loadhandovers','lookup','histories','tick')),
  purpose text,
  context jsonb not null default '{}'::jsonb,
  parent_job_id uuid references public.nhanh_extension_jobs(id) on delete set null,
  payload jsonb not null default '{}'::jsonb,
  payload_hash text not null,
  status text not null default 'queued'
    check (status in ('queued','claimed','succeeded','failed','unknown','expired','cancelled')),
  result jsonb,
  error jsonb,
  attempts integer not null default 0,
  lease_expires_at timestamptz,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  claimed_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_nhanh_ext_jobs_claim
  on public.nhanh_extension_jobs (user_id, status, created_at);
create index if not exists idx_nhanh_ext_jobs_tick
  on public.nhanh_extension_jobs (tick_job_id, created_at desc);

alter table public.nhanh_return_tick_jobs
  add column if not exists extension_device_id uuid
  references public.nhanh_extension_devices(id) on delete set null;

do $$
declare t text;
begin
  foreach t in array array['nhanh_extension_devices','nhanh_extension_jobs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
  end loop;
end $$;
