-- Cảnh báo khách/SĐT khi in + manifest trang nhãn (28/12/2026).
-- THỨ TỰ TRIỂN KHAI BẮT BUỘC: chạy migration này TRƯỚC khi deploy
-- frontend/Edge mới — cổng kiểm tra cảnh báo fail-closed, chưa có bảng
-- thì mọi cửa in sẽ dừng kèm thông báo lỗi kiểm tra.
-- Không chạy file này tự động; Vinh duyệt rồi mới áp lên DB chính.

create table if not exists public.print_customer_alerts (
  id uuid primary key default gen_random_uuid(),
  customer_name text,
  normalized_name text,
  phone text,
  normalized_phone text,
  note text not null check (char_length(btrim(note)) between 1 and 500),
  channels jsonb not null default '["all"]'::jsonb
    check (jsonb_typeof(channels) = 'array' and jsonb_array_length(channels) >= 1),
  enabled boolean not null default true,
  created_by text,
  updated_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (nullif(btrim(coalesce(customer_name, '')), '') is not null
      or nullif(btrim(coalesce(phone, '')), '') is not null),
  check (normalized_phone is null or normalized_phone ~ '^[0-9]{9,15}$')
);

create index if not exists idx_print_customer_alerts_phone
  on public.print_customer_alerts (normalized_phone) where enabled;
create index if not exists idx_print_customer_alerts_name
  on public.print_customer_alerts (normalized_name) where enabled;

-- Chặn rule trùng hệt tên/SĐT chuẩn hóa + nội dung + kênh.
create unique index if not exists uq_print_customer_alerts_duplicate
  on public.print_customer_alerts (
    coalesce(normalized_name, ''),
    coalesce(normalized_phone, ''),
    lower(btrim(note)),
    (channels::text)
  );

create or replace function public.touch_print_customer_alerts()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_touch_print_customer_alerts
  on public.print_customer_alerts;
create trigger trg_touch_print_customer_alerts
before update on public.print_customer_alerts
for each row execute function public.touch_print_customer_alerts();

alter table public.print_customer_alerts enable row level security;

-- Đọc rule: tài khoản có quyền in / trang Đơn hàng / sửa cấu hình nhạy
-- cảm, hoặc role quản trị. SĐT + nội dung nhắc không mở cho mọi
-- authenticated.
drop policy if exists "print users read customer alerts"
  on public.print_customer_alerts;
create policy "print users read customer alerts"
  on public.print_customer_alerts
  for select to authenticated
  using (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '')
      in ('owner', 'manager', 'super_admin', 'admin')
    or coalesce(auth.jwt() -> 'app_metadata' -> 'permissions', '[]'::jsonb)
      ?| array['orders.print', 'page.print_orders.bao_cao_dac_biet',
               'page.print_orders.bao_cao_don', 'config.edit_sensitive']
  );

-- Sửa rule: config.edit_sensitive (như cài đặt in hiện tại) hoặc
-- Owner/Super Admin.
drop policy if exists "sensitive config editors write customer alerts"
  on public.print_customer_alerts;
create policy "sensitive config editors write customer alerts"
  on public.print_customer_alerts
  for all to authenticated
  using (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '')
      in ('owner', 'super_admin')
    or coalesce(auth.jwt() -> 'app_metadata' -> 'permissions', '[]'::jsonb)
      ? 'config.edit_sensitive'
  )
  with check (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '')
      in ('owner', 'super_admin')
    or coalesce(auth.jwt() -> 'app_metadata' -> 'permissions', '[]'::jsonb)
      ? 'config.edit_sensitive'
  );

grant select, insert, update, delete
  on public.print_customer_alerts to authenticated;

comment on table public.print_customer_alerts is
  'Rule cảnh báo khách/SĐT khi in: khớp tên hoặc SĐT chuẩn hóa (OR), popup xác nhận + overlay note lên nhãn sàn';
comment on column public.print_customer_alerts.channels is
  'JSON array: ["all"] hoặc subset của admin/shopee/tiktok/lazada';

-- Manifest trang + tóm tắt cảnh báo cho file hàng đợi in (bot tạo file
-- đã overlay sẵn; manifest để đối chiếu trang <-> đơn, không đoán).
alter table public.print_requests
  add column if not exists page_manifest jsonb;
alter table public.print_requests
  add column if not exists customer_alerts jsonb;

comment on column public.print_requests.page_manifest is
  'Manifest trang PDF theo từng file: [{file, pages:[{orderId,pageIndex}], failures:[{orderId,error}]}]';
comment on column public.print_requests.customer_alerts is
  'Tóm tắt cảnh báo khách đã overlay vào file: [{orderId, notes:[...]}]';

-- Vùng overlay note mặc định (dải đáy nhãn, chưa duyệt nhãn thật):
-- sửa trong Cài đặt in đơn > Cảnh báo khách. x/yTop/width tính pt từ
-- góc trên-trái; yTop null = tự đặt ở đáy trang.
insert into public.system_configs (key, value)
values (
  'print_alert_overlay_config',
  '{"default":{"x":10,"yTop":null,"width":null,"fontSize":14,"maxLines":3}}'
)
on conflict (key) do nothing;
