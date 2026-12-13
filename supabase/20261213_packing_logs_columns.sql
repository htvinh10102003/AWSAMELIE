-- Bổ sung cột cho packing_logs (13/12/2026): bảng cũ đã tồn tại từ
-- trước nên migration 20261212_packing_logs.sql (create if not exists)
-- bị bỏ qua, thiếu carrier_code/packed_by_email/items/manual và unique
-- order_id. Giữ log cũ; đơn trùng log giữ dòng sớm nhất (người đóng
-- đầu tiên) rồi mới tạo unique index cho upsert on-conflict-do-nothing.
alter table public.packing_logs add column if not exists carrier_code text;
alter table public.packing_logs add column if not exists packed_by_email text;
alter table public.packing_logs add column if not exists items jsonb not null default '[]'::jsonb;
alter table public.packing_logs add column if not exists manual boolean not null default false;

delete from public.packing_logs a
using public.packing_logs b
where a.order_id = b.order_id
  and (a.packed_at > b.packed_at or (a.packed_at = b.packed_at and a.id > b.id));

create unique index if not exists idx_packing_logs_order_id_unique
  on public.packing_logs (order_id);
create index if not exists idx_packing_logs_packed_by_email
  on public.packing_logs (packed_by_email);

alter table public.packing_logs enable row level security;
drop policy if exists packing_logs_select_authenticated on public.packing_logs;
create policy packing_logs_select_authenticated
  on public.packing_logs
  for select
  to authenticated
  using (true);
