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
