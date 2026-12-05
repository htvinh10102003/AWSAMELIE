-- Bang cho bot Telegram in don san (tinh nang "In don tu xa qua popup").
-- CHI TAO, KHONG CHAY TU DONG — Owner chay file nay 1 lan trong Supabase
-- Dashboard > SQL Editor truoc khi dung bot.
--
-- Thiet ke:
--  - bot_users: ID Telegram duoc phep dung bot. Vinh (admin cao nhat)
--    KHONG can them vao day — admin kiem tra bang env TELEGRAM_ADMIN_ID
--    cua edge telegram-bot. Nguoi khac do admin them bang lenh /adduser.
--  - bot_groups: nhom Telegram duoc phep dung bot. Admin dang ky bang
--    lenh /setnhom gui trong chinh nhom do.
--  - bot_command_log: lich su lenh (ai, khi nao, bao nhieu don, ket qua).
--    Admin xem bang lenh /lichsu. Dong 'preview' la ban xem truoc cua
--    lenh /in; khi bam Xac nhan thi dong do chuyen sang 'confirming'
--    roi 'created'/'failed' — dong thoi la khoa chong chay trung khi
--    Telegram gui lai update webhook.
--  - Email may in mac dinh KHONG luu o day — luu trong system_configs
--    key 'telegram_bot_default_printer_email', admin dat bang /setting.
--  - RLS bat tren ca 3 bang va KHONG tao policy: chi service role
--    (edge telegram-bot) doc/ghi duoc; anon key khong doc duoc qua API.
--  - Khong co du lieu mau: Vinh tu them user/nhom bang lenh cua bot.

create table if not exists public.bot_users (
  telegram_id bigint primary key,
  role text not null default 'user' check (role in ('admin', 'user')),
  added_by bigint,
  added_at timestamptz not null default now()
);

create table if not exists public.bot_groups (
  chat_id bigint primary key,
  title text,
  added_by bigint,
  added_at timestamptz not null default now()
);

create table if not exists public.bot_command_log (
  id uuid primary key default gen_random_uuid(),
  telegram_id bigint,
  username text,
  chat_id bigint,
  command text,
  shopee_count integer,
  tiktok_count integer,
  target_email text,
  result text,
  request_id text,
  created_at timestamptz not null default now()
);

create index if not exists bot_command_log_created_at_idx
  on public.bot_command_log (created_at desc);

alter table public.bot_users enable row level security;
alter table public.bot_groups enable row level security;
alter table public.bot_command_log enable row level security;
