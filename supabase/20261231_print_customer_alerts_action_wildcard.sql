-- Rule cảnh báo in: hành động nhắc/chèn ghi chú/cả hai + mẫu *cụm*.
alter table public.print_customer_alerts
  add column if not exists action text not null default 'both';

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_action_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_action_check
  check (action in ('remind', 'note', 'both'));

-- normalized_phone nay có thể là *0901*, 0901* hoặc *4567.
alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_normalized_phone_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_normalized_phone_check
  check (normalized_phone is null or normalized_phone ~ '^\*?[0-9]{3,15}\*?$');

drop index if exists public.uq_print_customer_alerts_duplicate;
create unique index uq_print_customer_alerts_duplicate
  on public.print_customer_alerts (
    coalesce(normalized_name, ''),
    coalesce(normalized_phone, ''),
    lower(btrim(note)),
    action,
    (channels::text)
  );

comment on column public.print_customer_alerts.action is
  'remind = popup nhắc trước in; note = chèn ghi chú lên bill/nhãn; both = cả hai';
comment on column public.print_customer_alerts.normalized_name is
  'Tên bỏ dấu; *cụm* chứa, cụm* bắt đầu, *cụm kết thúc, không * khớp toàn bộ';
comment on column public.print_customer_alerts.normalized_phone is
  'SĐT chuẩn hóa; *cụm* chứa, cụm* bắt đầu, *cụm kết thúc, không * khớp toàn bộ';
