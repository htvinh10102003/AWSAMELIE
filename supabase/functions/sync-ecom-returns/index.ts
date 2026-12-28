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
  { id: 'page.return_orders.xu_ly_don_hoan', group: 'Trang', label: 'Báo cáo đơn hoàn / Xử lý Đơn hoàn' },
  { id: 'page.return_orders.kiem_tra_don_hoan', group: 'Trang', label: 'Báo cáo đơn hoàn / Kiểm tra & Chốt SL' },
  { id: 'page.return_orders.bao_cao_hoan_chua_nhan', group: 'Trang', label: 'Báo cáo đơn hoàn / Đơn hoàn chưa nhận' },
  { id: 'page.return_orders.tra_hang_hoan_tien', group: 'Trang', label: 'Báo cáo đơn hoàn / Trả hàng hoàn tiền' },
  { id: 'page.return_orders.doi_chieu_hang_loat', group: 'Trang', label: 'Báo cáo đơn hoàn / Đối chiếu hàng loạt' },
  { id: 'page.return_orders.quet_nhan_hang', group: 'Trang', label: 'Báo cáo đơn hoàn / Quét nhận hàng' },
  { id: 'page.return_orders.lich_su_kiem_nhan', group: 'Trang', label: 'Báo cáo đơn hoàn / Lịch sử kiểm nhận' },
  { id: 'page.return_orders.can_check_tay', group: 'Trang', label: 'Báo cáo đơn hoàn / Cần check tay' },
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
  'page.return_orders.xu_ly_don_hoan', 'page.return_orders.kiem_tra_don_hoan',
  'page.return_orders.bao_cao_hoan_chua_nhan', 'page.return_orders.tra_hang_hoan_tien',
  'page.return_orders.doi_chieu_hang_loat', 'page.return_orders.quet_nhan_hang',
  'page.return_orders.lich_su_kiem_nhan', 'page.return_orders.can_check_tay',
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

const USER_ACTION_IDS: string[] = ['orders.history', 'returns.check', 'returns.process'];

const ADMIN_EXTRA_ACTION_IDS: string[] = ['users.create', 'config.edit', 'sync.trigger', 'sheets.scan', 'inventory.sync', 'kpi.manage', 'kpi.enter', 'webhook.retry', 'complaints.video_upload'];

const OWNER_ONLY_IDS: string[] = ['owner.change_owner', 'owner.grant_owner_manager', 'owner.view_rotate_secrets'];

// Quyền chỉ cấp lẻ theo từng tài khoản (Owner tick trong màn Phân quyền),
// KHÔNG nằm trong gói mặc định của bất kỳ vai trò nào (kể cả Manager).
const PER_ACCOUNT_ONLY_IDS: string[] = ['page.print_orders.bao_cao_dac_biet', 'orders.create', 'admin.db_cleanup', 'orders.print_sort_product', 'orders.print_insert_location', 'products.view_cost'];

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


const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

// Gate 401/403 tra ve kem CORS headers de frontend doc duoc loi.
const withCors = async (r: Response) =>
  new Response(await r.text(), { status: r.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// 3 sàn Nhanh hỗ trợ cho API ecom/return (docs developers.nhanh.group/pos/ecom/return).
// ID này là "ID các sàn trên Nhanh.vn" (filters.appId), KHÔNG phải appId của mình.
const PLATFORMS: Record<number, string> = {
  8195: 'Shopee',
  8855: 'TikTok',
  8142: 'Lazada',
};

// Nhanh trả messages dạng string HOẶC array — lấy an toàn, không lấy [0] của string
// (lỗi từng gặp ở sync-nhanh: message string bị cắt còn 1 ký tự).
function nhanhMessage(result: any): string {
  const m = result?.messages;
  if (Array.isArray(m)) return m.join(', ');
  if (typeof m === 'string') return m;
  if (result?.errorCode) return String(result.errorCode);
  return 'Lỗi không rõ từ Nhanh';
}

function epochToIso(value: any): string | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (isNaN(n)) return null;
  const d = new Date(n * 1000);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function str(value: any): string | null {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    let body: any = {};
    try { body = await req.json(); } catch (_e) { body = {}; }

    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

    // Batch 2 (2026-12-07): 2 duong vao hop le (OR):
    //  (a) nguoi dung dang nhap co quyen sync.trigger (nut dong bo trong
    //      Admin / trang Tra hang hoan tien), hoac
    //  (b) cron goi kem header x-cron-secret == Edge Secret CRON_SECRET.
    // CRON_SECRET trong/trong thi duong (b) tat (fail closed) — chi con
    // duong JWT. Truoc day khong co gate, anon key cung upsert duoc
    // ecom_return_orders.
    // LUU Y: khong tim thay job pg_cron nao trong repo SQL goi edge nay
    // (chi co job SQL thuan snapshot-overdue / backfill-partial-returns)
    // — lich chay hien tai neu co la bo hen gio ngoai repo; ben do phai
    // gui x-cron-secret thi moi chay duoc sau khi deploy.
    const cronSecret = Deno.env.get('CRON_SECRET') || '';
    const cronHeader = (req.headers.get('x-cron-secret') || '').trim();
    const cronOk = Boolean(cronSecret) && Boolean(cronHeader) && cronHeader === cronSecret;
    if (!cronOk) {
      // 2026-12-12: them quyen le returns.sync (keo don Tra hang hoan
      // tien) — co 1 trong 2 quyen la du (OR). requirePermission doi
      // DU cac quyen truyen vao nen phai thu tung quyen.
      const gate = await requirePermission(req, supabase, 'sync.trigger');
      if (gate instanceof Response) {
        const gate2 = await requirePermission(req, supabase, 'returns.sync');
        if (gate2 instanceof Response) return withCors(gate2);
      }
    }

    // 1. Lấy cấu hình từ system_configs (giống sync-nhanh)
    const { data: configs, error: configError } = await supabase
      .from('system_configs')
      .select('key, value')
      .in('key', ['nhanh_app_id', 'nhanh_business_id', 'nhanh_access_token']);

    if (configError) throw new Error('Lỗi đọc bảng cấu hình: ' + configError.message);

    const configMap: Record<string, string> = {};
    configs?.forEach((c) => (configMap[c.key] = c.value));

    if (!configMap['nhanh_app_id'] || !configMap['nhanh_access_token']) {
      throw new Error('Thiếu nhanh_app_id hoặc nhanh_access_token trong system_configs!');
    }

    const appId = configMap['nhanh_app_id'];
    const businessId = configMap['nhanh_business_id'] || '';
    const accessToken = configMap['nhanh_access_token'];

    // 2. Sàn cần đồng bộ: Admin gửi { platformId } cho từng sàn;
    // cron hoặc gọi tay không gửi platformId thì đồng bộ cả 3 sàn.
    const requested = Number(body.platformId);
    const platformIds = PLATFORMS[requested] ? [requested] : Object.keys(PLATFORMS).map(Number);

    // Khoảng ngày do Admin chọn (yyyy-mm-dd, giờ VN, lọc theo ngày cập nhật trên Nhanh).
    // Không truyền thì mặc định 30 ngày gần nhất (cron và nút bấm cũ vẫn chạy như trước).
    const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    const fromDate = typeof body.fromDate === 'string' && body.fromDate ? body.fromDate : null;
    const toDate = typeof body.toDate === 'string' && body.toDate ? body.toDate : null;
    if (fromDate && !DATE_RE.test(fromDate)) throw new Error('fromDate không đúng định dạng yyyy-mm-dd');
    if (toDate && !DATE_RE.test(toDate)) throw new Error('toDate không đúng định dạng yyyy-mm-dd');
    const updatedFromAt = fromDate
      ? Math.floor(Date.parse(`${fromDate}T00:00:00+07:00`) / 1000)
      : Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
    const updatedToAt = toDate
      ? Math.floor(Date.parse(`${toDate}T23:59:59+07:00`) / 1000)
      : null;
    if (updatedToAt !== null && updatedToAt < updatedFromAt) throw new Error('Đến ngày phải từ Từ ngày trở đi');

    const callNhanh = async (platformId: number, next: any) => {
      const payload: any = {
        filters: { appId: platformId, updatedFromAt, ...(updatedToAt !== null ? { updatedToAt } : {}) },
        paginator: { icpp: 50 },
      };
      // Phân trang cursor: gửi lại nguyên giá trị paginator.next mà Nhanh trả về
      // (docs: response paginator.next.id; pattern này giống sync-nhanh đã chạy tốt).
      if (next) payload.paginator.next = next;

      const url = `https://pos.open.nhanh.vn/v3.0/ecom/return?appId=${appId}&businessId=${businessId}`;
      let lastErr: any = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Authorization': accessToken, 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const text = await res.text();
          try { return JSON.parse(text); }
          catch (_e) { return { code: 0, messages: [text.substring(0, 200)] }; }
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error('Không gọi được API Nhanh');
    };

    let totalSynced = 0;
    const platformResults: any[] = [];
    const errors: string[] = [];

    for (const platformId of platformIds) {
      const platformName = PLATFORMS[platformId];
      let synced = 0;
      let pages = 0;
      let next: any = null;
      try {
        // Một lần gọi = kéo HẾT các trang của sàn đó bằng cursor.
        // Admin vẫn gọi theo vòng page cũ nhưng edge trả hasMoreData=false nên chỉ gọi 1 lần/sàn.
        do {
          const sentNext = next;
          const result = await callNhanh(platformId, next);
          if (result?.code !== 1) {
            throw new Error(`Nhanh báo lỗi (${platformName}): ${nhanhMessage(result)} (code: ${result?.code})`);
          }
          const rawList = result.data;
          const items: any[] = Array.isArray(rawList) ? rawList : (rawList ? Object.values(rawList) : []);
          pages++;

          if (items.length > 0) {
            // Tải HẾT các trường: cột riêng cho trường hay lọc + raw_data giữ nguyên toàn bộ payload.
            const rows = items.map((item: any) => ({
              return_id: str(item.returnId),
              platform_id: platformId,
              platform_name: platformName,
              shop_id: str(item.shopId),
              business_id: item.businessId ?? null,
              return_type: item.returnType ?? null,
              original_ecom_order_id: str(item.originalEcomOrderId),
              return_tracking_number: str(item.returnTrackingNumber),
              reason_id: str(item.reasonInfor?.reasonId),
              reason_name: item.reasonInfor?.reasonName ?? null,
              amount: item.amount ?? null,
              ecom_status_id: str(item.ecomStatus?.id),
              ecom_status_name: item.ecomStatus?.name ?? null,
              nhanh_status_id: item.nhanhStatus?.id ?? null,
              nhanh_status_name: item.nhanhStatus?.name ?? null,
              return_created_at: epochToIso(item.createdAt),
              return_updated_at: epochToIso(item.updateAt),
              products: item.productsInfor ?? null,
              raw_data: item,
              synced_at: new Date().toISOString(),
            })).filter((r: any) => r.return_id);

            // Upsert theo từng mẻ 100 để tránh payload quá lớn.
            for (let i = 0; i < rows.length; i += 100) {
              const batch = rows.slice(i, i + 100);
              const { error } = await supabase
                .from('ecom_return_orders')
                .upsert(batch, { onConflict: 'return_id' });
              if (error) throw new Error(`Lỗi ghi DB (${platformName}): ${error.message}`);
            }
            synced += rows.length;
          }

          let rawNext = result.paginator?.next ?? null;
          // Cursor rỗng (object nhưng id null) coi như hết trang.
          if (rawNext && typeof rawNext === 'object' && !rawNext.id) rawNext = null;
          // Cursor trả về giống hệt cursor vừa gửi = không tiến thêm được, dừng để khỏi lặp vô hạn.
          if (rawNext && JSON.stringify(rawNext) === JSON.stringify(sentNext)) {
            console.log(`[${platformName}] Cursor không đổi sau trang ${pages}, dừng.`);
            rawNext = null;
          }
          next = rawNext;
          // Chặn vòng lặp vô hạn nếu Nhanh trả cursor không đổi.
          if (pages >= 500) {
            console.log(`[${platformName}] Dừng sau 500 trang (giới hạn an toàn), đã kéo ${synced} yêu cầu.`);
            break;
          }
        } while (next);

        console.log(`[${platformName}] Xong: ${synced} yêu cầu, ${pages} trang.`);
        platformResults.push({ platformId, platformName, synced, pages });
        totalSynced += synced;
      } catch (e: any) {
        console.error(`[${platformName}] Lỗi:`, e?.message || e);
        errors.push(`${platformName}: ${e?.message || e}`);
        platformResults.push({ platformId, platformName, synced, pages, error: e?.message || String(e) });
      }
    }

    // Admin xử lý: res.ok=false -> "bị gián đoạn" kèm tổng đã kéo được.
    // Trả 500 khi có sàn lỗi để Admin không báo thành công sai.
    const status = errors.length > 0 ? 500 : 200;
    return new Response(JSON.stringify({
      success: errors.length === 0,
      syncedCount: totalSynced,
      hasMoreData: false,
      nextPage: null,
      platforms: platformResults,
      errors,
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status });
  } catch (error: any) {
    console.error('[sync-ecom-returns] Lỗi hệ thống:', error?.message || error);
    return new Response(JSON.stringify({
      success: false,
      syncedCount: 0,
      hasMoreData: false,
      message: error?.message || String(error),
    }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500 });
  }
});
