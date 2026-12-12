-- Log đóng gói đơn hàng (trang /packing-orders, 12/12/2026).
-- 1 đơn 1 dòng (unique order_id): edge ghi bằng insert
-- on-conflict-do-nothing nên đơn reset về Mới rồi đóng lại vẫn giữ
-- người đóng ĐẦU TIÊN, không ghi đè.
-- RLS bật + chỉ cho user đã đăng nhập ĐỌC; không có policy
-- insert/update/delete nên client không sửa/xóa được log — ghi duy
-- nhất qua edge nhanh-order-actions (service role, bỏ qua RLS).
create table if not exists public.packing_logs (
  id uuid primary key default gen_random_uuid(),
  order_id text not null unique,
  carrier_code text,
  packed_by_email text,
  packed_by_name text,
  items jsonb not null default '[]'::jsonb,
  manual boolean not null default false,
  packed_at timestamptz not null default now()
);

create index if not exists idx_packing_logs_packed_at
  on public.packing_logs (packed_at desc);
create index if not exists idx_packing_logs_packed_by_email
  on public.packing_logs (packed_by_email);

alter table public.packing_logs enable row level security;

drop policy if exists packing_logs_select_authenticated on public.packing_logs;
create policy packing_logs_select_authenticated
  on public.packing_logs
  for select
  to authenticated
  using (true);
