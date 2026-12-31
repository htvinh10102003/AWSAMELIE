-- Nội dung chèn bill riêng khỏi nội dung nhắc:
-- fixed = tự viết cố định; extract = trích dãy sau dấu mốc trong ghi chú đơn.
alter table public.print_customer_alerts
  add column if not exists bill_note_mode text not null default 'fixed',
  add column if not exists bill_note_text text,
  add column if not exists bill_note_marker text,
  add column if not exists bill_note_template text;

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_mode_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_mode_check
  check (bill_note_mode in ('fixed', 'extract'));

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_text_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_text_check
  check (bill_note_text is null or char_length(btrim(bill_note_text)) between 1 and 500);

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_marker_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_marker_check
  check (bill_note_marker is null or char_length(btrim(bill_note_marker)) between 1 and 20);

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_template_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_template_check
  check (
    bill_note_template is null
    or (char_length(btrim(bill_note_template)) between 1 and 500
        and position('{value}' in bill_note_template) > 0)
  );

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
    (channels::text)
  );

comment on column public.print_customer_alerts.bill_note_mode is
  'fixed = bill_note_text cố định; extract = trích dãy sau bill_note_marker trong ghi chú đơn rồi thay vào bill_note_template {value}';
comment on column public.print_customer_alerts.bill_note_text is
  'Nội dung cố định chèn lên bill khi bill_note_mode=fixed; null thì dùng note (rule cũ)';
comment on column public.print_customer_alerts.bill_note_marker is
  'Dấu mốc trích ghi chú đơn, ví dụ # trong HPW #4435';
comment on column public.print_customer_alerts.bill_note_template is
  'Mẫu chèn bill khi extract, bắt buộc chứa {value}';
