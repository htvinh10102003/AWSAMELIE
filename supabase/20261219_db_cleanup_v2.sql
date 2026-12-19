-- DB cleanup v2 (Vinh duyet 19/12/2026)
-- Cot gon giu thong tin khach/tien sau khi xoa raw_data don > 3 thang.
alter table public.orders add column if not exists customer_name text;
alter table public.orders add column if not exists customer_phone text;
alter table public.orders add column if not exists customer_address text;
alter table public.orders add column if not exists cod_amount numeric;
alter table public.orders add column if not exists order_total numeric;

-- Trich cot gon + order_value tu raw_data (ca 2 shape). COD = tong - da chuyen khoan - coc.
create or replace function public.extract_order_slim()
returns int language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  update orders o set
    order_value = coalesce(o.order_value, coalesce((select sum(coalesce((p->>'totalAmount')::numeric, coalesce((p->>'price')::numeric,0)*coalesce((p->>'quantity')::numeric,0)-coalesce((p->>'discount')::numeric,0))) from jsonb_array_elements(case when jsonb_typeof(o.raw_data->'products')='array' and jsonb_array_length(o.raw_data->'products')>0 then o.raw_data->'products' when jsonb_typeof(o.raw_data->'data'->'products')='array' then o.raw_data->'data'->'products' else '[]'::jsonb end) p),0)),
    customer_name = coalesce(nullif(o.customer_name,''), coalesce(o.raw_data->'shippingAddress'->>'name', o.raw_data->'data'->'shippingAddress'->>'name')),
    customer_phone = coalesce(nullif(o.customer_phone,''), coalesce(o.raw_data->'shippingAddress'->>'mobile', o.raw_data->'data'->'shippingAddress'->>'mobile')),
    customer_address = coalesce(nullif(o.customer_address,''), coalesce(o.raw_data->'shippingAddress'->>'address', o.raw_data->'data'->'shippingAddress'->>'address'))
  where o.raw_data is not null;
  get diagnostics n = row_count;
  update orders o set
    order_total = coalesce(o.order_value,0) + coalesce((coalesce(o.raw_data->'carrier'->>'customerShipFee', o.raw_data->'data'->'carrier'->>'customerShipFee'))::numeric,0),
    cod_amount = greatest(coalesce(o.order_value,0) + coalesce((coalesce(o.raw_data->'carrier'->>'customerShipFee', o.raw_data->'data'->'carrier'->>'customerShipFee'))::numeric,0)
      - coalesce((coalesce(o.raw_data->'payment'->'transfer'->>'amount', o.raw_data->'data'->'payment'->'transfer'->>'amount'))::numeric,0)
      - coalesce((coalesce(o.raw_data->'payment'->'deposit'->>'amount', o.raw_data->'data'->'payment'->'deposit'->>'amount'))::numeric,0), 0)
  where o.raw_data is not null;
  return n;
end $$;

select public.extract_order_slim();

create or replace function public.db_size_bytes()
returns bigint language sql security definer set search_path to 'public' as $$
  select pg_database_size(current_database());
$$;
grant execute on function public.db_size_bytes() to anon, authenticated, service_role;

-- Don dep hang dem: chi xoa raw khi order_value da co (trich truoc).
create or replace function public.cleanup_db_v2()
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare r jsonb := '{}'::jsonb; n int;
begin
  perform public.extract_order_slim();
  update orders set raw_data=null where created_at < now() - interval '3 months' and raw_data is not null and order_value is not null;
  get diagnostics n = row_count; r := r || jsonb_build_object('orders_raw_deleted', n);
  update ecom_return_orders set raw_data=null where coalesce(return_created_at, created_at) < now() - interval '6 months' and raw_data is not null;
  get diagnostics n = row_count; r := r || jsonb_build_object('returns_raw_deleted', n);
  delete from order_histories where created_at < now() - interval '12 months';
  get diagnostics n = row_count; r := r || jsonb_build_object('histories_deleted', n);
  delete from admin_action_logs where created_at < now() - interval '12 months';
  get diagnostics n = row_count; r := r || jsonb_build_object('admin_logs_deleted', n);
  r := r || jsonb_build_object('db_bytes', pg_database_size(current_database()), 'db_over_350mb', pg_database_size(current_database()) > 350*1024*1024);
  return r;
end $$;

-- Log admin giu 12 thang (dang nhap/presence van 30 ngay).
create or replace function public.cleanup_old_logs()
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  delete from public.admin_action_logs where created_at < now() - interval '12 months';
  delete from public.user_login_history where signed_in_at < now() - interval '30 days';
  delete from public.user_presence where last_seen_at < now() - interval '30 days';
end $$;

select cron.schedule('cleanup-old-raw-data', '45 19 * * *', $$select public.cleanup_db_v2();$$);
