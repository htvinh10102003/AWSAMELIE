import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { UserRefreshClient } from "npm:google-auth-library@9.0.0"
import { deleteComplaintDriveAssets, DriveApiError, extractDriveFileId, normalizeReturnCarrierCode, resolveComplaintDriveFolder } from "./drive-folders.ts";
import {
  buildDriveAuthorizationUrl,
  DRIVE_FILE_SCOPE,
  exchangeDriveAuthorizationCode,
  parseDriveOAuthState,
  pkceChallenge,
  randomOAuthToken,
  verifyOrCreateDriveRoot,
} from "./drive-oauth.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

// Gate 401/403 tra ve kem CORS headers de frontend doc duoc loi.
const withCors = async (r: Response) =>
  new Response(await r.text(), { status: r.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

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
  return 'Staff';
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
export function getRole(user: AppUser | null | undefined): string {
  const role = user?.app_metadata?.['role'];
  if (typeof role === 'string' && ROLES.includes(role)) return role;
  return ROLE_USER;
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

export function effectivePermissions(user: AppUser | null | undefined): string[] {
  if (isOwnerUser(user)) return [...ALL_PERMISSION_IDS];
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



const DRIVE_OAUTH_STATE_KEY = 'drive_oauth_pending_state';
const DRIVE_REFRESH_TOKEN_KEY = 'gcp_refresh_token';
const DRIVE_FOLDER_ID_KEY = 'drive_folder_id';
const DRIVE_CONNECTED_AT_KEY = 'drive_connected_at';
const DRIVE_CONNECTED_BY_KEY = 'drive_connected_by';
const DRIVE_SCOPE_KEY = 'drive_oauth_scope';

function driveRedirectUri(): string {
  const supabaseUrl = String(Deno.env.get('SUPABASE_URL') || '').replace(/\/$/, '');
  if (!supabaseUrl) throw new DriveApiError('Chưa cấu hình SUPABASE_URL cho callback Drive.', 500, 'missing_supabase_url');
  return `${supabaseUrl}/functions/v1/get-upload-url`;
}

async function readSystemSecrets(supabaseAdmin: any, keys: string[]): Promise<Record<string, string>> {
  const { data, error } = await supabaseAdmin.from('system_secrets').select('key,value').in('key', keys);
  if (error) throw error;
  return Object.fromEntries((data || []).map((row: any) => [row.key, String(row.value || '')]));
}

async function writeSystemSecrets(supabaseAdmin: any, values: Record<string, string>): Promise<void> {
  const now = new Date().toISOString();
  const rows = Object.entries(values).map(([key, value]) => ({ key, value, updated_at: now }));
  const { error } = await supabaseAdmin.from('system_secrets').upsert(rows, { onConflict: 'key' });
  if (error) throw error;
}

function driveCallbackHtml(ok: boolean, message: string): Response {
  const adminUrl = `https://wms.vinhstudio.io.vn/admin?tab=configs&drive=${ok ? 'connected' : 'error'}`;
  const safeMessage = message.replace(/[<>&"]/g, '');
  return new Response(`<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kết nối Google Drive</title><body style="font-family:Arial,sans-serif;max-width:560px;margin:64px auto;padding:24px;color:#0f172a"><h1 style="font-size:24px">${ok ? 'Đã kết nối Google Drive' : 'Chưa kết nối được Google Drive'}</h1><p>${safeMessage}</p><p><a href="${adminUrl}">Quay lại Admin WMS</a></p><script>setTimeout(function(){location.href=${JSON.stringify(adminUrl)}},1800)</script></body></html>`, {
    status: ok ? 200 : 400,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

async function handleDriveOAuthCallback(req: Request, supabaseAdmin: any): Promise<Response> {
  const url = new URL(req.url);
  const oauthError = url.searchParams.get('error');
  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  try {
    const secrets = await readSystemSecrets(supabaseAdmin, [DRIVE_OAUTH_STATE_KEY, DRIVE_FOLDER_ID_KEY]);
    const pending = parseDriveOAuthState(secrets[DRIVE_OAUTH_STATE_KEY]);
    if (!state || state !== pending.state) {
      throw new DriveApiError('Phiên kết nối Google Drive không khớp, hãy bấm kết nối lại trong Admin.', 400, 'oauth_state_mismatch');
    }
    // State dung mot lan: xoa truoc khi doi code de callback bi gui lai
    // khong the dung lai cung mot phien.
    const { error: deleteStateError } = await supabaseAdmin.from('system_secrets').delete().eq('key', DRIVE_OAUTH_STATE_KEY);
    if (deleteStateError) throw deleteStateError;
    if (oauthError) throw new DriveApiError('Bạn chưa đồng ý quyền Google Drive cho WMS.', 400, 'oauth_denied');
    if (!code) throw new DriveApiError('Google không trả mã kết nối Drive.', 400, 'missing_oauth_code');

    const clientId = Deno.env.get('GCP_CLIENT_ID');
    const clientSecret = Deno.env.get('GCP_CLIENT_SECRET');
    if (!clientId || !clientSecret) throw new DriveApiError('Chưa cấu hình OAuth Google Drive trên Supabase.', 500, 'missing_gcp_oauth_config');

    const exchanged = await exchangeDriveAuthorizationCode({
      code,
      clientId,
      clientSecret,
      redirectUri: driveRedirectUri(),
      codeVerifier: pending.codeVerifier,
    });
    const currentRootFolderId = secrets[DRIVE_FOLDER_ID_KEY] || Deno.env.get('DRIVE_FOLDER_ID') || '';
    const verifiedRoot = await verifyOrCreateDriveRoot({
      accessToken: exchanged.accessToken,
      currentRootFolderId,
    });

    // Chi thay token cu sau khi scope va thu muc goc da kiem chung xong.
    await writeSystemSecrets(supabaseAdmin, {
      [DRIVE_REFRESH_TOKEN_KEY]: exchanged.refreshToken,
      [DRIVE_FOLDER_ID_KEY]: verifiedRoot.rootFolderId,
      [DRIVE_CONNECTED_AT_KEY]: new Date().toISOString(),
      [DRIVE_CONNECTED_BY_KEY]: pending.ownerEmail || pending.ownerId,
      [DRIVE_SCOPE_KEY]: DRIVE_FILE_SCOPE,
    });
    try {
      await supabaseAdmin.from('admin_action_logs').insert({
        user_id: pending.ownerId,
        user_email: pending.ownerEmail || null,
        action: 'drive_oauth_reconnect',
        target_type: 'google_drive',
        details: {
          scope: DRIVE_FILE_SCOPE,
          created_root: verifiedRoot.createdRoot,
          root_folder_name: verifiedRoot.rootFolderName,
        },
        result: 'success',
      });
    } catch (_logError) {
      // Ket noi da luu xong; loi nhat ky khong lam hong ket qua.
    }
    return driveCallbackHtml(true, verifiedRoot.createdRoot
      ? 'WMS đã tạo thư mục gốc mới do ứng dụng sở hữu và lưu quyền upload video.'
      : 'WMS đã lưu quyền upload video vào thư mục Drive hiện tại.');
  } catch (error: any) {
    return driveCallbackHtml(false, error?.message || 'Google Drive chưa kết nối được, hãy thử lại trong Admin.');
  }
}

serve(async (req) => {
  // Xử lý CORS
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  try {
    // Batch 2 (2026-12-07): chi tai khoan co quyen complaints.video_upload
    // (owner/manager/admin/super_admin theo goi quyen) moi duoc lay token
    // Drive — truoc day khong co gate, anon key goi duoc.
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false } },
    );
    if (req.method === 'GET') {
      const url = new URL(req.url);
      if (url.searchParams.has('code') || url.searchParams.has('error') || url.searchParams.has('state')) {
        return await handleDriveOAuthCallback(req, supabaseAdmin);
      }
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    let requestBody: any = {};
    const requestText = await req.text();
    if (requestText.trim()) {
      try { requestBody = JSON.parse(requestText); }
      catch { throw new DriveApiError("Dữ liệu yêu cầu không hợp lệ.", 400, "invalid_json"); }
    }
    const isDeleteComplaint = requestBody?.action === 'delete_complaint';
    const isDriveOwnerAction = ['drive_status', 'drive_connect_start'].includes(requestBody?.action);

    // Upload: quyền complaints.video_upload. Xóa khiếu nại: chỉ Admin trở
    // lên như nút xóa trên giao diện; kết nối Drive chỉ Owner. Edge kiểm
    // tra lại, không tin frontend.
    const gate = isDriveOwnerAction
      ? await requireRole(req, supabaseAdmin)
      : isDeleteComplaint
        ? await requireRole(req, supabaseAdmin, ROLE_ADMIN, ROLE_SUPER_ADMIN, ROLE_MANAGER)
        : await requirePermission(req, supabaseAdmin, 'complaints.video_upload');
    if (gate instanceof Response) return withCors(gate);
    const actor = gate;


    if (requestBody?.action === 'drive_status') {
      const stored = await readSystemSecrets(supabaseAdmin, [
        DRIVE_REFRESH_TOKEN_KEY,
        DRIVE_FOLDER_ID_KEY,
        DRIVE_CONNECTED_AT_KEY,
        DRIVE_CONNECTED_BY_KEY,
        DRIVE_SCOPE_KEY,
      ]);
      return new Response(JSON.stringify({
        ok: true,
        connected: Boolean(stored[DRIVE_REFRESH_TOKEN_KEY]),
        usingStoredToken: Boolean(stored[DRIVE_REFRESH_TOKEN_KEY]),
        hasEnvFallback: Boolean(Deno.env.get('GCP_REFRESH_TOKEN')),
        rootConfigured: Boolean(stored[DRIVE_FOLDER_ID_KEY] || Deno.env.get('DRIVE_FOLDER_ID')),
        connectedAt: stored[DRIVE_CONNECTED_AT_KEY] || null,
        connectedBy: stored[DRIVE_CONNECTED_BY_KEY] || null,
        scope: stored[DRIVE_SCOPE_KEY] || null,
        redirectUri: driveRedirectUri(),
      }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 200 });
    }

    if (requestBody?.action === 'drive_connect_start') {
      const clientId = Deno.env.get('GCP_CLIENT_ID');
      const clientSecret = Deno.env.get('GCP_CLIENT_SECRET');
      if (!clientId || !clientSecret) {
        throw new DriveApiError('Chưa cấu hình OAuth Google Drive trên Supabase.', 500, 'missing_gcp_oauth_config');
      }
      const state = randomOAuthToken(32);
      const codeVerifier = randomOAuthToken(64);
      const now = new Date();
      await writeSystemSecrets(supabaseAdmin, {
        [DRIVE_OAUTH_STATE_KEY]: JSON.stringify({
          state,
          codeVerifier,
          ownerId: actor.id,
          ownerEmail: actor.email || '',
          createdAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + 10 * 60 * 1000).toISOString(),
        }),
      });
      const authUrl = buildDriveAuthorizationUrl({
        clientId,
        redirectUri: driveRedirectUri(),
        state,
        codeChallenge: await pkceChallenge(codeVerifier),
      });
      return new Response(JSON.stringify({ ok: true, authUrl, redirectUri: driveRedirectUri() }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    // Frontend gửi mã vận đơn trả để Edge tìm/tạo đúng thư mục
    // <ngày DD.MM.YYYY>/<mã vận đơn trả> trước khi trả token upload.
    const returnCarrierCode = isDeleteComplaint
      ? null
      : normalizeReturnCarrierCode(requestBody?.returnCarrierCode);

    // Token/folder ket noi lai luu trong system_secrets (RLS chi Owner,
    // Edge doc bang service role). Env cu chi la du phong truoc khi
    // ket noi lai; token moi da kiem chung se duoc uu tien ngay.
    const storedDrive = await readSystemSecrets(supabaseAdmin, [DRIVE_REFRESH_TOKEN_KEY, DRIVE_FOLDER_ID_KEY]);
    const clientId = Deno.env.get('GCP_CLIENT_ID')
    const clientSecret = Deno.env.get('GCP_CLIENT_SECRET')
    const refreshToken = storedDrive[DRIVE_REFRESH_TOKEN_KEY] || Deno.env.get('GCP_REFRESH_TOKEN')
    const folderId = storedDrive[DRIVE_FOLDER_ID_KEY] || Deno.env.get('DRIVE_FOLDER_ID')

    if (!clientId || !clientSecret || !refreshToken || !folderId) {
       throw new Error("Chưa cấu hình đủ biến môi trường OAuth trên Supabase")
    }

    // Đổi Refresh Token lấy Access Token tươi mới
    const client = new UserRefreshClient(clientId, clientSecret, refreshToken)
    let credentials: any;
    try {
      ({ credentials } = await client.refreshAccessToken())
    } catch (refreshError: any) {
      const detail = String(refreshError?.message || refreshError || "");
      if (/invalid_grant|expired|revoked/i.test(detail)) {
        throw new DriveApiError("Quyền kết nối Google Drive đã hết hạn hoặc bị thu hồi, cần kết nối lại tài khoản Drive.", 401, "invalid_grant");
      }
      throw refreshError;
    }
    if (!credentials?.access_token) {
      throw new DriveApiError("Google Drive không trả về access token.", 502, "missing_access_token");
    }

    if (isDeleteComplaint) {
      const complaintId = String(requestBody?.complaintId ?? '').trim();
      if (!complaintId) throw new DriveApiError("Thiếu mã khiếu nại cần xóa.", 400, "missing_complaint_id");

      const { data: complaint, error: complaintError } = await supabaseAdmin
        .from('order_complaints')
        .select('*')
        .eq('id', complaintId)
        .maybeSingle();
      if (complaintError) throw complaintError;
      if (!complaint) throw new DriveApiError("Không tìm thấy khiếu nại cần xóa.", 404, "complaint_not_found");

      const fileIds = [...new Set([
        complaint.packing_video_drive_file_id,
        complaint.return_video_drive_file_id,
        extractDriveFileId(complaint.packing_video_url),
        extractDriveFileId(complaint.return_video_url),
      ].filter(Boolean))];
      const returnFolderId = complaint.drive_return_folder_id || '';

      // Cùng ngày + cùng mã trả dùng chung thư mục. Nếu khiếu nại khác còn
      // trỏ tới thư mục/file này thì chỉ xóa file của khiếu nại hiện tại,
      // giữ thư mục cho khiếu nại còn lại.
      let sharedReturnFolder = false;
      let deletableFileIds = fileIds;
      const hasDriveIdColumns = Object.prototype.hasOwnProperty.call(complaint, 'drive_return_folder_id');
      if (hasDriveIdColumns && (returnFolderId || fileIds.length)) {
        const conditions = [];
        if (returnFolderId) conditions.push(`drive_return_folder_id.eq.${returnFolderId}`);
        for (const fileId of fileIds) {
          conditions.push(`packing_video_drive_file_id.eq.${fileId}`);
          conditions.push(`return_video_drive_file_id.eq.${fileId}`);
        }
        const { data: others, error: othersError } = await supabaseAdmin
          .from('order_complaints')
          .select('id,drive_return_folder_id,packing_video_drive_file_id,return_video_drive_file_id')
          .neq('id', complaintId)
          .or(conditions.join(','));
        if (othersError) throw othersError;
        const sharedFileIds = new Set((others || []).flatMap((other: any) => [
          other.packing_video_drive_file_id,
          other.return_video_drive_file_id,
        ]).filter(Boolean));
        deletableFileIds = fileIds.filter((fileId) => !sharedFileIds.has(fileId));
        sharedReturnFolder = Boolean((others || []).some((other: any) =>
          returnFolderId && other.drive_return_folder_id === returnFolderId
        )) || deletableFileIds.length !== fileIds.length;
      }

      // Drive lỗi thì throw trước khi xóa DB: khiếu nại vẫn còn để thử lại.
      // Xóa từng file theo ID đã lưu, không tìm theo tên/mã để tránh nhầm.
      const driveResult = await deleteComplaintDriveAssets({
        accessToken: credentials.access_token,
        fileIds: deletableFileIds,
        returnFolderId,
        dateFolderId: complaint.drive_date_folder_id || '',
        sharedReturnFolder,
      });

      const { error: deleteError } = await supabaseAdmin
        .from('order_complaints')
        .delete()
        .eq('id', complaintId);
      if (deleteError) throw deleteError;

      try {
        await supabaseAdmin.from('admin_action_logs').insert({
          user_id: actor.id,
          user_email: actor.email ?? null,
          action: 'complaint_delete',
          target_type: 'order_complaint',
          target_id: String(complaintId),
          details: {
            hvc_code: complaint.hvc_code || null,
            deleted_file_ids: driveResult.deletedFileIds,
            missing_file_ids: driveResult.missingFileIds,
            drive_return_folder_id: returnFolderId || null,
            folder_deleted: driveResult.folderDeleted,
            folder_kept_reason: driveResult.folderKeptReason || null,
            remaining_in_folder: driveResult.remainingInFolder,
          },
          result: 'success',
        });
      } catch (_logError) {
        // Xóa đã xong; lỗi ghi nhật ký không làm sống lại khiếu nại.
      }

      return new Response(JSON.stringify({ ok: true, complaintId, ...driveResult }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        status: 200,
      });
    }

    const targetFolder = await resolveComplaintDriveFolder({
      accessToken: credentials.access_token,
      rootFolderId: folderId,
      returnCarrierCode,
    });

    // Frontend upload cả video đóng gói và bóc hoàn vào folderId này.
    return new Response(JSON.stringify({
      accessToken: credentials.access_token,
      ...targetFolder,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200,
    })

  } catch (error: any) {
    const status = error instanceof DriveApiError ? error.status : 400;
    return new Response(JSON.stringify({
      error: error?.message || "Không chuẩn bị được thư mục upload Google Drive.",
      reason: error instanceof DriveApiError ? error.reason : undefined,
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status,
    })
  }
})