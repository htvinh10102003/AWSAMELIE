-- Khoa don dang dong goi (12/12/2026): 1 nguoi quet ma don thi khoa,
-- nguoi khac quet se bao don dang duoc dong. Khoa tu het han sau
-- 3 phut khong co nhip tim (may tu gia han moi 30 giay khi dang dong).
-- RLS bat, khong policy client: chi edge nhanh-order-actions
-- (service role) doc/ghi.
create table if not exists public.packing_locks (
  order_id text primary key,
  locked_by_email text not null,
  locked_by_name text,
  locked_at timestamptz not null default now(),
  expires_at timestamptz not null
);

alter table public.packing_locks enable row level security;
