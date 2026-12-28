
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

// sync-orders-by-ids — Cập nhật lại đơn theo đúng mã đơn (kéo lại từ Nhanh).
// Dùng cho mục "Đơn gốc đang hoàn (71/74)" trên trang Trả hàng hoàn tiền,
// bot Telegram (/mavandon) và CreateOrderPopup (nút cập nhật webhook ở
// mobile từ 22/12/2026 bắn posevent/orderupdate trực tiếp, không qua
// hàm này): những đơn này có thể miss webhook nên
// trạng thái trong DB bị cũ, mà nút "Đồng bộ đơn hàng" ở Admin chỉ kéo
// lại tối đa 30 ngày theo ngày cập nhật nên không với tới đơn cũ. Hàm này
// kéo lại theo từng mã đơn, không phụ thuộc ngày.
// - Input: { orderIds: (string|number)[] } (tối đa 500 mã duy nhất/lần).
// - Mỗi mã gọi Nhanh order/list với filters { ids: [<số>] } (Nhanh
//   không có filters.id; gửi { id } khiến Nhanh bỏ qua lọc và trả đơn
//   mới nhất — kiểm chứng live 22/12/2026), paginator size 1.
// - Chỉ ghi khi info.id khớp đúng mã yêu cầu. Nhanh trả đơn khác ->
//   lỗi mismatch từng đơn, tuyệt đối không ghi nhầm. Mã không hợp lệ
//   (không phải số nguyên dương an toàn) cũng chỉ lỗi từng đơn.
// - Payload khử trùng theo mã đơn trước khi ghi; ghi từng đơn (tối đa
//   8 luồng fetch/ghi) nên 1 đơn lỗi không kéo cả lô (trước đây upsert
//   cả lô, payload trùng id làm Postgres báo "ON CONFLICT DO UPDATE
//   command cannot affect row a second time" và mất trắng cả lô).
// - Ghi xong đọc lại orders kiểm chứng id/status/updated_at khớp
//   payload mới đếm updated; lệch -> errors, không đếm.
// - order_products khử trùng theo (order_id, product_id), thay theo
//   từng đơn sau khi đơn đã kiểm chứng; lỗi sản phẩm báo warnings +
//   errors nhưng không làm mất cập nhật orders.
// - Response tương thích caller cũ: success, total, updated,
//   noLonger7174, notFound, errors; thêm warnings, aliases, results
//   (chi tiết từng mã yêu cầu -> mã chuẩn -> kết quả).
// - Gate: JWT + quyền sync.trigger, hoặc mã bí mật in chung
//   PRINT_REQUEST_SECRET cho bot Telegram. Deploy với verify-jwt=true
//   (anon key của bot là JWT nên vẫn qua cổng Supabase, secret kiểm ở
//   handler). Token Nhanh đọc trong system_configs phía server.
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  MAX_CONCURRENCY,
  nhanhOrderListByIdBody,
  normalizeRequestedIds,
  normalizeStatus,
  planProductReplacement,
  processSyncOrders,
} from './logic.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const CONCURRENCY = MAX_CONCURRENCY;
const MAX_IDS = 500;

// Gate 401/403 tra ve kem CORS headers de frontend doc duoc loi.
const withCors = async (r: Response) =>
  new Response(await r.text(), { status: r.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// So sanh constant-time (chong timing attack), giong nhanh-order-actions.
// Dung cho ma bi mat in chung cua bot Telegram (xem isPrintSecret).
function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Bot Telegram (nut Cap nhat webhook trong /mavandon) goi edge nay khong
// co JWT user — chap nhan ma bi mat in chung PRINT_REQUEST_SECRET (doc
// tu body.secret hoac header Authorization Bearer, giong 4 action in
// trong nhanh-order-actions) nhu 1 credential thay the. Secret chua cai
// (rong) thi khong bao gio khop (fail closed).
function isPrintSecret(headerSecret: string, bodySecret: string, expected: string): boolean {
  if (!expected) return false;
  return timingSafeEqual(headerSecret, expected) || timingSafeEqual(bodySecret, expected);
}

function safeDate(value: any) {
  if (!value) return null;
  if (!isNaN(value)) return new Date(Number(value) * 1000).toISOString();
  const d = new Date(value);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

// Gọi Nhanh order/list lấy đơn theo ID dạng SỐ, thử lại tối đa 3 lần khi
// lỗi mạng / HTTP 429 / 5xx. Trả nguyên mảng data để logic kiểm tra
// info.id khớp mã yêu cầu trước khi ghi (không lấy mù data[0]).
async function fetchOrderData(appId: string, businessId: string, accessToken: string, numericId: number) {
  const url = `https://pos.open.nhanh.vn/v3.0/order/list?appId=${encodeURIComponent(appId)}&businessId=${encodeURIComponent(businessId ?? '')}`;
  let lastError: any = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Authorization': accessToken,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(nhanhOrderListByIdBody(numericId))
      });
    } catch (e: any) {
      lastError = e;
      if (attempt < 3) await new Promise(r => setTimeout(r, 1000 * attempt));
      continue;
    }
    const text = await res.text();
    let result: any = null;
    try {
      result = text ? JSON.parse(text) : null;
    } catch {
      result = null;
    }
    if (!res.ok) {
      const rawMsg = result?.messages;
      const errMsg = (Array.isArray(rawMsg) ? rawMsg.join(', ') : rawMsg)
        || result?.message || result?.error || text.slice(0, 200) || res.statusText;
      lastError = new Error(`Nhanh.vn trả HTTP ${res.status}: ${errMsg}`);
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        await new Promise(r => setTimeout(r, 1000 * attempt));
        continue;
      }
      throw lastError;
    }
    if (!result || typeof result !== 'object') {
      throw new Error('Nhanh.vn trả dữ liệu không phải JSON hợp lệ.');
    }
    if (result.code !== 1) {
      const rawMsg = result.messages;
      const errMsg = (Array.isArray(rawMsg) ? rawMsg.join(', ') : rawMsg)
        || result.message || result.errorCode || result.error || 'Lỗi không xác định từ Nhanh.vn';
      throw new Error(`Nhanh.vn báo lỗi: ${errMsg} (code: ${result.code}${result.errorCode ? ', ' + result.errorCode : ''})`);
    }
    if (!Array.isArray(result.data)) {
      throw new Error('Nhanh.vn trả data không phải mảng đơn hàng.');
    }
    return result.data;
  }
  throw lastError || new Error('Không gọi được API Nhanh');
}

// Dựng payload upsert cho 1 đơn Nhanh đã khớp mã — cùng khuôn với
// sync-nhanh. orderId luôn là mã chuẩn (canonical) của mã yêu cầu.
function buildOrderPayload(order: any, canonicalId: string) {
  const info = order.info || {};
  const carrier = order.carrier || {};
  const channel = order.channel || {};
  const carrierDate = safeDate(carrier.sendCarrier?.date);
  const payload: any = {
    id: canonicalId,
    status: normalizeStatus(info.status),
    created_at: safeDate(info.createdAt) || new Date().toISOString(),
    carrier_code: carrier.carrierCode || '',
    carrier_name: carrier.carrierName || '',
    ...(carrierDate ? { carrier_date: carrierDate } : {}),
    is_declared_fee: carrier.isDeclaredFee ? 1 : 0,
    sale_channel: channel.saleChannel || null,
    created_by_name: info.createdBy?.name || info.createdByName || '',
    raw_data: order,
    order_value: computeOrderValue(order),
    ...slimOrderFields(order),
    ...(Array.isArray(info.handoverIds) && info.handoverIds.length ? { handover_ids: info.handoverIds.map(String) } : {}),
    ecom_order_id: channel.ecomOrderId || channel.appOrderId || null,
    depot_id: info.depotId || null,
    ...(safeDate(info.updatedAt) ? { updated_at: safeDate(info.updatedAt) } : {}),
    ...(safeDate(info.packedAt) ? { packed_at: safeDate(info.packedAt) } : {}),
    description: info.description || '',
    private_description: info.privateDescription || '',
    tracking_url: info.trackingUrl || '',
    traffic_source: channel.trafficSource?.name || channel.trafficSource || ''
  };
  const productsKnown = Array.isArray(order.products);
  const products: any[] = [];
  if (productsKnown) {
    order.products.forEach((prod: any) => {
      const productId = prod.id == null || String(prod.id).trim() === '' ? null : String(prod.id).trim();
      products.push({
        order_id: canonicalId,
        product_id: productId,
        product_code: String(prod.code || prod.productCode || ''),
        product_name: prod.name || prod.productName || '',
        quantity: Number(prod.quantity || 0),
        price: Number(prod.price || 0)
      });
    });
  }
  return { orderId: canonicalId, payload, products, productsKnown };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

    // Batch 2 (2026-12-07): chi tai khoan co quyen sync.trigger moi duoc
    // keo lai don theo ma (owner/manager/admin/super_admin theo goi
    // quyen) — truoc day khong co gate, anon key cung upsert duoc orders.
    // Ngoai le: bot Telegram (nut Cap nhat webhook trong /mavandon) goi
    // khong co JWT user — chap nhan ma bi mat in chung
    // PRINT_REQUEST_SECRET (body.secret hoac header Bearer) nhu 1
    // credential thay the, giong 4 action in trong nhanh-order-actions.
    // Deploy verify-jwt=true: Bearer phai la JWT hop le o cong Supabase
    // (user JWT hoac anon key cua bot), secret kiem tiep o day.
    const headerSecret = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
    const bodySecret = typeof body?.secret === 'string' ? body.secret : '';
    const printSecret = Deno.env.get('PRINT_REQUEST_SECRET') || '';
    const isBotCall = isPrintSecret(headerSecret, bodySecret, printSecret);
    const gate = isBotCall ? null : await requirePermission(req, supabase, 'sync.trigger');
    if (gate instanceof Response) return withCors(gate);

    // Chuẩn hóa mã yêu cầu: gộp alias cùng mã chuẩn ("00123"/123/"123"),
    // mã không hợp lệ giữ thành lỗi từng đơn thay vì hỏng cả lô.
    const rawIds = Array.isArray(body.orderIds) ? body.orderIds : [];
    const entries = normalizeRequestedIds(rawIds);
    if (entries.length === 0) throw new Error('Thiếu orderIds (mảng mã đơn Nhanh).');
    if (entries.length > MAX_IDS) throw new Error(`Tối đa ${MAX_IDS} mã đơn/lần, đã gửi ${entries.length} mã duy nhất.`);

    // 1. Lấy cấu hình Nhanh từ system_configs.
    const { data: configs, error: configError } = await supabase
      .from('system_configs')
      .select('key, value')
      .in('key', ['nhanh_app_id', 'nhanh_business_id', 'nhanh_access_token']);
    if (configError) throw new Error("Lỗi đọc bảng cấu hình: " + configError.message);
    const configMap: Record<string, string> = {};
    configs?.forEach((c: any) => configMap[c.key] = c.value);
    if (!configMap['nhanh_app_id'] || !configMap['nhanh_access_token']) {
      throw new Error("Thiếu nhanh_app_id hoặc nhanh_access_token trong system_configs!");
    }
    const appId = configMap['nhanh_app_id'];
    const businessId = configMap['nhanh_business_id'];
    const accessToken = configMap['nhanh_access_token'];

    // 2. Kéo + kiểm khớp mã + ghi từng đơn + đọc lại kiểm chứng + thay
    // sản phẩm, tối đa CONCURRENCY luồng, lỗi từng đơn không kéo cả lô.
    const summary = await processSyncOrders(entries, {
      fetchOrderData: (entry) => fetchOrderData(appId, businessId, accessToken, entry.numericId as number),
      buildPayload: (order, entry) => buildOrderPayload(order, entry.canonicalId as string),
      writeOrder: async (built) => {
        const { error } = await supabase.from('orders').upsert(built.payload, { onConflict: 'id' });
        if (error) throw new Error(error.message);
      },
      readWrittenOrders: async (ids) => {
        const { data, error } = await supabase
          .from('orders')
          .select('id, status, updated_at')
          .in('id', ids);
        if (error) throw new Error(error.message);
        return data || [];
      },
      readWrittenOrder: async (id) => {
        const { data, error } = await supabase
          .from('orders')
          .select('id, status, updated_at')
          .eq('id', id)
          .maybeSingle();
        if (error) throw new Error(error.message);
        return data || null;
      },
      replaceProducts: async (orderId, rows) => {
        // Đọc danh sách cũ trước; lỗi ở bước này thì chưa động gì vào
        // order_products, danh sách cũ còn nguyên.
        const { data: existing, error: readError } = await supabase
          .from('order_products')
          .select('product_id')
          .eq('order_id', orderId);
        if (readError) throw new Error('Lỗi đọc order_products cũ: ' + readError.message);
        const plan = planProductReplacement((existing || []).map((r: any) => r.product_id), rows);
        // Ghi mới trước, xóa cũ thừa sau: upsert lỗi thì SP cũ còn nguyên
        // (cách cũ xóa sạch rồi ghi, lỗi giữa chừng là mất SP).
        if (plan.upsertRows.length > 0) {
          const { error } = await supabase
            .from('order_products')
            .upsert(plan.upsertRows, { onConflict: 'order_id,product_id' });
          if (error) throw new Error('Lỗi ghi order_products: ' + error.message);
        }
        if (plan.staleProductIds.length > 0) {
          const { error } = await supabase
            .from('order_products')
            .delete()
            .eq('order_id', orderId)
            .in('product_id', plan.staleProductIds);
          if (error) throw new Error('Đã ghi SP mới nhưng lỗi xóa SP cũ thừa: ' + error.message);
        }
        // Dòng product_id NULL không upsert khử trùng được: xóa dòng
        // NULL cũ rồi mới chèn dòng NULL mới để không nhân đôi mỗi lần sync.
        if (plan.deleteExistingNulls) {
          const { error } = await supabase
            .from('order_products')
            .delete()
            .eq('order_id', orderId)
            .is('product_id', null);
          if (error) throw new Error('Lỗi xóa dòng SP không mã cũ: ' + error.message);
        }
        if (plan.insertNullRows.length > 0) {
          const { error } = await supabase.from('order_products').insert(plan.insertNullRows);
          if (error) throw new Error('Lỗi ghi dòng SP không mã: ' + error.message);
        }
      },
    }, { concurrency: CONCURRENCY });

    console.log(`[sync-orders-by-ids] Xong: ${summary.updated}/${summary.total} đơn đã kiểm chứng, ${summary.noLonger7174} đơn đã đổi khỏi 71/74, ${summary.notFound.length} không tìm thấy, ${summary.errors.length} lỗi, ${summary.warnings.length} cảnh báo.`);
    return new Response(JSON.stringify({
      success: true,
      total: summary.total,
      updated: summary.updated,
      noLonger7174: summary.noLonger7174,
      notFound: summary.notFound,
      errors: summary.errors,
      warnings: summary.warnings,
      aliases: summary.aliases,
      results: summary.results
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (error: any) {
    return new Response(JSON.stringify({ success: false, error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }, status: 500
    });
  }
});
