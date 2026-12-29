# WMS Nhanh Session Linker (Chrome MV3) — v0.3.3

Extension chuyên dụng để **mỗi nhân viên tự liên kết phiên web Nhanh của
mình** vào WMS bằng **một nút bấm trên WMS**, trên Chrome của chính họ.
Extension ID cố định (khóa `key` trong manifest):
`bjajfiipokleiipgklnaomkocmmlfkee` — WMS dùng ID này để gửi message, cài
unpacked hay từ ZIP đều ra cùng ID.

Trạng thái: **chưa đóng gói/phát hành, chưa test trên Chrome thật với
phiên Nhanh thật.** v0.3.0 sửa lỗi v0.2.0 đoán CSRF từ
cookie/meta/storage/HTML nên Nhanh từ chối verify và WMS báo nhầm "chờ
đăng nhập". v0.3.1 tăng khả năng bắt được CSRF thật: hook fetch/XHR ở
MAIN world từ `document_start`, nghe webRequest ở cả hai mốc và không
loại request `tabId < 0`, tự kích hoạt tra cứu chỉ đọc trên trang Nhanh
khi LINK mà chưa có CSRF, kèm hộp chẩn đoán metadata ở popup/STATUS.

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
   `csrfSource: 'request-header'` — giữ nguyên contract cũ dù bắt qua
   webRequest hay hook trong trang; đường bắt chi tiết nằm ở
   diagnostics). Chưa có CSRF mà đã có cookie thì extension tự kích
   hoạt **tra cứu chỉ đọc** trên trang Nhanh (mục Auto lookup) để trang
   tự gửi request mang CSRF, không chờ nhân viên thao tác tay trước.
4. Chưa đủ điều kiện gửi thì extension mở/focus tab addreturn, trả trạng
   thái đang chờ cho WMS và tự thử lại trong hạn mã ghép khi: bắt được
   CSRF từ request thật, cookie Nhanh thay đổi (đăng nhập xong), tab Nhanh
   load xong, hoặc tới lịch kiểm tra backoff 30s → 60s → 120s (alarm,
   sống qua việc service worker bị Chrome tắt). Tối đa 3 lần gửi Edge cho
   một mã ghép, chỉ gửi khi có CSRF thật hoặc CSRF dán tay. WMS hỏi message
   `STATUS` để biết trạng thái sau khi đang chờ; các trạng thái chờ đều
   kèm `pendingLogin: true` để WMS bản cũ tiếp tục poll phiên mới.

Việc nhân viên cần làm khi extension vẫn báo đang chờ sau khi đã tự tra
cứu: đăng nhập Nhanh bằng tài khoản của mình nếu trang đòi, rồi **tải
lại trang Nhanh hoặc thao tác nhẹ** (mở danh sách, lọc, chuyển mục) để
trang gửi request — extension tự bắt CSRF và tự gửi tiếp, không cần bấm
lại nút trên WMS (miễn còn hạn mã ghép).

## Trạng thái phân biệt rõ

| `state` | Nghĩa | Badge |
|---|---|---|
| `notLoggedIn` | Chưa đăng nhập Nhanh (không có cookie cho addreturn, hoặc tab Nhanh ở trang đăng nhập/có ô mật khẩu) | `…` vàng |
| `waitingCsrf` | Đã có cookie nhưng chưa bắt được CSRF từ request thật — cần tải lại/thao tác nhẹ trên Nhanh | `CSRF` vàng |
| `verifyRejected` | Nhanh từ chối kiểm chứng phiên đã gửi; còn lượt thì chờ request mới, không gửi lại đúng cặp CSRF+cookie vừa bị từ chối | `!` cam |
| `linked` | Liên kết thành công | `OK` xanh |
| `failed` | Lỗi chung cuộc: mã ghép sai/hết hạn, hết lượt gửi (kèm code `session_verify_failed` nếu Nhanh từ chối), lỗi mạng… | `!` đỏ |

Popup hiển thị cùng các trạng thái này (tự cập nhật mỗi 2 giây khi đang
mở), kèm thời điểm/đường bắt CSRF, App-Version nếu có và **hộp chẩn
đoán metadata** (webRequest thấy bao nhiêu request/bao nhiêu có CSRF,
request gần nhất host/path/tabId, hook trong trang đã cài chưa + đếm
fetch/XHR có CSRF + trang có jQuery/axios không, auto lookup đã chạy
mấy lần/kết quả gần nhất) — không bao giờ hiển thị giá trị CSRF/cookie.
Message `STATUS` cho WMS cũng kèm cùng khối `diagnostics` này.

## CSRF + App-Version: bắt từ request thật

Hai đường bắt song song, cùng rút đúng hai header `Npos-Csrf-Token-V1`
và `App-Version` (chấp nhận thêm `X-App-Version` dự phòng) từ request
trang Nhanh gửi đi. Không còn đoán CSRF từ cookie tên chứa "csrf",
meta/hidden input, localStorage/sessionStorage hay regex HTML như v0.2.0.

1. **webRequest**: background nghe cả `onBeforeSendHeaders` lẫn
   `onSendHeaders` (chỉ quan sát, không chặn/sửa request, không xin
   `webRequestBlocking`) với bộ lọc đúng hai host `https://nhanh.vn/*`
   và `https://*.nhanh.vn/*`. **Không loại `tabId < 0`** nữa (v0.3.0 loại
   thẳng nên có thể hụt request đi qua service worker của trang/
   prerender); chỉ loại request do extension phát sinh
   (`initiator` dạng `chrome-extension://...`).
2. **Hook trong trang** (`page-hook.js`, MAIN world, `document_start`):
   bọc `fetch` + `XMLHttpRequest` (`open`/`setRequestHeader`/`send`) để
   thấy header trang tự gắn ngay trong JS, relay qua content script
   isolated (`content.js`, cũng `document_start`) về background bằng
   `postMessage` cùng origin. Content kiểm tra `event.source`/origin +
   marker và chỉ chuyển trường whitelist; background kiểm tra lại sender
   là tab `nhanh.vn` và validate giá trị. Hook không đọc
   cookie/storage/DOM, không sửa/chặn request (lỗi trong hook bị nuốt,
   request gốc chạy nguyên vẹn), chỉ relay khi URL đích thuộc
   `nhanh.vn`/`*.nhanh.vn` và có ít nhất một trong hai header. Bản bắt
   sớm trước khi content kịp nghe được đệm lại và xả khi content báo
   `content-ready`.

Bản bắt được lưu tạm ở `chrome.storage.session` (mất khi đóng Chrome),
mỗi phần (CSRF/App-Version) chỉ dùng trong 30 phút kể từ request thật,
xóa CSRF sau khi liên kết thành công hoặc khi Nhanh từ chối verify (buộc
bắt request mới). Không log giá trị CSRF/cookie/mã ghép ở bất cứ đâu;
pending chỉ lưu dấu vân tay SHA-256 của cặp CSRF+cookie bị từ chối để
không gửi lại y hệt.

Payload gửi Edge action `link` gồm: `pairingCode`, `accountLabel` (nếu
có), `csrfToken`, `csrfSource` (`'request-header'` hoặc `'manual-popup'`),
`appVersion` (nếu bắt được), `userAgent`, `cookies` (đã dedupe).

## Auto lookup chỉ đọc khi LINK mà chưa có CSRF

Khi bấm LINK (hoặc popup gửi) mà đã có cookie Nhanh nhưng chưa bắt được
CSRF, background nhờ tab Nhanh (ưu tiên tab addreturn) kích hoạt một
**tra cứu chỉ đọc** để trang tự phát sinh request mang CSRF:

- Content script chuyển lệnh vào MAIN world; `page-hook.js` gọi endpoint
  danh sách biên bản `POST /ecommerce/manage/loadorderdata?act=loadhandovers`
  (body `types[0]=1&mode=16&act=loadhandovers&businessId=...`, đúng mẫu
  Edge `buildHandoversForm` đang dùng) **bằng cơ chế của trang**: jQuery
  `$.ajax` nếu có, không thì axios — để interceptor/`ajaxSetup` của
  trang tự gắn `Npos-Csrf-Token-V1` như request thật của trang. Hook/
  webRequest bắt header đó như mọi request khác.
- **Không tick**: tuyệt đối không gọi `addreturn` để ghi, không sửa dữ
  liệu Nhanh, không relay body phản hồi (chỉ metadata cơ chế/HTTP
  status về diagnostics).
- Trang không có jQuery/axios (hoặc chưa load xong) thì hook báo
  `no-mechanism` và **không tự fetch trần** (fetch trần không được trang
  gắn CSRF nên vô ích); extension chờ thao tác tay như cũ. Chưa kiểm
  chứng được trên trang Nhanh thật trang dùng cơ chế nào — hộp chẩn đoán
  ở popup cho biết `jQuery/axios: có/không` và kết quả lookup gần nhất.
- Giới hạn: tối đa 3 lần cho một mã ghép, cách nhau ít nhất 15 giây
  (hook trong trang cũng tự giới hạn 5 lần/trang, 15 giây/lần kể cả khi
  lệnh bị giả mạo); chỉ chạy khi đang chờ liên kết, chưa có CSRF và đã
  có cookie. Kích hoạt lại khi tab Nhanh load xong và theo lịch alarm
  chờ, trong hạn mã ghép. Lệnh không tới được tab/content (tab vừa mở
  đang load, tab mở từ trước khi cập nhật extension) không tính vào
  trần 3 lần.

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
   `0.3.3`. Tab Nhanh mở từ trước khi cập nhật extension chưa có
   hook/content mới — tải lại trang Nhanh sau khi cập nhật.

Bản ZIP cài tay: giải nén ZIP ra một thư mục cố định (đừng xóa/di chuyển
sau khi cài, Chrome load unpacked từ thư mục đó) rồi Load unpacked như
trên. Hash của bản ZIP phát hành sẽ bổ sung vào đây + ghi trong Admin
sau khi đóng gói, để tránh extension giả (logic map mục 5.2).

## Quyền extension xin

- `webRequest` + host `https://nhanh.vn/*`, `https://*.nhanh.vn/*`: chỉ
  quan sát header request tới Nhanh ở `onBeforeSendHeaders` +
  `onSendHeaders` để bắt `Npos-Csrf-Token-V1` + `App-Version` (kể cả
  request `tabId < 0`, trừ request extension phát sinh). Không chặn/sửa
  request, không nghe host nào khác. v0.3.1 không xin thêm quyền nào so
  với v0.3.0.
- `cookies` + host Nhanh như trên: chỉ đọc cookie trình duyệt gửi kèm URL
  addreturn. Hai content script trên Nhanh (`document_start`):
  `page-hook.js` ở MAIN world hook fetch/XHR để relay hai header trên +
  chạy auto lookup chỉ đọc khi được lệnh; `content.js` isolated relay
  về background, chuyển lệnh lookup và báo trang có ô mật khẩu hay không
  (`GET_PAGE_STATE`). Cả hai không đọc cookie/storage/nội dung trang.
- `storage`: chỉ dùng `chrome.storage.session` (bộ nhớ phiên trình
  duyệt) cho pending link (mã ghép + cấu hình runtime, hạn 5 phút), bản
  bắt CSRF/App-Version tạm (hạn dùng 30 phút), trạng thái lần liên kết
  gần nhất và diagnostics metadata (đếm/thời điểm/host/path không query/
  cơ chế — whitelist cứng ở `shared.js sanitizeDiagnostics`, không chứa
  giá trị cookie/CSRF/mã ghép). Không lưu cookie; CSRF không lưu lâu dài.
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

## Rủi ro/giới hạn đã biết (v0.3.3)

- Chưa test trên Chrome thật với phiên Nhanh thật: chưa biết trang Nhanh
  gắn CSRF bằng jQuery/axios/fetch/XHR hay cơ chế khác, và auto lookup có
  được interceptor của trang gắn CSRF hay không. Hộp chẩn đoán ở popup
  là công cụ kiểm chứng đầu tiên khi test thật.
- Relay MAIN world → isolated bằng `postMessage` cùng origin: mọi script
  chạy trên trang Nhanh (kể cả script bên thứ ba trang nhúng) đều nghe
  được bản relay chứa CSRF của chính trang đó. CSRF không kèm cookie
  httpOnly thì giá trị hạn chế, nhưng đây là bề mặt lộ mới so với chỉ
  webRequest; trang giả mạo relay/lệnh lookup thì chỉ đưa được CSRF sai
  (bị Nhanh từ chối) hoặc kích hoạt lookup chỉ đọc đã giới hạn tần suất.
- Hook fetch/XHR nhìn thấy được từ trang (`window.__wmsNhanhHookInstalled`,
  wrapper khác hàm gốc); trang/anti-bot có thể phát hiện hoặc ghi đè lại.
- Auto lookup qua `$.ajax`/axios có thể kích hoạt handler toàn cục của
  trang (spinner/toast lỗi nếu lookup thất bại). Endpoint loadhandovers
  là POST chỉ đọc theo cách Edge đang dùng, chưa có xác nhận chính thức
  từ Nhanh là không ghi/audit gì.
- Diagnostics giữ pathname (đã bỏ query) của request gần nhất; pathname
  hiếm khi chứa mã định danh trong từng segment. Đếm webRequest tính
  theo lượt sự kiện (một request có thể tính 2 lần ở hai mốc), đếm hook
  lấy max theo trang nên chỉ là metadata gần đúng để chẩn đoán.
- Content script MAIN world cần Chrome 111+; tab Nhanh mở từ trước khi
  cập nhật extension phải tải lại trang mới có hook.

## File

- `manifest.json` — MV3, `key` cố định ID, icons, quyền tối thiểu,
  version 0.3.3; hai content script `document_start` trên Nhanh
  (`page-hook.js` MAIN world + `content.js` isolated).
- `background.js` — service worker: bắt header thật bằng webRequest
  (hai mốc, không loại `tabId < 0`) + relay page-hook, auto lookup chỉ
  đọc khi LINK chưa có CSRF, diagnostics metadata, nhận
  PING/LINK/STATUS từ WMS, thu cookie, gửi Edge, pending/retry
  backoff/badge, phân biệt trạng thái.
- `shared.js` — logic dùng chung background + popup (allowlist, rút/
  validate header CSRF/App-Version, lọc request webRequest, payload
  lookup chỉ đọc, diagnostics whitelist, dedupe cookie theo URL
  addreturn, gửi Edge kèm `appVersion`/`csrfSource`).
- `page-hook.js` — hook fetch/XHR MAIN world `document_start`, relay
  header thật + chạy auto lookup chỉ đọc bằng jQuery/axios của trang.
- `content.js` — content script isolated: relay page-hook → background,
  chuyển lệnh lookup, `GET_PAGE_STATE`.
- `popup.html` / `popup.js` — trạng thái liên kết + hộp chẩn đoán
  metadata + fallback dán mã ghép/CSRF, ủy quyền cho background xử lý.
- `linker.test.cjs` — test logic bằng `node --test` (shared thuần,
  page-hook trong trang giả lập, background với chrome mock). Chỉ ở
  repo, **không đóng gói vào ZIP phát hành**.
- `config.js` — `edgeUrl` mặc định; `anonKey` trống có chủ đích (WMS
  truyền runtime).
- `icons/` — PNG 16/32/48/128.


## v0.3.3: kiểm chứng phiên

- Không dedupe cookie theo tên nữa: giữ mọi cookie trùng tên ở domain/path
  khác nhau, sắp xếp ổn định path dài trước như header Cookie của trình
  duyệt.
- Bắt thêm `appId` của trang Nhập hoàn kho để Edge gửi Referer đúng kênh
  (Shopee/TikTok/Lazada).
- Popup hiện thông điệp Nhanh đã làm sạch, cookie metadata đúng thứ tự gửi
  (không giá trị), hash rút gọn CSRF và số CSRF khác nhau đã thấy trong
  phiên Chrome để kiểm tra token có xoay hay không.


## v0.3.3: appId đúng kênh + nút tải lại

- Bắt `appId` kênh đang mở từ header Referer của request thật, `documentUrl`, `initiator`, tab Nhập hoàn kho, content script và page-hook. URL API `addreturn/loadhandovers` chỉ có `businessId` nên không còn dùng URL API làm nguồn appId duy nhất.
- Không mặc định Shopee: chưa xác định được appId thì extension chờ, không gửi phiên; Edge cũng từ chối probe/lưu nếu thiếu appId và ghi audit `session_link_app_id_missing`.
- Probe kiểm chứng là `loadhandovers` chỉ đọc với Referer đúng appId đã bắt; audit/diagnostics ghi appId + nguồn bắt, không ghi cookie/CSRF.
- Lookup/tick/history trên Edge dùng appId của kênh/đơn đang xử lý cho Referer, không dùng cứng kênh lúc liên kết.
- Popup có 3 nút rõ ràng: **Thử liên kết lại**, **Tải lại trang Nhanh**, **Tải lại extension**.
