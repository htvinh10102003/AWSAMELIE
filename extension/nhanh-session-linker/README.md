# WMS Nhanh Session Linker (Chrome MV3) — v0.3.0

Extension chuyên dụng để **mỗi nhân viên tự liên kết phiên web Nhanh của
mình** vào WMS bằng **một nút bấm trên WMS**, trên Chrome của chính họ.
Extension ID cố định (khóa `key` trong manifest):
`bjajfiipokleiipgklnaomkocmmlfkee` — WMS dùng ID này để gửi message, cài
unpacked hay từ ZIP đều ra cùng ID.

Trạng thái: **chưa đóng gói/phát hành, chưa test trên Chrome thật với
phiên Nhanh thật.** v0.3.0 sửa lỗi v0.2.0 đoán CSRF từ
cookie/meta/storage/HTML nên Nhanh từ chối verify và WMS báo nhầm "chờ
đăng nhập".

## Cách dùng chính (1 nút)

1. Cài extension (mục Cài đặt bên dưới).
2. Trên WMS: bấm **Liên kết Nhanh**. WMS tạo mã ghép một lần (hạn 5 phút)
   và gửi cho extension kèm cấu hình (`edgeUrl`, `anonKey`) qua
   `externally_connectable` (chỉ `https://wms.vinhstudio.io.vn/*`).
3. Extension đọc cookie trình duyệt sẽ gửi kèm đúng URL
   `nhanh.vn/ecommerce/manage/addreturn?...`
   (`chrome.cookies.getAll({url})`, trùng tên thì chọn path dài nhất,
   rồi domain khớp nhất) và lấy CSRF **bắt từ header request thật** (mục
   CSRF bên dưới). Đủ cả hai thì gửi thẳng tới Edge Function
   `nhanh-return-web` (action `link`, kèm `appVersion` nếu bắt được và
   `csrfSource: 'request-header'`).
4. Chưa đủ điều kiện gửi thì extension mở/focus tab addreturn, trả trạng
   thái đang chờ cho WMS và tự thử lại trong hạn mã ghép khi: bắt được
   CSRF từ request thật, cookie Nhanh thay đổi (đăng nhập xong), tab Nhanh
   load xong, hoặc tới lịch kiểm tra backoff 30s → 60s → 120s (alarm,
   sống qua việc service worker bị Chrome tắt). Tối đa 3 lần gửi Edge cho
   một mã ghép, chỉ gửi khi có CSRF thật hoặc CSRF dán tay. WMS hỏi message
   `STATUS` để biết trạng thái sau khi đang chờ; các trạng thái chờ đều
   kèm `pendingLogin: true` để WMS bản cũ tiếp tục poll phiên mới.

Việc nhân viên cần làm khi extension báo đang chờ: đăng nhập Nhanh bằng
tài khoản của mình nếu trang đòi, rồi **tải lại trang Nhanh hoặc thao tác
nhẹ** (mở danh sách, lọc, chuyển mục) để trang gửi request — extension tự
bắt CSRF và tự gửi tiếp, không cần bấm lại nút trên WMS (miễn còn hạn mã
ghép).

## Trạng thái phân biệt rõ

| `state` | Nghĩa | Badge |
|---|---|---|
| `notLoggedIn` | Chưa đăng nhập Nhanh (không có cookie cho addreturn, hoặc tab Nhanh ở trang đăng nhập/có ô mật khẩu) | `…` vàng |
| `waitingCsrf` | Đã có cookie nhưng chưa bắt được CSRF từ request thật — cần tải lại/thao tác nhẹ trên Nhanh | `CSRF` vàng |
| `verifyRejected` | Nhanh từ chối kiểm chứng phiên đã gửi; còn lượt thì chờ request mới, không gửi lại đúng cặp CSRF+cookie vừa bị từ chối | `!` cam |
| `linked` | Liên kết thành công | `OK` xanh |
| `failed` | Lỗi chung cuộc: mã ghép sai/hết hạn, hết lượt gửi (kèm code `session_verify_failed` nếu Nhanh từ chối), lỗi mạng… | `!` đỏ |

Popup hiển thị cùng các trạng thái này (tự cập nhật mỗi 2 giây khi đang
mở), kèm thời điểm bắt CSRF và App-Version nếu có — không bao giờ hiển thị
giá trị CSRF.

## CSRF + App-Version: bắt từ request thật

Background nghe `chrome.webRequest.onBeforeSendHeaders` (chỉ quan sát,
không chặn/sửa request, không xin `webRequestBlocking`) với bộ lọc đúng
hai host `https://nhanh.vn/*` và `https://*.nhanh.vn/*`, chỉ nhận request
từ tab thật. Từ header của request trang Nhanh gửi đi, extension rút đúng
hai header: `Npos-Csrf-Token-V1` và `App-Version` (chấp nhận thêm
`X-App-Version` dự phòng). Không còn đoán CSRF từ cookie tên chứa "csrf",
meta/hidden input, localStorage/sessionStorage hay regex HTML như v0.2.0.

Bản bắt được lưu tạm ở `chrome.storage.session` (mất khi đóng Chrome),
mỗi phần (CSRF/App-Version) chỉ dùng trong 30 phút kể từ request thật,
xóa CSRF sau khi liên kết thành công hoặc khi Nhanh từ chối verify (buộc
bắt request mới). Không log giá trị CSRF/cookie/mã ghép ở bất cứ đâu;
pending chỉ lưu dấu vân tay SHA-256 của cặp CSRF+cookie bị từ chối để
không gửi lại y hệt.

Payload gửi Edge action `link` gồm: `pairingCode`, `accountLabel` (nếu
có), `csrfToken`, `csrfSource` (`'request-header'` hoặc `'manual-popup'`),
`appVersion` (nếu bắt được), `userAgent`, `cookies` (đã dedupe).

## Fallback popup (dán tay)

Chỉ dùng khi đường 1 nút không bắt được CSRF từ request thật:

1. Bấm nút **Liên kết Nhanh** trên WMS trước (dù chưa thành công) — bước
   này truyền cấu hình cho extension, lưu trong `chrome.storage.session`
   nên popup dùng được trong cùng phiên Chrome (đóng Chrome là mất).
   Chưa bấm nút đó trong phiên này thì popup sẽ báo rõ và không gửi.
   Lý do: `anonKey` để trống có chủ đích trong `config.js` (khóa công
   khai của Supabase nhưng không nằm trong repo).
2. Mở popup extension, dán mã ghép (tạo trong WMS) và CSRF token
   `Npos-Csrf-Token-V1` lấy từ header request trong DevTools của trang
   Nhanh, bấm "Gửi phiên vào WMS" (`csrfSource: 'manual-popup'`, vẫn kèm
   `appVersion` nếu đã bắt được). Không gửi token qua chat/Zalo.

## Cài đặt

Bản unpacked (nội bộ/test):

1. Chrome → `chrome://extensions` → bật Developer mode → **Load
   unpacked** → chọn thư mục `extension/nhanh-session-linker`.
2. Kiểm tra ID hiện đúng `bjajfiipokleiipgklnaomkocmmlfkee` và version
   `0.3.0`.

Bản ZIP cài tay: giải nén ZIP ra một thư mục cố định (đừng xóa/di chuyển
sau khi cài, Chrome load unpacked từ thư mục đó) rồi Load unpacked như
trên. Hash của bản ZIP phát hành sẽ bổ sung vào đây + ghi trong Admin
sau khi đóng gói, để tránh extension giả (logic map mục 5.2).

## Quyền extension xin

- `webRequest` + host `https://nhanh.vn/*`, `https://*.nhanh.vn/*`: chỉ
  quan sát header request tới Nhanh để bắt `Npos-Csrf-Token-V1` +
  `App-Version`. Không chặn/sửa request, không nghe host nào khác.
- `cookies` + host Nhanh như trên: chỉ đọc cookie trình duyệt gửi kèm URL
  addreturn; content script tối thiểu trên Nhanh chỉ báo trang có ô mật
  khẩu hay không (`GET_PAGE_STATE`) để phân biệt chưa đăng nhập với đang
  chờ request thật — không đọc CSRF/cookie/storage/nội dung trang.
- `storage`: chỉ dùng `chrome.storage.session` (bộ nhớ phiên trình
  duyệt) cho pending link (mã ghép + cấu hình runtime, hạn 5 phút), bản
  bắt CSRF/App-Version tạm (hạn dùng 30 phút) và trạng thái lần liên kết
  gần nhất. Không lưu cookie; CSRF không lưu lâu dài.
- `alarms`: lịch kiểm tra lại backoff + báo hết hạn mã ghép trong 5 phút
  chờ (service worker MV3 bị Chrome tắt khi rảnh nên `setTimeout` một
  mình không đủ tin cậy).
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

## File

- `manifest.json` — MV3, `key` cố định ID, icons, quyền tối thiểu,
  version 0.3.0.
- `background.js` — service worker: bắt header thật bằng webRequest, nhận
  PING/LINK/STATUS từ WMS, thu cookie, gửi Edge, pending/retry
  backoff/badge, phân biệt trạng thái.
- `shared.js` — logic dùng chung background + popup (allowlist, rút header
  CSRF/App-Version, dedupe cookie theo URL addreturn, gửi Edge kèm
  `appVersion`/`csrfSource`).
- `content.js` — content script tối thiểu, chỉ nghe `GET_PAGE_STATE`.
- `popup.html` / `popup.js` — trạng thái liên kết + fallback dán mã
  ghép/CSRF, ủy quyền cho background xử lý.
- `config.js` — `edgeUrl` mặc định; `anonKey` trống có chủ đích (WMS
  truyền runtime).
- `icons/` — PNG 16/32/48/128.
