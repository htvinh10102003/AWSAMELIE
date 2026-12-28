import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { assertNhanhListOk, decideOrderSync, EXISTING_ORDER_SELECT } from './logic.ts'

// Gia tri don sau giam gia (khong ship) = tong totalAmount san pham, ca 2 shape raw.
function computeOrderValue(raw: any): number {
  const products = (Array.isArray(raw?.products) && raw.products.length ? raw.products : raw?.data?.products) || [];
  let total = 0;
  for (const pr of products) total += Number(pr.totalAmount ?? ((Number(pr.price)||0)*(Number(pr.quantity)||0) - (Number(pr.discount)||0))) || 0;
  return total;
}

// Cot gon khach/tien giu lai sau khi raw_data bi xoa (>3 thang).
function slimOrderFields(raw: any): any {
  const d = raw?.data && !raw?.shippingAddress ? raw.data : raw;
  const ship = d?.shippingAddress || {};
  const total = computeOrderValue(raw) + (Number(d?.carrier?.customerShipFee) || 0);
  const prepaid = (Number(d?.payment?.transfer?.amount) || 0) + (Number(d?.payment?.deposit?.amount) || 0);
  return {
    customer_name: ship.name || null,
    customer_phone: ship.mobile || null,
    customer_address: ship.address || null,
    order_total: total,
    cod_amount: Math.max(total - prepaid, 0),
  };
}


// Dùng SERVICE_ROLE_KEY để có quyền cao nhất đọc bảng system_configs
const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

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

function safeDate(value: any) {
  if (!value) return null;
  if (!isNaN(value)) return new Date(Number(value) * 1000).toISOString();
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

serve(async (req) => {
  const startedAt = new Date();
  const stats = { pages: 0, fetched: 0, changed: 0, skippedUnchanged: 0, skippedStale: 0 };
  let supabase: any = null;
  let lockOwner = '';
  let lockHeld = false;
  let lockUnavailable = false;

  const finishLog = async (status: string, errorMessage?: string) => {
    if (!supabase) return;
    try {
      await supabase.rpc('finish_cron_sync_log', {
        p_started_at: startedAt.toISOString(),
        p_duration_ms: Date.now() - startedAt.getTime(),
        p_status: status,
        p_pages: stats.pages,
        p_fetched: stats.fetched,
        p_changed: stats.changed,
        p_skipped_unchanged: stats.skippedUnchanged,
        p_skipped_stale: stats.skippedStale,
        p_error: errorMessage ? String(errorMessage).slice(0, 500) : null,
      });
    } catch (_e) { /* log la best-effort, khong lam hong sync */ }
  };

  try {
    supabase = createClient(supabaseUrl, supabaseServiceKey)

    // 2026-12-07 (sua sau audit): 2 duong vao hop le (OR), giong
    // sync-ecom-returns:
    //  (a) cron goi kem header x-cron-secret == Edge Secret CRON_SECRET
    //      (lich pg_cron: sync_nhanh_orders_cron moi 10 phut,
    //      nhanh-sync-job moi 15 phut), hoac
    //  (b) nguoi dung dang nhap co quyen sync.trigger (goi tay).
    // CRON_SECRET trong thi duong (a) tat (fail closed). Truoc day
    // khong co gate, anon key cung upsert duoc orders.
    const cronSecret = Deno.env.get('CRON_SECRET') || '';
    const cronHeader = (req.headers.get('x-cron-secret') || '').trim();
    const cronOk = Boolean(cronSecret) && Boolean(cronHeader) && cronHeader === cronSecret;
    if (!cronOk) {
      const gate = await requirePermission(req, supabase, 'sync.trigger');
      if (gate instanceof Response) return gate;
    }

    // Khoa chong chay chong (21/12/2026): 2 lich 10/15 phut cung goi ham
    // nay, truoc day :00/:30 hai luot upsert cung 1 tap don. Luot sau bo
    // qua neu luot truoc dang chay. Chua chay migration khoa thi RPC loi:
    // van sync nhu cu (khong khoa) thay vi dung han, log canh bao.
    lockOwner = crypto.randomUUID();
    const { data: claimed, error: claimError } = await supabase
      .rpc('claim_cron_sync', { p_owner: lockOwner, p_lease_seconds: 300 });
    if (claimError) {
      lockUnavailable = true;
      console.warn('cron-sync: chua co khoa claim_cron_sync, chay khong khoa:', claimError.message);
    } else if (!claimed) {
      await finishLog('skipped_overlap');
      return new Response(JSON.stringify({
        success: true,
        skipped: true,
        message: 'Luot cron-sync truoc dang chay, bo qua luot nay.',
      }), { headers: { "Content-Type": "application/json" }, status: 200 });
    } else {
      lockHeld = true;
    }

    // 1. Lấy thông tin kết nối từ Database (Do ông vừa nhập trên web React)
    const { data: configs, error: configError } = await supabase.from('system_configs').select('*');
    if (configError) throw configError;

    const configMap: Record<string, string> = {};
    configs?.forEach((c: any) => configMap[c.key] = c.value);

    const APP_ID = configMap['nhanh_app_id'];
    const BUSINESS_ID = configMap['nhanh_business_id'];
    const ACCESS_TOKEN = configMap['nhanh_access_token'];

    if (!APP_ID || !BUSINESS_ID || !ACCESS_TOKEN) {
      throw new Error("Chưa cấu hình API Nhanh.vn trên Dashboard");
    }

    // 2. Tính mốc thời gian: Lùi 2 tiếng từ hiện tại (luoi an toan khi
    // cron/Nhanh gian doan; don khong doi se bi bo qua o buoc ghi).
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - 2 * 60 * 60 * 1000);

    let nextCursor = '';

    // 3. Vòng lặp kéo API, chi UPSERT don that su doi
    do {
      const payload: any = {
        filters: {
          updatedAtFrom: Math.floor(startDate.getTime() / 1000),
          updatedAtTo: Math.floor(endDate.getTime() / 1000)
        },
        // Nhanh KHONG ho tro sort o order/list (loi that 2026-11-02:
        // "Khong ho tro sort", code 0) nen khong gui sort nua; phan trang
        // chay bang cursor (paginator.next), thu tu mac dinh cua Nhanh
        // khong anh huong tinh dung dan vi upsert theo id va quet du
        // khoang updatedAt.
        paginator: { size: 50 }
      };
      if (nextCursor) payload.paginator.next = nextCursor;

      // Thử lại khi lỗi mạng/đứt body (error reading a body from
      // connection) tối đa 5 lần. Loi HTTP/API thi nem loi ngay, khong
      // con im lang bao thanh cong nhu truoc.
      let result: any = null;
      let fetchError: any = null;
      for (let attempt = 1; attempt <= 5; attempt++) {
        try {
          const res = await fetch(`https://pos.open.nhanh.vn/v3.0/order/list?appId=${APP_ID}&businessId=${BUSINESS_ID}`, {
            method: 'POST',
            headers: {
              'Authorization': ACCESS_TOKEN,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(payload)
          });
          result = await res.json();
          fetchError = null;
          // Loi HTTP/API: nem ngay o duoi, khong thu lai 5 lan.
          assertNhanhListOk(res.ok, res.status, result);
          break;
        } catch (e: any) {
          if (String(e?.message || '').startsWith('Nhanh order/list')) throw e;
          fetchError = e;
          result = null;
          if (attempt < 5) await new Promise(r => setTimeout(r, 1000 * attempt));
        }
      }
      if (!result) throw fetchError;

      stats.pages += 1;
      const rawOrders = result.data;
      stats.fetched += rawOrders.length;
      nextCursor = rawOrders.length > 0 ? (result.paginator?.next || '') : '';

      if (rawOrders.length > 0) {
        const uniqueOrdersMap = new Map();
        const productsByOrder = new Map<string, any[]>();

        rawOrders.forEach((order: any) => {
          const info = order.info || {};
          const carrier = order.carrier || {};
          const channel = order.channel || {};

          if (!info.id) return;

          const createdAt = safeDate(info.createdAt) || new Date().toISOString();
          const updatedAt = safeDate(info.updatedAt) || createdAt;
          const missingCreatedAt = !safeDate(info.createdAt);
          const missingUpdatedAt = !safeDate(info.updatedAt);

          // Giữ ngày đi cũ: chỉ ghi carrier_date khi Nhanh có trả ngày.
          // Nhanh không trả sendCarrier.date mà ghi NULL sẽ xóa mất
          // ngày đi quét từ sheet trước đó. Bỏ cột khỏi upsert thì
          // PostgREST giữ nguyên giá trị cũ trong DB.
          const carrierDate = safeDate(carrier.sendCarrier?.date);
          const mappedOrder = {
            id: String(info.id),
            raw_data: order,
            order_value: computeOrderValue(order),
            ...slimOrderFields(order),
            ...(Array.isArray(info.handoverIds) && info.handoverIds.length ? { handover_ids: info.handoverIds.map(String) } : {}),
            ecom_order_id: channel.ecomOrderId || channel.appOrderId || null,
            depot_id: info.depotId || null,
            created_by_name: info.createdBy?.name || info.createdByName || '',
            created_at: createdAt,
            updated_at: updatedAt,
            packed_at: safeDate(info.packedAt),
            description: info.description || '',
            private_description: info.privateDescription || '',
            status: info.status || null,
            tracking_url: info.trackingUrl || '',
            sale_channel: channel.saleChannel || null,
            traffic_source: channel.trafficSource?.name || channel.trafficSource || '',
            carrier_name: carrier.name || '',
            carrier_code: carrier.carrierCode || '',
            ...(carrierDate ? { carrier_date: carrierDate } : {}),
            is_declared_fee: carrier.isDeclaredFee || 0,
            _missing_created_at: missingCreatedAt,
            _missing_updated_at: missingUpdatedAt
          };

          uniqueOrdersMap.set(mappedOrder.id, mappedOrder);

          const products: any[] = [];
          if (order.products && Array.isArray(order.products)) {
            const seenProduct = new Set<string>();
            order.products.forEach((prod: any) => {
              const productId = String(prod.id);
              if (seenProduct.has(productId)) return;
              seenProduct.add(productId);
              products.push({
                order_id: String(info.id),
                product_id: productId,
                product_code: String(prod.code),
                product_name: prod.name || '',
                quantity: Number(prod.quantity)
              });
            });
          }
          productsByOrder.set(mappedOrder.id, products);
        });

        const supabaseOrders = Array.from(uniqueOrdersMap.values());

        if (supabaseOrders.length > 0) {
          const { data: existingRows, error: existingError } = await supabase.from('orders')
            .select(EXISTING_ORDER_SELECT)
            .in('id', supabaseOrders.map((o: any) => o.id));
          if (existingError) throw existingError;
          const existingById = new Map((existingRows || []).map((r: any) => [String(r.id), r]));

          const changedOrders: any[] = [];
          supabaseOrders.forEach((o: any) => {
            const ex = existingById.get(String(o.id));
            if (ex) {
              if (!o.carrier_name) o.carrier_name = ex.carrier_name || '';
              if (!o.carrier_code) o.carrier_code = ex.carrier_code || '';
              if (!o.status) o.status = ex.status;
              // Nhanh thieu moc thoi gian thi giu moc cu, tranh coi la
              // don cu/doi moi luot chi vi fallback gio hien tai.
              if (o._missing_created_at && ex.created_at) o.created_at = ex.created_at;
              if (o._missing_updated_at && ex.updated_at) o.updated_at = ex.updated_at;
            }
            delete o._missing_created_at;
            delete o._missing_updated_at;
            const decision = decideOrderSync(ex, o);
            if (decision === 'unchanged') stats.skippedUnchanged += 1;
            else if (decision === 'stale') stats.skippedStale += 1;
            else changedOrders.push(o);
          });

          if (changedOrders.length > 0) {
            const { error: upsertError } = await supabase.from('orders')
              .upsert(changedOrders, { onConflict: 'id' });
            if (upsertError) throw upsertError;
            stats.changed += changedOrders.length;

            // Chi ghi san pham cua don doi; don khong doi bo qua ca
            // order_products.
            const changedProducts = changedOrders.flatMap(
              (o: any) => productsByOrder.get(String(o.id)) || [],
            );
            if (changedProducts.length > 0) {
              const { error: productError } = await supabase.from('order_products')
                .upsert(changedProducts, { onConflict: 'order_id,product_id' });
              if (productError) throw productError;
            }
          }
        }
      }

      // Gia han khoa moi trang de luot keo dai khong bi luot sau chiem.
      if (lockHeld) {
        const { data: renewed, error: renewError } = await supabase
          .rpc('claim_cron_sync', { p_owner: lockOwner, p_lease_seconds: 300 });
        if (renewError) throw renewError;
        if (!renewed) throw new Error('Khoa cron-sync da bi luot khac chiem, dung luot nay de tranh ghi chong.');
      }
      if (nextCursor) await new Promise(r => setTimeout(r, 500));
    } while (nextCursor);

    await finishLog('success');
    return new Response(JSON.stringify({
      success: true,
      ...stats,
      lockUnavailable,
      message: `Da quet ${stats.fetched} don trong 2 tieng qua, ghi ${stats.changed} don doi, bo qua ${stats.skippedUnchanged} don khong doi, ${stats.skippedStale} don cu hon webhook.`
    }), {
      headers: { "Content-Type": "application/json" },
      status: 200
    });

  } catch (error: any) {
    console.error("Lỗi Cron Sync:", error);
    await finishLog('error', error?.message || String(error));
    return new Response(JSON.stringify({ error: error.message, ...stats }), { status: 500 });
  } finally {
    if (lockHeld && supabase) {
      try { await supabase.rpc('release_cron_sync', { p_owner: lockOwner }); } catch (_e) { /* khoa tu het han sau 5 phut */ }
    }
  }
});
