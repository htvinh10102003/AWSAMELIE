-- ============================================================================
-- LIEN KET PHIEN WEB NHANH + BAN HANG HOAN (slice B, 28/12/2026)
-- Logic map: ban-do-lien-ket-phien-web-nhanh-xu-ly-hoan.md muc 13-14.
--
-- NGUYEN TAC BAO MAT:
-- - Cookie/CSRF phien web Nhanh CHI luu dang ciphertext AES-256-GCM o bang
--   nhanh_web_session_secrets. Khoa ma hoa nam o Edge Secret
--   (NHANH_WEB_SESSION_ENC_KEY), KHONG nam trong database.
-- - Tat ca bang duoi day: bat RLS, KHONG tao policy nao cho anon /
--   authenticated, revoke toan bo grant cua 2 role do. Frontend khong doc/
--   ghi truc tiep duoc bang nao; moi thao tac di qua Edge Function
--   nhanh-return-web (service_role, kiem tra JWT + quyen tung action).
-- - Ma ghep extension chi luu HASH (sha256), han 5 phut, dung 1 lan.
-- - File nay chi la migration de Vinh duyet/chay sau; chua chay live.
-- Idempotent: chay lai nhieu lan van an toan.
-- ============================================================================

-- 1) Metadata phien (khong chua secret) -------------------------------------
create table if not exists public.nhanh_web_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id int not null default 176023,
  status text not null default 'linked'
    check (status in ('linked', 'expired', 'revoked', 'error')),
  -- Nhan tai khoan dich vu da che mot phan (extension gui, Edge che lai).
  account_label_masked text,
  linked_by uuid,
  linked_by_email text,
  linked_at timestamptz not null default now(),
  last_checked_at timestamptz,
  last_success_at timestamptz,
  -- Han cookie som nhat trong goi (du kien, phien co the chet som hon).
  cookie_expires_at timestamptz,
  -- Fingerprint 1 chieu cua goi cookie de nhan biet phien da doi.
  fingerprint text,
  csrf_present boolean not null default false,
  cookie_count int not null default 0,
  cookie_domains text[] not null default '{}',
  key_version int not null default 1,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Chi 1 phien dang linked cho moi doanh nghiep tai 1 thoi diem.
create unique index if not exists uq_nhanh_web_sessions_one_linked
  on public.nhanh_web_sessions (business_id)
  where status = 'linked';

-- 2) Secret ciphertext (tach bang rieng, RLS khong policy) ------------------
create table if not exists public.nhanh_web_session_secrets (
  session_id uuid primary key
    references public.nhanh_web_sessions (id) on delete cascade,
  -- Ciphertext + nonce base64. Plaintext la JSON {cookies[], csrfToken,
  -- userAgent} ma hoa AES-256-GCM, AAD = businessId:sessionId:version.
  ciphertext text not null,
  nonce text not null,
  algorithm text not null default 'AES-256-GCM',
  key_version int not null default 1,
  aad_version int not null default 1,
  updated_at timestamptz not null default now()
);

-- 3) Ma ghep extension (chi hash, 5 phut, 1 lan) ----------------------------
create table if not exists public.nhanh_web_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  business_id int not null default 176023,
  created_by uuid,
  created_by_email text,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_session_id uuid references public.nhanh_web_sessions (id) on delete set null,
  attempts int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_nhanh_pairing_expires
  on public.nhanh_web_pairing_codes (expires_at desc);

-- 4) Mapping bien ban Nhan HVC hoan ve theo phien ---------------------------
-- To hop: kenh x kho (depot) x HVC DON GOC -> handover_id bien ban Nhanh.
create table if not exists public.nhanh_return_handover_mappings (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('shopee', 'tiktok', 'lazada')),
  app_id int not null,
  depot_id bigint not null,
  depot_label text,
  carrier_key text not null
    check (carrier_key in ('SPX', 'GHN', 'VTP', 'JT', 'SELF', 'GRAB', 'OTHER')),
  handover_id bigint not null,
  handover_label text,
  session_date date,
  valid_from timestamptz,
  valid_until timestamptz,
  status text not null default 'active'
    check (status in ('active', 'paused', 'closed', 'expired')),
  note text,
  created_by uuid,
  created_by_email text,
  updated_by uuid,
  updated_by_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_nhanh_mapping_combo
  on public.nhanh_return_handover_mappings (channel, depot_id, carrier_key, status);

-- 5) Job tick hoan ben vung (idempotency + khong retry mu) ------------------
create table if not exists public.nhanh_return_tick_jobs (
  id uuid primary key default gen_random_uuid(),
  -- sha256(original_order_id | handover_id | payload_hash).
  idempotency_key text not null unique,
  original_order_id bigint not null,
  return_id text,
  ecom_order_id text,
  channel text check (channel in ('shopee', 'tiktok', 'lazada')),
  app_id int,
  depot_id bigint,
  carrier_key text,
  -- NULL = tick khong vao bien ban (da canh bao + nguoi ban xac nhan).
  handover_id bigint,
  no_handover_ack boolean not null default false,
  status text not null default 'queued'
    check (status in ('queued', 'sending', 'verifying', 'ticked',
                      'already_ticked', 'blocked', 'failed', 'unknown',
                      'cancelled')),
  -- Manifest kiem dem WMS: tung dong {orderProductId, productId,
  -- productCode, name, quantity, received, lost, receipt, price, status}.
  manifest jsonb not null default '[]'::jsonb,
  payload_hash text,
  nhanh_return_order_id text,
  attempts int not null default 0,
  last_error_code text,
  -- Thong diep loi da lam sach, khong chua cookie/CSRF/HTML/thong tin khach.
  last_error_message text,
  scanned_code text,
  scan_kind text,
  created_by uuid,
  created_by_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  verified_at timestamptz
);
create index if not exists idx_nhanh_tick_jobs_order
  on public.nhanh_return_tick_jobs (original_order_id, created_at desc);
create index if not exists idx_nhanh_tick_jobs_status
  on public.nhanh_return_tick_jobs (status, created_at desc);
-- Chong tick trung cung don vao cung bien ban khi job dang song/da tick.
-- Muon tick sua lai phai huy/dong job cu truoc (co audit), khong gui trung.
create unique index if not exists uq_nhanh_tick_jobs_handover_order_live
  on public.nhanh_return_tick_jobs (handover_id, original_order_id)
  where handover_id is not null
    and status in ('queued', 'sending', 'verifying', 'ticked', 'unknown');
create unique index if not exists uq_nhanh_tick_jobs_no_handover_order_live
  on public.nhanh_return_tick_jobs (original_order_id)
  where handover_id is null
    and status in ('queued', 'sending', 'verifying', 'ticked', 'unknown');

-- 6) Lich su moi luot ban (ke ca trung/khong khop/bi chan) -------------------
create table if not exists public.nhanh_return_scan_history (
  id uuid primary key default gen_random_uuid(),
  job_id uuid references public.nhanh_return_tick_jobs (id) on delete set null,
  scanned_code text,
  normalized_code text,
  scan_kind text,
  original_order_id bigint,
  return_id text,
  channel text,
  depot_id bigint,
  carrier_key text,
  handover_id bigint,
  result text not null,
  detail jsonb not null default '{}'::jsonb,
  actor_id uuid,
  actor_email text,
  created_at timestamptz not null default now()
);
create index if not exists idx_nhanh_scan_history_created
  on public.nhanh_return_scan_history (created_at desc);
create index if not exists idx_nhanh_scan_history_order
  on public.nhanh_return_scan_history (original_order_id, created_at desc);

-- 7) RLS: bat, KHONG policy frontend, revoke grant anon/authenticated -------
-- Chi service_role (Edge nhanh-return-web) doc/ghi duoc cac bang nay.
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
    'nhanh_return_scan_history'
  ]
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format('revoke all on table public.%I from authenticated', t);
    execute format('revoke all on table public.%I from public', t);
  end loop;
end $$;

comment on table public.nhanh_web_session_secrets is
  'Ciphertext AES-256-GCM cua goi cookie/CSRF phien web Nhanh. RLS bat, khong policy frontend; chi Edge nhanh-return-web (service_role) doc/ghi. Khoa o Edge Secret NHANH_WEB_SESSION_ENC_KEY.';
comment on table public.nhanh_return_tick_jobs is
  'Job tick hoan qua phien web Nhanh (addreturn). unknown = da gui nhung chua ro ket qua, khong tu retry ghi.';
