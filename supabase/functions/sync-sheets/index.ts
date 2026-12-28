import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import Papa from 'https://esm.sh/papaparse@5.4.1'

// sync-sheets — quét Google Sheet đơn đi / đơn in vào orders.
//
// Lịch sử: file này trước đây không có trong repo, chỉ chạy trên Supabase.
// Bản này giữ nguyên logic gốc (đã gửi 2026-11-01) và thêm:
//  1. Quét tách riêng theo loại: body { type: "daily" | "print" | "both" }.
//     Mặc định "both" để tương thích với lời gọi cũ không có body.
//     Chỉ sheet được chọn mới được tải CSV, nên 1 lần quét đơn lẻ tốn
//     khoảng một nửa công việc so với trước.
//  2. Cấu hình cột do người dùng tự gán, lưu trong system_configs:
//       sheet_daily_map, sheet_print_map — chuỗi JSON dạng:
//       {
//         "code_chain": [
//           { "db": "id", "header": "ID đơn" },
//           { "db": "carrier_code", "header": "Mã vận đơn" }
//         ],
//         "date_header": "Ngày"
//       }
//     "code_chain" là CHUỖI FALLBACK theo thứ tự: thử mục 1 trước, nếu
//     không tìm thấy đơn thì thử mục 2, rồi mục 3... "db" chỉ nhận
//     "id" (orders.id) hoặc "carrier_code" (mã vận đơn trong DB).
//     "header" là tiêu đề đúng ở hàng 1 của sheet (so khớp không phân
//     biệt hoa/thường, có trim). Dữ liệu luôn bắt đầu từ hàng 2.
//     "date_header" là tiêu đề cột ngày, gán vào carrier_date (đơn đi)
//     hoặc printed_at (đơn in).
//     Nếu chưa lưu map (hoặc map lỗi): giữ nguyên cách cũ để không làm
//     hỏng sheet đang chạy — mã lấy từ cột "mã vận đơn" / "mã đơn hàng"
//     / "mã đơn" (cột nào có trước), ngày từ cột "ngày", tìm theo
//     mã vận đơn trước rồi mới tới ID đơn.
//  3. Log đơn không tìm thấy trong DB: chỉ trả danh sách đầy đủ khi
//     người gọi có quyền config.edit_sensitive (owner / super_admin /
//     manager theo gói quyền Batch 1 — xem requireAuth + hasPermission
//     trong serve). Người gọi khác vẫn quét bình thường nhưng chỉ nhận
//     được số lượng, không nhận mã — để log này không rò qua network
//     response sang role không được phép xem.
//     Frontend cũng chỉ hiển thị bảng log + nút tải CSV khi
//     canEditSensitiveConfig (owner hoặc super_admin).
//
// Tối ưu — nói thẳng giới hạn: với cách xuất CSV công khai của Google
// (export?format=csv), Google luôn trả toàn bộ sheet, không có tham số
// lấy một phần hàng/cột. Muốn thật sự chỉ lấy một phần sheet phải đổi
// sang Sheets API (cần Google API key) hoặc gviz select — cả hai đều
// chưa được kiểm chứng trên sheet thật của hệ thống nên bản này KHÔNG
// đổi đường tải, tránh làm hỏng quét đang chạy. Tối ưu đã làm ở đây:
//  - chỉ tải sheet được chọn (type), không tải cả hai như trước;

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

//  - chỉ đọc các cột đã cấu hình, các cột khác trong sheet bị bỏ qua
//    ngay sau khi parse, không đưa vào xử lý;
//  - tải danh sách orders 120 ngày 1 lần duy nhất cho cả request và
//    tái dùng cho cả hai sheet khi type = "both";
//  - vẫn giữ dedup theo đơn + chỉ upsert khi ngày thay đổi (logic gốc),
//    nên DB chỉ ghi những đơn thực sự đổi ngày.
//  - sau mỗi lần quét thành công, ghi sheet_<type>_last_scan_at vào
//    system_configs để Admin hiển thị "lần quét trước".

const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? ''
const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
}

// Gate 401/403 tra ve kem CORS headers de frontend doc duoc loi.
const withCors = async (r: Response) =>
  new Response(await r.text(), { status: r.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

function extractSheetId(url: string): string | null {
    const matches = url.match(/\/d\/([a-zA-Z0-9-_]+)/);
    return matches ? matches[1] : null;
}

function parseVietnameseDate(dateStr: string): string | null {
    if (!dateStr) return null;
    const parts = dateStr.trim().split(/[\/\-]/);
    if (parts.length === 3) {
        const day = parts[0].padStart(2, '0');
        const month = parts[1].padStart(2, '0');
        const year = parts[2];
        const d = new Date(`${year}-${month}-${day}T00:00:00.000Z`);
        return isNaN(d.getTime()) ? null : d.toISOString();
    }
    const fallback = new Date(dateStr);
    return isNaN(fallback.getTime()) ? null : fallback.toISOString();
}

const getSafeDateStr = (dStr: string | null | undefined): string | null => {
    if (!dStr) return null;
    const d = new Date(dStr);
    return isNaN(d.getTime()) ? null : d.toISOString().substring(0, 10);
};

// Hàm "Siêu tẩy rửa" - Xóa sạch mọi ký tự không phải là chữ hoặc số
const cleanCode = (code: string | null | undefined): string => {
    if (!code) return '';
    return String(code).replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
};

const normHeader = (h: string | null | undefined): string =>
    String(h ?? '').trim().toLowerCase();

// Parse map JSON từ system_configs. Trả null nếu chưa có / lỗi -> dùng cách cũ.
function parseMapConfig(raw: string | null | undefined): {
    codeChain: { db: 'id' | 'carrier_code', header: string }[],
    dateHeader: string
} | null {
    if (!raw) return null;
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || !Array.isArray(parsed.code_chain) || parsed.code_chain.length === 0) return null;
        if (!parsed.date_header || typeof parsed.date_header !== 'string') return null;
        const codeChain = parsed.code_chain
            .filter((c: any) => c && (c.db === 'id' || c.db === 'carrier_code') && c.header && String(c.header).trim())
            .map((c: any) => ({ db: c.db as 'id' | 'carrier_code', header: String(c.header).trim() }));
        if (codeChain.length === 0) return null;
        return { codeChain, dateHeader: String(parsed.date_header).trim() };
    } catch {
        return null;
    }
}

type OrderMaps = {
    idMap: Map<string, string>,
    carrierMap: Map<string, string>,
    existingDataMap: Map<string, { carrier_date: string | null, printed_at: string | null }>,
};

async function processSheet(opts: {
    supabase: any,
    label: string,
    sheetUrl: string | undefined,
    gid: string,
    dateField: 'carrier_date' | 'printed_at',
    mapConfig: ReturnType<typeof parseMapConfig>,
    maps: OrderMaps,
    privileged: boolean,
}) {
    const { supabase, label, sheetUrl, gid, dateField, mapConfig, maps, privileged } = opts;
    if (!sheetUrl) return { skipped: true, reason: 'Chưa cấu hình link sheet' };
    const sheetId = extractSheetId(sheetUrl);
    if (!sheetId) return { skipped: true, reason: 'Link sheet không trích được sheet id' };

    const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid || '0'}`;
    const res = await fetch(csvUrl);
    const csvText = await res.text();

    if (csvText.includes('<!DOCTYPE html>') || csvText.includes('<html')) {
        throw new Error(`File Sheet '${label}' chưa mở công khai quyền xem!`);
    }

    // Parse dạng mảng (header: false) để giữ đúng số dòng của sheet:
    // hàng 1 = tiêu đề, hàng 2 trở đi = dữ liệu. Papa header:true sẽ
    // làm mất số dòng gốc khi có dòng trống bị skip.
    const parsed = Papa.parse(csvText, { header: false, skipEmptyLines: false });
    const rows = (parsed.data as any[][]) || [];
    if (rows.length === 0) {
        return { total_rows_parsed: 0, matched: 0, skipped_not_found: 0, final_unique_updated: 0 };
    }
    const headerRow = rows[0].map((c: any) => String(c ?? ''));
    const headerIndex = new Map<string, number>();
    headerRow.forEach((h: string, idx: number) => {
        const n = normHeader(h);
        if (n && !headerIndex.has(n)) headerIndex.set(n, idx);
    });

    // Xác định cột mã + cột ngày.
    // Có map: dùng đúng map. Không có map: cách cũ.
    let codeColumns: { db: 'id' | 'carrier_code', col: number, header: string }[] = [];
    let dateCol = -1;
    let missingHeaders: string[] = [];
    if (mapConfig) {
        for (const entry of mapConfig.codeChain) {
            const col = headerIndex.get(normHeader(entry.header));
            if (col === undefined) missingHeaders.push(entry.header);
            else codeColumns.push({ db: entry.db, col, header: entry.header });
        }
        const dc = headerIndex.get(normHeader(mapConfig.dateHeader));
        if (dc === undefined) missingHeaders.push(mapConfig.dateHeader);
        else dateCol = dc;
        if (missingHeaders.length > 0) {
            throw new Error(`Sheet '${label}' thiếu tiêu đề ở hàng 1: ${missingHeaders.join(', ')}. Kiểm tra lại cấu hình cột.`);
        }
    } else {
        const legacyCodeHeaders = ['mã vận đơn', 'mã đơn hàng', 'mã đơn'];
        const foundCode = legacyCodeHeaders.map(h => headerIndex.get(h)).find(c => c !== undefined);
        const dc = headerIndex.get('ngày');
        if (foundCode === undefined || dc === undefined) {
            throw new Error(`Sheet '${label}' thiếu cột mã đơn hoặc cột "ngày" ở hàng 1.`);
        }
        // Cách cũ: 1 cột mã, thử mã vận đơn trước rồi tới ID.
        codeColumns = [
            { db: 'carrier_code', col: foundCode, header: headerRow[foundCode] },
            { db: 'id', col: foundCode, header: headerRow[foundCode] },
        ];
        dateCol = dc;
    }

    const updatesRows: { targetOrderId: string, date: string }[] = [];
    const missing: any[] = [];
    const conflicts: any[] = [];
    let countIdMatch = 0;
    let countCarrierMatch = 0;
    let countSkipped = 0;
    let countNotFound = 0;
    let countInvalidDate = 0;
    let countEmpty = 0;
    let dataRows = 0;

    for (let r = 1; r < rows.length; r++) {
        const row = rows[r] || [];
        const sheetRowNumber = r + 1; // hàng 1 là tiêu đề nên dữ liệu bắt đầu ở hàng 2
        const cell = (col: number) => String(row[col] ?? '').trim();
        const codeValues = codeColumns.map(cc => ({
            db: cc.db, header: cc.header, raw: cell(cc.col), cleaned: cleanCode(cell(cc.col)),
        }));
        const hasAnyCode = codeValues.some(v => v.cleaned);
        const dateRaw = cell(dateCol);
        const validDate = parseVietnameseDate(dateRaw);
        const allEmpty = !hasAnyCode && !dateRaw;
        if (allEmpty) { countEmpty++; continue; }
        dataRows++;

        if (!hasAnyCode || !validDate) {
            // Không tính vào "không tìm thấy": dòng này thiếu mã hoặc thiếu
            // ngày hợp lệ nên không thể cập nhật, khác với mã có nhưng DB không có.
            if (!validDate) countInvalidDate++;
            countSkipped++;
            continue;
        }

        // Thử theo đúng thứ tự code_chain đã cấu hình.
        let targetOrderId: string | null = null;
        let matchedVia: string | null = null;
        const matchedOrders = new Map<string, string>(); // orderId -> db field đã khớp
        for (const v of codeValues) {
            if (!v.cleaned) continue;
            const hit = v.db === 'id' ? maps.idMap.get(v.cleaned) : maps.carrierMap.get(v.cleaned);
            if (hit) {
                matchedOrders.set(hit, v.db);
                if (!targetOrderId) { targetOrderId = hit; matchedVia = v.db; }
            }
        }
        if (matchedOrders.size > 1) {
            // Cột A khớp đơn này, cột B lại khớp đơn khác: ưu tiên cột
            // đứng trước nhưng ghi lại để owner/super_admin kiểm tra.
            conflicts.push({
                sheet_row: sheetRowNumber,
                codes: codeValues.map(v => ({ db: v.db, header: v.header, raw: v.raw })),
                date_raw: dateRaw,
                matched_orders: Array.from(matchedOrders.entries()).map(([orderId, db]) => ({ order_id: orderId, via: db })),
                chosen_order_id: targetOrderId,
            });
        }

        if (targetOrderId) {
            if (matchedVia === 'id') countIdMatch++; else countCarrierMatch++;
            updatesRows.push({ targetOrderId, date: validDate });
        } else {
            countSkipped++;
            countNotFound++;
            if (privileged) {
                missing.push({
                    sheet_row: sheetRowNumber,
                    codes: codeValues.map(v => ({ db: v.db, header: v.header, raw: v.raw, cleaned: v.cleaned })),
                    date_raw: dateRaw,
                });
            }
        }
    }

    updatesRows.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    const updatesMap = new Map<string, string>();
    updatesRows.forEach(item => updatesMap.set(item.targetOrderId, item.date));

    const upsertBody: any[] = [];
    for (const [id, newDateISO] of updatesMap.entries()) {
        const currentData = maps.existingDataMap.get(id);
        const newDateStr = getSafeDateStr(newDateISO);
        const currDateStr = getSafeDateStr(currentData ? (currentData as any)[dateField] : null);
        if (newDateStr !== currDateStr) {
            upsertBody.push({ id, [dateField]: newDateISO });
        }
    }

    if (upsertBody.length > 0) {
        await supabase.from('orders').upsert(upsertBody, { onConflict: 'id' });
    }

    return {
        total_rows_parsed: dataRows,
        matched: countIdMatch + countCarrierMatch,
        matched_by_id: countIdMatch,
        matched_by_carrier: countCarrierMatch,
        // Chỉ đếm dòng có mã + ngày hợp lệ nhưng DB không có đơn.
        // Dòng thiếu mã hoặc ngày không hợp lệ tính riêng, không tính vào đây.
        skipped_not_found: countNotFound,
        skipped_invalid_date: countInvalidDate,
        skipped_empty_rows: countEmpty,
        filtered_out_no_changes: updatesMap.size - upsertBody.length,
        final_unique_updated: upsertBody.length,
        missing_count: countNotFound,
        // Chỉ trả danh sách đầy đủ cho owner / super_admin (privileged).
        // Người gọi khác nhận mảng rỗng nhưng vẫn có missing_count.
        missing: privileged ? missing : [],
        conflicts: privileged ? conflicts : [],
    };
}

// --- Sheet "Hàng đặt chưa về": sổ đặt hàng từ xưởng ---
// Hàng 1 = tiêu đề (Ngày / Số phiếu / Mã / Số lượng / Số lượng chưa về).
// Tìm cột theo TÊN tiêu đề (không phân biệt hoa/thường, có trim) để
// sheet thêm/bớt cột phụ vẫn đọc được, miễn 3 cột chính còn đó.
function findOrderedColumns(headerRow: any[]) {
    const headerIndex = new Map();
    headerRow.forEach((h: any, idx: number) => {
        const n = normHeader(h);
        if (n && !headerIndex.has(n)) headerIndex.set(n, idx);
    });
    const dateCol = headerIndex.get('ngày');
    const skuCol = headerIndex.get('mã');
    const qtyCol = headerIndex.get('số lượng chưa về');
    if (dateCol === undefined || skuCol === undefined || qtyCol === undefined) return null;
    return { dateCol, skuCol, qtyCol };
}

function parseOrderedQty(raw: string) {
    const t = String(raw ?? '').trim().replace(/\s/g, '');
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) ? n : null;
}

// Gộp các dòng đặt hàng theo mã SKU: ngày đặt gần nhất = ngày lớn nhất,
// SL chưa về = cộng hết các dòng của mã đó (kể cả số âm do giao thừa).
// rows = toàn bộ sheet đã parse (hàng 1 là tiêu đề, dữ liệu từ hàng 2).
function aggregateOrderedRows(rows: any[][], cols: any) {
    const bySku = new Map();
    let totalRows = 0, skippedEmpty = 0, skippedInvalid = 0;
    for (let r = 1; r < rows.length; r++) {
        const row = rows[r] || [];
        const cell = (col: number) => String(row[col] ?? '').trim();
        const sku = cell(cols.skuCol).toUpperCase();
        const dateRaw = cell(cols.dateCol);
        const qtyRaw = cell(cols.qtyCol);
        if (!sku && !dateRaw && !qtyRaw) { skippedEmpty++; continue; }
        totalRows++;
        const dateIso = parseVietnameseDate(dateRaw);
        const qty = parseOrderedQty(qtyRaw);
        if (!sku || !dateIso || qty === null) { skippedInvalid++; continue; }
        const ms = new Date(dateIso).getTime();
        const cur = bySku.get(sku);
        if (!cur) {
            bySku.set(sku, { sku, latestDateMs: ms, latestDate: dateIso.substring(0, 10), totalNotArrived: qty, orderCount: 1 });
        } else {
            if (ms > cur.latestDateMs) { cur.latestDateMs = ms; cur.latestDate = dateIso.substring(0, 10); }
            cur.totalNotArrived += qty;
            cur.orderCount += 1;
        }
    }
    const skus = [...bySku.values()]
        .map((v: any) => { const { latestDateMs, ...rest } = v; return rest; })
        .sort((a: any, b: any) => (b.totalNotArrived - a.totalNotArrived) || a.sku.localeCompare(b.sku));
    return { total_rows_parsed: totalRows, sku_count: skus.length, skipped_empty_rows: skippedEmpty, skipped_invalid: skippedInvalid, skus };
}

async function processOrderedSheet(opts: { label: string, sheetUrl: string | undefined, gid: string }) {
    const { label, sheetUrl, gid } = opts;
    if (!sheetUrl) return { skipped: true, reason: 'Chưa cấu hình link sheet Hàng đặt chưa về' };
    const sheetId = extractSheetId(sheetUrl);
    if (!sheetId) return { skipped: true, reason: 'Link sheet không trích được sheet id' };

    const csvUrl = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${gid || '0'}`;
    const res = await fetch(csvUrl);
    const csvText = await res.text();

    if (csvText.includes('<!DOCTYPE html>') || csvText.includes('<html')) {
        throw new Error(`File Sheet '${label}' chưa mở công khai quyền xem!`);
    }

    const parsed = Papa.parse(csvText, { header: false, skipEmptyLines: false });
    const rows = (parsed.data as any[][]) || [];
    if (rows.length === 0) {
        return { total_rows_parsed: 0, sku_count: 0, skipped_empty_rows: 0, skipped_invalid: 0, skus: [] };
    }
    const cols = findOrderedColumns(rows[0].map((c: any) => String(c ?? '')));
    if (!cols) {
        throw new Error(`Sheet '${label}' thiếu cột ở hàng 1: cần đủ 3 cột "Ngày", "Mã", "Số lượng chưa về".`);
    }
    return aggregateOrderedRows(rows, cols);
}

serve(async (req) => {
    if (req.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders })
    }

    try {
        const supabase = createClient(supabaseUrl, supabaseServiceKey);

        // Loại quét: body có thể rỗng (lời gọi cũ) -> "both".
        let reqType: string = 'both';
        try {
            const body = await req.clone().json();
            if (body && (body.type === 'daily' || body.type === 'print' || body.type === 'both' || body.type === 'ordered')) reqType = body.type;
        } catch { /* body rỗng hoặc không phải JSON: giữ "both" */ }

        // Batch 2 (2026-12-07): MOI loai quet deu doi dang nhap
        // (requireAuth). Quet don di / don in (daily/print/both) doi
        // them quyen sheets.scan (owner/manager/admin/super_admin theo
        // goi quyen — Batch 4 them sheets.scan vao goi admin vi nut quet
        // nam trong trang Admin / Mobile, admin bam duoc tu truoc); quet
        // 'ordered' (Hang dat chua ve, chi doc tong hop tu sheet cong
        // khai) chi can dang nhap. Truoc day quet chay khong can dang
        // nhap, chi co log day du la can owner/super_admin.
        // 2026-12-07 (sua sau audit): cron hang ngay
        // (job pg_cron sync-google-sheets-job, 00:00) goi khong co JWT
        // — chap nhan header x-cron-secret == Edge Secret CRON_SECRET,
        // giong sync-ecom-returns. CRON_SECRET trong thi duong nay tat
        // (fail closed). Cron chi quet, khong xem log day du
        // (privileged=false vi user=null).
        const cronSecret = Deno.env.get('CRON_SECRET') || '';
        const cronHeader = (req.headers.get('x-cron-secret') || '').trim();
        const cronOk = Boolean(cronSecret) && Boolean(cronHeader) && cronHeader === cronSecret;
        const auth = cronOk ? null : await requireAuth(req, supabase);
        if (auth instanceof Response) return withCors(auth);
        const user = auth;
        if (!cronOk && (reqType === 'daily' || reqType === 'print' || reqType === 'both')) {
          const gate = await requirePermission(req, supabase, 'sheets.scan');
          if (gate instanceof Response) return withCors(gate);
        }

        // Quyền xem log đầy đủ: chi tai khoan co quyen
        // config.edit_sensitive (owner + super_admin theo goi quyen;
        // manager cung co quyen nay theo goi gan-full). Thay check
        // user_metadata.is_owner / role cu (user tu sua duoc).
        // Token service-role KHONG bao gio duoc dac quyen: no khong
        // phai JWT user nen requireAuth o tren da tu choi no (401) —
        // quy tac cu van giu, manh hon truoc.
        const privileged = hasPermission(user, 'config.edit_sensitive');

        const pastDaysAgo = new Date();
        pastDaysAgo.setDate(pastDaysAgo.getDate() - 120);
        const dateLimitStr = pastDaysAgo.toISOString();

        const { data: configs } = await supabase.from('system_configs').select('*').in('key', [
            'sheet_daily_url', 'sheet_daily_gid',
            'sheet_print_url', 'sheet_print_gid',
            'sheet_daily_map', 'sheet_print_map',
            'sheet_ordered_url', 'sheet_ordered_gid',
            'sheet_ordered_lunara_url', 'sheet_ordered_lunara_gid'
        ]);

        const configMap: Record<string, string> = {};
        configs?.forEach(c => configMap[c.key] = c.value);

        // Sheet Hàng đặt chưa về không cần đối chiếu orders nên bỏ qua
        // bước tải 120 ngày đơn (tiết kiệm 1 lần quét lớn mỗi lần mở
        // trang Check hàng giục về).
        let maps: OrderMaps = { idMap: new Map(), carrierMap: new Map(), existingDataMap: new Map() };
        const carrierCodeToIdMap = new Map<string, string>();
        const systemOrderIdMap = new Map<string, string>();
        const existingDataMap = new Map<string, { carrier_date: string | null, printed_at: string | null }>();
        if (reqType !== 'ordered') {
        let allRecentOrders: any[] = [];
        let page = 0;
        const pageSize = 1000;
        let hasMore = true;

        while (hasMore) {
            const { data: chunk, error: chunkError } = await supabase
                .from('orders')
                .select('id, carrier_code, carrier_date, printed_at')
                .gte('created_at', dateLimitStr)
                .order('created_at', { ascending: false })
                .range(page * pageSize, (page + 1) * pageSize - 1);

            if (chunkError) throw chunkError;

            if (!chunk || chunk.length === 0) {
                hasMore = false;
            } else {
                allRecentOrders = [...allRecentOrders, ...chunk];
                if (chunk.length < pageSize) {
                    hasMore = false;
                } else {
                    page++;
                }
            }
        }

        allRecentOrders.forEach(o => {
            const originalId = o.id;
            const cleanId = cleanCode(originalId);
            systemOrderIdMap.set(cleanId, originalId);
            existingDataMap.set(originalId, {
                carrier_date: o.carrier_date,
                printed_at: o.printed_at
            });
            if (o.carrier_code) {
                const safeCarrier = cleanCode(o.carrier_code);
                if (safeCarrier) {
                    carrierCodeToIdMap.set(safeCarrier, originalId);
                }
            }
        });

        maps = { idMap: systemOrderIdMap, carrierMap: carrierCodeToIdMap, existingDataMap };
        }

        const debugSummary: any = {
            supabase_total_orders_120d: systemOrderIdMap.size,
            requested_type: reqType,
            missing_log_privileged: privileged,
            daily_sheet: {},
            print_sheet: {},
            ordered_sheet: {},
            ordered_sheet_lunara: {}
        };

        const nowIso = new Date().toISOString();
        const markScanned = async (key: string) => {
            try { await supabase.from('system_configs').upsert({ key, value: nowIso }, { onConflict: 'key' }); } catch { /* không chặn kết quả quét */ }
        };

        // Quét từng sheet được chọn. Sheet lỗi thì ghi lỗi riêng cho sheet
        // đó, vẫn tiếp tục sheet còn lại khi type = "both" (khác cách cũ
        // là lỗi sheet đơn đi sẽ chặn luôn sheet đơn in).
        if (reqType === 'daily' || reqType === 'both') {
            try {
                debugSummary.daily_sheet = await processSheet({
                    supabase, label: 'Đơn Đi', sheetUrl: configMap['sheet_daily_url'],
                    gid: configMap['sheet_daily_gid'] || '0', dateField: 'carrier_date',
                    mapConfig: parseMapConfig(configMap['sheet_daily_map']), maps, privileged,
                });
                await markScanned('sheet_daily_last_scan_at');
            } catch (e: any) {
                debugSummary.daily_sheet = { error: e.message };
            }
        }
        if (reqType === 'print' || reqType === 'both') {
            try {
                debugSummary.print_sheet = await processSheet({
                    supabase, label: 'Đơn In', sheetUrl: configMap['sheet_print_url'],
                    gid: configMap['sheet_print_gid'] || '0', dateField: 'printed_at',
                    mapConfig: parseMapConfig(configMap['sheet_print_map']), maps, privileged,
                });
                await markScanned('sheet_print_last_scan_at');
            } catch (e: any) {
                debugSummary.print_sheet = { error: e.message };
            }
        }
        // Hàng đặt chưa về có 2 sheet (2 kho): AMELIE và LUNARA.
        if (reqType === 'ordered') {
            const orderedSheets = [
                { key: 'ordered_sheet', label: 'Hàng đặt chưa về (AMELIE)', urlKey: 'sheet_ordered_url', gidKey: 'sheet_ordered_gid', scanKey: 'sheet_ordered_last_scan_at' },
                { key: 'ordered_sheet_lunara', label: 'Hàng đặt chưa về (LUNARA)', urlKey: 'sheet_ordered_lunara_url', gidKey: 'sheet_ordered_lunara_gid', scanKey: 'sheet_ordered_lunara_last_scan_at' },
            ];
            for (const s of orderedSheets) {
                try {
                    debugSummary[s.key] = await processOrderedSheet({
                        label: s.label, sheetUrl: configMap[s.urlKey],
                        gid: configMap[s.gidKey] || '0',
                    });
                    await markScanned(s.scanKey);
                } catch (e: any) {
                    debugSummary[s.key] = { error: e.message };
                }
            }
        }

        console.log("📊 [DEBUG SUMMARY RESULTS]:", JSON.stringify(debugSummary, null, 2));

        return new Response(JSON.stringify({
            success: true,
            message: "Đồng bộ hoàn tất rực rỡ!",
            debug: debugSummary
        }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 200
        });

    } catch (error: any) {
        console.error("❌ Lỗi hệ thống:", error.message);
        return new Response(JSON.stringify({ error: error.message }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            status: 500
        });
    }
})
