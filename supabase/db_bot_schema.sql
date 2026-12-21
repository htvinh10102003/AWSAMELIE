-- DB-BOT: schema data cung/bot tren project Supabase ANH san pham hien tai
-- (ref nrxmbpgnarohsohqwxid). CHI chay file nay trong SQL Editor cua
-- project ANH do (dang nhap bang tai khoan so huu project anh), KHONG chay
-- tren project WMS chinh. Chay lai nhieu lan an toan (if not exists).
-- Sau khi chay: vao WMS Admin > Cai dat Bot > Nguon du lieu, bam
-- "Chuyen data bot sang DB rieng" de sao chep du lieu + bat co dinh tuyen.
-- Du lieu cu ben DB chinh khong bi xoa; co nut quay lui trong Admin.
-- Bao mat: RLS bat, khong policy anon/authenticated, chi service_role
-- (edge zalo-notify o server) doc/ghi. Khoa service_role khong ra trinh duyet.

-- Cau hinh bot dang key-value (thay phan bot cua system_secrets ben chinh).
-- Khoa bootstrap (image_db_key, bot_db_url, bot_db_split_flags) va khoa
-- Nhanh/MCP/maintenance VAN o DB chinh, khong nam o day.
create table if not exists public.bot_kv (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now()
);
alter table public.bot_kv enable row level security;
revoke all on table public.bot_kv from anon, authenticated;
grant all on table public.bot_kv to service_role;

create table if not exists public.zalo_reminders (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  assignee_id text not null,
  assignee_name text,
  assigner_id text,
  assigner_name text,
  group_chat_id text,
  task text not null,
  link text,
  remind_at timestamptz not null,
  next_remind_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','done','failed','cancelled')),
  sent_count int not null default 0,
  error_count int not null default 0,
  last_sent_at timestamptz,
  last_error text,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists zalo_reminders_due_idx on public.zalo_reminders (status, next_remind_at);
create index if not exists zalo_reminders_assignee_idx on public.zalo_reminders (assignee_id, status);
alter table public.zalo_reminders enable row level security;
revoke all on table public.zalo_reminders from anon, authenticated;
grant all on table public.zalo_reminders to service_role;

create table if not exists public.zalo_send_queue (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('scandal','warehouse','custom')),
  dedupe_key text not null unique,
  text text not null,
  target_chat_id text,
  source text,
  status text not null default 'pending' check (status in ('pending','sending','sent','failed','expired')),
  attempts int not null default 0,
  last_error text,
  next_attempt_at timestamptz not null default now(),
  claimed_at timestamptz,
  sent_at timestamptz,
  expires_at timestamptz not null default (now() + interval '72 hours'),
  created_at timestamptz not null default now()
);
create index if not exists zalo_send_queue_due_idx on public.zalo_send_queue (status, next_attempt_at);
alter table public.zalo_send_queue enable row level security;
revoke all on table public.zalo_send_queue from anon, authenticated;
grant all on table public.zalo_send_queue to service_role;

create table if not exists public.scheduled_commands (
  id uuid primary key default gen_random_uuid(),
  command text not null check (command in (
    'print_all','print_shopee','print_tiktok','check_printable',
    'report_overdue','report_stale','report_summary','report_tonthang'
  )),
  run_at timestamptz not null,
  status text not null default 'pending'
    check (status in ('pending','running','done','failed','cancelled')),
  params jsonb not null default '{}'::jsonb,
  result text,
  last_error text,
  created_by text,
  claimed_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists scheduled_commands_due_idx on public.scheduled_commands (status, run_at);
create index if not exists scheduled_commands_finished_idx on public.scheduled_commands (status, finished_at desc);
alter table public.scheduled_commands enable row level security;
revoke all on table public.scheduled_commands from anon, authenticated;
grant all on table public.scheduled_commands to service_role;

create table if not exists public.zalo_qa_log (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  asker_name text,
  question text,
  matched_cases text,
  reply text,
  sheet_synced_at timestamptz
);
create index if not exists zalo_qa_log_unsynced_idx on public.zalo_qa_log (created_at) where sheet_synced_at is null;
alter table public.zalo_qa_log enable row level security;
revoke all on table public.zalo_qa_log from anon, authenticated;
grant all on table public.zalo_qa_log to service_role;

-- Kiem tra sau khi chay: phai thay du 6 bang (gom product_images co san).
select table_name from information_schema.tables
where table_schema = 'public'
  and table_name in ('bot_kv','zalo_reminders','zalo_send_queue','scheduled_commands','zalo_qa_log','product_images')
order by table_name;
