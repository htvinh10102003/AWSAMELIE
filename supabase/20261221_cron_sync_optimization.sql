-- Toi uu cron-sync (21/12/2026): khoa chong chay chong + log nhe.
-- Chay migration nay TRUOC khi deploy cron-sync ban moi. Edge van chay
-- duoc khi chua co bang/RPC (bo qua khoa/log), nhung chi khi co migration
-- moi co khoa nguyen tu that.
--
-- LUU Y: file nay KHONG tat lich trung nhanh-sync-job (15 phut). Sau khi
-- deploy + kiem chung log vai luot, tat rieng bang:
--   select cron.unschedule('nhanh-sync-job');
-- Giu sync_nhanh_orders_cron (10 phut) lam lich duy nhat.

create table if not exists public.sync_job_locks (
  job_name text primary key,
  owner text not null,
  locked_until timestamptz not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.cron_sync_logs (
  id bigint generated always as identity primary key,
  started_at timestamptz not null,
  finished_at timestamptz not null default now(),
  duration_ms int not null default 0,
  status text not null check (status in ('success', 'error', 'skipped_overlap')),
  pages int not null default 0,
  fetched int not null default 0,
  changed int not null default 0,
  skipped_unchanged int not null default 0,
  skipped_stale int not null default 0,
  error text
);

create index if not exists cron_sync_logs_started_idx
  on public.cron_sync_logs (started_at desc);

alter table public.sync_job_locks enable row level security;
alter table public.cron_sync_logs enable row level security;
revoke all on public.sync_job_locks from public, anon, authenticated;
revoke all on public.cron_sync_logs from public, anon, authenticated;
grant all on public.sync_job_locks to service_role;
grant all on public.cron_sync_logs to service_role;
grant usage, select on sequence public.cron_sync_logs_id_seq to service_role;

-- Nhan khoa nguyen tu: chi 1 luot giu khoa tai 1 thoi diem. Cung owner
-- goi lai = gia han (heartbeat moi trang). Khoa het han thi luot sau
-- chiem duoc, tranh ket khoa vinh vien khi edge chet giua chung.
create or replace function public.claim_cron_sync(
  p_owner text,
  p_lease_seconds int default 300
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_claimed boolean := false;
begin
  insert into public.sync_job_locks (job_name, owner, locked_until, updated_at)
  values ('cron-sync', p_owner, now() + make_interval(secs => greatest(p_lease_seconds, 30)), now())
  on conflict (job_name) do update
    set owner = excluded.owner,
        locked_until = excluded.locked_until,
        updated_at = now()
    where public.sync_job_locks.locked_until <= now()
       or public.sync_job_locks.owner = excluded.owner
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$$;

create or replace function public.release_cron_sync(p_owner text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.sync_job_locks
  where job_name = 'cron-sync' and owner = p_owner;
$$;

-- Ghi 1 dong log/luot + tu don log cu hon 30 ngay trong cung 1 RPC.
create or replace function public.finish_cron_sync_log(
  p_started_at timestamptz,
  p_duration_ms int,
  p_status text,
  p_pages int,
  p_fetched int,
  p_changed int,
  p_skipped_unchanged int,
  p_skipped_stale int,
  p_error text default null
) returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
begin
  insert into public.cron_sync_logs (
    started_at, duration_ms, status, pages, fetched, changed,
    skipped_unchanged, skipped_stale, error
  ) values (
    p_started_at, greatest(p_duration_ms, 0), p_status,
    greatest(p_pages, 0), greatest(p_fetched, 0), greatest(p_changed, 0),
    greatest(p_skipped_unchanged, 0), greatest(p_skipped_stale, 0),
    left(p_error, 500)
  ) returning id into v_id;
  delete from public.cron_sync_logs
  where started_at < now() - interval '30 days';
  return v_id;
end;
$$;

revoke all on function public.claim_cron_sync(text, int) from public, anon, authenticated;
revoke all on function public.release_cron_sync(text) from public, anon, authenticated;
revoke all on function public.finish_cron_sync_log(timestamptz, int, text, int, int, int, int, int, text)
  from public, anon, authenticated;
grant execute on function public.claim_cron_sync(text, int) to service_role;
grant execute on function public.release_cron_sync(text) to service_role;
grant execute on function public.finish_cron_sync_log(timestamptz, int, text, int, int, int, int, int, text)
  to service_role;
