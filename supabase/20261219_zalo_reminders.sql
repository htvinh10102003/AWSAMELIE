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
  status text not null default 'pending' check (status in ('pending','done')),
  sent_count int not null default 0,
  last_sent_at timestamptz,
  last_error text,
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists zalo_reminders_due_idx on public.zalo_reminders (status, next_remind_at);
create index if not exists zalo_reminders_assignee_idx on public.zalo_reminders (assignee_id, status);
alter table public.zalo_reminders enable row level security;
