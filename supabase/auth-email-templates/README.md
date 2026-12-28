# Cấu hình Auth WMS — chưa áp dụng

## Google OAuth
- Có thể dùng lại OAuth Web client `WMS Uploader` của project `amelie-wms-drive`, nhưng khuyến nghị tạo client riêng `WMS Login` để tách quyền Drive và đăng nhập.
- Nếu dùng lại: thêm Authorized JavaScript origin `https://wms.vinhstudio.io.vn` và Authorized redirect URI `https://infljrayvhidhfimksfp.supabase.co/auth/v1/callback`; giữ redirect Drive hiện tại.
- Supabase Authentication > Providers > Google: bật provider, nhập Client ID/Secret qua Dashboard, giữ tắt tự đăng ký (`disable_signup=true`).
- Redirect URLs: `https://wms.vinhstudio.io.vn/auth/callback`, `https://wms.vinhstudio.io.vn/auth/set-password`, và bản có query nếu Dashboard yêu cầu wildcard hẹp `https://wms.vinhstudio.io.vn/auth/**`.

## SMTP
- `noti@vinhstudio.io.vn` hiện là alias trỏ về `contact@vinhstudio.io.vn`, không có mật khẩu hộp thư riêng; dùng sender `contact@vinhstudio.io.vn`.
- Supabase Authentication > Emails > SMTP Settings: host `smtp.tino.vn`, port 587 STARTTLS, username/sender `contact@vinhstudio.io.vn`, sender name `WMS Amelie/Lunara`; mật khẩu nhập trực tiếp trong Dashboard, không đưa vào code/chat.
- Sau khi lưu, tăng rate limit email vừa đủ và gửi thử invite/recovery tới hộp ngoài team.

## Mẫu mail
- Invite subject: `Mời bạn kích hoạt tài khoản WMS Amelie/Lunara`; body `invite.html`.
- Recovery subject: `Đặt lại mật khẩu WMS Amelie/Lunara`; body `recovery.html`.
