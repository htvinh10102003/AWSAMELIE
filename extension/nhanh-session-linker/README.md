# WMS Nhanh Session Linker (Chrome MV3)

Extension chuyên dụng để Owner liên kết phiên web Nhanh vào WMS một lần.
Trạng thái: **chưa đóng gói/phát hành, chưa lấy cookie thật.**

## Quyền extension xin

- `cookies` + host `https://nhanh.vn/*`, `https://*.nhanh.vn/*`: chỉ đọc
  cookie thuộc domain Nhanh.
- Host `https://*.supabase.co/*`: chỉ để gửi gói phiên tới Edge Function
  `nhanh-return-web` của WMS.
- Không xin `<all_urls>`, không đọc lịch sử duyệt web, không lưu
  cookie/CSRF/mã ghép trong extension storage.

## Cài đặt (bản unpacked nội bộ)

1. Điền `edgeUrl` + `anonKey` trong `config.js` (anon key là khóa công
   khai; mã ghép một lần mới bảo vệ thao tác liên kết).
2. Chrome → `chrome://extensions` → bật Developer mode → Load unpacked →
   chọn thư mục này.
3. Đăng nhập tài khoản Nhanh **dịch vụ quyền tối thiểu** trên Chrome đó.
4. Trong WMS (chỉ Owner): trang Bắn hàng hoàn → Tạo mã ghép (hạn 5 phút).
5. Mở extension, nhập mã ghép, bấm "Gửi phiên vào WMS".

## CSRF

Header `Npos-Csrf-Token-V1` bắt buộc khi gọi endpoint hoàn của Nhanh,
nhưng nguồn token trên web Nhanh chưa xác minh. Extension tự tìm cookie
tên chứa `csrf`; không thấy thì Owner lấy giá trị header trong DevTools
của trang Nhanh và dán vào ô CSRF trong popup (gửi thẳng tới Edge, không
lưu lại). Thiếu CSRF thì Edge từ chối lưu/gọi — fail-closed.

## Lưu ý phát hành

Bản ZIP cài tay phải ghi hash phiên bản trong Admin để tránh extension
giả (logic map mục 5.2). Chưa làm bước đóng gói/ký ở slice này.
