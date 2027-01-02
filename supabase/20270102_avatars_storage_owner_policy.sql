-- Vá policy avatar 02/01/2027.
--
-- Policy cũ nhận diện Owner bằng user_metadata.is_owner. Trường này user
-- tự sửa được qua supabase.auth.updateUser nên bất kỳ tài khoản đăng nhập
-- nào cũng có thể tự đặt is_owner=true rồi ghi/xóa avatar của người khác.
-- Policy mới chỉ tin app_metadata.role (chỉ service_role ghi được) hoặc
-- email Super Owner trong JWT.
--
-- Ghi trực tiếp vào Storage:
-- - chính chủ: thư mục `<auth.uid()>/...` (policy tự tải/cập nhật/xóa cũ);
-- - Owner: mọi thư mục avatar.
-- Manager/Admin sửa avatar cấp dưới đi qua Edge manage-users: Edge kiểm
-- users.manage_accounts + cấp bậc rồi cấp signed upload URL / xóa file
-- bằng service role, không cần mở policy ghi trực tiếp cho Manager.
-- Đọc public giữ nguyên.

drop policy if exists "Avatars: Owner quan ly moi anh" on storage.objects;
create policy "Avatars: Owner quan ly moi anh"
  on storage.objects for all
  using (
    bucket_id = 'avatars'
    and auth.role() = 'authenticated'
    and (
      (auth.jwt() -> 'app_metadata' ->> 'role') = 'owner'
      or lower(coalesce(auth.jwt() ->> 'email', '')) = 'contact.hotavinh@gmail.com'
    )
  )
  with check (
    bucket_id = 'avatars'
    and auth.role() = 'authenticated'
    and (
      (auth.jwt() -> 'app_metadata' ->> 'role') = 'owner'
      or lower(coalesce(auth.jwt() ->> 'email', '')) = 'contact.hotavinh@gmail.com'
    )
  );
