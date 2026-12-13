-- Chống trùng hộp thư webhook (13/12/2026): Nhanh bắn mỗi sự kiện
-- 2 lần giống hệt nhau cách nhau ~0,25 giây (276 dòng chỉ có 156 sự
-- kiện khác nhau). Thêm khóa chống trùng theo nội dung payload;
-- webhook insert on-conflict-do-nothing nên bản trùng bị bỏ ngay.
alter table public.webhook_events add column if not exists dedupe_key text;
create unique index if not exists idx_webhook_events_dedupe
  on public.webhook_events (dedupe_key)
  where dedupe_key is not null;
