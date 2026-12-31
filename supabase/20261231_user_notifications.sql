-- Thong bao rieng tung thanh vien (chuong o goc WMS).
-- Moi dong gui cho dung 1 tai khoan (user_id, kem target_email de doi
-- chieu/hien thi). RLS: chi nguoi nhan doc + danh dau da doc cua minh;
-- gui duoc khi tu gui cho minh (thong bao he thong, vd du 3 tem barcode)
-- hoac nguoi gui la manager/admin/super_admin/owner.
create table if not exists public.user_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  target_email text,
  title text not null,
  body text not null default '',
  kind text not null default 'info',
  data jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_by_email text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists user_notifications_user_created_idx
  on public.user_notifications (user_id, created_at desc);
create index if not exists user_notifications_user_unread_idx
  on public.user_notifications (user_id, read_at)
  where read_at is null;

alter table public.user_notifications enable row level security;

drop policy if exists "User notifications: xem cua minh" on public.user_notifications;
create policy "User notifications: xem cua minh" on public.user_notifications
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "User notifications: danh dau da doc cua minh" on public.user_notifications;
create policy "User notifications: danh dau da doc cua minh" on public.user_notifications
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "User notifications: gui cho minh hoac quan tri gui" on public.user_notifications;
create policy "User notifications: gui cho minh hoac quan tri gui" on public.user_notifications
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and (
      user_id = auth.uid()
      or coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('manager', 'admin', 'super_admin', 'owner')
      or lower(coalesce(auth.jwt() ->> 'email', '')) in ('contact.hotavinh@gmail.com', 'contact.hotavinhh@gmail.com')
    )
  );

grant select, insert on public.user_notifications to authenticated;
grant update (read_at) on public.user_notifications to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'user_notifications'
  ) then
    alter publication supabase_realtime add table public.user_notifications;
  end if;
end $$;

comment on table public.user_notifications is
  'Thong bao rieng tung thanh vien, hien o chuong goc WMS; RLS chi nguoi nhan doc duoc.';
