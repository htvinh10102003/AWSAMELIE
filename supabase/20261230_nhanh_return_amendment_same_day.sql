-- Tick bo sung cung ngay vao bien ban hom nay; khac ngay khong bien ban.
alter table public.nhanh_return_tick_jobs
  add column if not exists amendment_same_day boolean;

alter table public.nhanh_return_tick_jobs
  drop constraint if exists nhanh_return_tick_jobs_amendment_no_handover_check;

alter table public.nhanh_return_tick_jobs
  drop constraint if exists nhanh_return_tick_jobs_amendment_handover_check;
alter table public.nhanh_return_tick_jobs
  add constraint nhanh_return_tick_jobs_amendment_handover_check
  check (
    job_kind <> 'amendment'
    or amendment_same_day is null
    or amendment_same_day = true
    or handover_id is null
  );
