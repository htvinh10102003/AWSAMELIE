import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// === BEGIN SHARED AUTH (copied from supabase/functions/_shared/auth.ts + permissions.ts — keep in sync, do not hand-edit) ===
// ============================================================================
// PHAN QUYEN AWSAMELIE — BAN MIRROR TS CHO EDGE FUNCTIONS.
// Mirror byte-identical cua src/lib/permissions.js (frontend). Moi thay doi
// danh muc/goi quyen PHAI sua ca 2 file giong nhau — test
// ~/workspace/test-permissions.cjs se assert parity (set + thu tu PERMISSIONS).
// (2026-12-09: da go tinh nang khoa — page.feature_locks +
// feature_locks.manage + canAccessLockedPage da xoa; dong bo them
// orders.create sang mirror vi frontend co tu 09/12 ma mirror chua co.)
//
// NOTE TRIỂN KHAI (Dashboard single-file deploys): cac edge function deploy
// len Supabase Dashboard duoi dang 1 file don le, khong kem duoc _shared.
// Vi vay _shared/* o day la SOURCE CHUAN; khi deploy 1 edge len Dashboard,
// copy nguyen van noi dung file nay (va _shared/auth.ts neu edge do dung)
// vao dau file edge do. Khong sua logic khi copy — chi doi import thanh
// code noi bo.
// ============================================================================

export const SUPER_OWNER_EMAIL = 'contact.hotavinh@gmail.com';

export const ROLE_OWNER = 'owner';
export const ROLE_MANAGER = 'manager';
export const ROLE_SUPER_ADMIN = 'super_admin';
export const ROLE_ADMIN = 'admin';
export const ROLE_USER = 'user';

export const ROLES: string[] = [ROLE_OWNER, ROLE_MANAGER, ROLE_SUPER_ADMIN, ROLE_ADMIN, ROLE_USER];

export type AppUser = {
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
};

export function roleLabel(role: string): string {
  if (role === ROLE_OWNER) return 'Owner';
  if (role === ROLE_MANAGER) return 'Manager';
  if (role === ROLE_SUPER_ADMIN) return 'Super Admin';
  if (role === ROLE_ADMIN) return 'Admin';
  if (role === ROLE_USER) return 'Staff';
  return 'Chưa cấp quyền';
}

export type PermissionEntry = { id: string; group: string; label: string };

// THU TU PHAI Y HET src/lib/permissions.js — test parity se so sanh.
export const PERMISSIONS: PermissionEntry[] = [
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

const STAFF_PAGE_IDS: string[] = [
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

const ADMIN_EXTRA_PAGE_IDS: string[] = [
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
const USER_ACTION_IDS: string[] = ['orders.history', 'returns.check', 'returns.process', 'returns.nhanh_session_manage'];

const ADMIN_EXTRA_ACTION_IDS: string[] = ['users.create', 'config.edit', 'sync.trigger', 'sheets.scan', 'inventory.sync', 'kpi.manage', 'kpi.enter', 'webhook.retry', 'complaints.video_upload', 'users.view', 'settings.restock_report', 'settings.netpost', 'admin.db_view'];

const OWNER_ONLY_IDS: string[] = ['owner.change_owner', 'owner.grant_owner_manager', 'owner.view_rotate_secrets'];

// Quyền chỉ cấp lẻ theo từng tài khoản (Owner tick trong màn Phân quyền),
// KHÔNG nằm trong gói mặc định của bất kỳ vai trò nào (kể cả Manager).
const PER_ACCOUNT_ONLY_IDS: string[] = ['page.print_orders.bao_cao_dac_biet', 'orders.create', 'admin.db_cleanup', 'orders.print_sort_product', 'orders.print_insert_location', 'products.view_cost', 'admin.zalo_bot', 'admin.maintenance_recovery', 'bot.connect', 'bot.reset_owner', 'bot.ai_config', 'bot.ai_keys', 'bot.permissions', 'bot.data_sources', 'bot.reports', 'bot.telegram', 'admin.webhook_view'];

const ALL_PERMISSION_IDS: string[] = PERMISSIONS.map((p) => p.id);

export const ROLE_PACKAGES: Record<string, string[]> = {
  [ROLE_OWNER]: ['*'],
  [ROLE_MANAGER]: ALL_PERMISSION_IDS.filter(
    (id) => !OWNER_ONLY_IDS.includes(id) && !PER_ACCOUNT_ONLY_IDS.includes(id) && id !== 'users.manage_roles',
  ),
  [ROLE_SUPER_ADMIN]: [
    ...STAFF_PAGE_IDS, ...ADMIN_EXTRA_PAGE_IDS,
    ...USER_ACTION_IDS, ...ADMIN_EXTRA_ACTION_IDS,
    'config.edit_sensitive',
  ],
  [ROLE_ADMIN]: [
    ...STAFF_PAGE_IDS, ...ADMIN_EXTRA_PAGE_IDS,
    ...USER_ACTION_IDS, ...ADMIN_EXTRA_ACTION_IDS,
  ],
  [ROLE_USER]: [...STAFF_PAGE_IDS, ...USER_ACTION_IDS],
};

// CHI doc app_metadata (+ email). Khong bao gio doc user_metadata o day.
export function getRole(user: AppUser | null | undefined): string | null {
  const role = user?.app_metadata?.['role'];
  if (typeof role === 'string' && ROLES.includes(role)) return role;
  return null;
}

export function getExtraGrants(user: AppUser | null | undefined): string[] {
  const perms = user?.app_metadata?.['permissions'];
  if (!Array.isArray(perms)) return [];
  return [...new Set(perms.filter((p): p is string => typeof p === 'string' && ALL_PERMISSION_IDS.includes(p)))];
}

// Quyen BI TAT rieng theo tai khoan (app_metadata.revoked_permissions).
// Tat thang cap: quyen nao vua co (goi vai tro / quyen le) vua bi tat thi
// coi nhu KHONG CO. Gan theo tai khoan, doi vai tro van giu nguyen.
// Owner mien tat — effectivePermissions tra full catalog cho Owner.
export function getRevokedPermissions(user: AppUser | null | undefined): string[] {
  const revoked = user?.app_metadata?.['revoked_permissions'];
  if (!Array.isArray(revoked)) return [];
  return [...new Set(revoked.filter((p): p is string => typeof p === 'string' && ALL_PERMISSION_IDS.includes(p)))];
}

export function isOwnerUser(user: AppUser | null | undefined): boolean {
  if (!user) return false;
  return user.email === SUPER_OWNER_EMAIL || user?.app_metadata?.['role'] === ROLE_OWNER;
}

export function isApprovedAccount(user: AppUser | null | undefined): boolean {
  if (!user) return false;
  if (isOwnerUser(user)) return true;
  const status = user?.app_metadata?.['account_status'];
  if (status !== undefined && status !== 'approved') return false;
  return getRole(user) !== null;
}

export function effectivePermissions(user: AppUser | null | undefined): string[] {
  if (isOwnerUser(user)) return [...ALL_PERMISSION_IDS];
  if (!isApprovedAccount(user)) return [];
  const pkg = ROLE_PACKAGES[getRole(user)] || [];
  const revoked = new Set(getRevokedPermissions(user));
  return [...new Set([...pkg, ...getExtraGrants(user)])].filter((id) => !revoked.has(id));
}

export function hasPermission(user: AppUser | null | undefined, perm: string): boolean {
  if (isOwnerUser(user)) return true;
  return effectivePermissions(user).includes(perm);
}

export function normalizePageId(pageId: string): string {
  if (!pageId) return '';
  return pageId.startsWith('page.') ? pageId : `page.${pageId}`;
}

export function hasPagePermission(user: AppUser | null | undefined, pageId: string): boolean {
  return hasPermission(user, normalizePageId(pageId));
}

// ============================================================================
// AUTH HELPERS DUNG CHUNG CHO EDGE FUNCTIONS (Supabase / Deno).
// - Khong dung API chi co tren Deno, ngoai client Supabase duoc truyen vao
//   (supabaseAdmin) — cac ham chi goi client.auth.getUser / client.from.
// - Cac ham require* tra ve Response loi (401/403) thay vi throw, de edge
//   chi can: const gate = await requirePermission(...); if (gate instanceof
//   Response) return gate;
//
// NOTE TRIỂN KHAI (Dashboard single-file deploys): giong
// _shared/permissions.ts — khi deploy 1 edge len Dashboard duoi dang 1 file
// don le, copy nguyen van noi dung file nay vao dau file edge do (sau
// import serve/createClient) va xoa dong import _shared. Khong sua logic.
// ============================================================================


// Kieu user toi thieu ma cac helper can (khop AppUser ben permissions.ts).
export type EdgeUser = {
  id: string;
  email?: string | null;
  app_metadata?: Record<string, unknown> | null;
};

// Lay IP that cua nguoi goi (de ghi log tu choi). x-forwarded-for co the
// la chuoi "ip1, ip2, ..." — lay phan tu dau tien.
export function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for') || '';
  const first = forwarded.split(',')[0]?.trim();
  if (first) return first;
  return req.headers.get('x-real-ip')?.trim() || '';
}

// Doc JWT Bearer -> user, null khi thieu/sai/het han token.
export async function getUserFromReq(
  req: Request,
  supabaseAdmin: any,
): Promise<EdgeUser | null> {
  try {
    const authHeader = req.headers.get('Authorization') ?? '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user) return null;
    return user as EdgeUser;
  } catch (_e) {
    return null;
  }
}

// Ghi log tu choi quyen (best-effort — khong bao gio throw, khong bao gio
// lam hong request chinh). Bang admin_action_logs phai co san (da co tu
// truoc trong du an).
export async function logDenied(
  client: any,
  opts: { user: EdgeUser | null; action: string; ip?: string; detail?: string },
): Promise<void> {
  try {
    await client.from('admin_action_logs').insert({
      user_id: opts.user?.id ?? null,
      user_email: opts.user?.email ?? null,
      action: opts.action,
      target_type: 'permission',
      details: { action: opts.action, ip: opts.ip || '', detail: opts.detail || '' },
      result: 'denied',
    });
  } catch (_e) {
    // Ghi log that bai thi bo qua — quyen da bi tu choi roi.
  }
}

function jsonError(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Tra ve user neu dang nhap hop le, neu khong tra ve Response 401.
// Cach dung: const auth = await requireAuth(req, supabaseAdmin);
//   if (auth instanceof Response) return auth; // 401
//   const user = auth;
export async function requireAuth(
  req: Request,
  supabaseAdmin: any,
): Promise<EdgeUser | Response> {
  const user = await getUserFromReq(req, supabaseAdmin);
  if (!user) return jsonError('Không thể xác thực phiên đăng nhập!', 401);
  return user;
}

// Tra ve user neu co 1 trong cac role liet ke, neu khong tra ve Response
// 401 (chua dang nhap) hoac 403 + logDenied (da dang nhap nhung sai role).
// Owner luon qua (isOwnerUser) — role 'owner' khong can nam trong danh sach.
export async function requireRole(
  req: Request,
  supabaseAdmin: any,
  ...roles: string[]
): Promise<EdgeUser | Response> {
  const user = await getUserFromReq(req, supabaseAdmin);
  if (!user) return jsonError('Không thể xác thực phiên đăng nhập!', 401);
  if (isOwnerUser(user)) return user;
  if (roles.includes(getRole(user))) return user;
  await logDenied(supabaseAdmin, {
    user,
    action: 'require_role',
    ip: getClientIp(req),
    detail: `Can role: ${roles.join(', ')}; co role: ${getRole(user)}`,
  });
  return jsonError('Bạn không có quyền dùng chức năng này!', 403);
}

// Tra ve user neu co DU TAT CA cac quyen liet ke (ALL required — khong
// phai ANY: goi requirePermission(req, c, 'a', 'b') doi ca 'a' VA 'b').
// Thieu 1 quyen cung tra ve Response 403 + logDenied. Owner luon qua
// (co toan bo catalog). Chua dang nhap -> Response 401.
export async function requirePermission(
  req: Request,
  supabaseAdmin: any,
  ...perms: string[]
): Promise<EdgeUser | Response> {
  const user = await getUserFromReq(req, supabaseAdmin);
  if (!user) return jsonError('Không thể xác thực phiên đăng nhập!', 401);
  const missing = perms.filter((p) => !hasPermission(user, p));
  if (missing.length === 0) return user;
  await logDenied(supabaseAdmin, {
    user,
    action: 'require_permission',
    ip: getClientIp(req),
    detail: `Thieu quyen: ${missing.join(', ')}`,
  });
  return jsonError('Bạn không có quyền dùng chức năng này!', 403);
}
// === END SHARED AUTH ===

// Batch 1 (2026-12-07): role/quyen doc tu app_metadata (xem
// ../_shared/permissions.ts) — KHONG doc user_metadata nua. Batch 4:
// injector /tmp/inject-shared.mjs da nhung nguyen van 2 file _shared
// vao dau file nay (khoi BEGIN/END SHARED AUTH) de deploy Dashboard
// dang file don le chay duoc; KHONG sua tay block do.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    // Khởi tạo Supabase Client bằng Service Role quyền lực tuyệt đối
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false } }
    );

    // BƯỚC BẢO MẬT CHÍ MẠNG: Xác thực danh tính của tài khoản đang gọi hàm
    // (Bearer JWT -> user; null khi token sai/het han).
    const reqUser = await getUserFromReq(req, supabaseAdmin);

    if (!reqUser) {
      return new Response(JSON.stringify({ error: 'Không thể xác thực phiên đăng nhập!' }), { status: 401, headers: corsHeaders });
    }

    // Role doc tu app_metadata (chi service_role ghi duoc) — xem
    // _shared/permissions.ts. Manager co users.create nen cung duoc
    // list/create nhu admin.
    const reqRole = getRole(reqUser);
    const isReqAdmin = reqRole === 'admin' || reqRole === 'super_admin' || reqRole === 'manager';
    const isReqOwner = isOwnerUser(reqUser); // Kiểm tra Tài khoản chủ
    const canManageAccounts = hasPermission(reqUser, 'users.manage_accounts');

    const { action, email, password, fullName, role, permissions, revoked_permissions, isOwner, userId, avatarUrl, removeAvatar, filterUserId, filterAction, filterOrderId, logLimit, logOffset, webhookId, sourceUserId, targetUserId } = await req.json();

    // Anh dai dien: chi chap nhan URL public cua bucket Storage `avatars`
    // (xem supabase/20261110_avatars_storage_bucket.sql + src/lib/avatar.js).
    // Khong nhan data URL base64: metadata di kem trong JWT moi request.
    const isValidAvatarUrl = (url: unknown): url is string => {
      if (typeof url !== 'string') return false;
      if (url.length === 0 || url.length > 500) return false;
      if (!url.startsWith('https://')) return false;
      return url.includes('/storage/v1/object/public/avatars/');
    };

    // 0. TU KHOA TAI KHOAN (DevTools guard): bat ky tai khoan dang dang nhap nao
    // cung goi duoc, nhung chi khoa CHINH MINH — khong nhan userId tu client.
    // Tai khoan Chu duoc mien (tu khoa thi khong con ai mo lai duoc).
    if (action === 'self_lock') {
      const OWNER_EMAILS = ['contact.hotavinh@gmail.com', 'contact.hotavinhh@gmail.com'];
      if (isOwnerUser(reqUser) || OWNER_EMAILS.includes(reqUser.email || '')) {
        return new Response(JSON.stringify({ error: 'Tài khoản Chủ không thể tự khóa!' }), { status: 403, headers: corsHeaders });
      }
      // Khoa dang nhap 10 nam (giong action 'ban'); dong thoi ghi dau thu hoi
      // phien de Layout/Mobile da tai khoan ra ngay lap tuc.
      const { error: banErr } = await supabaseAdmin.auth.admin.updateUserById(reqUser.id, { ban_duration: '87600h' });
      if (banErr) throw banErr;
      const { error: upErr } = await supabaseAdmin.from('system_configs').upsert({ key: `session_revoked_${reqUser.id}`, value: new Date().toISOString() }, { onConflict: 'key' });
      if (upErr) console.error('self_lock: khong ghi duoc session_revoked:', upErr.message);
      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Chỉ Admin hoặc Chủ mới được quyền sờ vào cổng này
    if (!isReqAdmin && !isReqOwner) {
      return new Response(JSON.stringify({ error: 'Bạn không có quyền truy cập cổng quản trị!' }), { status: 403, headers: corsHeaders });
    }

    // 1. LẤY DANH SÁCH THÀNH VIÊN
    if (action === 'list') {
      const { data: { users }, error } = await supabaseAdmin.auth.admin.listUsers();
      if (error) throw error;
      return new Response(JSON.stringify({ users }), { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      });
    }

    // 2. MỜI TÀI KHOẢN MỚI BẰNG EMAIL (Admin trở lên — xem gate ở trên).
    // Admin không nhập mật khẩu hộ nữa: Supabase gửi link, nhân viên tự
    // đặt mật khẩu lần đầu. Thứ bậc: owner (5) > manager (4) >
    // super_admin (3) > admin (2) > user (1). Người tạo chỉ được tạo
    // role thấp hơn mình và không bao giờ tạo 'owner'.
    if (action === 'create' || action === 'invite' || action === 'resend_invite') {
      const ROLE_RANK: Record<string, number> = { owner: 5, manager: 4, super_admin: 3, admin: 2, user: 1 };
      const creatorRank = isReqOwner ? 5 : (ROLE_RANK[reqRole || ''] ?? 1);
      const setPasswordUrl = 'https://wms.vinhstudio.io.vn/auth/set-password?mode=invite';

      if (action === 'resend_invite') {
        if (!userId) return new Response(JSON.stringify({ error: 'Thiếu ID tài khoản!' }), { status: 400, headers: corsHeaders });
        const { data: { user: target }, error: targetErr } = await supabaseAdmin.auth.admin.getUserById(userId);
        if (targetErr || !target?.email) return new Response(JSON.stringify({ error: 'Không tìm thấy tài khoản!' }), { status: 404, headers: corsHeaders });
        const targetRank = ROLE_RANK[getRole(target as any) || ''] ?? 99;
        if (targetRank >= creatorRank || isOwnerUser(target as any)) {
          return new Response(JSON.stringify({ error: 'Chỉ được gửi lại lời mời cho tài khoản cấp thấp hơn mình!' }), { status: 403, headers: corsHeaders });
        }
        if ((target as any).email_confirmed_at) {
          return new Response(JSON.stringify({ error: 'Tài khoản đã kích hoạt; hãy dùng Quên mật khẩu nếu cần đặt lại.' }), { status: 409, headers: corsHeaders });
        }
        // inviteUserByEmail không gửi lại chắc chắn cho user đã tồn tại;
        // recovery link cùng dẫn tới màn đặt mật khẩu lần đầu.
        const { error } = await supabaseAdmin.auth.resetPasswordForEmail(target.email, { redirectTo: setPasswordUrl });
        if (error) throw error;
        return new Response(JSON.stringify({ success: true, resent: true }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
      }

      if (avatarUrl !== undefined && !isValidAvatarUrl(avatarUrl)) {
        return new Response(JSON.stringify({ error: 'Đường dẫn ảnh đại diện không hợp lệ!' }), { status: 400, headers: corsHeaders });
      }
      const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
      const cleanName = typeof fullName === 'string' ? fullName.trim() : '';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !cleanName) {
        return new Response(JSON.stringify({ error: 'Vui lòng nhập họ tên và email hợp lệ!' }), { status: 400, headers: corsHeaders });
      }
      const newRole = typeof role === 'string' ? role : 'user';
      const targetRank = ROLE_RANK[newRole];
      if (targetRank === undefined || newRole === 'owner') {
        return new Response(JSON.stringify({ error: 'Vai trò không hợp lệ!' }), { status: 400, headers: corsHeaders });
      }
      if (targetRank >= creatorRank) {
        await logDenied(supabaseAdmin, { user: reqUser, action: 'invite', ip: getClientIp(req), detail: `Moi role ${newRole} (rank ${targetRank}) >= rank cua nguoi tao (${creatorRank})` });
        return new Response(JSON.stringify({ error: 'Chỉ được tạo tài khoản có cấp bậc thấp hơn mình (không được tạo Owner)!' }), { status: 403, headers: corsHeaders });
      }
      const { data: { users: existingUsers }, error: listErr } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      if (listErr) throw listErr;
      if (existingUsers.some((u: any) => String(u.email || '').toLowerCase() === cleanEmail)) {
        return new Response(JSON.stringify({ error: 'Email này đã có tài khoản WMS. Nếu chưa kích hoạt, dùng nút Gửi lại lời mời; nếu đã kích hoạt, dùng Google hoặc Quên mật khẩu.' }), { status: 409, headers: corsHeaders });
      }
      const { data: { user }, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(cleanEmail, {
        data: { full_name: cleanName },
        redirectTo: setPasswordUrl,
      });
      if (error) throw error;
      if (!user) throw new Error('Supabase không trả tài khoản sau khi gửi lời mời.');
      // Ghi role/quyền ngay sau invite. account_status=approved vì admin
      // đã cấp tài khoản; trạng thái chờ kích hoạt suy ra từ
      // email_confirmed_at. Nếu ghi quyền lỗi, xóa user vừa mời để không
      // để lại tài khoản không vai trò có thể đăng nhập.
      const { data: { user: updated }, error: metaErr } = await supabaseAdmin.auth.admin.updateUserById(user.id, {
        app_metadata: { role: newRole, permissions: [], revoked_permissions: [], account_status: 'approved' },
        user_metadata: { full_name: cleanName, ...(avatarUrl !== undefined ? { avatar_url: avatarUrl } : {}) },
      });
      if (metaErr) {
        await supabaseAdmin.auth.admin.deleteUser(user.id).catch(() => {});
        throw metaErr;
      }
      return new Response(JSON.stringify({ success: true, invited: true, user: updated || user }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 3. CẬP NHẬT THÔNG TIN THÀNH VIÊN (tên + ảnh). DOI VAI TRO BI CAM
    // O DAY: role/is_owner trong body -> 400. Doi vai tro/quyen le chi
    // qua action 'set_role_permissions' (chi Owner, xem ben duoi).
    if (action === 'update_info') {
      if (role !== undefined || isOwner !== undefined) {
        return new Response(JSON.stringify({ error: 'Đổi vai trò chỉ qua mục Phân quyền tài khoản (set_role_permissions), không đổi ở đây!' }), { status: 400, headers: corsHeaders });
      }
      const updateData: any = { user_metadata: {} };
      if (fullName) updateData.user_metadata.full_name = fullName.trim();

      // Anh dai dien cho nguoi khac: chi CHU. (Doi anh cua chinh minh thi
      // dung supabase.auth.updateUser truc tiep, khong qua edge nay.)
      // updateUserById gop (merge) user_metadata nen full_name cu van duoc
      // giu nguyen; role/is_owner khong nam o day nua (xem app_metadata).
      if (avatarUrl !== undefined || removeAvatar === true) {
        if (!canManageAccounts) {
          return new Response(JSON.stringify({ error: 'Bạn không có quyền đổi ảnh đại diện cho người khác (cần quyền users.manage_accounts)!' }), { status: 403, headers: corsHeaders });
        }
        if (removeAvatar === true) {
          updateData.user_metadata.avatar_url = null;
        } else if (!isValidAvatarUrl(avatarUrl)) {
          return new Response(JSON.stringify({ error: 'Đường dẫn ảnh đại diện không hợp lệ!' }), { status: 400, headers: corsHeaders });
        } else {
          updateData.user_metadata.avatar_url = avatarUrl;
        }
      }

      const { data: { user }, error } = await supabaseAdmin.auth.admin.updateUserById(userId, updateData);
      if (error) throw error;
      return new Response(JSON.stringify({ success: true, user }), { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      });
    }

    // 4. XÓA TÀI KHOẢN KHỎI HỆ THỐNG (🚨 TUYỆT ĐỐI ÉP CỨNG QUYỀN CHỦ)
    if (action === 'delete') {
      if (!canManageAccounts) {
        return new Response(JSON.stringify({ error: 'Từ chối! Bạn không có quyền xóa thành viên (cần quyền users.manage_accounts)!' }), { status: 403, headers: corsHeaders });
      }
      if (!userId || userId === reqUser.id) {
        return new Response(JSON.stringify({ error: 'Không thể xóa chính tài khoản của mình!' }), { status: 400, headers: corsHeaders });
      }
      const { data: { user: deleteTarget } } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (!deleteTarget) {
        return new Response(JSON.stringify({ error: 'Không tìm thấy tài khoản!' }), { status: 404, headers: corsHeaders });
      }
      if (isOwnerUser(deleteTarget)) {
        return new Response(JSON.stringify({ error: 'Không thể xóa tài khoản Chủ sở hữu!' }), { status: 403, headers: corsHeaders });
      }
      const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), { 
        headers: { ...corsHeaders, 'Content-Type': 'application/json' } 
      });
    }

    const SUPER_OWNER_EMAIL = 'contact.hotavinh@gmail.com';

    // 4b. DOI VAI TRO + QUYEN LE / TAT QUYEN (chi Owner — qua quyen users.manage_roles).
    // Body: { userId, role, permissions[], revoked_permissions[] }. role CHI
    // duoc 1 trong 4 gia tri duoi — KHONG BAO GIO 'owner' qua duong nay
    // (Owner duy nhat la SUPER_OWNER_EMAIL; doi chu chi bang migration
    // tay). Quyen le chi nhan ID co trong catalog, loai owner.* va
    // users.manage_roles. Quyen bi tat (revoked_permissions) cung chi nhan
    // ID co trong catalog; quyen nao vua cap vua tat thi TAT thang (bo
    // khoi quyen le). Tat KHONG ap dung cho Owner — tu choi neu target la
    // Owner. Sau khi luu: ghi session_revoked de tai khoan doi phai dang
    // nhap lai + ghi log admin_action_logs (user_role_change).
    if (action === 'set_role_permissions') {
      const gate = await requirePermission(req, supabaseAdmin, 'users.manage_roles');
      if (gate instanceof Response) return gate;
      if (!userId) {
        return new Response(JSON.stringify({ error: 'Thiếu ID tài khoản!' }), { status: 400, headers: corsHeaders });
      }
      if (userId === reqUser.id) {
        return new Response(JSON.stringify({ error: 'Không thể đổi vai trò của chính mình!' }), { status: 400, headers: corsHeaders });
      }
      const ALLOWED_ROLES = ['manager', 'super_admin', 'admin', 'user'];
      if (typeof role !== 'string' || !ALLOWED_ROLES.includes(role)) {
        return new Response(JSON.stringify({ error: 'Vai trò không hợp lệ (không cấp được Owner qua đây)!' }), { status: 400, headers: corsHeaders });
      }
      if (!Array.isArray(permissions)) {
        return new Response(JSON.stringify({ error: 'permissions phải là một mảng!' }), { status: 400, headers: corsHeaders });
      }
      if (revoked_permissions !== undefined && !Array.isArray(revoked_permissions)) {
        return new Response(JSON.stringify({ error: 'revoked_permissions phải là một mảng!' }), { status: 400, headers: corsHeaders });
      }
      const CATALOG_IDS = new Set(PERMISSIONS.map((p) => p.id));
      const cleanPerms = [...new Set(
        (permissions as unknown[]).filter((p): p is string =>
          typeof p === 'string' && CATALOG_IDS.has(p) && !p.startsWith('owner.') && p !== 'users.manage_roles',
        ),
      )];
      // Quyen bi tat: chi giu ID co trong catalog; vang mat thi [].
      const cleanRevoked = [...new Set(
        ((revoked_permissions ?? []) as unknown[]).filter((p): p is string =>
          typeof p === 'string' && CATALOG_IDS.has(p),
        ),
      )];
      // Tat thang cap: quyen vua cap vua tat thi bo khoi quyen le.
      const revokedSet = new Set(cleanRevoked);
      const finalPerms = cleanPerms.filter((p) => !revokedSet.has(p));
      const { data: { user: target } } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (!target) {
        return new Response(JSON.stringify({ error: 'Không tìm thấy tài khoản!' }), { status: 404, headers: corsHeaders });
      }
      if (target.email === SUPER_OWNER_EMAIL || getRole(target as any) === 'owner') {
        return new Response(JSON.stringify({ error: 'Không thể đổi quyền tài khoản Chủ sở hữu!' }), { status: 400, headers: corsHeaders });
      }
      const oldRole = getRole(target as any);
      const oldMeta = (target as any).user_metadata || {};
      const strippedMeta = { ...oldMeta };
      delete strippedMeta.is_owner;
      delete strippedMeta.role;
      const { data: { user: updated }, error } = await supabaseAdmin.auth.admin.updateUserById(userId, {
        app_metadata: { role, permissions: finalPerms, revoked_permissions: cleanRevoked, account_status: 'approved' },
        user_metadata: strippedMeta,
      });
      if (error) throw error;
      const { error: upErr } = await supabaseAdmin.from('system_configs').upsert({ key: `session_revoked_${userId}`, value: new Date().toISOString() }, { onConflict: 'key' });
      if (upErr) console.error('set_role_permissions: khong ghi duoc session_revoked:', upErr.message);
      const { error: logErr } = await supabaseAdmin.from('admin_action_logs').insert({
        user_id: reqUser.id,
        user_email: reqUser.email || null,
        action: 'user_role_change',
        target_type: 'user',
        target_id: userId,
        details: { target_email: target.email, old_role: oldRole, new_role: role, permissions: finalPerms, revoked_permissions: cleanRevoked },
        result: 'ok',
      });
      if (logErr) console.error('set_role_permissions: khong ghi duoc admin_action_logs:', logErr.message);
      return new Response(JSON.stringify({ success: true, user: updated, saved: { role, permissions: finalPerms, revoked_permissions: cleanRevoked } }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 4c. SAO CHEP QUYEN A -> B (chi Owner qua users.manage_roles):
    // chi sao chep quyen le + quyen bi tat, giu nguyen vai tro cua B,
    // ghi de toan bo. Khong nguon/dich Owner, khong A = B.
    if (action === 'copy_permissions') {
      const gate = await requirePermission(req, supabaseAdmin, 'users.manage_roles');
      if (gate instanceof Response) return gate;
      if (!sourceUserId || !targetUserId) {
        return new Response(JSON.stringify({ error: 'Thiếu tài khoản nguồn hoặc đích!' }), { status: 400, headers: corsHeaders });
      }
      if (sourceUserId === targetUserId) {
        return new Response(JSON.stringify({ error: 'Không sao chép quyền cho chính tài khoản đó!' }), { status: 400, headers: corsHeaders });
      }
      const { data: { user: source } } = await supabaseAdmin.auth.admin.getUserById(sourceUserId);
      const { data: { user: target } } = await supabaseAdmin.auth.admin.getUserById(targetUserId);
      if (!source || !target) {
        return new Response(JSON.stringify({ error: 'Không tìm thấy tài khoản nguồn hoặc đích!' }), { status: 404, headers: corsHeaders });
      }
      const isOwnerAcct = (u: any) => u.email === SUPER_OWNER_EMAIL || getRole(u) === 'owner';
      if (isOwnerAcct(source)) {
        return new Response(JSON.stringify({ error: 'Không sao chép quyền từ tài khoản Owner!' }), { status: 400, headers: corsHeaders });
      }
      if (isOwnerAcct(target)) {
        return new Response(JSON.stringify({ error: 'Không sao chép quyền sang tài khoản Owner!' }), { status: 400, headers: corsHeaders });
      }
      const CATALOG_IDS = new Set(PERMISSIONS.map((p) => p.id));
      const srcMeta = (source as any).app_metadata || {};
      const cleanRevoked = [...new Set((Array.isArray(srcMeta.revoked_permissions) ? srcMeta.revoked_permissions : [])
        .filter((p: unknown) => typeof p === 'string' && CATALOG_IDS.has(p)))];
      const revokedSet = new Set(cleanRevoked);
      const cleanPerms = [...new Set((Array.isArray(srcMeta.permissions) ? srcMeta.permissions : [])
        .filter((p: unknown) => typeof p === 'string' && CATALOG_IDS.has(p) && !p.startsWith('owner.') && p !== 'users.manage_roles' && !revokedSet.has(p)))];
      const targetRole = getRole(target as any);
      const { error } = await supabaseAdmin.auth.admin.updateUserById(targetUserId, {
        app_metadata: { role: targetRole, permissions: cleanPerms, revoked_permissions: cleanRevoked, account_status: 'approved' },
      });
      if (error) throw error;
      const { error: upErr } = await supabaseAdmin.from('system_configs').upsert({ key: `session_revoked_${targetUserId}`, value: new Date().toISOString() }, { onConflict: 'key' });
      if (upErr) console.error('copy_permissions: khong ghi duoc session_revoked:', upErr.message);
      const { error: logErr } = await supabaseAdmin.from('admin_action_logs').insert({
        user_id: reqUser.id, user_email: reqUser.email || null,
        action: 'user_copy_permissions', target_type: 'user', target_id: targetUserId,
        details: { source_email: source.email, target_email: target.email, role_kept: targetRole, permissions: cleanPerms, revoked_permissions: cleanRevoked },
        result: 'ok',
      });
      if (logErr) console.error('copy_permissions: khong ghi duoc admin_action_logs:', logErr.message);
      return new Response(JSON.stringify({ success: true, saved: { role: targetRole, permissions: cleanPerms, revoked_permissions: cleanRevoked } }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 5. CHI TIET TAI KHOAN + KICK + KHOA/MO KHOA + NHAT KY CHUNG.
    // Tat ca chi Owner (app_metadata.role === 'owner' hoac email super
    // owner) — admin/super_admin khong duoc dung, khac voi list/create o
    // tren. Cac guard cu (list/create/delete) giu nguyen, khong sua.
    const requireOwner = () => {
      if (!isReqOwner) {
        return new Response(JSON.stringify({ error: 'Chỉ có Tài khoản Chủ mới được dùng chức năng này!' }), { status: 403, headers: corsHeaders });
      }
      return null;
    };
    const requireManageAccounts = () => {
      if (!canManageAccounts) {
        return new Response(JSON.stringify({ error: 'Bạn không có quyền quản lý tài khoản (cần quyền users.manage_accounts)!' }), { status: 403, headers: corsHeaders });
      }
      return null;
    };
    // Chan thao tac len chinh minh va len tai khoan Chu so huu.
    const guardTarget = async () => {
      if (!userId) return 'Thiếu ID tài khoản!';
      if (userId === reqUser.id) return 'Không thể thao tác lên chính tài khoản của mình!';
      const { data: { user: target } } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (!target) return 'Không tìm thấy tài khoản!';
      if (target.email === SUPER_OWNER_EMAIL) return 'Không thể thao tác lên tài khoản Chủ sở hữu!';
      return null;
    };

    if (action === 'detail') {
      const denied = requireManageAccounts();
      if (denied) return denied;
      const { data: { user: target }, error: uErr } = await supabaseAdmin.auth.admin.getUserById(userId);
      if (uErr || !target) {
        return new Response(JSON.stringify({ error: 'Không tìm thấy tài khoản!' }), { status: 404, headers: corsHeaders });
      }
      const { data: logins } = await supabaseAdmin.from('user_login_history').select('id, signed_in_at, user_email, user_agent').eq('user_id', userId).order('signed_in_at', { ascending: false }).limit(20);
      const { data: devices } = await supabaseAdmin.from('user_presence').select('user_id, device_id, user_email, user_agent, last_seen_at').eq('user_id', userId).order('last_seen_at', { ascending: false }).limit(20);
      const { data: actions } = await supabaseAdmin.from('admin_action_logs').select('id, created_at, action, target_type, target_id, details, result').eq('user_id', userId).order('created_at', { ascending: false }).limit(20);
      return new Response(JSON.stringify({ success: true, user: target, logins: logins || [], devices: devices || [], actions: actions || [] }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (action === 'kick') {
      const denied = requireManageAccounts();
      if (denied) return denied;
      const blocked = await guardTarget();
      if (blocked) {
        return new Response(JSON.stringify({ error: blocked }), { status: 400, headers: corsHeaders });
      }
      // Dung co che session_revoked san co: Layout (desktop) va Mobile
      // kiem tra key nay roi tu dang xuat tai khoan bi kick.
      const { error } = await supabaseAdmin.from('system_configs').upsert({ key: `session_revoked_${userId}`, value: new Date().toISOString() }, { onConflict: 'key' });
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (action === 'ban') {
      const denied = requireManageAccounts();
      if (denied) return denied;
      const blocked = await guardTarget();
      if (blocked) {
        return new Response(JSON.stringify({ error: blocked }), { status: 400, headers: corsHeaders });
      }
      // Khoa dang nhap 10 nam; mo khoa bang action 'unban'.
      const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: '87600h' });
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (action === 'unban') {
      const denied = requireManageAccounts();
      if (denied) return denied;
      const { error } = await supabaseAdmin.auth.admin.updateUserById(userId, { ban_duration: 'none' });
      if (error) throw error;
      return new Response(JSON.stringify({ success: true }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    if (action === 'action_logs') {
      const denied = requireOwner();
      if (denied) return denied;
      let query = supabaseAdmin.from('admin_action_logs').select('id, created_at, user_id, user_email, action, target_type, target_id, details, result', { count: 'exact' }).order('created_at', { ascending: false });
      if (filterUserId) query = query.eq('user_id', filterUserId);
      if (filterAction) query = query.eq('action', filterAction);
      if (filterOrderId) query = query.eq('target_id', String(filterOrderId));
      const limit = Math.min(100, Math.max(1, parseInt(String(logLimit || 50), 10) || 50));
      const offset = Math.max(0, parseInt(String(logOffset || 0), 10) || 0);
      query = query.range(offset, offset + limit - 1);
      const { data, count, error } = await query;
      if (error) throw error;
      return new Response(JSON.stringify({ success: true, logs: data || [], total: count || 0 }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Hộp thư webhook: xem tình trạng + thử lại dòng lỗi. Gate quyền
    // admin.action_logs (Owner luôn qua).
    if (action === 'webhook_status' || action === 'webhook_retry') {
      if (!isReqOwner && !hasPermission(reqUser, 'admin.action_logs')) {
        return new Response(JSON.stringify({ error: 'Bạn không có quyền xem Webhook!' }), { status: 403, headers: corsHeaders });
      }
      if (action === 'webhook_retry') {
        let q = supabaseAdmin.from('webhook_events')
          .update({ status: 'pending', attempts: 0, last_error: null })
          .eq('status', 'failed');
        if (webhookId) q = q.eq('id', webhookId);
        const { data: retried, error: retryErr } = await q.select('id');
        if (retryErr) throw retryErr;
        return new Response(JSON.stringify({ success: true, retried: retried?.length || 0 }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      const counts: Record<string, number> = {};
      for (const st of ['pending', 'processing', 'failed', 'done']) {
        const { count } = await supabaseAdmin.from('webhook_events')
          .select('id', { count: 'exact', head: true }).eq('status', st);
        counts[st] = count || 0;
      }
      const { data: problems } = await supabaseAdmin.from('webhook_events')
        .select('id, event, order_id, status, attempts, last_error, received_at')
        .in('status', ['failed', 'pending', 'processing'])
        .order('received_at', { ascending: false })
        .limit(50);
      const { data: recent } = await supabaseAdmin.from('webhook_events')
        .select('id, event, order_id, status, attempts, received_at, processed_at')
        .order('received_at', { ascending: false })
        .limit(20);
      return new Response(JSON.stringify({ success: true, counts, problems: problems || [], recent: recent || [] }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ error: 'Hành động không hợp lệ!' }), { status: 400, headers: corsHeaders });

  } catch (error: any) {
    return new Response(JSON.stringify({ error: error.message }), { 
      status: 500, headers: corsHeaders 
    });
  }
});