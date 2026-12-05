-- Hang doi in don san (tinh nang "In don tu xa qua popup").
-- CHI TAO, KHONG CHAY TU DONG — Owner chay file nay 1 lan trong Supabase
-- Dashboard > SQL Editor. Chay SAU file 20261205_telegram_bot_tables.sql
-- (file nay them 2 cot vao bot_command_log neu bang do da ton tai).
--
-- Thiet ke:
--  - print_requests: 1 dong = 1 file nhan da gop san, cho in. Yeu cau
--    moi XEP SAU yeu cau cu chua in (khong thay the nhu key
--    'print_request' duy nhat trong system_configs truoc day — key cu
--    khong con duoc doc/ghi o dau nua, khong can migrate du lieu cu
--    vi tinh nang chua tung len live).
--  - File PDF o Storage bucket 'print-jobs', DB chi luu link ky han
--    3 ngay (print_url / print_urls). Qua 3 ngay thi link het han,
--    popup hien trang thai het han + nut Dong.
--  - status: 'pending' (cho in) / 'printed' (da in xong hoac da dong
--    vi het han). Web kho doi status thanh 'printed' khi nguoi dung
--    bam In ngay (hoac Dong khi het han); localStorage
--    'done_print_request_id' la du phong de load lai trang khong hien
--    lai file da in neu cap nhat DB loi.
--  - Gioi han: toi da 20 file 'pending' cho 1 email nhan (edge
--    createPrintRequest tu choi khi vuot, khong phai rang buoc DB).
--  - RLS: user chi SELECT duoc file cua chinh minh (target_email =
--    email trong JWT) va chi UPDATE duoc cot status cua file minh;
--    chi service role (edge) moi INSERT duoc.
--  - Realtime: them bang vao publication supabase_realtime de web
--    thay file moi ma khong can F5.
--  - bot_command_log them 2 cot: channel ('shopee'/'tiktok'/'both')
--    va limit_count (gioi han so don, null = in tat ca) de lenh /in,
--    /inshopee, /intiktok cua bot truyen dung lua chon sang buoc xac
--    nhan.

create table if not exists public.print_requests (
  id uuid primary key default gen_random_uuid(),
  target_email text not null,
  order_ids bigint[] not null default '{}',
  print_url text,
  print_urls text[] not null default '{}',
  count integer not null default 0,
  shopee_count integer not null default 0,
  tiktok_count integer not null default 0,
  channel text not null default 'both' check (channel in ('shopee', 'tiktok', 'both')),
  created_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'printed'))
);

create index if not exists print_requests_target_pending_idx
  on public.print_requests (target_email, status, created_at asc);

alter table public.print_requests enable row level security;

drop policy if exists "Print requests: xem file cua minh" on public.print_requests;
create policy "Print requests: xem file cua minh" on public.print_requests
  for select to authenticated using (target_email = auth.email());

drop policy if exists "Print requests: doi trang thai file cua minh" on public.print_requests;
create policy "Print requests: doi trang thai file cua minh" on public.print_requests
  for update to authenticated
  using (target_email = auth.email())
  with check (target_email = auth.email());

-- Chi cho authenticated doc + doi cot status; khong INSERT/DELETE.
-- Service role vuot qua RLS nen edge van INSERT duoc.
grant select on public.print_requests to authenticated;
grant update (status) on public.print_requests to authenticated;

-- Realtime: web nhan file moi khong can F5 (chay lai van an toan).
do $$
begin
  alter publication supabase_realtime add table public.print_requests;
exception when duplicate_object then null;
end $$;

-- Bot Telegram: luu kenh + gioi han cua lenh /in* vao log de buoc
-- Xac nhan goi dung tham so da xem truoc (chi chay neu bang log da co).
do $$
begin
  if exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'bot_command_log'
  ) then
    alter table public.bot_command_log
      add column if not exists channel text not null default 'both';
    alter table public.bot_command_log
      add column if not exists limit_count integer;
  end if;
end $$;
