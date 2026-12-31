-- Vị trí khung ghi chú bill/nhãn lưu theo từng rule, riêng từng mặt in:
-- {bill:{x,yTop,width},shopee:{...},tiktok:{...},lazada:{...}} (pt,
-- gốc trên-trái trang mẫu). Null = vùng mặc định chung như rule cũ.
alter table public.print_customer_alerts
  add column if not exists bill_note_position jsonb;

alter table public.print_customer_alerts
  drop constraint if exists print_customer_alerts_bill_note_position_check;
alter table public.print_customer_alerts
  add constraint print_customer_alerts_bill_note_position_check
  check (bill_note_position is null or jsonb_typeof(bill_note_position) = 'object');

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
    coalesce(bill_note_position::text, ''),
    (channels::text)
  );

comment on column public.print_customer_alerts.bill_note_position is
  'Vị trí khung ghi chú theo rule từng mặt in bill/shopee/tiktok/lazada: {x,yTop,width} pt từ góc trên-trái trang mẫu; null = vùng mặc định chung';
