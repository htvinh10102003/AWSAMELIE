alter table public.zalo_reminders add column if not exists error_count int not null default 0;
alter table public.zalo_reminders drop constraint if exists zalo_reminders_status_check;
alter table public.zalo_reminders add constraint zalo_reminders_status_check check (status in ('pending','done','failed','cancelled'));
