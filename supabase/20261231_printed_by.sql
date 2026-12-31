alter table public.orders
  add column if not exists printed_by_name text,
  add column if not exists printed_by_email text;

create index if not exists idx_admin_action_logs_target_created
  on public.admin_action_logs (target_type, target_id, created_at desc);
