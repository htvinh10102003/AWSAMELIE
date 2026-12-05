-- Them cot luu bo loc cua ban xem truoc in don (bot Telegram), de nut
-- Xac nhan goi create dung kenh + gioi han + DVVC + ngay da xem truoc.
-- carrier: ma DVVC nguoi dung go (SPX, GHN...), null = khong loc hang.
-- until_date: ngay ISO yyyy-mm-dd (ngay VN), null = khong loc ngay tao.
alter table public.bot_command_log
  add column if not exists carrier text,
  add column if not exists until_date text;
