-- Sửa lọc trùng webhook (13/12/2026 chiều): index unique một phần
-- (where dedupe_key is not null) khiến upsert on-conflict của
-- PostgREST lỗi, hộp thư không nhận sự kiện nào từ 11:53. Đổi sang
-- unique thường: NULL vẫn không trùng nhau nên dòng cũ không sao.
drop index if exists public.idx_webhook_events_dedupe;
create unique index if not exists idx_webhook_events_dedupe
  on public.webhook_events (dedupe_key);
