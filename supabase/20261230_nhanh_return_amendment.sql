-- Tick bo sung don da tick mot phan (30/12/2026).
-- Job amendment khong vao bien ban; manifest = tong luy ke sau tick,
-- baseline_manifest = phien truoc, delta_manifest = phan moi.
alter table public.nhanh_return_tick_jobs
  add column if not exists job_kind text not null default 'normal',
  add column if not exists parent_job_id uuid references public.nhanh_return_tick_jobs(id) on delete set null,
  add column if not exists baseline_manifest jsonb not null default '[]'::jsonb,
  add column if not exists delta_manifest jsonb not null default '[]'::jsonb,
  add column if not exists amendment_phase text;

alter table public.nhanh_return_tick_jobs
  drop constraint if exists nhanh_return_tick_jobs_job_kind_check;
alter table public.nhanh_return_tick_jobs
  add constraint nhanh_return_tick_jobs_job_kind_check
  check (job_kind in ('normal','amendment'));

alter table public.nhanh_return_tick_jobs
  drop constraint if exists nhanh_return_tick_jobs_amendment_phase_check;
alter table public.nhanh_return_tick_jobs
  add constraint nhanh_return_tick_jobs_amendment_phase_check
  check (amendment_phase is null or amendment_phase in
    ('queued','remove_sent','removed','add_sent','done','unknown'));

drop index if exists public.uq_nhanh_tick_jobs_handover_order_live;
drop index if exists public.uq_nhanh_tick_jobs_no_handover_order_live;

create unique index if not exists uq_nhanh_tick_jobs_handover_order_live
  on public.nhanh_return_tick_jobs (handover_id, original_order_id)
  where job_kind = 'normal'
    and handover_id is not null
    and status in ('queued','sending','verifying','ticked','unknown');

create unique index if not exists uq_nhanh_tick_jobs_no_handover_order_live
  on public.nhanh_return_tick_jobs (original_order_id)
  where job_kind = 'normal'
    and handover_id is null
    and status in ('queued','sending','verifying','ticked','unknown');

-- Chi mot amendment dang song/chua ro cho moi don; ticked xong duoc
-- bo sung tiep o kien sau.
create unique index if not exists uq_nhanh_tick_jobs_amendment_live
  on public.nhanh_return_tick_jobs (original_order_id)
  where job_kind = 'amendment'
    and status in ('queued','sending','verifying','unknown');

alter table public.nhanh_return_tick_jobs
  drop constraint if exists nhanh_return_tick_jobs_amendment_no_handover_check;
alter table public.nhanh_return_tick_jobs
  add constraint nhanh_return_tick_jobs_amendment_no_handover_check
  check (job_kind <> 'amendment' or handover_id is null);

create unique index if not exists uq_nhanh_tick_jobs_amendment_parent
  on public.nhanh_return_tick_jobs (parent_job_id)
  where job_kind = 'amendment' and parent_job_id is not null
    and status in ('queued','sending','verifying','ticked','unknown');
