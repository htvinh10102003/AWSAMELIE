-- AWSAMELIE - Clear Database gom them toan bo log Xu ly don hoan (31/12/2026)
-- Manual Admin > Don dep Database theo moc days_old (90/180/365 ngay):
--   nhanh_extension_jobs, nhanh_return_scan_history, nhanh_return_tick_jobs
--   theo created_at; bien ban map tay da het han; don han che da het han/thu hoi.
-- Don han che active chua het han KHONG bi xoa. Xoa con truoc cha sau de FK set null.

create or replace function public.request_cleanup_batched(days_old integer, batch_size integer default 1000)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cutoff timestamptz := now() - (days_old || ' days')::interval;
  jwt jsonb := auth.jwt();
  meta jsonb;
  del_products integer := 0;
  del_hist integer := 0;
  del_returns integer := 0;
  del_orders integer := 0;
  del_receipt_checks integer := 0;
  del_receipt_hist integer := 0;
  del_partial integer := 0;
  del_deleted integer := 0;
  del_send_hist integer := 0;
  del_printable integer := 0;
  del_action_logs integer := 0;
  del_carrier integer := 0;
  del_carrier_ecom integer := 0;
  del_return_extension_jobs integer := 0;
  del_return_scan_history integer := 0;
  del_return_tick_jobs integer := 0;
  del_return_handovers integer := 0;
  del_return_restricted integer := 0;
  rem_products integer := 0;
  rem_hist integer := 0;
  rem_returns integer := 0;
  rem_orders integer := 0;
  rem_receipt_checks integer := 0;
  rem_receipt_hist integer := 0;
  rem_partial integer := 0;
  rem_deleted integer := 0;
  rem_send_hist integer := 0;
  rem_printable integer := 0;
  rem_action_logs integer := 0;
  rem_carrier integer := 0;
  rem_carrier_ecom integer := 0;
  rem_return_extension_jobs integer := 0;
  rem_return_scan_history integer := 0;
  rem_return_tick_jobs integer := 0;
  rem_return_handovers integer := 0;
  rem_return_restricted integer := 0;
  has_ecom_returns boolean := false;
begin
  -- Chi owner moi duoc goi. Owner duoc nhan dien bang user_metadata.is_owner = true,
  -- hoac tai khoan owner goc cua he thong (email nay cung dang dung trong Admin.jsx).
  -- Neu tai khoan owner cua Vinh khac email nay thi sua email o day truoc khi chay.
  meta := jwt -> 'user_metadata';
  if jwt is null or not (
    (meta ->> 'is_owner') = 'true'
    or (jwt ->> 'email') = 'contact.hotavinh@gmail.com'
  ) then
    raise exception 'Chi owner moi duoc don dep database';
  end if;

  -- FIX timeout: nang statement_timeout len 120 giay chi trong transaction nay.
  perform set_config('statement_timeout', '120s', true);

  if batch_size is null or batch_size < 1 then batch_size := 1000; end if;
  if batch_size > 5000 then batch_size := 5000; end if;

  -- Kiem tra truoc cho buoc 12b: chi dung join ecom_return_orders khi bang
  -- va ca 2 cot original_ecom_order_id / return_created_at deu ton tai.
  -- (Neu khong ton tai thi buoc 12 chi dung join orders, ham van chay.)
  has_ecom_returns := to_regclass('public.ecom_return_orders') is not null
    and exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'ecom_return_orders'
        and column_name = 'original_ecom_order_id')
    and exists (select 1 from information_schema.columns
      where table_schema = 'public' and table_name = 'ecom_return_orders'
        and column_name = 'return_created_at');

  -- 1. San pham cua don cu
  delete from public.order_products
  where ctid in (
    select op.ctid from public.order_products op
    join public.orders o on o.id = op.order_id
    where o.created_at < cutoff
    limit batch_size
  );
  get diagnostics del_products = row_count;

  -- 2. Lich su cua don cu, hoac lich su cu (ca 2 dieu kien, tranh sot)
  delete from public.order_histories
  where ctid in (
    select ctid from public.order_histories
    where created_at < cutoff
       or order_id in (select id from public.orders where created_at < cutoff)
    limit batch_size
  );
  get diagnostics del_hist = row_count;

  -- 3. Bien ban kiem hoan cu
  delete from public.return_audit_logs
  where ctid in (
    select ctid from public.return_audit_logs where created_at < cutoff limit batch_size
  );
  get diagnostics del_returns = row_count;

  -- 4. Don hang cu, chi khi khong con con tham chieu
  delete from public.orders o
  where o.ctid in (
    select o2.ctid from public.orders o2
    where o2.created_at < cutoff
      and not exists (select 1 from public.order_products p where p.order_id = o2.id)
      and not exists (select 1 from public.order_histories h where h.order_id = o2.id)
    limit batch_size
  );
  get diagnostics del_orders = row_count;

  -- 5. Danh dau nhan hang hoan cu (theo lan sua cuoi; xoa dong nay mat dau "da nhan")
  delete from public.return_receipt_checks
  where ctid in (
    select ctid from public.return_receipt_checks where updated_at < cutoff limit batch_size
  );
  get diagnostics del_receipt_checks = row_count;

  -- 6. Lich su kiem nhan hang hoan cu
  delete from public.return_receipt_check_history
  where ctid in (
    select ctid from public.return_receipt_check_history where checked_at < cutoff limit batch_size
  );
  get diagnostics del_receipt_hist = row_count;

  -- 7. Don hoan 1 phan cu
  delete from public.partial_return_orders
  where ctid in (
    select ctid from public.partial_return_orders where created_at < cutoff limit batch_size
  );
  get diagnostics del_partial = row_count;

  -- 8. Don da xoa cu (dong ghi dong bo tu Nhanh)
  delete from public.deleted_orders
  where ctid in (
    select ctid from public.deleted_orders where deleted_at < cutoff limit batch_size
  );
  get diagnostics del_deleted = row_count;

  -- 9. Lich su gui sang hang van chuyen cu
  delete from public.send_history
  where ctid in (
    select ctid from public.send_history where created_at < cutoff limit batch_size
  );
  get diagnostics del_send_hist = row_count;

  -- 10. Ngay du hang cu (bang phu cua wms-allocation)
  delete from public.orders_printabledate
  where ctid in (
    select ctid from public.orders_printabledate where printable_date < cutoff limit batch_size
  );
  get diagnostics del_printable = row_count;

  -- 11. Log thao tac don cu (Gui/Sua/Huy/In) — theo ngay ghi log
  delete from public.admin_action_logs
  where ctid in (
    select ctid from public.admin_action_logs where created_at < cutoff limit batch_size
  );
  get diagnostics del_action_logs = row_count;

  -- 12. Ban ghi check don goc 71/74 cu (bang KHONG co cot ngay)
  -- 12a. Xoa theo don goc trong orders: don goc tao truoc cutoff thi ban
  --      ghi check cua no cung cu.
  delete from public.order_carrier_checks
  where ctid in (
    select c.ctid from public.order_carrier_checks c
    join public.orders o on o.id = c.order_id
    where o.created_at < cutoff
    limit batch_size
  );
  get diagnostics del_carrier = row_count;

  -- 12b. Xoa them theo don tra goc tren ecom_return_orders (bat ca dong
  --      ma don goc da bi xoa khoi orders o lan don truoc). Chi chay khi
  --      bang va ca 2 cot deu ton tai (da kiem tra o dau ham).
  if has_ecom_returns then
    delete from public.order_carrier_checks
    where ctid in (
      select c.ctid from public.order_carrier_checks c
      join public.ecom_return_orders r on r.original_ecom_order_id = c.order_id
      where r.return_created_at < cutoff
      limit batch_size
    );
    get diagnostics del_carrier_ecom = row_count;
    del_carrier := del_carrier + del_carrier_ecom;
  end if;

  -- 13. Log Xu ly don hoan: job extension + lich su ban ma xoa truoc
  --     job tick (FK tick_job_id/job_id on delete set null).
  delete from public.nhanh_extension_jobs
  where ctid in (
    select ctid from public.nhanh_extension_jobs where created_at < cutoff limit batch_size
  );
  get diagnostics del_return_extension_jobs = row_count;

  delete from public.nhanh_return_scan_history
  where ctid in (
    select ctid from public.nhanh_return_scan_history where created_at < cutoff limit batch_size
  );
  get diagnostics del_return_scan_history = row_count;

  delete from public.nhanh_return_tick_jobs
  where ctid in (
    select ctid from public.nhanh_return_tick_jobs where created_at < cutoff limit batch_size
  );
  get diagnostics del_return_tick_jobs = row_count;

  -- Bien ban map tay chi dung trong ngay: het han truoc moc chon thi xoa.
  delete from public.nhanh_return_handover_mappings
  where ctid in (
    select ctid from public.nhanh_return_handover_mappings
    where coalesce(valid_until, session_date::timestamptz) < cutoff
    limit batch_size
  );
  get diagnostics del_return_handovers = row_count;

  -- Don han che: chi xoa ban ghi da thu hoi/het trang thai active hoac da
  -- qua han truoc moc chon; active chua het han giu nguyen de tiep tuc chan.
  delete from public.nhanh_return_restricted_orders
  where ctid in (
    select ctid from public.nhanh_return_restricted_orders
    where (status <> 'active' and updated_at < cutoff)
       or (expires_at is not null and expires_at < cutoff)
    limit batch_size
  );
  get diagnostics del_return_restricted = row_count;

  -- So con lai (de frontend biet khi nao xong)
  select count(*) into rem_products from public.order_products op
    join public.orders o on o.id = op.order_id where o.created_at < cutoff;
  select count(*) into rem_hist from public.order_histories
    where created_at < cutoff or order_id in (select id from public.orders where created_at < cutoff);
  select count(*) into rem_returns from public.return_audit_logs where created_at < cutoff;
  select count(*) into rem_orders from public.orders where created_at < cutoff
    and not exists (select 1 from public.order_products p where p.order_id = orders.id)
    and not exists (select 1 from public.order_histories h where h.order_id = orders.id);
  select count(*) into rem_receipt_checks from public.return_receipt_checks where updated_at < cutoff;
  select count(*) into rem_receipt_hist from public.return_receipt_check_history where checked_at < cutoff;
  select count(*) into rem_partial from public.partial_return_orders where created_at < cutoff;
  select count(*) into rem_deleted from public.deleted_orders where deleted_at < cutoff;
  select count(*) into rem_send_hist from public.send_history where created_at < cutoff;
  select count(*) into rem_printable from public.orders_printabledate where printable_date < cutoff;
  select count(*) into rem_action_logs from public.admin_action_logs where created_at < cutoff;
  select count(*) into rem_carrier from public.order_carrier_checks c
    join public.orders o on o.id = c.order_id where o.created_at < cutoff;
  -- Cong them so khop ecom (loai trung voi so da dem o join orders de
  -- khong dem 2 lan 1 dong). Chi chay khi bang/cot ton tai.
  if has_ecom_returns then
    select count(*) into rem_carrier_ecom from public.order_carrier_checks c
      join public.ecom_return_orders r on r.original_ecom_order_id = c.order_id
      where r.return_created_at < cutoff
        and not exists (select 1 from public.orders o where o.id = c.order_id and o.created_at < cutoff);
    rem_carrier := rem_carrier + rem_carrier_ecom;
  end if;

  select count(*) into rem_return_extension_jobs from public.nhanh_extension_jobs where created_at < cutoff;
  select count(*) into rem_return_scan_history from public.nhanh_return_scan_history where created_at < cutoff;
  select count(*) into rem_return_tick_jobs from public.nhanh_return_tick_jobs where created_at < cutoff;
  select count(*) into rem_return_handovers from public.nhanh_return_handover_mappings
    where coalesce(valid_until, session_date::timestamptz) < cutoff;
  select count(*) into rem_return_restricted from public.nhanh_return_restricted_orders
    where (status <> 'active' and updated_at < cutoff)
       or (expires_at is not null and expires_at < cutoff);

  analyze public.orders;
  analyze public.order_products;
  analyze public.order_histories;
  analyze public.return_audit_logs;
  analyze public.return_receipt_checks;
  analyze public.return_receipt_check_history;
  analyze public.partial_return_orders;
  analyze public.deleted_orders;
  analyze public.send_history;
  analyze public.orders_printabledate;
  analyze public.admin_action_logs;
  analyze public.order_carrier_checks;
  analyze public.nhanh_extension_jobs;
  analyze public.nhanh_return_scan_history;
  analyze public.nhanh_return_tick_jobs;
  analyze public.nhanh_return_handover_mappings;
  analyze public.nhanh_return_restricted_orders;

  return jsonb_build_object(
    'cutoff', cutoff,
    'deleted', jsonb_build_object(
      'order_products', del_products,
      'order_histories', del_hist,
      'return_audit_logs', del_returns,
      'orders', del_orders,
      'return_receipt_checks', del_receipt_checks,
      'return_receipt_check_history', del_receipt_hist,
      'partial_return_orders', del_partial,
      'deleted_orders', del_deleted,
      'send_history', del_send_hist,
      'orders_printabledate', del_printable,
      'admin_action_logs', del_action_logs,
      'order_carrier_checks', del_carrier,
      'nhanh_extension_jobs', del_return_extension_jobs,
      'nhanh_return_scan_history', del_return_scan_history,
      'nhanh_return_tick_jobs', del_return_tick_jobs,
      'nhanh_return_handover_mappings', del_return_handovers,
      'nhanh_return_restricted_orders', del_return_restricted
    ),
    'remaining', jsonb_build_object(
      'order_products', rem_products,
      'order_histories', rem_hist,
      'return_audit_logs', rem_returns,
      'orders', rem_orders,
      'return_receipt_checks', rem_receipt_checks,
      'return_receipt_check_history', rem_receipt_hist,
      'partial_return_orders', rem_partial,
      'deleted_orders', rem_deleted,
      'send_history', rem_send_hist,
      'orders_printabledate', rem_printable,
      'admin_action_logs', rem_action_logs,
      'order_carrier_checks', rem_carrier,
      'nhanh_extension_jobs', rem_return_extension_jobs,
      'nhanh_return_scan_history', rem_return_scan_history,
      'nhanh_return_tick_jobs', rem_return_tick_jobs,
      'nhanh_return_handover_mappings', rem_return_handovers,
      'nhanh_return_restricted_orders', rem_return_restricted
    ),
    'done', (rem_products = 0 and rem_hist = 0 and rem_returns = 0 and rem_orders = 0
      and rem_receipt_checks = 0 and rem_receipt_hist = 0 and rem_partial = 0
      and rem_deleted = 0 and rem_send_hist = 0 and rem_printable = 0
      and rem_action_logs = 0 and rem_carrier = 0
      and rem_return_extension_jobs = 0 and rem_return_scan_history = 0
      and rem_return_tick_jobs = 0 and rem_return_handovers = 0
      and rem_return_restricted = 0)
  );
end;
$$;

-- Cho phep role authenticated goi (kiem tra owner ben trong ham). Anon khong duoc goi truc tiep.
revoke execute on function public.request_cleanup_batched(integer, integer) from public;
grant execute on function public.request_cleanup_batched(integer, integer) to authenticated;
