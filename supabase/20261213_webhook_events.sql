-- Hộp thư webhook (13/12/2026): webhook đơn hàng + sản phẩm từ Nhanh
-- được lưu nguyên payload vào đây trước, worker xử lý dần, tránh miss
-- trạng thái/mã vận đơn khi Nhanh bắn loạt. Payload giữ 48 giờ.
create table if not exists public.webhook_events (
  id bigint generated always as identity primary key,
  event text not null,
  order_id text,
  payload jsonb not null,
  status text not null default 'pending',
  attempts int not null default 0,
  last_error text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists idx_webhook_events_pending
  on public.webhook_events (received_at)
  where status in ('pending', 'failed', 'processing');
create index if not exists idx_webhook_events_order
  on public.webhook_events (order_id, received_at desc);

alter table public.webhook_events enable row level security;
-- Không policy cho client: chỉ service role (webhook + worker) chạm vào.

-- Nhận việc nguyên tử: nhiều worker chạy song song không giành nhau
-- (skip locked). Dòng lỗi thử lại tối đa 5 lần, cách nhau 30 giây;
-- dòng kẹt processing quá 5 phút được nhận lại.
create or replace function public.claim_webhook_events(p_limit int default 50)
returns setof public.webhook_events
language sql
security definer
set search_path = public
as $$
  update public.webhook_events w
  set status = 'processing', attempts = w.attempts + 1
  where w.id in (
    select id from public.webhook_events
    where status = 'pending'
       or (status = 'failed' and attempts < 5 and received_at < now() - interval '30 seconds')
       or (status = 'processing' and received_at < now() - interval '5 minutes')
    order by received_at
    limit p_limit
    for update skip locked
  )
  returning w.*;
$$;

revoke all on function public.claim_webhook_events(int) from public, anon, authenticated;

-- Dọn payload quá 48 giờ (mỗi giờ).
select cron.unschedule('webhook-events-cleanup')
where exists (select 1 from cron.job where jobname = 'webhook-events-cleanup');
select cron.schedule(
  'webhook-events-cleanup',
  '15 * * * *',
  $$delete from public.webhook_events where received_at < now() - interval '48 hours'$$
);

-- Quét dự phòng mỗi phút gọi worker: nhân bản lệnh của job đồng bộ
-- hiện có (giữ nguyên header bí mật trong DB, không ghi ra file) và
-- đổi đường dẫn sang webhook-worker.
select cron.unschedule('webhook-worker-sweep')
where exists (select 1 from cron.job where jobname = 'webhook-worker-sweep');
select cron.schedule(
  'webhook-worker-sweep',
  '* * * * *',
  replace(
    (select command from cron.job where jobname = 'nhanh-sync-job'),
    '/functions/v1/cron-sync',
    '/functions/v1/webhook-worker'
  )
);
