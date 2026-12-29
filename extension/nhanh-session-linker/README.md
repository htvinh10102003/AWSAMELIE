# WMS Nhanh Session Linker (Chrome MV3) — v0.2.0

Extension chuyên dụng để Owner liên kết phiên web Nhanh vào WMS bằng
**một nút bấm trên WMS**. Extension ID cố định (khóa `key` trong
manifest): `bjajfiipokleiipgklnaomkocmmlfkee` — WMS dùng ID này để gửi
message, cài unpacked hay từ ZIP đều ra cùng ID.

Trạng thái: **chưa đóng gói/phát hành, chưa lấy cookie thật, nguồn CSRF
chưa xác minh live.**

## Cách dùng chính (1 nút)

1. Cài extension (mục Cài đặt bên dưới).
2. Trên WMS (chỉ Owner): bấm **Liên kết Nhanh**. WMS tạo mã ghép một lần
   (hạn 5 phút) và gửi cho extension kèm cấu hình (`edgeUrl`, `anonKey`).
3. Extension tự đọc cookie `nhanh.vn` + tự tìm CSRF rồi gửi thẳng tới
   Edge Function `nhanh-return-web` (action `link`).
4. Nếu chưa đăng nhập Nhanh hoặc chưa thấy CSRF: extension mở tab
   `nhanh.vn/ecommerce/manage/addreturn?...`, trả `pendingLogin` cho WMS
   và tự thử lại khi cookie Nhanh thay đổi / tab addreturn load xong
   (tối đa 3 lần gửi Edge, chỉ gửi khi có CSRF, trong hạn 5 phút của
   mã ghép). Badge trên icon: `…` đang chờ, `OK` thành công, `!` lỗi.
   WMS có thể hỏi message `STATUS` để biết kết quả sau `pendingLogin`.

Đăng nhập bằng tài khoản Nhanh **dịch vụ quyền tối thiểu**, không dùng
nick chính/bán hàng.

## Fallback popup (dán tay)

Chỉ dùng khi đường 1 nút không tự tìm được CSRF:

1. Bấm nút **Liên kết Nhanh** trên WMS trước (dù chưa thành công) — bước
   này truyền cấu hình cho extension, lưu trong `chrome.storage.session`
   nên popup dùng được trong cùng phiên Chrome (đóng Chrome là mất).
   Chưa bấm nút đó trong phiên này thì popup sẽ báo rõ và không gửi.
   Lý do: `anonKey` để trống có chủ đích trong `config.js` (khóa công
   khai của Supabase nhưng không nằm trong repo).
2. Mở popup extension, dán mã ghép (tạo trong WMS) và CSRF token
   `Npos-Csrf-Token-V1` lấy từ header request trong DevTools của trang
   Nhanh, bấm "Gửi phiên vào WMS". Không gửi token qua chat/Zalo.

## Cài đặt

Bản unpacked (nội bộ/test):

1. Chrome → `chrome://extensions` → bật Developer mode → **Load
   unpacked** → chọn thư mục `extension/nhanh-session-linker`.
2. Kiểm tra ID hiện đúng `bjajfiipokleiipgklnaomkocmmlfkee`.

Bản ZIP cài tay: giải nén ZIP ra một thư mục cố định (đừng xóa/di chuyển
sau khi cài, Chrome load unpacked từ thư mục đó) rồi Load unpacked như
trên. Hash của bản ZIP phát hành sẽ bổ sung vào đây + ghi trong Admin
sau khi đóng gói, để tránh extension giả (logic map mục 5.2).

## Quyền extension xin

- `cookies` + host `https://nhanh.vn/*`, `https://*.nhanh.vn/*`: chỉ đọc
  cookie thuộc domain Nhanh; content script tối thiểu trên Nhanh chỉ trả
  CSRF token cho service worker khi được hỏi (`GET_CSRF`).
- `storage`: chỉ dùng `chrome.storage.session` (bộ nhớ phiên trình
  duyệt) cho pending link (mã ghép + cấu hình runtime, hạn 5 phút) và
  trạng thái lần liên kết gần nhất. Không lưu cookie/CSRF ở bất cứ đâu.
- Host `https://infljrayvhidhfimksfp.supabase.co/*`: chỉ để gửi gói
  phiên tới đúng Edge Function của WMS (không xin `*.supabase.co` rộng;
  background còn allowlist cứng đúng URL
  `.../functions/v1/nhanh-return-web`, WMS gửi `edgeUrl` khác sẽ bị từ
  chối).
- `externally_connectable` chỉ `https://wms.vinhstudio.io.vn/*`, và
  background kiểm tra lại origin người gửi.
- Không xin `tabs`: `host_permissions` Nhanh đã đủ để query tab Nhanh,
  đọc URL tab Nhanh, mở/focus tab addreturn và gửi message cho content
  script; xin thêm `tabs` sẽ lộ URL/tiêu đề mọi tab, không cần thiết.
- Không xin `<all_urls>`, không đọc lịch sử duyệt web, không log giá trị
  cookie/CSRF/mã ghép.

## CSRF — chưa xác minh

Header `Npos-Csrf-Token-V1` bắt buộc khi gọi endpoint hoàn của Nhanh,
nhưng nguồn token trên web Nhanh **chưa xác minh live**. Extension thử
theo thứ tự: (1) cookie tên chứa `csrf`; (2) content script đọc
meta/hidden input/localStorage/sessionStorage key chứa `csrf` trên trang
Nhanh đang mở (bỏ qua trang có ô mật khẩu để tránh CSRF form login);
(3) tải HTML trang addreturn kèm cookie phiên rồi regex token (bỏ qua
nếu bị redirect về trang đăng nhập). Không nguồn nào có thì chờ đăng
nhập/tự thử lại, hoặc Owner dán tay trong popup. Thiếu CSRF thì không
gửi Edge (Edge cũng từ chối fail-closed).

## File

- `manifest.json` — MV3, `key` cố định ID, icons, quyền tối thiểu.
- `background.js` — service worker: nhận PING/LINK/STATUS từ WMS, thu
  cookie + CSRF, gửi Edge, pending/tự thử lại, badge.
- `shared.js` — logic dùng chung background + popup (allowlist, cookie,
  CSRF, gửi Edge).
- `content.js` — content script tối thiểu, chỉ nghe `GET_CSRF`.
- `popup.html` / `popup.js` — fallback dán mã ghép/CSRF, ủy quyền cho
  background xử lý.
- `config.js` — `edgeUrl` mặc định; `anonKey` trống có chủ đích (WMS
  truyền runtime).
- `icons/` — PNG 16/32/48/128.
