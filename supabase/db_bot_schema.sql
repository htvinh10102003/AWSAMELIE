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
    'print_all','print_shopee','print_tiktok','print_admin_spx_no_note',
    'check_printable','report_overdue','report_stale','report_summary',
    'report_tonthang'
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
  tool_used text,
  sql_used text,
  sheet_synced_at timestamptz
);
alter table public.zalo_qa_log add column if not exists tool_used text;
alter table public.zalo_qa_log add column if not exists sql_used text;
create index if not exists zalo_qa_log_unsynced_idx on public.zalo_qa_log (created_at) where sheet_synced_at is null;
alter table public.zalo_qa_log enable row level security;
revoke all on table public.zalo_qa_log from anon, authenticated;
grant all on table public.zalo_qa_log to service_role;

-- Kiem tra sau khi chay: phai thay du 6 bang (gom product_images co san).
select table_name from information_schema.tables
where table_schema = 'public'
  and table_name in ('bot_kv','zalo_reminders','zalo_send_queue','scheduled_commands','zalo_qa_log','product_images')
order by table_name;

-- Bot Telegram (chi bat chuyen sau khi schema nay da chay ben DB-BOT).
create table if not exists public.bot_users (
  telegram_id bigint primary key,
  role text not null default 'user' check (role in ('admin','user')),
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
  created_at timestamptz not null default now(),
  channel text not null default 'both',
  limit_count integer,
  carrier text,
  until_date text,
  order_id text
);
create index if not exists bot_command_log_created_at_idx on public.bot_command_log (created_at desc);

-- Nhan su/KPI (chi bat chuyen khi web doc/ghi qua edge proxy xac thuc;
-- khong mo anon/authenticated truc tiep ben DB-BOT).
create table if not exists public.warehouse_staff (
  id bigint generated by default as identity primary key,
  full_name text not null,
  role text not null,
  created_at timestamptz default now()
);
create table if not exists public.working_schedules (
  id bigint generated by default as identity primary key,
  staff_id bigint references public.warehouse_staff(id) on delete cascade,
  work_date date not null,
  shift text not null,
  created_at timestamptz default now(),
  constraint unique_staff_date unique (staff_id, work_date)
);
create table if not exists public.kpi_criteria (
  id uuid primary key default gen_random_uuid(),
  department text not null,
  name text not null,
  weight numeric not null default 0,
  calc_type text default 'count',
  variables jsonb default '[]'::jsonb,
  formula text default '',
  scoring_rules jsonb default '[]'::jsonb,
  created_at timestamptz default now(),
  eval_mode text default 'aggregated'
);
create table if not exists public.kpi_errors (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz default now(),
  department text,
  apply_to text default 'department'
);
create table if not exists public.kpi_error_logs (
  id uuid primary key default gen_random_uuid(),
  department text not null,
  error_id uuid references public.kpi_errors(id) on delete cascade,
  error_date date not null,
  tracking_code text,
  note text,
  created_at timestamptz default now(),
  staff_id bigint references public.warehouse_staff(id) on delete cascade
);
create table if not exists public.kpi_global_variables (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  source text default 'daily_manual',
  fixed_value numeric default 0,
  created_at timestamptz default now(),
  target_code text
);
create table if not exists public.kpi_variable_logs (
  id uuid primary key default gen_random_uuid(),
  variable_code text not null references public.kpi_global_variables(code) on delete cascade,
  record_date date not null,
  value numeric default 0,
  created_at timestamptz default now(),
  constraint kpi_variable_logs_variable_code_record_date_key unique (variable_code, record_date)
);

-- Cau hinh tinh dung chung qua edge proxy (chua thay system_configs DB chinh
-- cho cac khoa web/realtime/Nhanh/in/webhook).
create table if not exists public.static_configs (
  key text primary key,
  value text not null default '',
  updated_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['bot_users','bot_groups','bot_command_log','warehouse_staff','working_schedules','kpi_criteria','kpi_errors','kpi_error_logs','kpi_global_variables','kpi_variable_logs','static_configs']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;

select table_name from information_schema.tables
where table_schema = 'public'
  and table_name in ('bot_kv','zalo_reminders','zalo_send_queue','scheduled_commands','zalo_qa_log','product_images','bot_users','bot_groups','bot_command_log','warehouse_staff','working_schedules','kpi_criteria','kpi_errors','kpi_error_logs','kpi_global_variables','kpi_variable_logs','static_configs')
order by table_name;
