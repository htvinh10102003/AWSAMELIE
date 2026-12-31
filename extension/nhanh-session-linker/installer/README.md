# Bộ cài WMS - Nhanh link

Bộ cài Windows có giao diện WinForms, không mở cửa sổ CMD. File `.exe`
nhúng sẵn ZIP extension, cài/cập nhật vào
`%LOCALAPPDATA%\WMS\NhanhExtension`, sao chép đường dẫn cài đặt và mở
`chrome://extensions` đúng người dùng Chrome (profile) đã chọn bằng
`--profile-directory`.

Đóng gói:

```bash
node scripts/package-nhanh-extension.mjs --out /tmp/extension.zip
node scripts/build-nhanh-installer.mjs /tmp/extension.zip \
  /tmp/Cai-WMS-Nhanh-Extension-v<version>.exe <version>
```

Sau đó nén file `.exe` thành
`Cai-WMS-Nhanh-Extension-v<version>.zip` để phát hành trên WMS và cập nhật
SHA-256 trong `src/lib/nhanhExtension.js`.

ZIP phát hành gồm `.exe` và `HUONG-DAN-CAI-DAT.txt`. Giữ nguyên tên file/URL
khi chỉ sửa bộ cài để uy tín tải xuống tích lũy; Chrome vẫn có thể cảnh báo
file `.exe` chưa ký số và ít được tải xuống. WMS vì vậy có thêm ZIP extension
không chứa `.exe` làm phương án dự phòng. Muốn hết cảnh báo bền vững cần ký
số bằng chứng thư code-signing hoặc phát hành qua Chrome Web Store.
