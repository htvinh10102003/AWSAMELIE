-- Kho file nhan in don san (tinh nang "In don tu xa qua popup").
-- CHI TAO, KHONG CHAY TU DONG — Owner chay file nay 1 lan trong Supabase
-- Dashboard > SQL Editor truoc khi dung tinh nang in tu xa.
--
-- Thiet ke:
--  - Bucket RIENG TU (public = false): khong ai mo truc tiep duoc.
--    Nhan in co ten / SDT / dia chi khach hang nen KHONG de cong khai.
--  - Edge nhanh-order-actions (service role) upload file PDF gop len day
--    theo duong `print-requests/<requestId>-<so thu tu>.pdf`, roi tao
--    signed URL han 3 ngay va chi luu LINK do vao system_configs key
--    'print_request'. Khong luu file nhi phan vao database.
--  - Service role tu dong vuot qua RLS nen upload + tao signed URL
--    khong can policy. Khong tao policy select cong khai.
--  - File cu: signed URL het han sau 3 ngay nhung file van nam trong
--    bucket — can don dinh ky (xoa file cu hon 3 ngay) o buoc sau, chua
--    lam trong file nay.
--  - Luu y: can chay migration nay TRUOC khi deploy edge moi, neu khong
--    action createPrintRequest se loi o buoc upload.

insert into storage.buckets (id, name, public)
values ('print-jobs', 'print-jobs', false)
on conflict (id) do nothing;
