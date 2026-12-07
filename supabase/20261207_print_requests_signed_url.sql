-- ============================================================================
-- Migration 2026-12-07 — Batch 2+3: cot signed_url cho print_requests +
-- don file nhan cu (chay bang tay trong Supabase Dashboard > SQL Editor).
--
-- Boi canh: URL ky han 3 ngay cua file nhan gop (bucket 'print-jobs')
-- truoc day theo thiet ke rat cu chi luu o system_configs key
-- 'print_request' duy nhat. Tu 2026-12-05 (file
-- 20261205_print_requests_queue.sql) moi yeu cau in da la 1 dong trong
-- bang print_requests voi print_url / print_urls — key system_configs
-- cu khong con duoc doc/ghi o dau trong repo (da grep xac nhan) nen
-- khong can migrate du lieu cu. Migration nay them cot SIGNED_URL
-- tuong minh (cung gia tri print_url) de edge ghi ro rang, backfill
-- cac dong cu, va ghi lai lenh don file cu.
-- RLS VAN TAT theo quyet dinh cua Vinh — file nay khong bat RLS.
-- ============================================================================

-- 1. Cot signed_url: URL ky han cua file PDF nhan trong bucket
-- 'print-jobs' (han 3 ngay, tao bang createSignedUrl). Dong in qua
-- Nhanh.vn kho K80 (channel 'admin') khong co file Storage nen de NULL.
alter table public.print_requests
  add column if not exists signed_url text;

-- Backfill cac dong cu tu print_url (gia tri giong nhau).
update public.print_requests
  set signed_url = print_url
  where signed_url is null
    and print_url is not null;

-- 2. Don file nhan cu hon 3 ngay trong bucket 'print-jobs'
-- (signed URL da het han nhung file van nam trong bucket).
-- CHAY DINH KY BANG pg_cron — lenh mau (chay 1 lan trong SQL Editor
-- de tao job; doi ten job neu muon):
--
--   select cron.schedule(
--     'cleanup-print-jobs-3d',
--     '0 3 * * *',
--     $$delete from storage.objects
--       where bucket_id = 'print-jobs'
--         and created_at < now() - interval '3 days'$$
--   );
--
-- Kiem tra job sau khi tao:
--   select jobname, schedule, command from cron.job
--   where jobname = 'cleanup-print-jobs-3d';
-- Chay thu 1 lan ngay (khong doi lich):
--   delete from storage.objects
--     where bucket_id = 'print-jobs'
--       and created_at < now() - interval '3 days';
