-- Form mẫu HTML an toàn + style khung ghi chú bill (khung to dấu !).
alter table public.print_customer_alerts
  add column if not exists bill_note_html text,
  add column if not exists bill_note_style jsonb;

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_html_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_html_check
  check (bill_note_html is null or char_length(bill_note_html) between 1 and 2000);

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_style_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_style_check
  check (bill_note_style is null or jsonb_typeof(bill_note_style) = 'object');

drop index if exists public.uq_print_customer_alerts_duplicate;
create unique index uq_print_customer_alerts_duplicate
  on public.print_customer_alerts (
    coalesce(normalized_name, ''),
    coalesce(normalized_phone, ''),
    lower(btrim(note)),
    action,
    bill_note_mode,
    lower(btrim(coalesce(bill_note_text, ''))),
    coalesce(bill_note_marker, ''),
    lower(btrim(coalesce(bill_note_template, ''))),
    coalesce(bill_note_html, ''),
    coalesce(bill_note_style::text, ''),
    (channels::text)
  );

comment on column public.print_customer_alerts.bill_note_html is
  'HTML mẫu an toàn cho ghi chú bill, {note}/{value} là nội dung đã escape; script/event/link bị loại ở app';
comment on column public.print_customer_alerts.bill_note_style is
  'Style khung ghi chú bill: borderColor/backgroundColor/textColor/borderWidth/fontSize/icon/iconSize';
