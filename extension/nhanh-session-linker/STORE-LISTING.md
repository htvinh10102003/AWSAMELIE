# Chrome Web Store listing draft — WMS Nhanh Session Linker

Visibility đề xuất: **Private** (trusted testers/Google Group nội bộ)
hoặc **Unlisted** nếu muốn gửi link cài cho nhân viên kho.

## Name

WMS Nhanh Session Linker

## Summary

Ghép Chrome của nhân viên kho với WMS AWSAMELIE để xử lý/tick đơn hoàn
trên Nhanh bằng đúng tài khoản của họ.

## Description

Extension nội bộ cho nhân viên kho Amelie/Lunara. Sau khi nhân viên ghép
PC của mình trong WMS AWSAMELIE, extension nhận các job đã ký từ WMS
(loadhandovers, lookup, histories, tick) và thực thi ngay trong tab
Nhập hoàn kho trên Nhanh.vn bằng phiên đăng nhập của chính nhân viên.
Kết quả đã lọc trường được trả về WMS để đối chiếu biên bản, sản phẩm
hoàn/thiếu/mất và chống tick chồng.

Cookie và CSRF của Nhanh không rời khỏi trình duyệt của nhân viên.
Extension không đọc/gửi cookie lên máy chủ WMS.

## Single purpose

Thực thi job xử lý đơn hoàn đã ký từ WMS AWSAMELIE trong tab Nhanh của
chính nhân viên đã ghép thiết bị.

## Permission justifications

- `storage`: lưu device token ghép PC, cấu hình Edge và journal chống
  tick trùng trên chính Chrome của nhân viên.
- `alarms`: fallback kiểm tra job mỗi 30 giây khi không có sự kiện
  wake/focus/WMS wake.
- `idle`: phát hiện máy vừa wake/mở khóa để reconnect heartbeat + nhận
  job ngay; không lưu hoặc gửi lịch sử hoạt động.
- `webRequest` + host `nhanh.vn`: quan sát header CSRF/App-Version của
  request thật từ trang Nhanh để thực thi job same-origin trong tab;
  không chặn/sửa request, không gửi CSRF ra ngoài trình duyệt.
- Host Supabase Edge của WMS: ghép thiết bị, heartbeat, claim job đã ký
  và gửi kết quả đã lọc.
- Host WMS: nhận message ghép/đánh thức từ đúng trang WMS và báo job
  xong cho tab WMS đang mở.

## Privacy / data disclosure draft

- Dữ liệu xử lý: mã đơn/mã vận đơn, thông tin sản phẩm/số lượng/giá
  trong job hoàn hàng, trạng thái/biên bản hoàn, tên thiết bị do nhân
  viên đặt, version extension và trạng thái sẵn sàng.
- Dữ liệu gửi tới WMS Edge: device token, heartbeat, kết quả job đã lọc
  trường. Thông tin khách hàng bị loại khỏi lookup result.
- Không bán dữ liệu, không quảng cáo, không theo dõi duyệt web ngoài
  Nhanh/WMS/Edge nêu trên.
- Cookie/CSRF Nhanh chỉ dùng trong trình duyệt nhân viên, không gửi lên
  WMS.
- Cần URL privacy policy công khai cập nhật đúng các nội dung trên trước
  khi submit.

## Reviewer test instructions draft

Extension là công cụ nội bộ, cần tài khoản WMS AWSAMELIE + tài khoản
Nhanh có quyền Nhập hoàn kho để test đầy đủ. Cung cấp tài khoản test
riêng cho reviewer nếu Store yêu cầu, kèm các bước: cài extension, đăng
nhập WMS, bấm Ghép PC, đăng nhập Nhanh, bắn mã đơn hoàn test, kiểm tra
sản phẩm/biên bản và tick. Không cung cấp tài khoản nhân viên thật.
