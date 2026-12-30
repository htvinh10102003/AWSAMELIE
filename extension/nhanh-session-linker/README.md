# WMS - Nhanh link (Chrome MV3) — v0.5.4

Extension ghép **thiết bị Chrome của từng nhân viên** với WMS AWSAMELIE để
**tự tick hoàn ngay trong tab Nhập hoàn kho (addreturn) trên Nhanh của
chính họ**. Extension ID cố định (khóa `key` trong manifest):
`bjajfiipokleiipgklnaomkocmmlfkee` — WMS dùng ID này để gửi message, cài
unpacked hay từ ZIP đều ra cùng ID.

**Thay đổi lớn so với v0.3.x:** extension **không còn đọc/gửi cookie hay
CSRF lên Edge/WMS** (đã bỏ quyền `cookies`). Cookie do trình duyệt tự gắn
khi fetch same-origin trong tab Nhanh (`credentials: 'include'`); CSRF bắt
từ header request thật chỉ dùng làm header trong trang. Edge chỉ gửi job
đã ký HMAC, extension thực thi tại chỗ và trả kết quả đã lọc trường.

v0.4.2: chỉ báo sẵn sàng khi ping được content script + page-hook trong
tab addreturn; chạy job thử lần lượt các tab, tab cũ không phản hồi thì
tự tải lại một lần, vẫn không được thì mở tab mới. Heartbeat gửi ngay
khi trạng thái sẵn sàng thay đổi.

v0.4.8 (đợt 1+3): job `inspect` composite (lookup + histories song song,
1 claim/submit); tick tái dùng histories tươi ≤10s (`beforeRecords`, vẫn
chặn type 16 + verify sau tick); tick có mã hoàn rõ thì báo progress
`ticked_unverified` lên Edge + tab WMS ngay, verify chạy nền. Sửa gốc
nghi phạm lỗi quyền `loadhandovers`: form bỏ `appId` (trung payload thật
đã bắt, appId chỉ khóa tab/CSRF) + gắn tường minh CSRF đã bắt đúng kênh
riêng cho endpoint `loadorderdata` qua jQuery/axios. Lỗi quyền còn lại
bị circuit-breaker: tối đa 1 lần gọi Nhanh/phiên Chrome/appId, job sau
fail nhanh `handovers_permission_circuit_open` (đóng mở Chrome/cập nhật
extension để thử lại).

v0.5.1: prewarm song song tab addreturn + CSRF cho cả Shopee/TikTok/Lazada ở nền (mỗi kênh một tab, throttle 5 phút khi chưa sẵn), meta job kèm durationMs/tabWaitMs/nhanhMs và tick kèm timings before/tick/verify để đo đoạn chậm.

v0.5.0: lookup/inspect nhận thêm `suggestType: 'ecomOrderId'` — sentinel
nội bộ, không phải enum Nhanh. Page-hook trong tab addreturn tự đọc
option thật của select loại mã (select chứa 1 trong 2 enum đã biết hoặc
name/id chứa `suggest`; label chứa sàn/TMĐT/ecom, loại trừ "sản phẩm")
để lấy value thật thay sentinel trước khi gửi Nhanh, không đoán enum.
Không thấy option → fail `ecom_suggest_type_not_found`; nhiều value khác
nhau cùng khớp mạnh nhất → `ecom_suggest_type_ambiguous`.

v0.4.7: reconnect ngay khi máy wake/mở khóa (`chrome.idle` active,
ngưỡng 15 giây), Chrome được focus, chuyển tab (chỉ khi claim đã cũ),
khởi động/cập nhật extension hoặc service worker thức dậy sau sleep.
Heartbeat + claim chạy song song; alarm 30 giây chỉ còn là fallback.
Tab addreturn phản hồi được cache 15 giây và bản bắt CSRF cache trong
service worker để job sau không ping/đọc storage thừa. Sau ghép/cập
nhật/khởi động/wake, extension tự tái dùng hoặc mở một tab
addreturn nền cho mỗi kênh, kích hoạt request chỉ đọc để bắt CSRF đúng kênh rồi
heartbeat ngay; không chờ nhân viên mở/tải lại trang hay bắn mã trên
Nhanh, không mở tab trùng/cướp focus.

Mục tiêu thời gian reconnect: event wake/focus -> bắt đầu heartbeat +
claim dưới 0,5 giây; claim/heartbeat xong thường 0,5–2 giây tùy mạng
Edge; sẵn sàng tick thường 1–3 giây nếu tab/CSRF còn hợp lệ, tối đa
khoảng 6 giây khi phải bắt lại CSRF. `STATUS` trả
`lastReconnectDurationMs/lastHeartbeatDurationMs/lastClaimDurationMs`
để đo trên máy thật.

v0.4.3: job ưu tiên cơ chế trang jQuery > axios > fetch+CSRF, không còn
chờ bắt CSRF trước khi chạy (kích hoạt bắt bổ sung không chặn); CSRF lưu
theo appId kênh và job có appId chỉ chạy ở tab addreturn đúng kênh đó
(thiếu thì tự sửa/mở tab đúng kênh). Claim một lần tối đa 5 job: job đọc
chạy song song, tick tuần tự sau, submit song song. Kết quả/lỗi kèm meta
an toàn (cơ chế/HTTP/mã Nhanh/appId/tabAppId/có CSRF hay không). Submit
xong báo trực tiếp tab WMS qua `wms-content.js`
(`window.postMessage {__wmsNhanhJobDone:1, extensionJobId, status}`) để
FE khỏi poll.

## Cách dùng chính

1. Cài extension (mục Cài đặt), giữ Chrome mở và đăng nhập Nhanh bằng
   tài khoản của mình. Không cần tự mở trang Nhập hoàn kho.
2. Trên WMS bấm nút ghép thiết bị. WMS tạo mã ghép một lần (hạn 5 phút)
   và gửi `{type:'WMS_PAIR_NHANH_DEVICE', pairingCode, edgeUrl, anonKey,
   deviceName?}` qua `externally_connectable` (chỉ
   `https://wms.vinhstudio.io.vn/*`).
3. Extension tự sinh `deviceToken` (32 byte hex, lưu
   `chrome.storage.local`), POST Edge action `devicePair`. Ghép xong mở
   sẵn tab addreturn ở nền, gửi heartbeat + claim ngay.
4. Extension reconnect ngay khi máy wake/Chrome active/focus và khi WMS
   gửi `{type:'WMS_NHANH_WAKE', edgeUrl, anonKey}`; alarm **30 giây** chỉ
   là fallback nếu không có event nào.
   Popup chỉ hiển thị trực quan trạng thái WMS ↔ Nhanh
   (chưa ghép/đang ghép/đang tự kết nối/đã sẵn sàng), không có nút thao
   tác. Mở popup tự kích hoạt reconnect ở nền. Ghép PC chỉ thực hiện từ
   WMS; popup không nhận mã thủ công.

## Contract Edge `nhanh-return-web`

Mọi request: `POST edgeUrl` (allowlist cứng đúng một Edge Function),
header `apikey` + `Authorization: Bearer <anonKey>`, body JSON
`{action, ...}`.

| action | body | response dự kiến |
|---|---|---|
| `devicePair` | `{pairingCode, deviceToken, deviceName, extensionVersion}` | `{ok:true}`; sai/hết hạn mã trả `{ok:false, code, error}` |
| `deviceClaim` | `{deviceToken}` | `{ok:true, job: {...} \| null}` (extension cũng chấp nhận `{jobs:[...]}`) |
| `deviceHeartbeat` | `{deviceToken, extensionVersion, ready, hasNhanhTab, hasAddReturnTab, hasCapturedCsrf, refererAppId?}` | `{ok:true}` |
| `deviceJobResult` | `{deviceToken, jobId, status:'succeeded'\|'failed'\|'unknown', result, error}` | `{ok:true}` |

Job: `{id, action, payload, payloadHash, signature, expiresAt}`.

- `action` allowlist: `loadhandovers` | `lookup` | `histories` | `tick`.
- `payloadHash` = SHA-256 hex của **JSON chuẩn hóa** của payload (khóa
  sắp xếp đệ quy, mảng giữ thứ tự). Extension cũng chấp nhận hash của
  `JSON.stringify(payload)` thường để tránh lệch vì thứ tự khóa.
- `signature` = HMAC-SHA256 hex, khóa là chuỗi `deviceToken` (UTF-8),
  dữ liệu ký đúng chuỗi `id|action|payloadHash|expiresAt` với
  `expiresAt` nguyên văn như Edge gửi (ISO string hoặc epoch).
- Job hết hạn / sai chữ ký / sai payloadHash / action ngoài allowlist:
  extension không chạy, submit `failed` kèm `error.code` tương ứng
  (`job_expired`, `job_signature_mismatch`, `job_payload_hash_mismatch`,
  `job_action_not_allowed`, ...).

Payload từng action (extension validate lại, thừa trường bị bỏ):

- `loadhandovers`: `{businessId?}` → result `{handovers:[{id,type,
  description,depotName,carrierName,createdDate,label}]}`.
- `lookup`: `{appId (8195/8855/8142), suggestType
  ('returnIdOrReturnTrackingNumber'|'trackingNumber'|'ecomOrderId'
  sentinel mã đơn sàn, xem v0.5.0 ở trên), keyword,
  businessId?}` → result `{order:{id,businessId,status,carrier,
  products,totalMoney,createdAt}}` (đã bỏ thông tin khách).
  `inspect` nhận cùng các `suggestType` này.
- `histories`: `{orderId|originalOrderId, handoverId?, appId?,
  businessId?}` → result `{records:[{id,typeId,typeName,statusId,
  statusName,totalQuantity,totalProductValue,createdAt,handoverId,
  createdBy}]}`.
- `tick`: `{appId, orderId|originalOrderId, handoverId|null,
  lines:[{orderProductId,productId,lost,receipt,price,status}] (1–50),
  businessId?}` → result `{returnOrderId, records, verifiedRecordId}`.

`error` khi failed/unknown: `{code, messages[] (đã làm sạch), ...}`.
Mã đáng chú ý: `already_ticked_on_nhanh` (result kèm
`{alreadyTicked:true, records}`), `return_history_check_failed` (không
đọc được lịch sử trước tick → chưa tick), `nhanh_rejected`,
`nhanh_session_expired`, `verify_not_found` / `tick_result_unknown`
(status `unknown`), `csrf_missing`, `no_nhanh_tab`, `no_content_script`,
`payload_invalid`, `timeout`, `network_error`,
`ecom_suggest_type_not_found`, `ecom_suggest_type_ambiguous`.

Message WMS ↔ extension: `WMS_PAIR_NHANH_DEVICE`, `WMS_NHANH_WAKE`,
`PING`/`WMS_NHANH_PING`, `STATUS`/`WMS_NHANH_STATUS` (trả
`paired/ready/hasCapturedCsrf/refererAppId/lastHeartbeatAt/lastClaimAt/
lastJob*/diagnostics`, không bao giờ kèm token/CSRF/cookie). Message
`LINK` cũ được hiểu là ghép thiết bị, **không** gửi cookie như trước.

## Tick an toàn (chống tick chồng / tick trùng)

1. Trước tick: đọc `histories` theo `orderId`; có bản ghi **type 16** →
   chặn, submit `failed/already_ticked_on_nhanh`, không tick. Không đọc
   được lịch sử → dừng an toàn, chưa tick.
2. Ghi journal `tick-sent` vào `chrome.storage.local` **trước** khi gửi
   tick: job bị claim lại (mất kết quả, service worker bị tắt) không bao
   giờ tick lại — chỉ đọc lại lịch sử để kết luận.
3. Sau tick: đọc lại `histories`, xác minh bằng `returnOrderId` khớp
   hoặc bản ghi type 16 / bản ghi 16–17 mới xuất hiện (type 17 cũ không
   tính). Nhanh báo ok mà chưa thấy bản ghi → `unknown/verify_not_found`.
4. Timeout/mất mạng/HTTP lỗi trong lúc gửi tick → đọc lại lịch sử; thấy
   bản ghi mới thì `succeeded`, còn lại `unknown` (không tự gửi lại).
   Nhanh từ chối rõ ràng (code ≠ 1) hoặc phiên hết hạn (HTML đăng nhập)
   → `failed`.
5. Kết quả chưa gửi được Edge thì lưu `pendingJobResult`, gửi lại ở vòng
   poll sau trước khi claim job mới; journal giữ 20 job gần nhất.

## CSRF + thực thi trong tab Nhanh

- CSRF/App-Version chỉ bắt từ header thật `Npos-Csrf-Token-V1` /
  `App-Version` của request trang Nhanh: webRequest hai mốc (không loại
  `tabId < 0`, loại request do extension phát sinh) + page-hook MAIN
  world hook fetch/XHR relay qua content script. Không đoán CSRF từ
  cookie/meta/storage/HTML. Bản bắt giữ tạm `chrome.storage.session`,
  hạn dùng 30 phút.
- Chạy job: background chọn tab addreturn đúng appId kênh (chưa có thì
  mở ở nền), chưa có CSRF thì kích hoạt tra cứu chỉ đọc `loadhandovers`
  bằng cơ chế trang (jQuery/axios + interceptor gắn CSRF) rồi chờ bắt
  tối đa 8 giây. Lệnh đi background → content script → page-hook; hook tự
  dựng URL/body từ payload đã validate lại (chỉ hai endpoint
  `addreturn`/`loadorderdata`), fetch same-origin
  `credentials:'include'` kèm header CSRF; không có CSRF thì dùng
  jQuery/axios của trang, cuối cùng báo `csrf_missing`. Timeout 20 giây.
- Dữ liệu Nhanh trả về được background lọc trường theo từng action trước
  khi gửi Edge; diagnostics chỉ metadata (đếm/thời điểm/host/path không
  query), whitelist cứng trong `shared.js`.

## Bảo mật / lưu trữ

- `deviceToken` + `edgeUrl`/`anonKey` (khóa công khai) ở
  `chrome.storage.local`; mã ghép chỉ ở `chrome.storage.session` (hạn 5
  phút, tối đa 3 lần thử khi lỗi mạng/5xx). Token chỉ gửi tới Edge trong
  allowlist, không gửi WMS/trang Nhanh/popup, không log.
- Quyền manifest: `storage`, `webRequest`, `alarms`, `idle` (chỉ để biết máy vừa wake/mở khóa, không lưu/gửi lịch sử idle); host
  `nhanh.vn`/`*.nhanh.vn` + đúng host Supabase của Edge. Không quyền
  `cookies`, không `webRequestBlocking`.
- Job payload/CSRF đi qua `postMessage` vào MAIN world của trang Nhanh:
  trang vốn đã nắm CSRF và dữ liệu tick của chính nó; requestId ngẫu
  nhiên để khớp kết quả. Trang Nhanh độc hại vẫn có thể nói dối trong
  response của chính nó — ranh giới tin cậy nằm ở Nhanh, như luồng cũ.

## Cài đặt / cập nhật

Bản ZIP unpacked hiện tại **không tự cập nhật** trên Windows/macOS:
Chrome chỉ tự update extension từ Chrome Web Store hoặc policy doanh
nghiệp. WMS sẽ báo khi có bản mới. Cập nhật thủ công mà không mất ghép:
tải ZIP mới, giải nén **đè đúng thư mục cũ**, mở `chrome://extensions`
bấm **Reload**; không xóa extension và không đổi thư mục. ID + storage
ghép được giữ nguyên.

Đường tự update khả thi nhất là phát hành **Chrome Web Store
Unlisted/Private**. Extension đã sẵn sàng cho đường đó:
`requestUpdateCheck` khi reconnect và `onUpdateAvailable` tự reload khi
không chạy job; WMS hỗ trợ song song ID unpacked hiện tại + ID Store
(`NHANH_EXTENSION_STORE_ID`) trong lúc chuyển đổi. Xem `AUTO-UPDATE.md`
và `STORE-LISTING.md`. Lưu ý: chưa tìm thấy private key tương ứng khóa
`key` hiện tại, nên lần phát hành Store đầu tiên nhiều khả năng được cấp
ID mới; mỗi PC cài bản Store rồi bấm Ghép PC một lần, sau đó tự update.
Nếu tìm được `key.pem` gốc, script đóng gói hỗ trợ first-upload giữ
nguyên ID hiện tại.

1. Giải nén ZIP, mở `chrome://extensions`, bật Developer mode, **Load
   unpacked** chọn thư mục chứa `manifest.json`.
2. Đăng nhập Nhanh; trên WMS bấm ghép thiết bị. Không cần tự mở trang
   Nhập hoàn kho.
3. Popup extension phải báo "Đã ghép · Sẵn sàng". Extension tự chuẩn bị
   tab/CSRF và tự kết nối lại; chỉ khi chưa đăng nhập Nhanh mới cần đăng
   nhập, sau đó extension tự nhận diện lại.

## Test

```bash
node --test extension/nhanh-session-linker/linker.test.cjs
```

Test gồm: bắt CSRF webRequest/page-hook, auto lookup chỉ đọc, verify
HMAC/payloadHash/hạn/allowlist, validate payload + form body, lọc dữ
liệu/chặn type 16/xác minh sau tick, page-hook execute-job
same-origin, background ghép thiết bị (không cookie/CSRF, alarm 30s),
wake → claim tick → histories → tick → verify → succeeded, chặn tick
chồng, sai chữ ký không chạy, tick timeout → unknown + gửi lại kết quả
không tick trùng, manifest/popup.

## Điểm cần chốt với phía Edge/WMS

- Shape response `deviceClaim` (`{job}` hay `{jobs}`) và mã lỗi
  `devicePair` khi mã sai/hết hạn (extension coi 4xx là lỗi chung cuộc,
  mạng/5xx thì thử lại trong hạn mã).
- Cách tính `payloadHash` phía Edge phải khớp một trong hai dạng trên;
  `expiresAt` giữ nguyên văn trong chuỗi ký.
- Heartbeat gửi tối đa 1 lần/60 giây (wake/pair gửi ngay) kèm trạng thái
  sẵn sàng; claim mỗi 30 giây tự nó cũng là dấu hiệu sống.
- `deviceName` lấy từ message ghép nếu WMS gửi, không thì mặc định
  `Chrome Nhanh device` (nhân viên sửa được khi ghép tay trong popup).

v0.5.4: popup chỉ trạng thái ghép trực quan, bỏ Thử lại/Tải lại trang/Tải lại extension; mở popup tự kết nối lại.
v0.5.3: tick bổ sung cùng ngày giữ biên bản hôm nay ở pha thêm mới; khác ngày không biên bản.
