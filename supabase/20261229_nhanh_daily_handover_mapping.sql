-- Bien ban mat theo ngay: backfill ngay cho mapping cu, xoa trung
-- (TikTok LUNARA JT 6995 hai dong), chong trung combo+ngay.
update public.nhanh_return_handover_mappings
set session_date = (created_at at time zone 'Asia/Ho_Chi_Minh')::date
where session_date is null;

update public.nhanh_return_handover_mappings
set valid_from = coalesce(valid_from, (session_date::timestamp at time zone 'Asia/Ho_Chi_Minh')),
    valid_until = coalesce(valid_until, ((session_date + 1)::timestamp at time zone 'Asia/Ho_Chi_Minh') - interval '1 millisecond')
where session_date is not null;

-- Giu dong moi nhat cho moi to hop + ngay, xoa cac dong trung con lai.
delete from public.nhanh_return_handover_mappings m
using (
  select id,
         row_number() over (
           partition by channel, depot_id, carrier_key, session_date
           order by updated_at desc, created_at desc, handover_id desc
         ) as rn
  from public.nhanh_return_handover_mappings
  where session_date is not null
) ranked
where m.id = ranked.id and ranked.rn > 1;

create unique index if not exists uq_nhanh_mapping_combo_day
  on public.nhanh_return_handover_mappings (channel, depot_id, carrier_key, session_date)
  where session_date is not null;
