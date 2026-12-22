-- Danh mục lý do đơn chưa đóng gói quản lý trong Admin (22/12/2026).
-- Chạy SAU 20261222_order_unpacked_reasons.sql.
-- Lý do đã dùng được giữ nhãn snapshot tại thời điểm điền; catalog bị
-- tắt/đổi tên không làm mất nhãn lịch sử. FK RESTRICT chặn xóa cứng
-- lý do đã có dữ liệu.

create table if not exists public.order_unpacked_reason_catalog (
  code text primary key check (code ~ '^[a-z0-9]+(_[a-z0-9]+)*$' and char_length(code) <= 80),
  label text not null check (char_length(btrim(label)) between 1 and 120),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  created_by_email text,
  updated_by_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_order_unpacked_reason_catalog_sort
  on public.order_unpacked_reason_catalog (is_active, sort_order, label);

insert into public.order_unpacked_reason_catalog (code, label, sort_order, is_active)
values
  ('lech_kho', 'Lệch kho', 10, true),
  ('ban_dang_xu_ly', 'Bẩn đang xử lý', 20, true),
  ('ban_khong_xu_ly_duoc', 'Bẩn không xử lý được', 30, true),
  ('loi_tra_ve_xuong', 'Lỗi trả về xưởng', 40, true),
  ('dang_dong_goi', 'Đang đóng gói', 50, true),
  ('khong_dong_kip', 'Không đóng kịp', 60, true),
  ('chua_kcs_xong', 'Chưa KCS xong', 70, true),
  ('mat_don', 'Mất đơn', 80, true)
on conflict (code) do nothing;

alter table public.order_unpacked_reasons
  add column if not exists reason_label_snapshot text;

update public.order_unpacked_reasons r
set reason_label_snapshot = c.label
from public.order_unpacked_reason_catalog c
where c.code = r.reason_code
  and (r.reason_label_snapshot is null or btrim(r.reason_label_snapshot) = '');

-- Bỏ CHECK hardcode 8 mã của migration đầu.
do $$
declare
  constraint_name text;
begin
  select conname into constraint_name
  from pg_constraint
  where conrelid = 'public.order_unpacked_reasons'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) ilike '%reason_code%in%'
  limit 1;
  if constraint_name is not null then
    execute format('alter table public.order_unpacked_reasons drop constraint %I', constraint_name);
  end if;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.order_unpacked_reasons'::regclass
      and conname = 'order_unpacked_reasons_reason_code_fk'
  ) then
    alter table public.order_unpacked_reasons
      add constraint order_unpacked_reasons_reason_code_fk
      foreign key (reason_code)
      references public.order_unpacked_reason_catalog(code)
      on update restrict
      on delete restrict;
  end if;
end $$;

create or replace function public.snapshot_order_unpacked_reason_label()
returns trigger
language plpgsql
as $$
declare
  catalog_label text;
  catalog_active boolean;
begin
  select label, is_active into catalog_label, catalog_active
  from public.order_unpacked_reason_catalog
  where code = new.reason_code;

  if catalog_label is null then
    raise exception 'Lý do trả về không có trong danh mục: %', new.reason_code;
  end if;
  if tg_op = 'INSERT' and not catalog_active then
    raise exception 'Lý do trả về đã bị tắt: %', catalog_label;
  end if;
  if tg_op = 'UPDATE'
     and new.reason_code is distinct from old.reason_code
     and not catalog_active then
    raise exception 'Lý do trả về đã bị tắt: %', catalog_label;
  end if;

  if tg_op = 'INSERT'
     or new.reason_code is distinct from old.reason_code
     or new.reason_label_snapshot is null
     or btrim(new.reason_label_snapshot) = '' then
    new.reason_label_snapshot = catalog_label;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_snapshot_order_unpacked_reason_label
  on public.order_unpacked_reasons;
create trigger trg_snapshot_order_unpacked_reason_label
before insert or update on public.order_unpacked_reasons
for each row execute function public.snapshot_order_unpacked_reason_label();

create or replace function public.touch_order_unpacked_reason_catalog()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_touch_order_unpacked_reason_catalog
  on public.order_unpacked_reason_catalog;
create trigger trg_touch_order_unpacked_reason_catalog
before update on public.order_unpacked_reason_catalog
for each row execute function public.touch_order_unpacked_reason_catalog();

alter table public.order_unpacked_reason_catalog enable row level security;

drop policy if exists "authenticated read unpacked reason catalog"
  on public.order_unpacked_reason_catalog;
create policy "authenticated read unpacked reason catalog"
  on public.order_unpacked_reason_catalog
  for select to authenticated using (true);

-- Ghi catalog: Owner/Manager/Super Admin/Admin (gói có config.edit)
-- hoặc tài khoản được cấp lẻ config.edit. UI Admin cũng gate config.edit.
drop policy if exists "config editors write unpacked reason catalog"
  on public.order_unpacked_reason_catalog;
create policy "config editors write unpacked reason catalog"
  on public.order_unpacked_reason_catalog
  for all to authenticated
  using (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('owner', 'manager', 'super_admin', 'admin')
    or coalesce(auth.jwt() -> 'app_metadata' -> 'permissions', '[]'::jsonb) ? 'config.edit'
  )
  with check (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('owner', 'manager', 'super_admin', 'admin')
    or coalesce(auth.jwt() -> 'app_metadata' -> 'permissions', '[]'::jsonb) ? 'config.edit'
  );

comment on table public.order_unpacked_reason_catalog is
  'Danh mục lý do đơn chưa đóng gói do Admin quản lý; tắt thay vì xóa lý do đã dùng';
comment on column public.order_unpacked_reasons.reason_label_snapshot is
  'Nhãn lý do tại thời điểm nhân viên điền, giữ nguyên khi catalog đổi tên/tắt';
