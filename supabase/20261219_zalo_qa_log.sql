create table if not exists public.zalo_qa_log(
 id bigint generated always as identity primary key,
 created_at timestamptz not null default now(),
 asker_name text, question text, matched_cases text, reply text,
 sheet_synced_at timestamptz
);
alter table public.zalo_qa_log enable row level security;
create index if not exists zalo_qa_log_unsynced_idx on public.zalo_qa_log(created_at) where sheet_synced_at is null;
