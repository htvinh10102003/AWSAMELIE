-- Don han che ban hang hoan (28/12/2026).
-- Owner/Manager nhap truoc ma don nghi ngo; nhan vien ban trung bi canh bao,
-- chan auto-tick, chi Manager/Owner xac nhan ngoai le. Edge service_role only.
create table if not exists public.nhanh_return_restricted_orders (
  id uuid primary key default gen_random_uuid(),
  input_code text not null,
  normalized_code text not null,
  code_kind text not null default 'auto'
    check (code_kind in ('auto','order_id','tracking','return_tracking','return_id','ecom_order')),
  aliases text[] not null default '{}',
  original_order_id bigint,
  return_id text,
  ecom_order_id text,
  reason text not null,
  status text not null default 'active' check (status in ('active','revoked')),
  expires_at timestamptz,
  created_by uuid,
  created_by_email text,
  updated_by uuid,
  updated_by_email text,
  revoked_by uuid,
  revoked_by_email text,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_nhanh_restricted_active
  on public.nhanh_return_restricted_orders (status, expires_at);
create index if not exists idx_nhanh_restricted_aliases
  on public.nhanh_return_restricted_orders using gin (aliases);
create index if not exists idx_nhanh_restricted_order
  on public.nhanh_return_restricted_orders (original_order_id)
  where status = 'active';
alter table public.nhanh_return_restricted_orders enable row level security;
revoke all on table public.nhanh_return_restricted_orders from anon;
revoke all on table public.nhanh_return_restricted_orders from authenticated;
revoke all on table public.nhanh_return_restricted_orders from public;
comment on table public.nhanh_return_restricted_orders is
  'Danh sach don han che ban hoan. RLS bat, khong policy frontend; chi Edge nhanh-return-web doc/ghi va audit.';
