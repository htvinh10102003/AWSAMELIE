-- Thay job cleanup-print-jobs-3d cu (xoa truc tiep storage.objects bi
-- Supabase chan) bang Edge cleanup-print-jobs dung Storage API.
-- 19:50 UTC = 02:50 gio Viet Nam, sau cleanup DB 02:45.
-- Nhan ban lenh webhook-worker-sweep de giu x-cron-secret trong DB,
-- khong ghi secret ra file.
select cron.unschedule('cleanup-print-jobs-3d')
where exists (select 1 from cron.job where jobname = 'cleanup-print-jobs-3d');

select cron.schedule(
  'cleanup-print-jobs-3d',
  '50 19 * * *',
  replace(
    (select command from cron.job where jobname = 'webhook-worker-sweep'),
    '/functions/v1/webhook-worker',
    '/functions/v1/cleanup-print-jobs'
  )
);
