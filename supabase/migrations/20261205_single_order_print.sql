-- In don le qua bot (/in <ma don>).
-- CHI TAO, KHONG CHAY TU DONG — Owner chay file nay 1 lan trong Supabase
-- Dashboard > SQL Editor (hoac Muse chay qua Management API).
--
-- 1. bot_command_log them cot order_id (text): luu ma don cua ban xem
--    truoc don le de nut bam (Xac nhan / Co-Khong gui DVVC) nho dang
--    xu ly don nao. Cot nullable, them sau khong anh huong log cu.
-- 2. print_requests.channel them 2 gia tri: 'lazada' (don le Lazada)
--    va 'admin' (don le admin in bill K80). Rang buoc check cu chi cho
--    'shopee'/'tiktok'/'both' nen phai bo + tao lai. Bill K80 khong het
--    han (expires_at null) vi trang /in-bill ve bill truc tiep tu DB
--    moi lan mo.

alter table public.bot_command_log
  add column if not exists order_id text;

alter table public.print_requests
  drop constraint if exists print_requests_channel_check;

alter table public.print_requests
  add constraint print_requests_channel_check
  check (channel in ('shopee', 'tiktok', 'both', 'lazada', 'admin'));
