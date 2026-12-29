-- ============================================================================
-- PHIEN WEB NHANH THEO TUNG NGUOI DUNG WMS (29/12/2026)
-- Chay SAU 20261228_nhanh_return_web.sql + 20261228_nhanh_return_restricted_orders.sql.
-- Chua chay live; Vinh duyet roi moi chay.
--
-- Thay doi:
-- - nhanh_web_sessions: them user_id/user_email (chu phien). Bo unique
--   "1 phien linked / business", thay bang unique "1 phien linked /
--   (business, user)". Phien cu backfill chu = linked_by (nguoi tao ma ghep).
--   Phien cu khong ro chu (linked_by null) giu nguyen user_id null: Edge
--   khong dung cho ai (fail-closed), Owner thay trong danh sach va thu hoi
--   bang action revokeUserSession {sessionId}.
-- - nhanh_web_pairing_codes: them user_id (gan nguoi tao ma; link luu phien
--   cho dung nguoi do). Backfill tu created_by.
-- - nhanh_web_sessions: cot chan doan verify an toan (app_version,
--   csrf_source, csrf_length, last_verify_*) — KHONG chua gia tri cookie/CSRF.
-- - nhanh_return_tick_jobs: them session_user_id + session_id (phien cua
--   nguoi thao tac tick/retry; khong fallback phien nguoi khac).
-- - RLS giu kin: bat RLS, khong policy frontend, revoke anon/authenticated/
--   public tren tat ca bang lien quan (ke ca bang don han che).
-- Idempotent-ish: chay lai nhieu lan van an toan.
-- ============================================================================

-- 1) Chu phien tren nhanh_web_sessions ---------------------------------------
alter table public.nhanh_web_sessions
  add column if not exists user_id uuid,
  add column if not exists user_email text,
  add column if not exists app_version text,
  add column if not exists csrf_source text,
  add column if not exists csrf_length int,
  add column if not exists last_verify_http_status int,
  add column if not exists last_verify_content_type text,
  add column if not exists last_verify_nhanh_code text;

-- Backfill phien cu: chu phien = nguoi da tao ma ghep/lien ket.
update public.nhanh_web_sessions
set user_id = linked_by,
    user_email = coalesce(user_email, linked_by_email)
where user_id is null and linked_by is not null;

-- Neu con trung phien linked cung (business, user) (khong xay ra voi schema
-- cu vi unique 1/business, nhung phong khi chay lai sau khi da co du lieu
-- moi): giu ban linked_at moi nhat, thu hoi + xoa ciphertext ban cu hon.
with ranked as (
  select id,
         row_number() over (
           partition by business_id, user_id
           order by linked_at desc, created_at desc
         ) as rn
  from public.nhanh_web_sessions
  where status = 'linked' and user_id is not null
), dupes as (
  select id from ranked where rn > 1
)
delete from public.nhanh_web_session_secrets
where session_id in (select id from dupes);

with ranked as (
  select id,
         row_number() over (
           partition by business_id, user_id
           order by linked_at desc, created_at desc
         ) as rn
  from public.nhanh_web_sessions
  where status = 'linked' and user_id is not null
)
update public.nhanh_web_sessions s
set status = 'revoked', updated_at = now()
from ranked r
where s.id = r.id and r.rn > 1;

-- Bo unique cu (1 phien/business), tao unique theo nguoi dung.
drop index if exists public.uq_nhanh_web_sessions_one_linked;
create unique index if not exists uq_nhanh_web_sessions_one_linked_per_user
  on public.nhanh_web_sessions (business_id, user_id)
  where status = 'linked' and user_id is not null;
create index if not exists idx_nhanh_web_sessions_user
  on public.nhanh_web_sessions (business_id, user_id, linked_at desc);
create index if not exists idx_nhanh_web_sessions_status
  on public.nhanh_web_sessions (business_id, status, linked_at desc);

-- 2) Ma ghep gan nguoi tao -----------------------------------------------------
alter table public.nhanh_web_pairing_codes
  add column if not exists user_id uuid,
  add column if not exists user_email text;
update public.nhanh_web_pairing_codes
set user_id = created_by,
    user_email = coalesce(user_email, created_by_email)
where user_id is null and created_by is not null;
create index if not exists idx_nhanh_pairing_user
  on public.nhanh_web_pairing_codes (user_id, created_at desc);

-- 3) Job tick ghi phien cua nguoi thao tac ------------------------------------
alter table public.nhanh_return_tick_jobs
  add column if not exists session_user_id uuid,
  add column if not exists session_id uuid
    references public.nhanh_web_sessions (id) on delete set null;
create index if not exists idx_nhanh_tick_jobs_session_user
  on public.nhanh_return_tick_jobs (session_user_id, created_at desc);

-- 4) RLS: bat, KHONG policy frontend, revoke grant anon/authenticated/public --
do $$
declare
  t text;
begin
  foreach t in array array[
    'nhanh_web_sessions',
    'nhanh_web_session_secrets',
    'nhanh_web_pairing_codes',
    'nhanh_return_handover_mappings',
    'nhanh_return_tick_jobs',
    'nhanh_return_scan_history',
    'nhanh_return_restricted_orders'
  ]
  loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('revoke all on table public.%I from anon', t);
      execute format('revoke all on table public.%I from authenticated', t);
      execute format('revoke all on table public.%I from public', t);
    end if;
  end loop;
end $$;

comment on column public.nhanh_web_sessions.user_id is
  'Chu phien (WMS user). Moi nguoi 1 phien linked/business; Edge chi dung phien cua dung nguoi thao tac, khong fallback phien nguoi khac. Null = phien cu khong ro chu, khong dung duoc.';
comment on column public.nhanh_return_tick_jobs.session_user_id is
  'WMS user co phien Nhanh da dung de tick/retry job nay (cap nhat theo nguoi thao tac moi nhat).';
comment on column public.nhanh_web_sessions.csrf_length is
  'Do dai CSRF token (chan doan), khong phai gia tri token.';
