# nhanh-return-web — Edge Function liên kết phiên web Nhanh + bắn hàng hoàn

Trạng thái: **code slice B, chưa deploy, chưa chạy migration, chưa lấy cookie thật.**
Logic map: `ban-do-lien-ket-phien-web-nhanh-xu-ly-hoan.md` mục 13–14.

## Việc phải làm trước khi deploy (Vinh duyệt)

1. Chạy migration `supabase/20261228_nhanh_return_web.sql` trên DB chính
   (bảng phiên/mapping/job/lịch sử, RLS bật, không policy frontend).
2. Tạo khóa mã hóa 32 byte và đặt Edge Secret (không đưa vào chat/repo):
   - `NHANH_WEB_SESSION_ENC_KEY`: base64 của 32 byte ngẫu nhiên.
   - `NHANH_WEB_SESSION_KEY_VERSION`: `1` (tăng khi xoay khóa; phiên cũ
     mã hóa bằng version khác sẽ bị chặn fail-closed, cần liên kết lại).
   - `NHANH_WEB_BUSINESS_ID`: tùy chọn, mặc định `176023`.
3. Deploy function với **verify JWT = true**:
   `supabase functions deploy nhanh-return-web` (mặc định verify_jwt true;
   không thêm `--no-verify-jwt`). Function import `_shared/auth.ts` +
   `_shared/permissions.ts` nên deploy bằng CLI (bundle cả thư mục),
   không dán 1 file lên Dashboard trừ khi gộp shared vào.
4. Cấp quyền `page.return_orders.ban_hang_hoan` (mặc định đã có trong gói
   Staff cùng `returns.process`; thu hồi lẻ theo tài khoản nếu cần).
5. Cài extension `extension/nhanh-session-linker` (xem README trong đó),
   đăng nhập tài khoản Nhanh dịch vụ quyền tối thiểu, tạo mã ghép trong
   trang Bắn hàng hoàn (chỉ Owner) và liên kết.
6. Test trên đơn test Vinh chỉ định trước khi tick thật: lookup mã trả/mã
   gốc từng kênh, list biên bản, tick đủ/thiếu/mất, đọc lại lịch sử,
   đối soát webhook `orderPartialReturn`.

## Actions

`status`, `pair` (Owner), `link` (extension + mã ghép 5 phút),
`check`/`revoke` (Owner), `listHandovers`, `listMappings`,
`saveMapping` (Manager/Owner/config nhạy cảm), `lookup`, `tick`,
`listJobs`, `jobRetry` (Manager/Owner).

## Nguyên tắc an toàn đã cài

- Chỉ gọi 2 endpoint allowlist `addreturn` + `loadorderdata?act=loadhandovers`
  của `nhanh.vn`, businessId cố định; client không gửi được URL đích.
- Cookie + CSRF mã hóa AES-256-GCM (AAD gắn business/session/version),
  khóa ngoài DB. Thiếu khóa/CSRF/phiên → dừng, không gọi Nhanh.
- CSRF header `Npos-Csrf-Token-V1` lấy từ gói phiên extension gửi;
  nguồn CSRF thật trên web Nhanh chưa xác minh — extension tự tìm cookie
  tên chứa `csrf`, không thấy thì Owner dán tay trong popup extension.
- Tick có job bền vững + idempotency; timeout/chưa rõ → `unknown`,
  không tự retry ghi. Đã có bản ghi hoàn trên Nhanh → cảnh báo, chỉ tick
  lại khi xác nhận. Không biên bản khớp → cảnh báo rõ, vẫn tick được
  sau khi xác nhận (handoverId rỗng).
- Không log cookie/CSRF/header/HTML/thông tin khách.
