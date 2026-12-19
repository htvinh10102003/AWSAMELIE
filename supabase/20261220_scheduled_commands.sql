-- Lich lenh dat truoc trong WMS (20/12/2026): chon ngay gio + lenh co
-- san, dispatcher moi phut cua zalo-notify claim nguyen tu roi chay dung
-- 1 lan, xong bao ket qua qua zalo_send_queue (kenh warehouse).
-- Ban ghi da xong (done/failed/cancelled) bi don dinh ky: xoa qua 7 ngay
-- va chi giu toi da 50 ban ghi xong gan nhat, tranh phinh database.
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
create index if not exists scheduled_commands_due_idx
  on public.scheduled_commands (status, run_at);
create index if not exists scheduled_commands_finished_idx
  on public.scheduled_commands (status, finished_at desc);
alter table public.scheduled_commands enable row level security;
revoke all on table public.scheduled_commands from anon, authenticated;
grant all on table public.scheduled_commands to service_role;
