# nhanh-return-web — Edge Function liên kết phiên web Nhanh + bắn hàng hoàn

Trạng thái: **chưa deploy, chưa chạy migration, chưa lấy cookie thật.**
29/12/2026: **mỗi người một phiên Nhanh** (trước đây 1 phiên chung/Owner).
Logic map: `ban-do-lien-ket-phien-web-nhanh-xu-ly-hoan.md` mục 13–14.

## Việc phải làm trước khi deploy (Vinh duyệt)

1. Chạy lần lượt trên DB chính: `supabase/20261228_nhanh_return_web.sql`,
   `supabase/20261228_nhanh_return_restricted_orders.sql`,
   `supabase/20261229_nhanh_per_user_session.sql` (phiên theo user:
   unique 1 phiên linked/(business, user), mã ghép gắn người tạo, job ghi
   `session_user_id`; RLS bật, không policy frontend).
2. Tạo khóa mã hóa 32 byte và đặt Edge Secret (không đưa vào chat/repo):
   - `NHANH_WEB_SESSION_ENC_KEY`: base64 của 32 byte ngẫu nhiên.
   - `NHANH_WEB_SESSION_KEY_VERSION`: `1` (tăng khi xoay khóa; phiên cũ
     mã hóa bằng version khác sẽ bị chặn fail-closed, cần liên kết lại).
   - `NHANH_WEB_BUSINESS_ID`: tùy chọn, mặc định `176023`.
3. Deploy function với **verify JWT = true**:
   `supabase functions deploy nhanh-return-web` (mặc định verify_jwt true;
   không thêm `--no-verify-jwt`). Function import `_shared/auth.ts` +
   `_shared/permissions.ts` nên deploy bằng CLI (bundle cả thư mục),
   không dán 1 file lên Dashboard trừ khi gộp shared vào. `manage-users`
   cũng phải deploy lại để catalog quyền mới cấp/thu hồi lẻ được.
4. Quyền mặc định: Staff có `page.return_orders.ban_hang_hoan` +
   `returns.process` + `returns.nhanh_session_manage` (tự liên kết phiên
   của mình); Manager thêm `returns.restricted_manage`,
   `returns.restricted_override`, `returns.handover_mapping_manage`,
   `returns.job_retry`. Admin/SuperAdmin theo bundle cũ (có session_manage
   của chính mình qua gói Staff, không có 4 quyền trên). Thu hồi lẻ thắng
   cấp. Quản lý phiên người khác chỉ Owner.
5. Cài extension `extension/nhanh-session-linker` (xem README trong đó).
   Mỗi người đăng nhập tài khoản Nhanh của mình, tự tạo mã ghép trong
   trang Xử lý đơn hoàn và liên kết. Extension nên gửi thêm `appVersion`
   + `csrfSource` khi link (Edge gửi header `App-Version` cho Nhanh và ghi
   audit chẩn đoán an toàn; thiếu vẫn link được).
6. Test trên đơn test Vinh chỉ định trước khi tick thật: 2 user liên kết
   2 phiên khác nhau, user chưa liên kết bị chặn
   `nhanh_session_not_linked`, lookup mã trả/mã gốc từng kênh, list biên
   bản, tick đủ/thiếu/mất, đọc lại lịch sử, đối soát webhook
   `orderPartialReturn`.

## Actions + quyền

- `status`: `page.return_orders.ban_hang_hoan` hoặc
  `returns.nhanh_session_manage`. Trả `session` của chính actor + can flags
  (`canManageSession`, `canManageMapping`, `canProcess`,
  `canManageRestricted`, `canOverrideRestricted`, `canRetryJob`),
  `isOwner`; chỉ Owner có thêm `sessions[]` metadata mọi người (không
  cookie/CSRF).
- `pair` / `check` / `revoke`: `returns.nhanh_session_manage`, chỉ phiên
  của chính actor.
- `revokeUserSession {userId}`: chỉ Owner (thêm `{sessionId}` cho phiên
  cũ không rõ chủ).
- `link`: extension + mã ghép 5 phút; phiên lưu cho người tạo mã.
  Chưa đăng nhập Nhanh → `nhanh_not_logged_in` (401); verify lỗi khác →
  `nhanh_session_verify_failed` (502) kèm `diagnostics` an toàn
  (httpStatus/contentType/nhanhCode/cookieCount/csrfSource/csrfLength/
  appVersion — không giá trị cookie/CSRF).
- `inspectOrder` (v0.4.8): gộp lookup + checkAlreadyTicked thành 1 job
  extension `inspect` (song song, 1 claim/submit). Cần extension
  >= 0.4.8 (`extension_update_required` để FE quay về luồng cũ) +
  migration `supabase/20261229_nhanh_extension_inspect.sql` chạy trước
  khi deploy Edge (chưa chạy -> `inspect_unavailable`, FE fallback).
  Result gộp `{ok, order, alreadyTicked, records, historiesAt}` hoặc
  lỗi từng nhánh (`return_history_check_failed` / `already_ticked_on_nhanh`
  / `nhanh_lookup_failed`, vẫn kèm order/records nhánh còn lại).
- `listHandovers`: circuit-breaker lỗi quyền — job gần nhất hôm nay của
  đúng người/thiết bị/kênh/phiên bản extension fail "không có quyền truy
  cập trang này" thì trả `handovers_permission_circuit_open` (409) không
  tạo job; `force:true` (nút bấm tay) bỏ qua breaker. Đổi phiên bản
  extension tự mở lại breaker.
- `tick`: tự tái dùng histories tươi ≤10s từ job inspect/histories gần
  nhất của đúng người/đơn (`beforeRecords` trong payload; extension kiểm
  lại tuổi + chặn type 16, verify sau tick giữ nguyên). Progress
  `deviceJobProgress {code:'ticked_unverified', returnOrderId}` từ
  extension ghi tick job `verifying`; `extensionJobStatus` vẫn pending
  kèm message "Đã tick hoàn... đang xác minh" + `progress` để UI báo sớm.
- `lookup` / `tick`: page + `returns.process` +
  `returns.nhanh_session_manage`, dùng phiên của actor; chưa liên kết →
  `nhanh_session_not_linked` (409), hết hạn → `nhanh_session_expired`
  (409). Tuyệt đối không fallback phiên người khác.
- `listHandovers`: (`returns.process` hoặc
  `returns.handover_mapping_manage`) + `returns.nhanh_session_manage`.
- `listMappings` = `status`. `saveMapping`:
  `returns.handover_mapping_manage`.
- `checkRestricted`: page + `returns.process`, trả `canOverrideRestricted`.
  `saveRestricted` / `revokeRestricted`: `returns.restricted_manage`.
  Override đơn hạn chế trong `tick`/`jobRetry`:
  `returns.restricted_override` + `confirmRestricted: true`.
- `listJobs`: page. `jobRetry`: page + `returns.process` +
  `returns.nhanh_session_manage` + `returns.job_retry`, dùng phiên của
  người retry; job ghi `session_user_id`/`session_id` của người thao tác.

## Nguyên tắc an toàn đã cài

- Chỉ gọi 2 endpoint allowlist `addreturn` + `loadorderdata?act=loadhandovers`
  của `nhanh.vn`, businessId cố định; client không gửi được URL đích.
- Cookie + CSRF mã hóa AES-256-GCM (AAD gắn business/session/version),
  khóa ngoài DB. Thiếu khóa/CSRF/phiên → dừng, không gọi Nhanh.
- CSRF header `Npos-Csrf-Token-V1` lấy từ gói phiên extension gửi;
  `App-Version` chỉ gửi khi extension cung cấp lúc link.
- Audit chẩn đoán link/check chỉ ghi metadata an toàn (HTTP status,
  content-type, code Nhanh, số cookie, nguồn/độ dài CSRF, app version),
  không giá trị cookie/CSRF/HTML/thông tin khách.
- Tick có job bền vững + idempotency; timeout/chưa rõ → `unknown`,
  không tự retry ghi. Đã có bản ghi hoàn trên Nhanh → cảnh báo, chỉ tick
  lại khi xác nhận. Không biên bản khớp → cảnh báo rõ, vẫn tick được
  sau khi xác nhận (handoverId rỗng).


## Kiểm chứng phiên 29/12/2026

- Mọi call Nhanh gửi header AJAX giống request thật: `Origin`,
  `X-Requested-With: XMLHttpRequest`, Referer `addreturn` kèm `appId`
  extension bắt được, `Content-Type` có `charset=UTF-8`, `Sec-Fetch-*`.
- Cookie trùng tên ở domain/path khác nhau được giữ nguyên thứ tự; trộn
  `Set-Cookie` theo danh tính name+domain+path.
- Audit/response lỗi kèm `nhanhMessages` đã làm sạch, `cookieMetadata`
  (không value) và `csrfHashShort` để chẩn đoán mà không lộ cookie/CSRF.
- v0.3.3: appId lấy từ Referer/document/initiator/tab/content/page-hook;
  thiếu appId thì Edge từ chối probe/lưu (`referer_app_id_missing`), không
  mặc định Shopee. Audit ghi appId + nguồn bắt. Lookup/tick/history dùng
  appId của kênh/đơn đang xử lý.
