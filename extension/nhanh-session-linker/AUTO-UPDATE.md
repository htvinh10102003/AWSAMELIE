# Tự cập nhật extension — phương án và trạng thái

## Kết luận

- **ZIP unpacked hiện tại không tự update trên Windows/macOS.** Thêm
  `update_url` tự host vào manifest của bản unpacked không biến nó thành
  bản tự update; Chrome chỉ tự update extension từ Chrome Web Store hoặc
  extension được cài bằng policy doanh nghiệp. Self-host CRX ngoài Store
  chỉ là đường chính thức cho Linux.
- **Khả thi nhất: Chrome Web Store Unlisted hoặc Private.** Nhân viên
  cài một lần từ link Store, Chrome tự kiểm tra/cài bản mới. Extension
  đã gọi `chrome.runtime.requestUpdateCheck()` khi reconnect (tối đa
  6 giờ/lần) và nghe `onUpdateAvailable` để reload áp bản mới khi không
  đang chạy job.
- **Policy doanh nghiệp** (`ExtensionSettings`/`ExtensionInstallForcelist`)
  chỉ hợp khi Chrome/PC được quản trị tập trung. Tự host CRX bằng policy
  còn cần CRX ký bằng private key cố định + update manifest XML + quyền
  admin/managed browser trên từng PC; kho hiện không có hạ tầng đó.
  Mẫu policy ở `enterprise-policy.example.json` chỉ để tham khảo khi đã
  có bản Store hoặc CRX ký đúng khóa.

## ID và ghép PC

ID unpacked hiện tại: `bjajfiipokleiipgklnaomkocmmlfkee`, cố định nhờ
trường `key` (public key) trong manifest. Chưa tìm thấy private key
`key.pem` tương ứng trong workspace.

- Nếu tìm được `key.pem` gốc: lần upload Store đầu tiên đóng gói bằng
  `scripts/package-nhanh-extension.mjs --target store --first-upload
  --key-pem <path>`; script kiểm tra public key suy ra phải khớp manifest
  rồi mới đưa `key.pem` vào ZIP first-upload. Cách này giữ nguyên ID,
  storage và ghép PC. ZIP chứa private key chỉ được upload thẳng lên
  Developer Dashboard, không chia sẻ/lưu artifact.
- Nếu không có `key.pem`: Store cấp ID mới ở lần upload đầu. WMS đã hỗ
  trợ `NHANH_EXTENSION_STORE_ID` + `NHANH_EXTENSION_STORE_URL` trong
  `src/lib/nhanhExtension.js`: ping/wake gửi song song ID cũ + ID Store,
  ghép ưu tiên bản Store. Mỗi PC cài bản Store rồi bấm **Ghép PC** một
  lần; Edge thu hồi device cũ của cùng người dùng và thay bằng device
  Store. Sau lần chuyển đổi đó, update tự động và ghép được giữ qua các
  bản Store tiếp theo.
- Cập nhật ZIP thủ công: giải nén đè đúng thư mục cũ + Reload, không xóa
  extension. ID/storage/ghép giữ nguyên. WMS báo banner khi version trên
  PC cũ hơn version WMS đang phát hành.

## Việc cần tài khoản/quyết định của Vinh

1. Tài khoản Chrome Web Store Developer (phí đăng ký một lần, xác minh
   email/2FA, khai trader/privacy theo yêu cầu hiện hành).
2. Chọn visibility **Unlisted** (ai có link cũng cài được) hoặc
   **Private** (trusted testers/Google Group/domain). Với nhân viên kho,
   Private an toàn hơn nhưng phải quản lý danh sách email/group; Unlisted
   tiện hơn nhưng link phải coi như bí mật nội bộ.
3. Upload package Store, điền listing/privacy theo `STORE-LISTING.md`,
   chờ review. Extension chạm trang Nhanh và dữ liệu đơn hàng nên cần
   khai đúng single purpose + quyền; reviewer có thể yêu cầu tài khoản
   test/hướng dẫn tái hiện.
4. Sau khi có ID Store: điền `NHANH_EXTENSION_STORE_ID/URL`, deploy WMS,
   cho từng PC cài bản Store + Ghép PC một lần, xác nhận heartbeat/job,
   rồi gỡ bản unpacked cũ.

## Đóng gói

```bash
# Ban unpacked phat hanh noi bo (giu manifest key/ID hien tai)
node scripts/package-nhanh-extension.mjs --target unpacked \
  --out ~/workspace/your_files/nhanh-session-linker-v0.4.7.zip

# Ban Web Store thuong (bo manifest key, khong key.pem)
node scripts/package-nhanh-extension.mjs --target store \
  --out /tmp/nhanh-session-linker-store.zip

# Chi lan upload Store dau tien neu co key.pem goc de giu ID
node scripts/package-nhanh-extension.mjs --target store --first-upload \
  --key-pem /duong/dan/rieng/key.pem --out /tmp/store-first-upload.zip
```

Script in SHA-256 của ZIP. Không commit `key.pem`, ZIP first-upload hay
bất kỳ private key nào.
