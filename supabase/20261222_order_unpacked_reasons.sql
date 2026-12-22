-- Lý do đơn in hôm nay chưa đóng gói/kho cần trả về (22/12/2026).
-- Chạy migration này TRƯỚC khi deploy frontend/bot dùng tính năng.
-- Khóa theo ngày vận hành + mã đơn: sang ngày mới không mang lý do cũ.
create table if not exists public.order_unpacked_reasons (
  operation_date date not null,
  order_id text not null,
  reason_code text not null check (reason_code in (
    'lech_kho',
    'ban_dang_xu_ly',
    'ban_khong_xu_ly_duoc',
    'loi_tra_ve_xuong',
    'dang_dong_goi',
    'khong_dong_kip',
    'chua_kcs_xong',
    'mat_don'
  )),
  filled_by_email text,
  filled_by_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (operation_date, order_id)
);

create index if not exists idx_order_unpacked_reasons_date_reason
  on public.order_unpacked_reasons (operation_date, reason_code);

create or replace function public.touch_order_unpacked_reasons()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_touch_order_unpacked_reasons on public.order_unpacked_reasons;
create trigger trg_touch_order_unpacked_reasons
before update on public.order_unpacked_reasons
for each row execute function public.touch_order_unpacked_reasons();

alter table public.order_unpacked_reasons enable row level security;

drop policy if exists "authenticated read unpacked reasons" on public.order_unpacked_reasons;
create policy "authenticated read unpacked reasons"
  on public.order_unpacked_reasons for select to authenticated using (true);

drop policy if exists "authenticated insert unpacked reasons" on public.order_unpacked_reasons;
create policy "authenticated insert unpacked reasons"
  on public.order_unpacked_reasons for insert to authenticated with check (true);

drop policy if exists "authenticated update unpacked reasons" on public.order_unpacked_reasons;
create policy "authenticated update unpacked reasons"
  on public.order_unpacked_reasons for update to authenticated using (true) with check (true);

comment on table public.order_unpacked_reasons is 'Lý do nhân viên điền cho đơn in trong ngày chưa đóng gói cần trả về; báo cáo chỉ tính đơn còn trong tập hiện tại';
