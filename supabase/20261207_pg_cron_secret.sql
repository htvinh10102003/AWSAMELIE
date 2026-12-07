-- ============================================================================
-- pg_cron: them header x-cron-secret cho cac job goi Edge Functions
-- CHAY BANG TAY trong Supabase Dashboard > SQL Editor, SAU KHI:
--   (1) da set Edge Secret CRON_SECRET, va
--   (2) da deploy cac edge cron-sync / sync-sheets / sync-ecom-returns
--       (ban moi nhan x-cron-secret).
-- TRUOC KHI CHAY: thay 2 placeholder (giu nguyen dau < >):
--   <CRON_SECRET>  -> gia tri Edge Secret CRON_SECRET vua tao (chi gom
--                      chu + so, khong dau nhay).
--   <ANON_KEY>     -> Supabase anon key (public key, nam trong bundle JS
--                      cua app; chi dung cho job 7 vi lenh cu cua no
--                      khong co header Authorization).
-- CAC JOB CON LAI (2, 6, 8) GIU NGUYEN Bearer token cu trong lenh (doc lenh
-- cu ra roi chen them header) — khong can biet token cu la gi.
-- Moi khoi DO chay doc lap; neu 1 job khong ton tai thi chi in NOTICE
-- va bo qua (khong loi).
-- Sau khi chay: kiem tra bang SELECT cuoi file (Editor chi hien ket qua
-- cua lenh cuoi cung).
-- ============================================================================

-- Job 2: nhanh-sync-job — moi 15 phut -> cron-sync (cao don miss 2h).
DO $$
DECLARE old_cmd text;
BEGIN
  SELECT command INTO old_cmd FROM cron.job WHERE jobname = 'nhanh-sync-job';
  IF old_cmd IS NULL THEN
    RAISE NOTICE 'bo qua: khong thay job nhanh-sync-job';
  ELSE
    PERFORM cron.unschedule('nhanh-sync-job');
    PERFORM cron.schedule('nhanh-sync-job', '*/15 * * * *',
      replace(old_cmd, '"Authorization"', '"x-cron-secret": "<CRON_SECRET>", "Authorization"'));
    RAISE NOTICE 'da cap nhat nhanh-sync-job';
  END IF;
END $$;

-- Job 6: sync_nhanh_orders_cron — moi 10 phut -> cron-sync.
DO $$
DECLARE old_cmd text;
BEGIN
  SELECT command INTO old_cmd FROM cron.job WHERE jobname = 'sync_nhanh_orders_cron';
  IF old_cmd IS NULL THEN
    RAISE NOTICE 'bo qua: khong thay job sync_nhanh_orders_cron';
  ELSE
    PERFORM cron.unschedule('sync_nhanh_orders_cron');
    PERFORM cron.schedule('sync_nhanh_orders_cron', '*/10 * * * *',
      replace(old_cmd, '"Authorization"', '"x-cron-secret": "<CRON_SECRET>", "Authorization"'));
    RAISE NOTICE 'da cap nhat sync_nhanh_orders_cron';
  END IF;
END $$;

-- Job 7: sync-google-sheets-job — 00:00 hang ngay -> sync-sheets.
-- Lenh cu KHONG co header Authorization (Verify JWT ON se chan) nen phai
-- them ca Bearer anon key lan x-cron-secret.
DO $$
DECLARE old_cmd text;
BEGIN
  SELECT command INTO old_cmd FROM cron.job WHERE jobname = 'sync-google-sheets-job';
  IF old_cmd IS NULL THEN
    RAISE NOTICE 'bo qua: khong thay job sync-google-sheets-job';
  ELSE
    PERFORM cron.unschedule('sync-google-sheets-job');
    PERFORM cron.schedule('sync-google-sheets-job', '0 0 * * *',
      replace(old_cmd, '{"Content-Type": "application/json"}',
        '{"Content-Type": "application/json", "Authorization": "Bearer <ANON_KEY>", "x-cron-secret": "<CRON_SECRET>"}'));
    RAISE NOTICE 'da cap nhat sync-google-sheets-job';
  END IF;
END $$;

-- Job 8: sync-returns-every-hour — moi gio -> sync-ecom-returns.
DO $$
DECLARE old_cmd text;
BEGIN
  SELECT command INTO old_cmd FROM cron.job WHERE jobname = 'sync-returns-every-hour';
  IF old_cmd IS NULL THEN
    RAISE NOTICE 'bo qua: khong thay job sync-returns-every-hour';
  ELSE
    PERFORM cron.unschedule('sync-returns-every-hour');
    PERFORM cron.schedule('sync-returns-every-hour', '0 * * * *',
      replace(old_cmd, '"Authorization"', '"x-cron-secret": "<CRON_SECRET>", "Authorization"'));
    RAISE NOTICE 'da cap nhat sync-returns-every-hour';
  END IF;
END $$;

-- Job 4: schedule-cron-sync — XOA. Job nay 00:00 hang ngay tao lai job 6
-- bang lenh CU (khong co x-cron-secret) nen se pha lai fix o tren neu de.
-- Job 6 da ton tai san, khong can tao lai hang ngay.
SELECT cron.unschedule(jobname) FROM cron.job WHERE jobname = 'schedule-cron-sync';

-- Kiem tra (lenh cuoi — Editor hien ket qua nay):
SELECT jobid, jobname, schedule, command FROM cron.job ORDER BY jobname;
