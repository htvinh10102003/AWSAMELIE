// ============================================================================
// PHAN QUYEN AWSAMELIE — NGUON CHAN LY DUY NHAT (FRONTEND).
// Pure module: khong import supabase, khong doc DB — chi tinh toan tren
// user object da co. Moi cho khac (roles.js, FeatureGuard, ProtectedRoute,
// Admin, edge functions) deu phai dung file nay (hoac ban mirror TS
// supabase/functions/_shared/permissions.ts) thay vi tu suy dien.
//
// NGUYEN TAC BAO MAT (Batch 1, 2026-12-07):
// - Role/quyen CHI doc tu `user.app_metadata` (+ email cho Owner). Chi
//   service_role moi ghi duoc app_metadata; user tu sua user_metadata
//   (qua supabase.auth.updateUser) KHONG co tac dung gi o day.
// - `user_metadata.is_owner` / `user_metadata.role` la DI SAN — khong duoc
//   doc de quyet dinh quyen nua (migration 20261207_app_metadata_roles.sql
//   xoa 2 key do khoi user_metadata cua 6 user hien co).
// - RLS VAN TAT theo quyet dinh cua Vinh — file nay chi la lop phan quyen
//   ung dung, khong thay the RLS (se bat o batch sau).
//
// --- DANH MUC QUYEN (PERMISSIONS) — SUY RA TU CODE NHU SAU ---
// Trang (page.*): moi parent/sub trong FEATURES cua
//   src/pages/FeatureLockManager.jsx (12 parent, 44 sub) -> page.<parent>
//   va page.<parent>.<sub>. Them page.admin.view (/admin) vi route nay co
//   trong App.jsx nhung khong nam trong FEATURES (admin_sys chi la parent
//   khoa, khong phai route).
//   (2026-12-09: da XOA tinh nang khoa theo yeu cau cua Vinh — trang
//   /feature-locks, quyen page.feature_locks + feature_locks.manage va
//   cac helper canAccessLockedPage* deu da go; chi con phan quyen tick
//   theo tai khoan.)
// Tac vu (derive tu edge + Admin + Mobile):
// - orders.send/cancel/edit/print: edge nhanh-order-actions chi cho Owner
//   (tru action 'history' duoc mien) — xem index.ts ~330.
// - orders.history: chi doc lich su, edge mien owner-check cho moi user.
// - inventory.receipt.create: edge nhanh-inventory owner-only + trang
//   InventoryReceipt.jsx owner-only.
// - inventory.sync: cung edge nhanh-inventory (owner-only).
// - sheets.scan: edge sync-sheets cho moi user da dang nhap quet (chi xem
//   log day du moi can owner/super_admin).
// - sync.trigger: nut dong bo trong Admin (don / ton / master / hoan);
//   edge sync-nhanh/sync-products/sync-ecom-returns khong co gate rieng.
// - returns.check: KiemTraDonHoan (kiem tra & chot SL don hoan).
// - returns.process: ReturnProcessing + edge process-return (khong gate).
// - users.create: edge manage-users action 'create' chi admin tro len.
// - users.manage_roles: muc "Phan quyen tai khoan" moi trong Admin.jsx,
//   chi Owner (quan ly vai tro + quyen le).
// - config.edit: sua cau hinh chung trong Admin (loc don, uu tien...).
// - config.edit_sensitive: 3 quyen rieng cua super_admin theo comment
//   roles.js cu — link Nhanh.vn, link Google Sheet don in/don di, cai
//   dat in (Admin canEditSensitiveConfig = owner || super_admin).
// - maintenance.toggle: Admin handleToggleMaintenance chi Owner.
// - kpi.manage / kpi.enter: 2 trang KPI deu ProtectedRoute (admin+).
// - complaints.video_upload: /upload-return-videos ProtectedRoute.
// - webhook.retry: /webhook-retry ProtectedRoute.
// - owner.* (3 quyen): CHI co trong goi owner, theo quyet dinh cua Vinh.
//
// --- GOI QUYEN (ROLE_PACKAGES) ---
// - owner: ['*'] (toan bo).
// - manager: toan bo catalog TRU 3 owner.* va users.manage_roles (theo
//   dinh nghia batch: "Manager gan full tru 3 viec chi Owner"; muc quan
//   ly vai tro/quyen le la UI chi Owner).
// - super_admin: goi admin + config.edit_sensitive (roles.js cu:
//   "admin + 3 quyen rieng"; users.create da co trong goi admin).
// - admin: goi user + page.admin.view + page.admin_sys + toan bo kpi /
//   system_adjust (cac trang ProtectedRoute) + users.create (gate tao
//   tai khoan la admin-or-owner) + config.edit + sync.trigger (nut dong
//   bo trong Admin hien cho admin) + sheets.scan + inventory.sync
//   (Batch 4: nut Quet sheet + Ton kho/Master trong Admin hien cho
//   admin) + kpi.manage + kpi.enter +
//   webhook.retry + complaints.video_upload.
// - user: moi page.* nhan vien dung hang ngay (9 parent: dashboard,
//   print_orders, packing, return_orders, inventory_check,
//   standalone_doi_soat, inventory_report, complaints, standalone_khai_gia
//   + subs) + orders.history + returns.check + returns.process (Batch 4:
//   nhan vien xu ly don hoan hang ngay tren trang xu_ly_don_hoan).
//
// --- PHAN DOAN (JUDGMENT CALLS) — CAN VINH/PARENT CHOT O BATCH SAU ---
// 1. Manager theo cong thuc tren CO ca inventory.receipt.create,
//    maintenance.toggle, orders.send... nhung trang InventoryReceipt
//    trong batch nay VAN giu gate hasPermission (xem InventoryReceipt.jsx).
//    (2026-12-09: gate FeatureLockManager da go cung tinh nang khoa.)
// 2. [DA CHOT BATCH 4] Staff hom nay van quet sheet (sheets.scan),
//    bam dong bo (sync.trigger) va xu ly don hoan (returns.process) qua
//    cac edge khong gate, nhung goi user theo dinh nghia batch CHI co
//    orders.history + returns.check. Khi Batch 2 bat dau enforce tac vu
//    thi can quyet: them 3 quyen nay vao goi user, hay khoa lai.
//    -> Quyet dinh Batch 4 (dua tren gate UI hien tai): 'returns.process'
//    vao goi user (trang xu ly don hoan la trang nhan vien, khong gate
//    role); 'sheets.scan' + 'inventory.sync' vao goi admin (nut nam
//    trong trang Admin, chi admin tro len vao duoc); 'sync.trigger' da
//    co trong goi admin tu Batch 1, khong doi. LUU Y MO: submit
//    ReturnProcessing con tao don hoan 1 phan (type-16) — Vinh quyet
//    ngay 2026-11-03 la DONG don hoan 1 phan khoi app; viec co tach
//    quyen rieng cho partial hay khoa han submit PARTIAL van cho
//    parent/Vinh quyet (khong tach o batch nay).
// 3. orders.send/cancel/edit/print hien bi edge nhanh-order-actions
//    chan o muc Owner (tru 'history'), nen goi admin/super_admin/user
//    khong co 4 quyen nay — dung voi thuc te edge, du UI trang bao cao
//    don hien nut cho moi nguoi.
// ============================================================================

export const SUPER_OWNER_EMAIL = 'contact.hotavinh@gmail.com';

export const ROLE_OWNER = 'owner';
export const ROLE_MANAGER = 'manager';
export const ROLE_SUPER_ADMIN = 'super_admin';
export const ROLE_ADMIN = 'admin';
export const ROLE_USER = 'user';

export const ROLES = [ROLE_OWNER, ROLE_MANAGER, ROLE_SUPER_ADMIN, ROLE_ADMIN, ROLE_USER];

export function roleLabel(role) {
  if (role === ROLE_OWNER) return 'Owner';
  if (role === ROLE_MANAGER) return 'Manager';
  if (role === ROLE_SUPER_ADMIN) return 'Super Admin';
  if (role === ROLE_ADMIN) return 'Admin';
  if (role === ROLE_USER) return 'Staff';
  return 'Chưa cấp quyền';
}

// --- DANH MUC QUYEN ---
// THU TU CO DINH: file TS mirror (supabase/functions/_shared/permissions.ts)
// phai giu Y HET thu tu nay — test parity se so sanh ca set lan thu tu.
export const PERMISSIONS = [
  // --- Nhom 'Trang': page.<parent> + page.<parent>.<sub> ---
  { id: 'page.dashboard', group: 'Trang', label: 'Dashboard' },
  { id: 'page.dashboard.don_di_hang_ngay', group: 'Trang', label: 'Dashboard / Đơn đi hàng ngày' },
  { id: 'page.dashboard.dashboard_don_hoan', group: 'Trang', label: 'Dashboard / SL Đơn hoàn theo ngày' },
  { id: 'page.dashboard.dashboard_kpi', group: 'Trang', label: 'Dashboard / Tổng quan KPI tháng' },
  { id: 'page.dashboard.tra_cuu_luan_chuyen', group: 'Trang', label: 'Dashboard / Tra cứu luân chuyển' },
  { id: 'page.print_orders', group: 'Trang', label: 'Đơn in' },
  { id: 'page.print_orders.bao_cao_don', group: 'Trang', label: 'Đơn in / Đơn có thể in' },
  { id: 'page.print_orders.bao_cao_dac_biet', group: 'Trang', label: 'Đơn in / Báo cáo đặc biệt' },
  { id: 'page.print_orders.check_don', group: 'Trang', label: 'Đơn in / Check đơn' },
  { id: 'page.print_orders.check_hang_giuc_ve', group: 'Trang', label: 'Đơn in / Check hàng giục về' },
  { id: 'page.print_orders.don_da_in', group: 'Trang', label: 'Đơn in / Đơn đã in hôm nay' },
  { id: 'page.print_orders.loc_don_day_ke', group: 'Trang', label: 'Đơn in / Lọc đơn chia theo dãy kệ' },
  { id: 'page.print_orders.chen_vi_tri_awb', group: 'Trang', label: 'Đơn in / Chèn vị trí SP vào AWB' },
  { id: 'page.print_orders.in_don_spx', group: 'Trang', label: 'Đơn in / In Đơn SPX Tự Động' },
  { id: 'page.print_orders.don_da_xoa', group: 'Trang', label: 'Đơn in / Đơn đã xóa' },
  { id: 'page.print_orders.gui_don_san', group: 'Trang', label: 'Đơn in / Gửi đơn sàn' },
  { id: 'page.print_orders.in_bill', group: 'Trang', label: 'Đơn in / In bill tùy chỉnh' },
  { id: 'page.packing', group: 'Trang', label: 'Đóng gói' },
  { id: 'page.packing.dong_goi_don_hang', group: 'Trang', label: 'Đóng gói / Đóng gói đơn hàng' },
  { id: 'page.packing.toc_do_dong_goi_chung', group: 'Trang', label: 'Đóng gói / Đóng gói chung' },
  { id: 'page.packing.toc_do_dong_goi_nhan_su', group: 'Trang', label: 'Đóng gói / Theo nhân sự' },
  { id: 'page.return_orders', group: 'Trang', label: 'Báo cáo đơn hoàn' },
  { id: 'page.return_orders.bao_cao_hoan_tong_hop', group: 'Trang', label: 'Báo cáo đơn hoàn / Tổng hợp đơn hoàn' },
  { id: 'page.return_orders.kiem_tra_don_hoan', group: 'Trang', label: 'Báo cáo đơn hoàn / Kiểm tra & Chốt SL' },
  { id: 'page.return_orders.bao_cao_hoan_chua_nhan', group: 'Trang', label: 'Báo cáo đơn hoàn / Đơn hoàn chưa nhận' },
  { id: 'page.return_orders.tra_hang_hoan_tien', group: 'Trang', label: 'Báo cáo đơn hoàn / Trả hàng hoàn tiền' },
  { id: 'page.return_orders.doi_chieu_hang_loat', group: 'Trang', label: 'Báo cáo đơn hoàn / Đối chiếu hàng loạt' },
  { id: 'page.return_orders.quet_nhan_hang', group: 'Trang', label: 'Báo cáo đơn hoàn / Quét nhận hàng' },
  { id: 'page.return_orders.lich_su_kiem_nhan', group: 'Trang', label: 'Báo cáo đơn hoàn / Lịch sử kiểm nhận' },
  { id: 'page.return_orders.can_check_tay', group: 'Trang', label: 'Báo cáo đơn hoàn / Cần check tay' },
  { id: 'page.return_orders.ban_hang_hoan', group: 'Trang', label: 'Báo cáo đơn hoàn / Xử lý đơn hoàn' },
  { id: 'page.inventory_check', group: 'Trang', label: 'Báo cáo kiểm kê' },
  { id: 'page.inventory_check.thong_ke_kiem_ke', group: 'Trang', label: 'Báo cáo kiểm kê / Báo cáo chung' },
  { id: 'page.inventory_check.danh_sach_kiem_ke', group: 'Trang', label: 'Báo cáo kiểm kê / Danh sách cần kiểm kê' },
  { id: 'page.standalone_doi_soat', group: 'Trang', label: 'Đối soát đơn cuối ngày' },
  { id: 'page.inventory_report', group: 'Trang', label: 'Báo cáo tồn kho' },
  { id: 'page.inventory_report.bao_cao_ton_kho', group: 'Trang', label: 'Báo cáo tồn kho / Tồn kho thực tế' },
  { id: 'page.inventory_report.nhap_xuat_kho', group: 'Trang', label: 'Báo cáo tồn kho / Nhập / Xuất kho' },
  { id: 'page.inventory_report.vi_tri_san_pham', group: 'Trang', label: 'Báo cáo tồn kho / Vị trí sản phẩm' },
  { id: 'page.inventory_report.chi_tiet_san_pham', group: 'Trang', label: 'Báo cáo tồn kho / Chi tiết sản phẩm' },
  { id: 'page.inventory_report.don_thay_doi_ton_kho', group: 'Trang', label: 'Báo cáo tồn kho / Đơn làm thay đổi tồn kho' },
  { id: 'page.complaints', group: 'Trang', label: 'Khiếu nại' },
  { id: 'page.complaints.tong_hop_khieu_nai', group: 'Trang', label: 'Khiếu nại / Tổng hợp đơn khiếu nại' },
  { id: 'page.complaints.video_khieu_nai', group: 'Trang', label: 'Khiếu nại / Video khiếu nại' },
  { id: 'page.standalone_khai_gia', group: 'Trang', label: 'Đơn không khai giá' },
  { id: 'page.admin_sys', group: 'Trang', label: 'Quản trị Hệ thống' },
  { id: 'page.kpi', group: 'Trang', label: 'Quản lý KPI & Lỗi' },
  { id: 'page.kpi.quan_ly_kpi', group: 'Trang', label: 'Quản lý KPI & Lỗi / Cấu hình KPI' },
  { id: 'page.kpi.nhap_lieu_kpi', group: 'Trang', label: 'Quản lý KPI & Lỗi / Nhập liệu hàng ngày' },
  { id: 'page.system_adjust', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh' },
  { id: 'page.system_adjust.cap_nhat_nguoi_dong_goi', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Người đóng gói' },
  { id: 'page.system_adjust.cap_nhat_lich_lam_viec', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Lịch làm việc' },
  { id: 'page.system_adjust.cap_nhat_san_pham', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Hiệu chỉnh sản phẩm' },
  { id: 'page.system_adjust.cap_nhat_so_do_kho', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Sơ đồ Kho hàng' },
  { id: 'page.system_adjust.cap_nhat_day_ke', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Quy ước dãy kệ' },
  { id: 'page.system_adjust.cap_nhat_webhook', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Chạy lại Webhook' },
  { id: 'page.system_adjust.upload_video_hoan', group: 'Trang', label: 'Cập nhật & Hiệu chỉnh / Upload video hàng hoàn' },
  { id: 'page.admin.view', group: 'Trang', label: 'Trang Quản trị hệ thống (/admin)' },
  // --- Nhom 'Tac vu' ---
  { id: 'orders.send', group: 'Tác vụ', label: 'Gửi đơn sang hãng / sàn' },
  { id: 'orders.cancel', group: 'Tác vụ', label: 'Hủy đơn' },
  { id: 'orders.edit', group: 'Tác vụ', label: 'Sửa đơn' },
  { id: 'orders.create', group: 'Tác vụ', label: 'Tạo đơn hàng' },
  { id: 'orders.print', group: 'Tác vụ', label: 'In đơn / nhãn' },
  { id: 'orders.print_sort_product', group: 'Tác vụ', label: 'Sắp xếp in theo sản phẩm (gom mẫu/màu/size)' },
  { id: 'orders.print_insert_location', group: 'Tác vụ', label: 'In đơn chèn vị trí (nhãn sàn)' },
  { id: 'orders.history', group: 'Tác vụ', label: 'Xem lịch sử thao tác đơn (chỉ đọc)' },
  { id: 'inventory.receipt.create', group: 'Tác vụ', label: 'Tạo phiếu Nhập / Xuất kho' },
  { id: 'inventory.sync', group: 'Tác vụ', label: 'Đồng bộ tồn kho (Nhanh)' },
  { id: 'sheets.scan', group: 'Tác vụ', label: 'Quét Google Sheet đơn in / đơn đi' },
  { id: 'sync.trigger', group: 'Tác vụ', label: 'Chạy đồng bộ (đơn / tồn / master / hoàn)' },
  { id: 'returns.check', group: 'Tác vụ', label: 'Kiểm tra & chốt SL đơn hoàn' },
  { id: 'returns.process', group: 'Tác vụ', label: 'Xử lý đơn hoàn' },
  { id: 'returns.restricted_manage', group: 'Tác vụ', label: 'Quản lý danh sách Đơn hạn chế (thêm / sửa / gỡ)' },
  { id: 'returns.restricted_override', group: 'Tác vụ', label: 'Xác nhận ngoại lệ Đơn hạn chế khi bắn hoàn' },
  { id: 'returns.nhanh_session_manage', group: 'Tác vụ', label: 'Liên kết / kiểm tra / thu hồi phiên Nhanh của chính mình' },
  { id: 'returns.handover_mapping_manage', group: 'Tác vụ', label: 'Cấu hình mapping biên bản hàng hoàn' },
  { id: 'returns.job_retry', group: 'Tác vụ', label: 'Thử lại job tick hàng hoàn' },
  { id: 'users.create', group: 'Tác vụ', label: 'Tạo tài khoản mới' },
  { id: 'users.manage_roles', group: 'Tác vụ', label: 'Quản lý vai trò & quyền lẻ (chỉ Owner)' },
  { id: 'config.edit', group: 'Tác vụ', label: 'Sửa cấu hình chung' },
  { id: 'config.edit_sensitive', group: 'Tác vụ', label: 'Sửa cấu hình nhạy cảm (link Nhanh / Sheet / cài đặt in)' },
  { id: 'maintenance.toggle', group: 'Tác vụ', label: 'Bật / tắt chế độ bảo trì' },
  { id: 'kpi.manage', group: 'Tác vụ', label: 'Cấu hình KPI' },
  { id: 'kpi.enter', group: 'Tác vụ', label: 'Nhập liệu KPI hàng ngày' },
  { id: 'complaints.video_upload', group: 'Tác vụ', label: 'Upload video khiếu nại / hàng hoàn' },
  { id: 'webhook.retry', group: 'Tác vụ', label: 'Chạy lại Webhook' },
  { id: 'returns.sync', group: 'Tác vụ', label: 'Kéo đơn Trả hàng hoàn tiền (đồng bộ đơn hoàn)' },
  { id: 'admin.db_cleanup', group: 'Tác vụ', label: 'Dọn dẹp Database (xóa dữ liệu cũ)' },
  { id: 'admin.themes', group: 'Tác vụ', label: 'Cài đặt giao diện Tết / Giáng sinh' },
  { id: 'admin.action_logs', group: 'Tác vụ', label: 'Xem Nhật ký thao tác (Admin)' },
  { id: 'admin.notifications', group: 'Tác vụ', label: 'Cài đặt thông báo (Admin)' },
  { id: 'orders.overdue_history', group: 'Tác vụ', label: 'Xem lịch sử đơn quá hạn (log đơn trễ hạn)' },
  { id: 'webhook.refresh_missing', group: 'Tác vụ', label: 'Cập nhật lại đơn miss mã vận đơn / webhook đơn hoàn' },
  { id: 'orders.send_history', group: 'Tác vụ', label: 'Xem lịch sử gửi đơn sang hãng' },
  { id: 'returns.unreceived_manage', group: 'Tác vụ', label: 'Tick / sửa đơn hoàn chưa nhận' },
  { id: 'returns.bulk_reconcile', group: 'Tác vụ', label: 'Đối chiếu hàng loạt (hoàn chưa nhận)' },
  { id: 'users.manage_accounts', group: 'Tác vụ', label: 'Quản lý tài khoản (sửa / xóa / khóa / đá ra)' },
  { id: 'products.view_cost', group: 'Tác vụ', label: 'Xem giá nhập / giá vốn sản phẩm' },
  { id: 'returns.check_delete', group: 'Tác vụ', label: 'Xóa biên bản kiểm tra hoàn / xem toàn bộ lịch sử phiên' },
  { id: 'admin.zalo_bot', group: 'Tác vụ', label: 'Xem cài đặt bot Zalo & trợ lý AI (chỉ xem)' },
  { id: 'admin.maintenance_recovery', group: 'Tác vụ', label: 'Tạo mã khôi phục bảo trì' },
  { id: 'bot.connect', group: 'Tác vụ', label: 'Kết nối bot Zalo (mã bot / nhóm / gửi tin thử)' },
  { id: 'bot.reset_owner', group: 'Tác vụ', label: 'Đặt lại chủ bot Zalo' },
  { id: 'bot.ai_config', group: 'Tác vụ', label: 'Cấu hình trợ lý AI bot Zalo' },
  { id: 'bot.ai_keys', group: 'Tác vụ', label: 'Khóa API AI của bot Zalo' },
  { id: 'bot.permissions', group: 'Tác vụ', label: 'Quyền & thành viên bot Zalo' },
  { id: 'bot.data_sources', group: 'Tác vụ', label: 'Nguồn dữ liệu bot Zalo (Google Sheet)' },
  { id: 'bot.reports', group: 'Tác vụ', label: 'Báo cáo tự động bot Zalo' },
  { id: 'bot.telegram', group: 'Tác vụ', label: 'Bot Telegram (bật / tắt)' },
  { id: 'settings.restock_report', group: 'Tác vụ', label: 'Cài đặt báo cáo hàng về / đặt hàng' },
  { id: 'settings.netpost', group: 'Tác vụ', label: 'Cài đặt Netpost' },
  { id: 'admin.webhook_view', group: 'Tác vụ', label: 'Xem trạng thái Webhook (Admin)' },
  { id: 'admin.db_view', group: 'Tác vụ', label: 'Xem thông tin Database (Admin)' },
  { id: 'users.view', group: 'Tác vụ', label: 'Xem danh sách tài khoản' },
  { id: 'owner.change_owner', group: 'Tác vụ', label: 'Owner: Đổi chủ sở hữu' },
  { id: 'owner.grant_owner_manager', group: 'Tác vụ', label: 'Owner: Cấp / thu hồi vai trò Owner & Manager' },
  { id: 'owner.view_rotate_secrets', group: 'Tác vụ', label: 'Owner: Xem / xoay secret Nhanh.vn' },
];

// --- GOI QUYEN THEO VAI TRO ---
// Trang nhan vien dung hang ngay (9 parent + subs). Cac trang con lai
// (admin_sys, kpi, system_adjust + page.admin.view) nam ngoai goi user
// vi bi ProtectedRoute chan.
const STAFF_PAGE_IDS = [
  'page.dashboard', 'page.dashboard.don_di_hang_ngay', 'page.dashboard.dashboard_don_hoan',
  'page.dashboard.dashboard_kpi', 'page.dashboard.tra_cuu_luan_chuyen',
  'page.print_orders', 'page.print_orders.bao_cao_don', 'page.print_orders.check_don',
  'page.print_orders.check_hang_giuc_ve', 'page.print_orders.don_da_in',
  'page.print_orders.loc_don_day_ke', 'page.print_orders.chen_vi_tri_awb',
  'page.print_orders.in_don_spx', 'page.print_orders.don_da_xoa',
  'page.print_orders.gui_don_san', 'page.print_orders.in_bill',
  'page.packing', 'page.packing.dong_goi_don_hang', 'page.packing.toc_do_dong_goi_chung',
  'page.packing.toc_do_dong_goi_nhan_su',
  'page.return_orders', 'page.return_orders.bao_cao_hoan_tong_hop',
  'page.return_orders.kiem_tra_don_hoan',
  'page.return_orders.bao_cao_hoan_chua_nhan', 'page.return_orders.tra_hang_hoan_tien',
  'page.return_orders.doi_chieu_hang_loat', 'page.return_orders.quet_nhan_hang',
  'page.return_orders.lich_su_kiem_nhan', 'page.return_orders.can_check_tay',
  'page.return_orders.ban_hang_hoan',
  'page.inventory_check', 'page.inventory_check.thong_ke_kiem_ke',
  'page.inventory_check.danh_sach_kiem_ke',
  'page.standalone_doi_soat',
  'page.inventory_report', 'page.inventory_report.bao_cao_ton_kho',
  'page.inventory_report.nhap_xuat_kho', 'page.inventory_report.vi_tri_san_pham',
  'page.inventory_report.chi_tiet_san_pham', 'page.inventory_report.don_thay_doi_ton_kho',
  'page.complaints', 'page.complaints.tong_hop_khieu_nai', 'page.complaints.video_khieu_nai',
  'page.standalone_khai_gia',
];

// Trang/tac vu chi admin tro len (ProtectedRoute trong App.jsx).
const ADMIN_EXTRA_PAGE_IDS = [
  'page.admin.view', 'page.admin_sys',
  'page.kpi', 'page.kpi.quan_ly_kpi', 'page.kpi.nhap_lieu_kpi',
  'page.system_adjust', 'page.system_adjust.cap_nhat_nguoi_dong_goi',
  'page.system_adjust.cap_nhat_lich_lam_viec', 'page.system_adjust.cap_nhat_san_pham',
  'page.system_adjust.cap_nhat_so_do_kho', 'page.system_adjust.cap_nhat_day_ke',
  'page.system_adjust.cap_nhat_webhook', 'page.system_adjust.upload_video_hoan',
];

// returns.nhanh_session_manage trong goi Staff (Admin/SuperAdmin ke thua qua
// USER_ACTION_IDS): chi quan ly phien Nhanh CUA CHINH MINH. 4 quyen con lai
// (restricted_manage/override, handover_mapping_manage, job_retry) mac dinh
// chi Manager (cong thuc gan-full) + Owner; cap le/thu hoi le theo tai khoan.
const USER_ACTION_IDS = ['orders.history', 'returns.check', 'returns.process', 'returns.nhanh_session_manage'];

const ADMIN_EXTRA_ACTION_IDS = [
  'users.create', 'config.edit', 'sync.trigger',
  'sheets.scan', 'inventory.sync',
  'kpi.manage', 'kpi.enter', 'webhook.retry', 'complaints.video_upload',
  // v2 (19/12/2026): xem tai khoan / cai dat bao cao hang ve / Netpost /
  // thong tin DB nam trong goi admin (super_admin + manager ke thua).
  'users.view', 'settings.restock_report', 'settings.netpost', 'admin.db_view',
];

const OWNER_ONLY_IDS = ['owner.change_owner', 'owner.grant_owner_manager', 'owner.view_rotate_secrets'];

// Quyền chỉ cấp lẻ theo từng tài khoản (Owner tick trong màn Phân quyền),
// KHÔNG nằm trong gói mặc định của bất kỳ vai trò nào (kể cả Manager).
// v2 (19/12/2026): 9 quyen bot.* chi cap le theo tai khoan (khong nam
// trong goi manager); admin.zalo_bot tu nay chi la quyen XEM. admin.webhook_view
// cung khong mac dinh — migration 20261219_admin_permissions_v2.sql cap le cho
// nguoi dang co admin.action_logs.
const PER_ACCOUNT_ONLY_IDS = ['page.print_orders.bao_cao_dac_biet', 'orders.create', 'admin.db_cleanup', 'orders.print_sort_product', 'orders.print_insert_location', 'products.view_cost', 'admin.zalo_bot', 'admin.maintenance_recovery', 'bot.connect', 'bot.reset_owner', 'bot.ai_config', 'bot.ai_keys', 'bot.permissions', 'bot.data_sources', 'bot.reports', 'bot.telegram', 'admin.webhook_view'];

const ALL_PERMISSION_IDS = PERMISSIONS.map((p) => p.id);

export const ROLE_PACKAGES = {
  // Owner: toan bo (ky hieu '*' — effectivePermissions giai ra full catalog).
  [ROLE_OWNER]: ['*'],
  // Manager: gan full — tru 3 owner.* va users.manage_roles (UI quan ly
  // vai tro/quyen le chi Owner). Xem phan doan 1 o header.
  [ROLE_MANAGER]: ALL_PERMISSION_IDS.filter(
    (id) => !OWNER_ONLY_IDS.includes(id) && !PER_ACCOUNT_ONLY_IDS.includes(id) && id !== 'users.manage_roles',
  ),
  // Super Admin: goi admin + config.edit_sensitive.
  [ROLE_SUPER_ADMIN]: [
    ...STAFF_PAGE_IDS, ...ADMIN_EXTRA_PAGE_IDS,
    ...USER_ACTION_IDS, ...ADMIN_EXTRA_ACTION_IDS,
    'config.edit_sensitive',
  ],
  // Admin: goi user + trang/tac vu admin (xem header).
  [ROLE_ADMIN]: [
    ...STAFF_PAGE_IDS, ...ADMIN_EXTRA_PAGE_IDS,
    ...USER_ACTION_IDS, ...ADMIN_EXTRA_ACTION_IDS,
  ],
  // Staff: trang hang ngay + 3 tac vu (Batch 4: them returns.process).
  [ROLE_USER]: [...STAFF_PAGE_IDS, ...USER_ACTION_IDS],
};

// --- HELPERS (pure) ---
// CHI doc app_metadata (+ email). Khong bao gio doc user_metadata o day.

export function getRole(user) {
  const role = user?.app_metadata?.role;
  if (ROLES.includes(role)) return role;
  return null;
}

export function getExtraGrants(user) {
  const perms = user?.app_metadata?.permissions;
  if (!Array.isArray(perms)) return [];
  // Chi giu cac ID co trong catalog (quyen la thi bo qua, tranh rac).
  return [...new Set(perms.filter((p) => typeof p === 'string' && ALL_PERMISSION_IDS.includes(p)))];
}

// Quyen BI TAT rieng theo tai khoan (app_metadata.revoked_permissions).
// Tat thang cap: quyen nao vua co (goi vai tro / quyen le) vua bi tat thi
// coi nhu KHONG CO. Gan theo tai khoan, doi vai tro van giu nguyen.
// Owner mien tat — effectivePermissions tra full catalog cho Owner.
export function getRevokedPermissions(user) {
  const revoked = user?.app_metadata?.revoked_permissions;
  if (!Array.isArray(revoked)) return [];
  return [...new Set(revoked.filter((p) => typeof p === 'string' && ALL_PERMISSION_IDS.includes(p)))];
}

export function isOwnerUser(user) {
  if (!user) return false;
  return user.email === SUPER_OWNER_EMAIL || user?.app_metadata?.role === ROLE_OWNER;
}

export function isApprovedAccount(user) {
  if (!user) return false;
  if (isOwnerUser(user)) return true;
  const status = user?.app_metadata?.account_status;
  if (status !== undefined && status !== 'approved') return false;
  return getRole(user) !== null;
}

export function effectivePermissions(user) {
  if (isOwnerUser(user)) return [...ALL_PERMISSION_IDS];
  if (!isApprovedAccount(user)) return [];
  const pkg = ROLE_PACKAGES[getRole(user)] || [];
  const revoked = new Set(getRevokedPermissions(user));
  return [...new Set([...pkg, ...getExtraGrants(user)])].filter((id) => !revoked.has(id));
}

export function hasPermission(user, perm) {
  if (isOwnerUser(user)) return true;
  return effectivePermissions(user).includes(perm);
}

// pageId: 'page.dashboard' / 'page.dashboard.don_di_hang_ngay', hoac dang
// rut gon 'dashboard' / 'dashboard.don_di_hang_ngay' (tu dong them 'page.').
export function normalizePageId(pageId) {
  if (!pageId) return '';
  return String(pageId).startsWith('page.') ? String(pageId) : `page.${pageId}`;
}

export function hasPagePermission(user, pageId) {
  return hasPermission(user, normalizePageId(pageId));
}

// Quyet dinh gate quyen trang cho 1 route (dung chung FeatureGuard,
// ProtectedRoute va loc menu Layout) — pure, test duoc.
// - allowPermissions (mang, bat ky 1 la du) thang pageId mac dinh.
//   Dung cho route mo duoc bang 1 trong nhieu quyen (vd /order-report:
//   co 1 trong 2 quyen bao cao la vao duoc).
// - pageId khong co trong catalog -> fail-open (route chua map quyen thi
//   khong chan, tranh khoa nham trang moi them sau nay).
// - Owner luon qua (hasPermission tra true cho Owner).
export function canAccessRoute(user, pageId, allowPermissions) {
  // Khong co user (het phien) thi chan — fail-closed o diem gate. Cac
  // cho goi deu co user that (getUser / session); Layout tu xu ly
  // truong hop chua co user o loc menu (fail-open UI, gate se chan).
  if (!user) return false;
  if (isOwnerUser(user)) return true;
  if (!isApprovedAccount(user)) return false;
  return canAccessRouteFromPermissions(effectivePermissions(user), false, pageId, allowPermissions);
}

// Ban list cua canAccessRoute: quyet dinh tu 1 danh sach ID quyen
// thuong (vd doc tu cache localStorage) thay vi user object — pure,
// test duoc. ID la ngoai catalog bi loai (cache bi sua them ID la thi
// khong co tac dung); ID trong catalog bi sua them thi qua duoc gate
// cache cho toi khi background revalidation sua lai (xem FeatureGuard).
// Owner luon qua.
export function canAccessRouteFromPermissions(permissionIds, isOwner, pageId, allowPermissions) {
  if (isOwner === true) return true;
  const set = new Set(
    (Array.isArray(permissionIds) ? permissionIds : []).filter(
      (p) => typeof p === 'string' && ALL_PERMISSION_IDS.includes(p),
    ),
  );
  if (Array.isArray(allowPermissions) && allowPermissions.length > 0) {
    return allowPermissions.some((id) => set.has(id));
  }
  if (!pageId) return true;
  const id = normalizePageId(pageId);
  if (!ALL_PERMISSION_IDS.includes(id)) return true;
  return set.has(id);
}
