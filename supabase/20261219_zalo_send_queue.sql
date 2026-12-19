-- Hang doi gui tin tu do qua bot Zalo (19/12/2026): lich Muse ghi ban
-- ghi, dispatcher moi phut nhat gui. Kenh scandal = nhom phot rieng
-- (zalo_scandal_group_chat_id), KHONG bao gio roi ve nhom mac dinh.
-- Kenh warehouse = nhom thong bao kho (zalo_group_chat_id).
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
-- Nhom phot ban dau: Test bot (Vinh chot 19/12), doi duoc trong Admin.
insert into public.system_secrets (key, value) values ('zalo_scandal_group_chat_id','zgr-27760223fc4d15134c5c'),('zalo_scandal_group_name','Test bot')
on conflict (key) do nothing;
