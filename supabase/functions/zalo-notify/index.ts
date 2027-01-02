import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { formatCheckHang, formatStockSheet, parseCsv } from "./stock-sheet.ts";
import { hasOtherMentionText, isImageLookupIntent, isSummaryCountQuestion } from "./intent.ts";
import { sanitizeAiSql, validateAiAnswerPeriod, validateAiSqlPeriod } from "./sql-guard.ts";
import { formatCreatorStockAnswer, formatCreatorStockUncertain, isCreatorStockQuestion, parseCreatorStockQuestion, selectCreatorStockOrders } from "./creator-stock.ts";
import { redactQa } from "./qa-log.ts";
import { checkOrderStockConclusion, formatCheckOrderStock } from "./check-order.ts";
import { addPendingAction, classifyPendingReply, describePendingAction, extractReplyContext, extractSentMessageId, formatPendingConfirmPrompt, removePendingAction, serializePendingActions, splitPendingActions } from "./pending-actions.ts";
import { addDirective, applicableDirectives, appendFakeFootnote, hasFakeDirective, ownerModePrompt, parseOwnerModeCommand, sanitizeOwnerMode } from "./owner-mode.ts";
import { appendUnpackedReason, fetchUnpackedReasonBreakdown, fetchUnpackedReasonLabels, formatUnpackedReasonLines, isUnpackedReturnOrder } from "./unpacked-reasons.ts";
import { RETURN_EXCEL_HEADERS, RETURN_EXCEL_WIDTHS, alertReasonBreakdown, buildReturnExcel, buildXlsxSheets, extractProductCode, formatVnDate, matchReturns, normalizeReturnText, parseReturnPeriod, parseReturnQuestion, periodText, returnExcelRows, returnListLines, returnMoneyNote, shouldSendExcel } from "./returns.ts";
import { REPORT_DETAIL_HINT, REPORT_EXCEL_MAX_BYTES, REPORT_EXCEL_MAX_ROWS, addReportContext, chooseReportContext, detailRowCount, parseReportExcelRequest, reportContextLabel, sanitizeReportContexts, sanitizeReportDetail, sheetName } from "./report-excel.ts";
import { BBBG_SHIPPED_STATUSES, bbbgBreakdown, bbbgOrderLine, bbbgWindow, formatVnDateKey, markBbbgReported, sanitizeBbbgLedger, selectBbbgCandidates, shouldMarkBbbgReport } from "./bbbg-report.ts";
import { PACKED_NOT_SHIPPED_STATUSES, packedNotShippedCarrierBreakdown, packedNotShippedCutoff, packedNotShippedCutoffLabel, stripPackedNotShippedListFromTemplate, packedNotShippedStatusBreakdown, selectPackedNotShipped } from "./packed-not-shipped.ts";
import { filterSizeBreakAlerts, formatSizeBreakList, pendingVariantNames, selectStockSheet, stockSheetCsvUrl, stockSheetHasGid } from "./size-break-report.ts";
import { calculateRevenue, fetchRevenueRows, selectRevenueEmployee } from "./revenue.ts";
import { fetchAll } from "./pagination.ts";
import { DEFAULT_CASE_MEMORY, UNCERTAINTY_PROMPT_RULE, matchedCases, normalizeCaseMemory, relevantCases } from "./case-memory.ts";
import { MAX_REPORT_MENTIONS, ackPersonalOutbox, buildPersonalWebhookBody, captureReplyFile, captureReplyText, claimPersonalOutbox, enqueuePersonalOutbox, isInterjectCaptureActive, isReplyCaptureActive, mentionCandidates, newOutboxId, personalThreadForChat, resolveReportMentions, runWithReplyCapture, sanitizeMentionTargets, sanitizePersonalChannelConfig, sanitizePersonalOutbox, sanitizeReportMentionIds, timingSafeEqualStr } from "./personal-channel.ts";
import { QUEUE_CANCEL_FROM, QUEUE_RETRY_FROM, QUEUE_STATUSES, applySetBlock, blockedUsersWithNames, canCancelQueue, canRetryQueue, clampAdminLimit, mergeQaRows, parseBlockedList, queueCancelPatch, queueRetryPatch, sanitizeQueueRow } from "./mobile-bot-admin.ts";

// Bot Zalo thong bao don (Vinh duyet 16/12/2026).
// - save_token/status/test: chi Owner (JWT), token luu system_secrets.
// - webhook: Zalo goi, xac thuc X-Bot-Api-Secret-Token, ghi ma nhom.
// - report: pg_cron goi bang x-cron-secret, type overdue|stale|summary.
// === BEGIN SHARED PERMISSIONS (copied from supabase/functions/_shared/permissions.ts — keep in sync, do not hand-edit) ===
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
// === END SHARED PERMISSIONS ===

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret, x-bot-api-secret-token, x-personal-listener-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const OWNER = "contact.hotavinh@gmail.com";
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const admin = () => createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
// ===== Tach data cung sang DB-BOT (project anh) 21/12/2026 =====
// DB chinh giu don/in/dong goi + khoa bootstrap (image_db_key, bot_db_url,
// bot_db_split_flags, nhanh/mcp/maintenance). DB-BOT giu cau hinh bot,
// bao cao, nhac viec, hang doi gui, lich lenh, QA log khi co bang
// (supabase/db_bot_schema.sql) VA da bam chuyen trong Admin (sao chep +
// bat co). Mac dinh moi nhom o DB chinh; loi/thieu bang ben DB-BOT thi
// tu fallback DB chinh cho request do. Sau khi clear ban cu, DB-BOT la
// nguon chuan; quay lui sao chep nguoc ve DB chinh truoc khi tat co.
const BOT_DB_GROUPS = ["config","reports","reminders","queue","scheduled","qa","telegram","kpi","static"] as const;
const BOT_DB_TABLE_GROUP: Record<string,string> = { zalo_reminders:"reminders", zalo_send_queue:"queue", scheduled_commands:"scheduled", zalo_qa_log:"qa", bot_users:"telegram", bot_groups:"telegram", bot_command_log:"telegram", warehouse_staff:"kpi", working_schedules:"kpi", kpi_criteria:"kpi", kpi_errors:"kpi", kpi_error_logs:"kpi", kpi_global_variables:"kpi", kpi_variable_logs:"kpi", static_configs:"static" };
const STATIC_TABLES = ["warehouse_staff","working_schedules","kpi_criteria","kpi_errors","kpi_error_logs","kpi_global_variables","kpi_variable_logs"];
const TELEGRAM_TABLES = ["bot_users","bot_groups","bot_command_log"];
const STATIC_CONFIG_KEYS = ["netpost_avg_product_weight_kg"];
const BOT_KV_BOOTSTRAP = new Set(["image_db_key","bot_db_url","bot_db_split_flags","nhanh_secret_key","wms_mcp_secret","maintenance_totp_secret"]);
const isBotKvKey = (key:string) => !BOT_KV_BOOTSTRAP.has(key) && (key.startsWith("zalo_") || ["gemini_api_key","groq_api_key","deepseek_api_key","telegram_bot_enabled","embed_cooldown_until","last_embed_result"].includes(key));
const botKvGroup = (key:string) => ["zalo_report_settings","zalo_bbbg_reported_orders","zalo_report_detail_contexts"].includes(key) ? "reports" : "config";
let botDbProbeCache: { at:number, ok:Record<string,boolean> } = { at:0, ok:{} };
async function mainSecret(main:any,key:string){ const {data}=await main.from("system_secrets").select("value").eq("key",key).maybeSingle(); return data?.value||""; }
async function routedClient(main:any){
  let flags:Record<string,string>={}; try{ flags=JSON.parse((await mainSecret(main,"bot_db_split_flags"))||"{}"); }catch{}
  const wanted=BOT_DB_GROUPS.filter(g=>flags[g]==="bot");
  const wrap=(bot:any,active:Set<string>)=>({ __main:main, __bot:bot, __flags:flags, __active:active,
    auth: main.auth,
    rpc: (...a:any[])=>main.rpc(...a),
    from:(table:string)=>{ const g=BOT_DB_TABLE_GROUP[table]; return (bot&&g&&active.has(g)) ? bot.from(table) : main.from(table); } });
  if(!wanted.length) return wrap(null,new Set());
  let url=(await mainSecret(main,"bot_db_url")).replace(/\/$/,"");
  if(!url){ try{ url=String(JSON.parse((await mainSecret(main,"zalo_bot_settings"))||"{}").imageDbUrl||"").replace(/\/$/,""); }catch{} }
  const key=await mainSecret(main,"image_db_key");
  if(!url||!key) return wrap(null,new Set());
  const bot=createClient(url,key);
  // Probe bang ben DB-BOT (cache 60s): thieu bang -> nhom do o lai DB chinh.
  if(Date.now()-botDbProbeCache.at>60000){
    const probeTable:Record<string,string>={config:"bot_kv",reports:"bot_kv",reminders:"zalo_reminders",queue:"zalo_send_queue",scheduled:"scheduled_commands",qa:"zalo_qa_log",telegram:"bot_users",kpi:"warehouse_staff",static:"static_configs"};
    const ok:Record<string,boolean>={};
    await Promise.all(wanted.map(async g=>{ try{ const {error}=await bot.from(probeTable[g]).select("*",{head:true,count:"exact"}).limit(1); ok[g]=!error; }catch{ ok[g]=false; } }));
    botDbProbeCache={at:Date.now(),ok};
  }
  return wrap(bot,new Set(wanted.filter(g=>botDbProbeCache.ok[g])));
}

async function botDbClient(sb:any){
  const main=sb?.__main||sb;
  let url=(await mainSecret(main,"bot_db_url")).replace(/\/$/,"");
  if(!url){ try{ url=String(JSON.parse((await mainSecret(main,"zalo_bot_settings"))||"{}").imageDbUrl||"").replace(/\/$/,""); }catch{} }
  const key=await mainSecret(main,"image_db_key");
  return (url&&key)?{bot:createClient(url,key),url}:null;
}
async function botDbStatus(sb:any){
  const main=sb?.__main||sb;
  let flags:any={}; try{ flags=JSON.parse((await mainSecret(main,"bot_db_split_flags"))||"{}"); }catch{}
  const cfg=await botDbClient(sb);
  const tables:Record<string,boolean|null>={bot_kv:null,zalo_reminders:null,zalo_send_queue:null,scheduled_commands:null,zalo_qa_log:null,product_images:null,bot_users:null,bot_groups:null,bot_command_log:null,warehouse_staff:null,working_schedules:null,kpi_criteria:null,kpi_errors:null,kpi_error_logs:null,kpi_global_variables:null,kpi_variable_logs:null,static_configs:null};
  if(cfg) await Promise.all(Object.keys(tables).map(async t=>{ try{ const {error}=await cfg.bot.from(t).select("*",{head:true,count:"exact"}).limit(1); tables[t]=!error; }catch{ tables[t]=false; } }));
  return { configured:!!cfg, flags, active:[...(sb?.__active||[])], tables };
}

async function fetchAllRows(client:any,table:string,order="created_at"){
  const rows:any[]=[]; const page=500;
  for(let off=0;;off+=page){
    let q=client.from(table).select("*");
    if(order) q=q.order(order,{ascending:true});
    // created_at khong duy nhat: them id lam khoa phu de phan trang on dinh.
    if(order==="created_at") q=q.order("id",{ascending:true});
    const {data,error}=await q.range(off,off+page-1);
    if(error) throw error;
    rows.push(...(data||[]));
    if(!data||data.length<page) break;
  }
  return rows;
}
async function upsertRows(client:any,table:string,rows:any[],onConflict?:string){
  for(let i=0;i<rows.length;i+=200){
    const q=onConflict?client.from(table).upsert(rows.slice(i,i+200),{onConflict}):client.from(table).upsert(rows.slice(i,i+200));
    const {error}=await q; if(error) throw error;
  }
}
const qaKey=(r:any)=>JSON.stringify([r.created_at||"",r.asker_name||"",r.question||"",r.matched_cases||"",r.reply||"",r.sheet_synced_at||""]);
async function copyMissingQa(fromRows:any[],toClient:any){
  const existing=new Set((await fetchAllRows(toClient,"zalo_qa_log")).map(qaKey));
  const missing=fromRows.filter(r=>!existing.has(qaKey(r))).map(({id,...r}:any)=>r);
  for(let i=0;i<missing.length;i+=200){ const {error}=await toClient.from("zalo_qa_log").insert(missing.slice(i,i+200)); if(error) throw error; }
  return missing.length;
}

const TABLE_PK:Record<string,string>={bot_users:"telegram_id",bot_groups:"chat_id",bot_command_log:"id",warehouse_staff:"id",working_schedules:"id",kpi_criteria:"id",kpi_errors:"id",kpi_error_logs:"id",kpi_global_variables:"id",kpi_variable_logs:"id",static_configs:"key"};
async function copyTablesVerified(fromClient:any,toClient:any,tables:string[]){
  const copied:Record<string,number>={};
  for(const table of tables){
    const rows=await fetchAllRows(fromClient,table,TABLE_PK[table]);
    await upsertRows(toClient,table,rows,TABLE_PK[table]);
    const pk=TABLE_PK[table];
    const toIds=new Set((await fetchAllRows(toClient,table,pk)).map((r:any)=>String(r[pk])));
    if(rows.some((r:any)=>!toIds.has(String(r[pk])))) throw new Error(`DB dich thieu du lieu ${table} sau sao chep`);
    copied[table]=rows.length;
  }
  return copied;
}
async function clearTablesVerified(main:any,bot:any,tables:string[]){
  // tables phai truyen theo thu tu xoa an toan FK (con truoc, cha sau).
  const copied=await copyTablesVerified(main,bot,[...tables].reverse());
  const deleted:Record<string,number>={};
  for(const table of tables){
    const rows=await fetchAllRows(main,table,TABLE_PK[table]);
    const pk=TABLE_PK[table];
    for(let i=0;i<rows.length;i+=200){ const {error}=await main.from(table).delete().in(pk,rows.slice(i,i+200).map((r:any)=>r[pk])); if(error) throw error; }
    deleted[table]=rows.length;
  }
  return {copied,deleted};
}
async function botDbClearOld(sb:any){
  const main=sb?.__main||sb; const cfg=await botDbClient(sb);
  if(!cfg) throw new Error("Chưa cấu hình URL/khóa DB-BOT");
  const st=await botDbStatus(sb);
  const missingTables=Object.entries(st.tables).filter(([,v])=>v!==true).map(([k])=>k);
  if(missingTables.length) throw new Error(`DB-BOT chưa có bảng: ${missingTables.join(", ")}`);
  if(!BOT_DB_GROUPS.every(g=>st.flags?.[g]==="bot"&&sb.__active?.has(g))) throw new Error(`Chưa bật đủ ${BOT_DB_GROUPS.length} nhóm DB-BOT, không clear bản cũ`);
  const copied:Record<string,number>={}; const deleted:Record<string,number>={}; const kept:Record<string,number>={};
  // KV: DB-BOT la nguon chuan sau migrate; chi bo sung khoa thieu hoac
  // ban DB chinh moi hon ro rang (fallback luc DB-BOT loi) truoc khi xoa.
  const {data:mainKv,error:mainKvErr}=await main.from("system_secrets").select("key,value,updated_at");
  if(mainKvErr) throw mainKvErr;
  const oldKv=(mainKv||[]).filter((r:any)=>isBotKvKey(r.key));
  const botKvRows=await fetchAllRows(cfg.bot,"bot_kv","key");
  const botKv=new Map(botKvRows.map((r:any)=>[r.key,r]));
  const kvToCopy=oldKv.filter((r:any)=>{ const b=botKv.get(r.key); return !b||(r.value!==b.value&&Date.parse(r.updated_at||"")>Date.parse(b.updated_at||"")); })
    .map((r:any)=>({key:r.key,value:r.value,updated_at:r.updated_at||new Date().toISOString()}));
  await upsertRows(cfg.bot,"bot_kv",kvToCopy); copied.bot_kv=kvToCopy.length;
  const botKvAfter=new Set((await fetchAllRows(cfg.bot,"bot_kv","key")).map((r:any)=>r.key));
  const missingKv=oldKv.filter((r:any)=>!botKvAfter.has(r.key)).map((r:any)=>r.key);
  if(missingKv.length) throw new Error(`DB-BOT thiếu khóa sau sao chép: ${missingKv.join(", ")}`);
  if(oldKv.length){ const {error}=await main.from("system_secrets").delete().in("key",oldKv.map((r:any)=>r.key)); if(error) throw error; }
  deleted.bot_kv=oldKv.length;
  // Bang nhac viec/lich lenh: bo sung dong thieu theo id, DB-BOT thang khi trung.
  for(const table of ["zalo_reminders","scheduled_commands"]){
    const mainRows=await fetchAllRows(main,table); const botIds=new Set((await fetchAllRows(cfg.bot,table)).map((r:any)=>String(r.id)));
    const missing=mainRows.filter((r:any)=>!botIds.has(String(r.id)));
    await upsertRows(cfg.bot,table,missing); copied[table]=missing.length;
    const botIdsAfter=new Set((await fetchAllRows(cfg.bot,table)).map((r:any)=>String(r.id)));
    if(mainRows.some((r:any)=>!botIdsAfter.has(String(r.id)))) throw new Error(`DB-BOT thiếu dữ liệu ${table} sau sao chép`);
    if(mainRows.length){ const {error}=await main.from(table).delete().in("id",mainRows.map((r:any)=>r.id)); if(error) throw error; }
    deleted[table]=mainRows.length;
  }
  // QA log id identity: doi chieu theo noi dung, khong ep id cu.
  const mainQa=await fetchAllRows(main,"zalo_qa_log");
  copied.zalo_qa_log=await copyMissingQa(mainQa,cfg.bot);
  const botQaKeys=new Set((await fetchAllRows(cfg.bot,"zalo_qa_log")).map(qaKey));
  if(mainQa.some((r:any)=>!botQaKeys.has(qaKey(r)))) throw new Error("DB-BOT thiếu QA log sau sao chép");
  if(mainQa.length){ const {error}=await main.from("zalo_qa_log").delete().in("id",mainQa.map((r:any)=>r.id)); if(error) throw error; }
  deleted.zalo_qa_log=mainQa.length;
  // Hang doi: claim pending ben chinh truoc de dispatcher khong gui trung,
  // chuyen sang DB-BOT roi xoa. Sending moi (<10 phut) giu lai vi co the
  // dang gui that; dispatcher se vet not o DB chinh.
  const preSending=new Set((await fetchAllRows(main,"zalo_send_queue")).filter((r:any)=>r.status==="sending"&&Date.parse(r.claimed_at||"")>Date.now()-10*60000).map((r:any)=>String(r.id)));
  await main.from("zalo_send_queue").update({status:"sending",claimed_at:new Date().toISOString()}).eq("status","pending");
  const mainQueue=await fetchAllRows(main,"zalo_send_queue");
  const botDedupe=new Set((await fetchAllRows(cfg.bot,"zalo_send_queue")).map((r:any)=>r.dedupe_key));
  const recentSending=mainQueue.filter((r:any)=>preSending.has(String(r.id)));
  const movable=mainQueue.filter((r:any)=>!preSending.has(String(r.id)));
  const queueMissing=movable.filter((r:any)=>!botDedupe.has(r.dedupe_key)).map((r:any)=>({...r,status:r.status==="sending"?"pending":r.status,claimed_at:null}));
  await upsertRows(cfg.bot,"zalo_send_queue",queueMissing,"dedupe_key"); copied.zalo_send_queue=queueMissing.length;
  const botDedupeAfter=new Set((await fetchAllRows(cfg.bot,"zalo_send_queue")).map((r:any)=>r.dedupe_key));
  if(movable.some((r:any)=>!botDedupeAfter.has(r.dedupe_key))) throw new Error("DB-BOT thiếu hàng đợi sau sao chép");
  if(movable.length){ const {error}=await main.from("zalo_send_queue").delete().in("id",movable.map((r:any)=>r.id)); if(error) throw error; }
  deleted.zalo_send_queue=movable.length; kept.zalo_send_queue=recentSending.length;
  const tg=await clearTablesVerified(main,cfg.bot,["bot_command_log","bot_groups","bot_users"]);
  Object.assign(copied,tg.copied); Object.assign(deleted,tg.deleted);
  const kpi=await clearTablesVerified(main,cfg.bot,["kpi_error_logs","kpi_variable_logs","working_schedules","kpi_criteria","kpi_errors","kpi_global_variables","warehouse_staff"]);
  Object.assign(copied,kpi.copied); Object.assign(deleted,kpi.deleted);
  const {data:staticRows,error:staticErr}=await main.from("system_configs").select("key,value").in("key",STATIC_CONFIG_KEYS);
  if(staticErr) throw staticErr;
  await upsertRows(cfg.bot,"static_configs",(staticRows||[]).map((r:any)=>({key:r.key,value:String(r.value??""),updated_at:new Date().toISOString()})),"key");
  copied.static_configs=(staticRows||[]).length;
  // Chua clear static_configs o DB chinh: netpost-quote con host DB chinh
  // va doc fallback system_configs. Chi clear sau khi doi hosting/URL.
  deleted.static_configs=0; kept.static_configs=(staticRows||[]).length;
  return {copied,deleted,kept};
}
async function botDbRollback(sb:any){
  const main=sb?.__main||sb; const cfg=await botDbClient(sb);
  if(!cfg) throw new Error("Chưa cấu hình URL/khóa DB-BOT");
  const st=await botDbStatus(sb);
  const missingTables=Object.entries(st.tables).filter(([,v])=>v!==true).map(([k])=>k);
  if(missingTables.length) throw new Error(`DB-BOT chưa có bảng: ${missingTables.join(", ")}`);
  const copied:Record<string,number>={};
  const botKv=await fetchAllRows(cfg.bot,"bot_kv","key");
  await upsertRows(main,"system_secrets",botKv.map((r:any)=>({key:r.key,value:r.value,updated_at:r.updated_at||new Date().toISOString()})));
  copied.bot_kv=botKv.length;
  for(const table of ["zalo_reminders","scheduled_commands"]){
    const rows=await fetchAllRows(cfg.bot,table); await upsertRows(main,table,rows); copied[table]=rows.length;
  }
  copied.zalo_qa_log=await copyMissingQa(await fetchAllRows(cfg.bot,"zalo_qa_log"),main);
  // Chuyen pending ve DB chinh: claim ben DB-BOT, sao chep, xoa ban pending
  // ben DB-BOT de dispatcher khong gui trung sau khi tat co.
  const {data:claimed,error:claimErr}=await cfg.bot.from("zalo_send_queue").update({status:"sending",claimed_at:new Date().toISOString()}).eq("status","pending").select("*");
  if(claimErr) throw claimErr;
  const botQueue=await fetchAllRows(cfg.bot,"zalo_send_queue");
  const mainDedupe=new Set((await fetchAllRows(main,"zalo_send_queue")).map((r:any)=>r.dedupe_key));
  const queueRows=botQueue.filter((r:any)=>!mainDedupe.has(r.dedupe_key)).map((r:any)=>({...r,status:r.status==="sending"?"pending":r.status,claimed_at:null}));
  await upsertRows(main,"zalo_send_queue",queueRows,"dedupe_key"); copied.zalo_send_queue=queueRows.length;
  if(claimed?.length){ const {error}=await cfg.bot.from("zalo_send_queue").delete().in("id",claimed.map((r:any)=>r.id)); if(error) throw error; }
  Object.assign(copied,await copyTablesVerified(cfg.bot,main,["bot_users","bot_groups","bot_command_log","warehouse_staff","kpi_criteria","kpi_errors","kpi_global_variables","working_schedules","kpi_error_logs","kpi_variable_logs"]));
  const staticRows=await fetchAllRows(cfg.bot,"static_configs","key");
  await upsertRows(main,"system_configs",staticRows.map((r:any)=>({key:r.key,value:r.value})),"key");
  copied.static_configs=staticRows.length;
  const flags=Object.fromEntries(BOT_DB_GROUPS.map(g=>[g,"main"]));
  const {error}=await main.from("system_secrets").upsert({key:"bot_db_split_flags",value:JSON.stringify(flags),updated_at:new Date().toISOString()});
  if(error) throw error;
  botDbProbeCache={at:0,ok:{}};
  return {copied,flags};
}
async function botDbMigrate(sb:any){
  const main=sb?.__main||sb; const cfg=await botDbClient(sb);
  if(!cfg) throw new Error("Chưa cấu hình URL/khóa DB-BOT (database ảnh)");
  const st=await botDbStatus(sb);
  const missing=Object.entries(st.tables).filter(([,v])=>v!==true).map(([k])=>k);
  if(missing.length) throw new Error(`DB-BOT chưa có bảng: ${missing.join(", ")}. Chạy supabase/db_bot_schema.sql trong SQL Editor của project ảnh trước.`);
  // 1) KV cau hinh bot (khong gom khoa bootstrap/Nhanh/MCP/maintenance).
  const {data:kvRows,error:kvErr}=await main.from("system_secrets").select("key,value");
  if(kvErr) throw kvErr;
  const kv=(kvRows||[]).filter((r:any)=>isBotKvKey(r.key)).map((r:any)=>({key:r.key,value:r.value,updated_at:new Date().toISOString()}));
  if(kv.length){ const {error}=await cfg.bot.from("bot_kv").upsert(kv); if(error) throw error; }
  // 2) Bang bot: sao chep toan bo, tru hang doi pending/sending (o lai
  // DB chinh cho dispatcher vet not, tranh gui trung). Upsert theo id.
  const copied:Record<string,number>={bot_kv:kv.length};
  for(const table of ["zalo_reminders","scheduled_commands","zalo_qa_log","zalo_send_queue"]){
    let rows:any[]=[]; const page=500;
    for(let off=0;;off+=page){ const {data,error}=await main.from(table).select("*").order("created_at",{ascending:true}).order("id",{ascending:true}).range(off,off+page-1); if(error) throw error; rows.push(...(data||[])); if(!data||data.length<page) break; }
    if(table==="zalo_send_queue") rows=rows.filter((r:any)=>!["pending","sending"].includes(r.status));
    for(let i=0;i<rows.length;i+=200){ const {error}=await cfg.bot.from(table).upsert(rows.slice(i,i+200)); if(error) throw error; }
    copied[table]=rows.length;
  }
  Object.assign(copied,await copyTablesVerified(main,cfg.bot,["bot_users","bot_groups","bot_command_log","warehouse_staff","kpi_criteria","kpi_errors","kpi_global_variables","working_schedules","kpi_error_logs","kpi_variable_logs"]));
  const {data:staticRows,error:staticErr}=await main.from("system_configs").select("key,value").in("key",STATIC_CONFIG_KEYS);
  if(staticErr) throw staticErr;
  await upsertRows(cfg.bot,"static_configs",(staticRows||[]).map((r:any)=>({key:r.key,value:String(r.value??""),updated_at:new Date().toISOString()})),"key");
  copied.static_configs=(staticRows||[]).length;
  // 3) Luu URL bootstrap + bat co tat ca nhom. Clear ban cu la action rieng.
  await main.from("system_secrets").upsert({key:"bot_db_url",value:cfg.url,updated_at:new Date().toISOString()});
  const flags=Object.fromEntries(BOT_DB_GROUPS.map(g=>[g,"bot"]));
  await main.from("system_secrets").upsert({key:"bot_db_split_flags",value:JSON.stringify(flags),updated_at:new Date().toISOString()});
  botDbProbeCache={at:0,ok:{}};
  return { copied, flags };
}

async function getSecret(sb: any, key: string) {
  if(sb?.__bot && isBotKvKey(key) && sb.__active?.has(botKvGroup(key))){
    try{ const {data,error}=await sb.__bot.from("bot_kv").select("value").eq("key",key).maybeSingle(); if(!error&&data) return data.value||""; }catch{}
  }
  return mainSecret(sb?.__main||sb,key);
}
async function setSecret(sb: any, key: string, value: string) {
  const main=sb?.__main||sb;
  if(sb?.__bot && isBotKvKey(key) && sb.__active?.has(botKvGroup(key))){
    const {error}=await sb.__bot.from("bot_kv").upsert({key,value,updated_at:new Date().toISOString()});
    if(error) throw error;
    return;
  }
  const { error } = await main.from("system_secrets").upsert({ key, value, updated_at: new Date().toISOString() }); if (error) throw error;
}
async function isMaintenanceOn(sb:any){
  try{
    const main=sb?.__main||sb;
    const {data,error}=await main.from("system_configs").select("value").eq("key","maintenance_mode").maybeSingle();
    if(error||!data) return false;
    return data.value===true||data.value==="true";
  }catch{ return false; }
}
const MAINTENANCE_REPLY="Hệ thống đang bảo trì, vui lòng thử lại sau ạ.";
const BOT_DEFAULTS = { enabled:true, aiEnabled:true, modelOrder:["gemini","groq","deepseek"], aiName:"WMS BOT", aiBirth:"16/12/2026", aiOwner:"VinhStudio by Hồ Tá Vinh", aiFunction:"Trợ lý tra cứu kho Amelie/Lunara", aiModelDisplay:"", permReadDb:true, permNhanhEdit:false, permSendOrder:false, allowedUsers:[] as string[], reminderUsers:[] as string[], imageDbUrl:"", caseMemory:DEFAULT_CASE_MEMORY, xungHo:{} as Record<string,string>, fixedNames:{} as Record<string,string>, sheets:[{ name:"Data theo dõi hàng", url:"https://docs.google.com/spreadsheets/d/1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0/edit#gid=0", description:"Theo dõi hàng đặt/đã giao/còn lại theo mã sản phẩm, có ngày đặt, PO và cột Dự kiến trả hàng; tra cứu khi hỏi mã hàng về bao nhiêu, còn thiếu bao nhiêu, lịch hàng về/ngày dự kiến khi nào" }] };
async function getBotSettings(sb:any){ try{ const raw=await getSecret(sb,"zalo_bot_settings"); const st={...BOT_DEFAULTS, ...(raw?JSON.parse(raw):{})}; const mo=(Array.isArray(st.modelOrder)?st.modelOrder:[]).filter((m:string)=>["gemini","groq","deepseek"].includes(m)); st.modelOrder=mo.length?[...new Set([...mo,...BOT_DEFAULTS.modelOrder])]:[...BOT_DEFAULTS.modelOrder]; if(!st.fixedNames||typeof st.fixedNames!=="object")st.fixedNames={}; if(!Array.isArray(st.reminderUsers))st.reminderUsers=[]; st.reminderUsers=st.reminderUsers.map(String); if(!Array.isArray(st.caseMemory))st.caseMemory=BOT_DEFAULTS.caseMemory; st.caseMemory=normalizeCaseMemory(st.caseMemory);
    if(Array.isArray(st.sheets))st.sheets=st.sheets.map((x:any)=>{ const known=String(x?.url||"").includes("1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0")||String(x?.name||"").toLowerCase().includes("data theo dõi hàng"); if(known&&!/dự kiến/i.test(String(x?.description||"")))return {...x,description:`${String(x?.description||"Theo dõi hàng đặt/đã giao/còn lại theo mã sản phẩm").trim()}; có ngày đặt, PO và cột Dự kiến trả hàng, dùng khi hỏi lịch hàng về/ngày dự kiến`}; return x; });
    return st; }catch{ return {...BOT_DEFAULTS}; } }

// Owner obedience/troll directives live in DB-BOT bot_kv. They are
// response-only and never authorize operational database/action changes.
async function getOwnerMode(sb:any){ return sanitizeOwnerMode(await getSecret(sb,"zalo_owner_mode")); }
async function saveOwnerMode(sb:any,state:any){ const clean=sanitizeOwnerMode(state); await setSecret(sb,"zalo_owner_mode",JSON.stringify(clean)); return clean; }

// mention-guard:start
// Zalo's documented webhook message has no mentions/reply fields (only
// message_id/date/message_type/from/chat/text and media fields), so parse
// undocumented variants defensively and fall back to @Name in text.
function shouldSkipOtherMention(msg: any, body: any, text: string, botId: string, hardAddressedToBot: boolean): boolean {
  const replyFields = ["reply_to_message","quoted_message","quote","reference","reply","quoted","reply_to","parent_message","referenced_message","reply_message"];
  const hasReply = replyFields.some((k) => {
    const v = msg?.[k] ?? body?.[k];
    return v !== undefined && v !== null && v !== "" && !(typeof v === "object" && Object.keys(v).length === 0);
  }) || !!(msg?.reply_to_message_id || msg?.quoted_message_id || msg?.parent_message_id || body?.reply_to_message_id);
  const rawMentions: any[] = [];
  for (const src of [msg, body]) {
    for (const k of ["mentions","mention","entities","tags","tagged_users","mentioned_users"]) {
      const v = src?.[k];
      if (Array.isArray(v)) rawMentions.push(...v);
      else if (v && typeof v === "object") rawMentions.push(v);
    }
  }
  type M = { id: string; name: string; offset: number; isBot: boolean };
  const mentions: M[] = [];
  for (const m of rawMentions) {
    if (typeof m === "string" || typeof m === "number") {
      const id = String(m);
      mentions.push({ id, name: "", offset: Number.MAX_SAFE_INTEGER, isBot: !!botId && id === botId });
      continue;
    }
    const type = String(m?.type || "").toLowerCase();
    if (type && !type.includes("mention") && !type.includes("tag")) continue;
    const id = String(m?.id ?? m?.user_id ?? m?.userId ?? m?.from?.id ?? m?.user?.id ?? "");
    const name = String(m?.name ?? m?.display_name ?? m?.displayName ?? m?.from?.display_name ?? m?.user?.display_name ?? "").trim();
    if (!id && !name) continue;
    const offset = Number(m?.offset ?? m?.start ?? m?.position ?? Number.MAX_SAFE_INTEGER);
    mentions.push({ id, name, offset: Number.isFinite(offset) ? offset : Number.MAX_SAFE_INTEGER,
      isBot: (!!botId && id === botId) || /^bot wms announcement$/i.test(name) || m?.is_bot === true });
  }
  if (!mentions.length) {
    // Text fallback: @Bot WMS Announcement is the bot; any other @Name is
    // another person. @Muse is the relay target, not a group member.
    for (const m of text.matchAll(/@([^\s@,;:!?()[\]{}<>]+(?:\s+[^\s@,;:!?()[\]{}<>]+){0,3})/gu)) {
      const raw = String(m[1] || "").trim();
      if (!raw || /^muse\b/i.test(raw)) continue;
      if (/^bot\s+wms\s+announcement\b/i.test(raw)) {
        mentions.push({ id: botId, name: "Bot WMS Announcement", offset: m.index ?? 0, isBot: true });
        continue;
      }
      // A person tag starts with a capitalised name word (or @all/@everyone);
      // this avoids treating emails/handles in ordinary text as tags.
      const first = raw.split(/\s+/)[0];
      if (!/^[\p{Lu}]/u.test(first) && !/^(all|everyone)$/i.test(first)) continue;
      mentions.push({ id: "", name: raw, offset: m.index ?? 0, isBot: false });
    }
  }
  mentions.sort((a, b) => a.offset - b.offset);
  const hasOther = mentions.some((m) => !m.isBot);
  if (!hasOther || !hasReply) return false;
  // Only stay silent when replying to the BOT's message while tagging
  // another person. Tagging another person together with the bot in a
  // normal message: answer normally. If quoted author is known and is
  // not the bot, answer; if unknown, bot received it via reply so treat
  // as reply to bot.
  let replyAuthorId = ""; let replyAuthorBot = false; let replyAuthorKnown = false;
  for (const k of replyFields) {
    const v = msg?.[k] ?? body?.[k];
    if (v && typeof v === "object") {
      const a = v.from || v.author || v.sender || v.user || {};
      replyAuthorId = String(a.id ?? v.from_id ?? v.author_id ?? v.sender_id ?? "");
      const aName = String(a.display_name ?? a.name ?? v.from_name ?? "");
      if (replyAuthorId || aName) { replyAuthorKnown = true; replyAuthorBot = (!!botId && replyAuthorId === botId) || /^bot wms announcement$/i.test(aName) || a.is_bot === true; }
      break;
    }
  }
  if (replyAuthorKnown && !replyAuthorBot) return false;
  return true;
}
// mention-guard:end

// pure-logic:start
function parseVnDateZalo(raw) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(raw || "").trim());
  if (!m) return null;
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2,"0")}-${String(d).padStart(2,"0")}`;
}
function parsePrintArgsZalo(args) {
  let limit = null, email = null, carrier = null, untilDate = null, orderId = null;
  const err = (error) => ({ limit, email, carrier, untilDate, orderId, error });
  for (const raw of args || []) {
    const arg = String(raw || "").trim(); if (!arg) continue;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(arg.toLowerCase())) {
      if (email) return err("Chỉ nhập 1 email. Ví dụ: inshopee 50 abc@gmail.com");
      email = arg.toLowerCase(); continue;
    }
    const iso = parseVnDateZalo(arg);
    if (iso) { if (untilDate) return err("Chỉ nhập 1 ngày. Ví dụ: inshopee 05/12/2026"); untilDate = iso; continue; }
    if (/^\d+$/.test(arg)) {
      if (arg.length >= 6) { if (orderId) return err("Chỉ nhập 1 mã đơn. Ví dụ: inshopee 898312368"); orderId = arg; continue; }
      const n = Number(arg);
      if (n <= 0) return err("Giới hạn phải là số nguyên dương. Ví dụ: inshopee 50");
      if (limit !== null) return err("Chỉ nhập 1 giới hạn. Ví dụ: inshopee 50");
      limit = n; continue;
    }
    if (/^[A-Za-z0-9&+.\-]{1,30}$/.test(arg) && /[A-Za-z]/.test(arg)) {
      if (carrier) return err("Chỉ nhập 1 ĐVVC. Ví dụ: inshopee GHN");
      carrier = arg.toUpperCase(); continue;
    }
    return err(`Không hiểu "${arg}". Dùng: inshopee [giới hạn] [ĐVVC] [ngày dd/mm/yyyy] [email]`);
  }
  if (orderId && (limit !== null || carrier || untilDate)) return err("In 1 đơn thì chỉ nhập mã đơn (+ email nếu cần).");
  return { limit, email, carrier, untilDate, orderId, error: null };
}
function isHardCommandZalo(ps) {
  const c = String(ps?.[0] || "").toLowerCase().replace(/^\//, "");
  const args = (ps || []).slice(1);
  const codeOk = (t) => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(t || "");
  const nameOk = (ts) => ts.length >= 1 && ts.length <= 5 && ts.every((t) => /^[\p{L}]+$/u.test(t));
  const carriers = ["spx","ghn","jt","j&t","ghtk","vtp","best","ninja","spx express","jt express","best express","giaohangnhanh","giaohangtietkiem","viettel"];
  switch (c) {
    case "check": case "checkdon": case "checkhang": case "khongnhac": case "nhaclai": case "t": case "bbbg":
      return args.length === 1 && codeOk(args[0]);
    case "huy":
      return args.length === 0 || (args.length === 1 && codeOk(args[0]));
    case "help": case "thieuhang": case "toilachu": case "xacnhan": case "lichsu":
      return args.length === 0;
    case "inshopee": case "intiktok":
      return args.length <= 4 && !parsePrintArgsZalo(args).error;
    case "setting":
      return args.length === 0 || (args.length === 1 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args[0].toLowerCase()));
    case "baocao":
      return args.length === 1 && ["quahan","duhang","tongket","tonthang"].includes(args[0].toLowerCase());
    case "block": case "unblock":
      return nameOk(args);
    case "checkdoanhso": {
      const m = String(args[0] || "").match(/^T(\d{1,2})$/i);
      return !!m && +m[1] >= 1 && +m[1] <= 12 && nameOk(args.slice(1));
    }
    case "kiemtra": {
      if (args.length === 0) return true;
      if (args.length === 1) return !!parseVnDateZalo(args[0]) || carriers.includes(args[0].toLowerCase());
      if (args.length === 2) return (carriers.includes(args[0].toLowerCase()) && !!parseVnDateZalo(args[1])) || carriers.includes(args.join(" ").toLowerCase());
      if (args.length === 3) return carriers.includes(args.slice(0, 2).join(" ").toLowerCase()) && !!parseVnDateZalo(args[2]);
      return false;
    }
    default: return false;
  }
}
function cancelBlockReason(status) {
  const st = Number(status);
  if ([58,63,64].includes(st)) return "đơn đã bị hủy rồi";
  if (st === 60) return "đơn đã giao thành công, không hủy được";
  if ([61,71,72,74].includes(st)) return "đơn đang/đã hoàn, không hủy theo lệnh này được";
  return "";
}
function cancelMethodFor(carrierCode) { return String(carrierCode || "").trim() ? "carrier" : "status"; }
function packingProgressVars(waitingPrint, packing, packedWaiting) {
  const a = Number(waitingPrint)||0, b = Number(packing)||0, c = Number(packedWaiting)||0;
  return { cho_in:String(a), dang_dong_goi:String(b), da_dong_cho_di:String(c), tong_tien_do:String(a+b+c) };
}
// pure-logic:end


const vnNow = () => new Date(Date.now() + 7 * 3600 * 1000);
const vnDateStr = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,"0")}-${String(d.getUTCDate()).padStart(2,"0")}`;
function displayId(o: any) { const ch = Number(o.sale_channel); return (ch===42||ch===48) && o.ecom_order_id ? String(o.ecom_order_id) : String(o.id); }
async function sendZalo(token: string, chatId: string, text: string) {
  // Kenh acc phu: thu cau tra loi vao response cho listener gui bang
  // acc phu, bot chinh thuc khong gui gi (AsyncLocalStorage theo request).
  if (captureReplyText(chatId, text)) return { ok: true, captured: true };
  const r = await fetch(`https://bot-api.zaloplatforms.com/bot${token}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, text }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok === false) throw new Error(d.description || d.message || `Zalo ${r.status}`);
  return d;
}
async function sendZaloFile(token: string, chatId: string, filename: string, bytes: Uint8Array, caption = "") {
  if (captureReplyFile(chatId, filename, bytes, caption)) return { ok: true, captured: true };
  const form = new FormData();
  form.append("chat_id", chatId);
  form.append("file_name", filename);
  if (caption) form.append("caption", caption.slice(0, 1000));
  form.append("file", new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), filename);
  const r = await fetch(`https://bot-api.zaloplatforms.com/bot${token}/sendFile`, { method: "POST", body: form });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.ok === false) throw new Error(d.description || d.message || `Zalo sendFile ${r.status}`);
  return d;
}
function sendTyping(token: string, chatId: string) {
  if (isReplyCaptureActive()) return; // acc phu tu tha reaction ghi nhan
  fetch(`https://bot-api.zaloplatforms.com/bot${token}/sendChatAction`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id: chatId, action: "typing" }) }).catch(() => {});
}
async function sendList(token: string, chatId: string, title: string, lines: string[]) {
  if (!lines.length) { await sendZalo(token, chatId, `${title}\nKhông có đơn nào.`); return 1; }
  const chunks: string[][] = []; let cur: string[] = []; let len = title.length + 30;
  for (const l of lines) { if (len + l.length + 1 > 1900 && cur.length) { chunks.push(cur); cur = []; len = title.length + 30; } cur.push(l); len += l.length + 1; }
  if (cur.length) chunks.push(cur);
  for (let i = 0; i < chunks.length; i++) await sendZalo(token, chatId, `${title} (${lines.length} đơn)${chunks.length>1?` - phần ${i+1}/${chunks.length}`:""}\n${chunks[i].join("\n")}`);
  return chunks.length;
}
// fetchAll dung chung o pagination.ts: bat buoc khoa sap xep, count
// exact + khu trung, thieu dong thi thu lai roi nem loi (khong tra so sai).
// --- Tra hang hoan tien xac dinh (22/12/2026) ---
// Loc theo return_created_at, loai yeu cau da huy (nhanh_status_id=3),
// khong de AI tu viet SQL cho intent nay.
const RETURN_SELECT = "return_id,platform_name,return_type,original_ecom_order_id,return_tracking_number,reason_name,amount,ecom_status_name,nhanh_status_id,nhanh_status_name,return_created_at,products";
async function fetchReturns(sb:any, fromIso:string, toExclusiveIso:string){
  return await fetchAll(sb,"ecom_return_orders",RETURN_SELECT,(q:any)=>q
    .gte("return_created_at",fromIso)
    .lt("return_created_at",toExclusiveIso),
    [{column:"return_created_at",ascending:false},"return_id"]);
}
async function fetchReturnDescriptions(sb:any, matched:any[]){
  const ids=[...new Set(matched.map((x:any)=>String(x.row.return_id||"")).filter(Boolean))];
  const rawById=new Map<string,any>();
  for(let i=0;i<ids.length;i+=200){
    const {data,error}=await sb.from("ecom_return_orders").select("return_id,raw_data").in("return_id",ids.slice(i,i+200));
    if(error) throw error;
    for(const r of data||[]) rawById.set(String(r.return_id),r.raw_data);
  }
  return matched.map((x:any)=>({...x,row:{...x.row,raw_data:rawById.get(String(x.row.return_id||""))||x.row.raw_data||null}}));
}
async function loadReturnReportContext(sb:any, chatId:string){
  try{
    const all=JSON.parse((await getSecret(sb,"zalo_return_report_context"))||"{}");
    const item=all?.[String(chatId)];
    if(!item || !Array.isArray(item.returnIds) || Date.now()-Number(item.at||0)>7*86400000) return null;
    return item;
  }catch{ return null; }
}
async function saveReturnReportContext(sb:any, chatId:string, item:any){
  try{
    const all=JSON.parse((await getSecret(sb,"zalo_return_report_context"))||"{}");
    const now=Date.now();
    for(const k of Object.keys(all)) if(now-Number(all[k]?.at||0)>7*86400000) delete all[k];
    all[String(chatId)]={...item,at:now};
    const keys=Object.keys(all).sort((a,b)=>Number(all[b]?.at||0)-Number(all[a]?.at||0)).slice(0,20);
    await setSecret(sb,"zalo_return_report_context",JSON.stringify(Object.fromEntries(keys.map(k=>[k,all[k]]))));
  }catch{}
}
// --- Excel chi tiet moi bao cao (Vinh duyet 25/12/2026) ---
// Snapshot ID/khoa luu DB-BOT bot_kv sau khi bao cao gui thanh cong.
// Chi Owner bot xuat Excel. Chi tiet doc lai luc hoi; don doi trang thai
// van trong file, don khong doc duoc ghi ro thay vi bien mat.
const reportDetail = (metricKey:string,title:string,entity:string,ids:any[],params:any={}):any => ({
  metricKey,title,entity,ids:[...new Set((ids||[]).map(String).filter(Boolean))],
  params,count:[...new Set((ids||[]).map(String).filter(Boolean))].length,
  generatedAt:new Date().toISOString(),
});
const reportRowsDetail = (metricKey:string,title:string,entity:string,headers:string[],rows:any[][],widths:number[]=[],params:any={}):any => ({
  metricKey,title,entity,ids:[],headers,rows,widths,params,count:rows.length,
  generatedAt:new Date().toISOString(),
});
async function loadReportDetailContexts(sb:any,chatId:string){
  const all=sanitizeReportContexts(await getSecret(sb,"zalo_report_detail_contexts"));
  const list=all[String(chatId)]||[];
  if(list.length) return list;
  // Khoa cu cua tra hang: dung tiep trong thoi gian chuyen doi.
  const old=await loadReturnReportContext(sb,chatId);
  if(old) return [{contextId:"",reportId:String(old.reportId||"tra_hang_ly_do_1600"),reportName:"Trả hàng hoàn tiền hôm nay: 5 lý do cần xử lý",sentAt:Number(old.at||Date.now()),details:[reportDetail("return_reason_alert","Trả hàng hoàn tiền","return",old.returnIds||[],{from:old.from,to:old.to})]}];
  return [];
}
async function saveReportDetailContext(sb:any,chatId:string,reportId:string,reportName:string,details:any[],test=false){
  const clean=(details||[]).map(sanitizeReportDetail).filter(Boolean);
  if(!clean.length) return null;
  const context={contextId:`BC-${Date.now().toString(36).toUpperCase().slice(-6)}${Math.floor(Math.random()*1296).toString(36).toUpperCase().padStart(2,"0")}`,reportId:String(reportId||""),reportName:String(reportName||"Báo cáo"),sentAt:Date.now(),...(test?{test:true}:{}),details:clean};
  try{
    const all=sanitizeReportContexts(await getSecret(sb,"zalo_report_detail_contexts"));
    await setSecret(sb,"zalo_report_detail_contexts",JSON.stringify(addReportContext(all,String(chatId),context as any)));
  }catch{}
  return context;
}
const withReportExcelHint=(text:string,details:any[])=>details?.length&&!String(text).includes(REPORT_DETAIL_HINT)?`${text}\n${REPORT_DETAIL_HINT}`:text;
function excelDateTime(value:any){
  const dt=new Date(String(value||"")); if(Number.isNaN(dt.getTime()))return "";
  const vn=new Date(dt.getTime()+7*3600000); const p=(n:number)=>String(n).padStart(2,"0");
  return `${p(vn.getUTCDate())}/${p(vn.getUTCMonth()+1)}/${vn.getUTCFullYear()} ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())}`;
}
async function fetchOrdersByIds(sb:any,ids:string[]){
  const byId=new Map<string,any>();
  for(let i=0;i<ids.length;i+=200){
    const chunk=ids.slice(i,i+200);
    const rows=await fetchAll(sb,"orders","id,ecom_order_id,sale_channel,status,carrier_name,carrier_code,created_by_name,created_at,printed_at,packed_at,order_value,handover_ids",(q:any)=>q.in("id",chunk),["id"]);
    for(const r of rows) byId.set(String(r.id),r);
  }
  return byId;
}
async function buildReportDetailSheets(sb:any,details:any[]){
  const used=new Set<string>(); const sheets:any[]=[]; const notes:string[]=[];
  for(const detail of details){
    const name=sheetName(detail.title||detail.metricKey,used);
    if(detail.unavailable) throw new Error(detail.unavailable);
    if(detail.entity==="return"){
      const ids=(detail.ids||[]).map(String); const rows:any[]=[];
      for(let i=0;i<ids.length;i+=200){
        const data=await fetchAll(sb,"ecom_return_orders",RETURN_SELECT,(q:any)=>q.in("return_id",ids.slice(i,i+200)),["return_id"]);
        rows.push(...data);
      }
      const byId=new Map(rows.map((r:any)=>[String(r.return_id),r]));
      const matched=matchReturns(ids.map((id:string)=>byId.get(id)).filter(Boolean));
      const excluded=ids.length-matched.length;
      if(excluded>0) notes.push(`${detail.title}: ${excluded} yêu cầu đã hủy/không còn đọc được nên không nằm trong file`);
      const detailed=await fetchReturnDescriptions(sb,matched);
      sheets.push({name,headers:RETURN_EXCEL_HEADERS,rows:returnExcelRows(detailed),widths:RETURN_EXCEL_WIDTHS});
      continue;
    }
    if(detail.rows){
      sheets.push({name,headers:detail.headers?.length?detail.headers:["Chi tiết"],rows:detail.rows,widths:detail.widths||[]});
      continue;
    }
    const ids=(detail.ids||[]).map(String);
    const byId=await fetchOrdersByIds(sb,ids);
    let reasonLabels=new Map<string,string>();
    if(["not_packed","stale"].includes(detail.metricKey)){
      try{ reasonLabels=await fetchUnpackedReasonLabels(sb,ids.map((id:string)=>byId.get(id)||{id})); }catch{}
    }
    let printableDates=new Map<string,string>();
    if(["stale","tonthang","printable"].includes(detail.metricKey)){
      for(let i=0;i<ids.length;i+=200){
        try{
          const rows=await fetchAll(sb,"orders_printabledate","order_id,printable_date",(q:any)=>q.in("order_id",ids.slice(i,i+200)),["order_id"]);
          for(const r of rows) printableDates.set(String(r.order_id),String(r.printable_date||""));
        }catch{}
      }
    }
    let confirmedAt=new Map<string,string>();
    if(detail.metricKey==="overdue"){
      for(let i=0;i<ids.length;i+=200){
        const hist=await fetchAll(sb,"order_histories","id,order_id,created_at",(q:any)=>q.in("order_id",ids.slice(i,i+200)).in("status_new",[56,57]),["created_at","id"]);
        for(const h of hist) if(!confirmedAt.has(String(h.order_id))) confirmedAt.set(String(h.order_id),String(h.created_at||""));
      }
    }
    const extraHeaders:string[]=[];
    if(detail.metricKey==="revenue_today") extraHeaders.push("Giá trị đơn");
    if(["not_packed","stale"].includes(detail.metricKey)) extraHeaders.push("Lý do chưa đóng gói");
    if(detail.metricKey==="overdue") extraHeaders.push("Giờ xác nhận","Tuổi từ xác nhận (giờ)");
    if(["stale","tonthang","printable"].includes(detail.metricKey)) extraHeaders.push("Ngày đủ hàng");
    if(detail.metricKey==="tonthang") extraHeaders.push("Số ngày từ khi tạo");
    const headers=["ID Nhanh","Mã sàn","Kênh","Trạng thái","ĐVVC","Mã vận đơn","Người tạo","Giờ tạo","Giờ in","Giờ đóng gói","BBBG",...extraHeaders];
    const rows=ids.map((id:string)=>{
      const o=byId.get(id);
      if(!o) return [id,"Không còn đọc được","","","","","","","","","",...extraHeaders.map(()=>"" )];
      const bbbg=Array.isArray(o.handover_ids)&&o.handover_ids.length?o.handover_ids.join(", "):"Chưa có";
      const extra:any[]=[];
      if(detail.metricKey==="revenue_today") extra.push(Number(o.order_value)||0);
      if(["not_packed","stale"].includes(detail.metricKey)) extra.push(reasonLabels.get(id)||"Chưa điền");
      if(detail.metricKey==="overdue"){
        const conf=confirmedAt.get(id)||o.created_at;
        extra.push(excelDateTime(conf),conf?Math.max(0,Math.round((Date.now()-new Date(conf).getTime())/360000)/10):"");
      }
      if(["stale","tonthang","printable"].includes(detail.metricKey)) extra.push(excelDateTime(printableDates.get(id)));
      if(detail.metricKey==="tonthang") extra.push(o.created_at?Math.floor((Date.now()-new Date(o.created_at).getTime())/86400000):"");
      return [String(o.id),String(o.ecom_order_id||""),channelNameZalo(o.sale_channel),STATUS_NAMES[Number(o.status)]||String(o.status??""),String(o.carrier_name||""),String(o.carrier_code||""),String(o.created_by_name||""),excelDateTime(o.created_at),excelDateTime(o.printed_at),excelDateTime(o.packed_at),bbbg,...extra];
    });
    sheets.push({name,headers,rows,widths:[16,24,12,20,18,26,22,18,18,18,24,...extraHeaders.map(()=>22)]});
  }
  return {sheets,notes};
}
async function answerReportExcelQuestion(sb:any,question:string,quoted:string,chatId:string,isOwner:boolean,trace:any){
  const req=parseReportExcelRequest(question);
  if(!req) return null;
  if(trace) trace.tool="deterministic:report_excel";
  if(!isOwner) return "Xuất Excel danh sách chi tiết chỉ chủ bot mới dùng được ạ.";
  const contexts=await loadReportDetailContexts(sb,chatId);
  const choice=chooseReportContext(contexts,req,question,quoted);
  if(choice.kind==="none") return "Em chưa có báo cáo gần nhất trong nhóm này để xuất đúng tập danh sách. Anh gọi lại báo cáo cần xem rồi nhắn “gửi Excel danh sách này” nhé.";
  if(choice.kind==="ambiguous"){
    const lines=choice.contexts.map((c:any,i:number)=>`${i+1}. ${reportContextLabel(c)}`).join("\n");
    return `Có nhiều báo cáo gần nhau, anh chọn đúng lượt giúp em (nhắn kèm giờ hoặc mã trong ngoặc):\n${lines}`;
  }
  const ctx=choice.context;
  // Neu cau hoi neu metric cu the, chi xuat sheet metric do; khong neu
  // thi xuat tat ca metric cua luot bao cao.
  let details=ctx.details||[];
  if(req.metricKeys.length){
    const filtered=details.filter((d:any)=>req.metricKeys.includes(d.metricKey));
    if(filtered.length) details=filtered;
  }
  const totalRows=detailRowCount(details);
  if(totalRows>REPORT_EXCEL_MAX_ROWS) return `Danh sách của ${reportContextLabel(ctx)} có ${totalRows.toLocaleString("vi-VN")} dòng, vượt giới hạn ${REPORT_EXCEL_MAX_ROWS.toLocaleString("vi-VN")} dòng/file nên em chưa gửi file thiếu. Anh chia nhỏ theo ĐVVC/kênh/ngày giúp em nhé.`;
  const {sheets,notes}=await buildReportDetailSheets(sb,details);
  const actualRows=sheets.reduce((s:number,x:any)=>s+x.rows.length,0);
  if(actualRows>REPORT_EXCEL_MAX_ROWS) return `Danh sách chi tiết có ${actualRows.toLocaleString("vi-VN")} dòng, vượt giới hạn ${REPORT_EXCEL_MAX_ROWS.toLocaleString("vi-VN")} dòng/file nên em chưa gửi file thiếu. Anh chia nhỏ theo ĐVVC/kênh/ngày giúp em nhé.`;
  const bytes=buildXlsxSheets(sheets);
  if(bytes.length>REPORT_EXCEL_MAX_BYTES) return `File chi tiết nặng ${(bytes.length/1048576).toFixed(1)}MB, vượt giới hạn 45MB nên em chưa gửi. Anh chia nhỏ theo ĐVVC/kênh/ngày giúp em nhé.`;
  const stamp=new Date(Date.now()+7*3600000).toISOString().slice(0,16).replace(/[-:T]/g,"");
  const filename=`bao-cao-chi-tiet-${stamp}.xlsx`;
  const sheetNote=sheets.map((s:any)=>`${s.name}: ${s.rows.length} dòng`).join("; ");
  const caption=`${ctx.test?"[Tin thử] ":""}Chi tiết ${reportContextLabel(ctx)}. ${sheetNote}. Tập theo báo cáo, chi tiết cập nhật lúc hỏi.${notes.length?` ${notes.join("; ")}.`:""}`;
  if(trace){ trace.tool=`deterministic:report_excel:${ctx.reportId||"unknown"}`; trace.file={filename,bytes,caption}; }
  return `Em gửi file Excel chi tiết ${reportContextLabel(ctx)} nhé. ${sheetNote}.`;
}
function returnExcelName(prefix:string, from:string, to:string){
  return `${prefix}_${from}_den_${to}.xlsx`;
}
async function answerReturnQuestion(sb:any, question:string, context:string, chatId:string, trace:any, isOwner=false){
  const maybeReportList=/\b(liet ke|danh sach|don nao|cac don nao|cho xem don|xem don)\b/.test(normalizeReturnText(question));
  const saved=maybeReportList?await loadReturnReportContext(sb,chatId):null;
  const parsed=parseReturnQuestion(question,context,new Date(),!!saved);
  if(!parsed) return null;
  if(trace) trace.tool=`deterministic:returns_${parsed.kind}`;
  // Cau hoi noi tiep ("ly do cu the?", "gui Excel") giu dung ma va khoang
  // ngay cua cau truoc thay vi roi ve toan bo don/30 ngay mac dinh.
  if(parsed.kind!=="report_list"&&context){
    if(!parsed.productCode) parsed.productCode=extractProductCode(context);
    if(!parsed.period.explicit){
      const contextPeriod=parseReturnPeriod(context);
      if(contextPeriod.explicit) parsed.period=contextPeriod;
    }
  }

  if(parsed.kind==="report_list"){
    if(!saved) return "Em chưa có báo cáo Trả hàng hoàn tiền gần nhất trong nhóm này để liệt kê đúng tập đơn. Anh/chị cho em ngày hoặc lý do cần xem nhé.";
    const ids=(saved.returnIds||[]).map(String);
    const rows:any[]=[];
    for(let i=0;i<ids.length;i+=200){
      const {data,error}=await sb.from("ecom_return_orders").select(RETURN_SELECT).in("return_id",ids.slice(i,i+200));
      if(error) throw error;
      rows.push(...(data||[]));
    }
    const byId=new Map(rows.map((r:any)=>[String(r.return_id),r]));
    const matched=matchReturns(ids.map((id:string)=>byId.get(id)).filter(Boolean));
    const range=`Dữ liệu từ ${formatVnDate(saved.from)} đến ${formatVnDate(saved.to)}`;
    if(!matched.length) return `${range}: báo cáo gần nhất không còn đơn nào thuộc tập đã báo (có thể yêu cầu đã bị hủy sau khi báo cáo).`;
    if(shouldSendExcel(matched.length)){
      if(!isOwner) return "Xuất Excel danh sách chi tiết chỉ chủ bot mới dùng được ạ.";
      const detailed=await fetchReturnDescriptions(sb,matched);
      const filename=returnExcelName("tra-hang-hoan-tien-bao-cao",saved.from,saved.to);
      if(trace) trace.file={filename,bytes:buildReturnExcel(detailed),caption:`${matched.length} đơn Trả hàng hoàn tiền. ${range}.`};
      return `Em gửi file Excel ${matched.length} đơn của báo cáo gần nhất nhé. ${range}.`;
    }
    return `${range}. ${matched.length} đơn của báo cáo gần nhất:\n${returnListLines(matched).join("\n")}`;
  }

  const period=parsed.period;
  const fromIso=`${period.from}T00:00:00+07:00`;
  const toDate=new Date(`${period.to}T00:00:00+07:00`);
  const toExclusiveIso=new Date(toDate.getTime()+86400000).toISOString();
  const rows=await fetchReturns(sb,fromIso,toExclusiveIso);
  const matched=matchReturns(rows,parsed.productCode);
  const range=periodText(period);
  const subject=parsed.productCode?`mã ${parsed.productCode}`:"Trả hàng hoàn tiền";
  const moneyNote=parsed.wantsMoney?returnMoneyNote(matched,parsed.productCode):"";
  if(!matched.length) return `${range}: ${subject} không có yêu cầu Trả hàng hoàn tiền nào (đã loại yêu cầu bị hủy).${moneyNote}`;

  if(parsed.kind==="detail_excel"){
    if(!isOwner) return "Xuất Excel danh sách chi tiết chỉ chủ bot mới dùng được ạ.";
    const detailed=await fetchReturnDescriptions(sb,matched);
    const filename=returnExcelName(parsed.productCode?`tra-hang-hoan-tien-ma-${parsed.productCode.toLowerCase()}`:"tra-hang-hoan-tien",period.from,period.to);
    if(trace) trace.file={filename,bytes:buildReturnExcel(detailed),caption:`${matched.length} yêu cầu ${subject}. ${range}.${moneyNote}`};
    return `Em gửi file Excel chi tiết ${matched.length} yêu cầu ${subject}, gồm lý do chung và nhận xét của khách nhé. ${range}.${moneyNote}`;
  }
  if(parsed.kind==="list"){
    if(shouldSendExcel(matched.length)){
      if(!isOwner) return "Xuất Excel danh sách chi tiết chỉ chủ bot mới dùng được ạ.";
      const detailed=await fetchReturnDescriptions(sb,matched);
      const filename=returnExcelName(parsed.productCode?`tra-hang-hoan-tien-ma-${parsed.productCode.toLowerCase()}`:"tra-hang-hoan-tien",period.from,period.to);
      if(trace) trace.file={filename,bytes:buildReturnExcel(detailed),caption:`${matched.length} yêu cầu ${subject}. ${range}.${moneyNote}`};
      return `Có ${matched.length} yêu cầu ${subject}, trên 20 nên em gửi file Excel nhé. ${range}.${moneyNote}`;
    }
    return `${range}. Có ${matched.length} yêu cầu ${subject}:${moneyNote}\n${returnListLines(matched).join("\n")}`;
  }

  const quantity=matched.reduce((sum:number,x:any)=>sum+x.products.reduce((s:number,p:any)=>s+(Number(p?.quantity)||1),0),0);
  const models=[...new Set(matched.flatMap((x:any)=>x.products.map((p:any)=>String(p?.name||"").trim()).filter(Boolean)))];
  const modelNote=parsed.productCode&&models.length?`\nMẫu đã tính: ${models.slice(0,5).join("; ")}${models.length>5?` và ${models.length-5} mẫu nữa`:""}.`:"";
  const quantityNote=quantity!==matched.length?` Tổng số lượng sản phẩm: ${quantity}.`:"";
  if(parsed.kind==="reasons"||parsed.wantsReasons){
    const lines=reasonBreakdown(matched).map((x:any)=>`- ${x.reason}: ${x.count}`);
    return `${range}. ${subject} có ${matched.length} yêu cầu Trả hàng hoàn tiền.${quantityNote}${moneyNote}\nLý do chung:\n${lines.join("\n")}${modelNote}`;
  }
  return `${range}. ${subject} có ${matched.length} yêu cầu Trả hàng hoàn tiền.${quantityNote}${moneyNote}${modelNote}`;
}
async function answerCreatorStockQuestion(sb:any, question:string, context:string, trace:any){
  const parsed=parseCreatorStockQuestion(question,context,new Date());
  if(!parsed) return null;
  if(!isCreatorStockQuestion(parsed)){
    if(trace) trace.tool="deterministic:creator_stock_uncertain";
    return formatCreatorStockUncertain(parsed);
  }
  if(trace) trace.tool="deterministic:creator_stock_allocation";
  const fromIso=`${parsed.period.from}T00:00:00+07:00`;
  const toExclusiveIso=new Date(new Date(`${parsed.period.to}T00:00:00+07:00`).getTime()+86400000).toISOString();
  try{
    const [rows,allocRes]=await Promise.all([
      fetchAll(sb,"orders","id,created_at,created_by_name,status,sale_channel,ecom_order_id,carrier_code",(q:any)=>q
        .eq("status",parsed.status)
        .gte("created_at",fromIso)
        .lt("created_at",toExclusiveIso),
        ["created_at","id"]),
      fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`,{
        method:"POST",
        headers:{Authorization:`Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,"Content-Type":"application/json"},
        body:"{}",
        signal:AbortSignal.timeout(20000),
      }),
    ]);
    const alloc=await allocRes.json().catch(()=>null);
    if(!allocRes.ok || !Array.isArray(alloc?.printable)){
      return `Em không chắc kết quả nên em chưa kết luận số đơn. Em không biết chắc đơn nào đủ hàng lúc này vì chưa đọc được phân bổ tồn kho thật; anh/chị hỏi lại giúp em sau ít phút nhé.`;
    }
    const orders=selectCreatorStockOrders(rows,alloc.printable,parsed);
    return formatCreatorStockAnswer(parsed,orders);
  }catch{
    return `Em không chắc kết quả nên em chưa kết luận số đơn. Em không biết chắc đơn nào đủ hàng lúc này vì dữ liệu kiểm chứng chưa đọc được; anh/chị hỏi lại giúp em sau ít phút nhé.`;
  }
}

function isWarning(o: any, nowVn: Date) {
  const ch = String(o.sale_channel); if (ch !== "42" && ch !== "48") return false;
  if (nowVn.getUTCDay() === 0) return false;
  const c = new Date(new Date(o.confirmed_at || o.created_at).getTime() + 7*3600*1000);
  const same = (a: Date, b: Date) => a.getUTCFullYear()===b.getUTCFullYear() && a.getUTCMonth()===b.getUTCMonth() && a.getUTCDate()===b.getUTCDate();
  const yest = new Date(Date.UTC(nowVn.getUTCFullYear(), nowVn.getUTCMonth(), nowVn.getUTCDate())); yest.setUTCDate(yest.getUTCDate()-1);
  const startToday = Date.UTC(nowVn.getUTCFullYear(), nowVn.getUTCMonth(), nowVn.getUTCDate());
  if (nowVn.getUTCHours() < 12) return c.getTime() < startToday;
  return (same(c, nowVn) && c.getUTCHours() < 18) || c.getTime() < startToday;
}
async function report(sb: any, type: string, chatOverride = "", asker = "") {
  const token = await getSecret(sb, "zalo_bot_token"); const chatId = chatOverride || await getSecret(sb, "zalo_group_chat_id");
  if (!token) throw new Error("Chưa cài mã bot Zalo");
  if (!chatId) throw new Error("Chưa ghi mã nhóm Zalo (nhắc tên bot trong nhóm)");
  const nowVn = vnNow(); const today = vnDateStr(nowVn);
  const dayStart = `${today}T00:00:00+07:00`; const dayEnd = `${today}T23:59:59+07:00`;
  const hhmm = `${String(nowVn.getUTCHours()).padStart(2,"0")}:${String(nowVn.getUTCMinutes()).padStart(2,"0")}`;
  if (type === "overdue") {
    const orders = await fetchAll(sb, "orders", "id,created_at,carrier_code,status,sale_channel,ecom_order_id,printed_at", (q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd), ["printed_at","id"]);
    const confMap: Record<string,string> = {};
    const ids = orders.map((o:any)=>o.id);
    for (let i=0;i<ids.length;i+=200) {
      const hist = await fetchAll(sb, "order_histories", "id,order_id,created_at", (q:any)=>q.in("order_id", ids.slice(i,i+200)).in("status_new",[56,57]), ["created_at","id"]);
      (hist||[]).forEach((h:any)=>{ if(!confMap[String(h.order_id)]) confMap[String(h.order_id)] = h.created_at; });
    }
    orders.forEach((o:any)=>{ if (confMap[String(o.id)]) o.confirmed_at = confMap[String(o.id)]; });
    const red = orders.filter((o:any)=>![40,43,59,60,61,71,72,74,58,63,64].includes(Number(o.status)) && isWarning(o, nowVn));
    const details=[reportDetail("overdue","Đơn quá hạn","order",red.map((o:any)=>o.id),{date:today,source:"hard_command"})];
    const n = await sendList(token, chatId, `${asker}${asker ? "đ" : "Đ"}ơn quá hạn cần đi gấp ${hhmm} ${today}`, [...red.map((o:any)=>`- ${displayId(o)}${o.carrier_code?` | ${o.carrier_code}`:""}`),REPORT_DETAIL_HINT]);
    await saveReportDetailContext(sb,chatId,"baocao_quahan","Đơn quá hạn cần đi gấp",details);
    return { type, count: red.length, messages: n };
  }
  if (type === "stale") {
    const cutoff = new Date(Date.now() - 24*3600*1000).toISOString();
    const dates = await fetchAll(sb, "orders_printabledate", "order_id,printable_date", (q:any)=>q.lt("printable_date",cutoff), ["order_id"]);
    const ids = dates.map((d:any)=>String(d.order_id));
    const orders: any[] = [];
    for (let i=0;i<ids.length;i+=200){ const {data,error}=await sb.from("orders").select("id,carrier_code,status,sale_channel,ecom_order_id,printed_at").in("id",ids.slice(i,i+200)); if(error) throw error; orders.push(...(data||[])); }
    const stale = orders.filter((o:any)=>o.carrier_code && [54,55,56,57,42].includes(Number(o.status)));
    const reasonLabels = await fetchUnpackedReasonLabels(sb, stale);
    const details=[reportDetail("stale","Đủ hàng quá 1 ngày","order",stale.map((o:any)=>o.id),{thresholdDays:1,source:"hard_command"})];
    const n = await sendList(token, chatId, `${asker}${asker ? "đ" : "Đ"}ơn có mã vận đơn, đủ hàng quá 1 ngày ${hhmm} ${today}`, [...stale.map((o:any)=>appendUnpackedReason(`- ${displayId(o)} | ${o.carrier_code}`, o, reasonLabels)),REPORT_DETAIL_HINT]);
    await saveReportDetailContext(sb,chatId,"baocao_duhang","Đơn có mã vận đơn, đủ hàng quá 1 ngày",details);
    return { type, count: stale.length, messages: n };
  }
  if (type === "tonthang") {
    const cutoffMs = Date.now() - 30*24*3600*1000;
    const dates = await fetchAll(sb, "orders_printabledate", "order_id,printable_date", (q:any)=>q, ["order_id"]);
    const ids = dates.map((d:any)=>String(d.order_id));
    const orders: any[] = [];
    for (let i=0;i<ids.length;i+=200){ const {data,error}=await sb.from("orders").select("id,created_at,carrier_code,status,sale_channel,ecom_order_id,description,private_description").in("id",ids.slice(i,i+200)).lt("created_at", new Date(cutoffMs).toISOString()); if(error) throw error; orders.push(...(data||[])); }
    const excluded = [40,43,57,58,59,60,61,63,64,68,71,72,73,74];
    let muted: string[] = [];
    try { muted = JSON.parse((await getSecret(sb, "zalo_tonthang_muted")) || "[]").map(String); } catch {}
    const list = orders.filter((o:any)=>{
      if (muted.includes(String(o.id))) return false;
      if (excluded.includes(Number(o.status))) return false;
      const note = `${o.private_description||""} ${o.description||""}`;
      if (/đổi/i.test(note) || /\bdoi\b/i.test(note)) return false;
      if (/SPX[A-Za-z0-9]+/i.test(note)) return false;
      return true;
    }).sort((a:any,b:any)=>new Date(a.created_at).getTime()-new Date(b.created_at).getTime());
    if (!list.length && !asker) return { type, count: 0, messages: 0, skipped: true };
    const lines = list.slice(0,100).map((o:any)=>`- ${displayId(o)} | ${Math.floor((Date.now()-new Date(o.created_at).getTime())/86400000)} ngày${o.carrier_code?` | ${o.carrier_code}`:""}`);
    if (list.length>100) lines.push(`... và ${list.length-100} đơn nữa`);
    lines.push(REPORT_DETAIL_HINT);
    const n = await sendList(token, chatId, `${asker}${asker ? "đ" : "Đ"}ơn đủ hàng tạo quá 1 tháng chưa đi ${hhmm} ${today}`, lines);
    await saveReportDetailContext(sb,chatId,"baocao_tonthang","Đơn đủ hàng tạo quá 1 tháng chưa đi",[reportDetail("tonthang","Tồn quá 30 ngày","order",list.map((o:any)=>o.id),{thresholdDays:30,source:"hard_command"})]);
    return { type, count: list.length, messages: n };
  }
  if (type === "summary") {
    const printed = await fetchAll(sb, "orders", "id,status,sale_channel,packed_at,printed_at", (q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd), ["printed_at","id"]);
    // Don Admin packed_at = thoi gian in (sai), tinh theo in hom nay + trang thai da qua dong goi; don san theo packed_at.
    const packedNonAdmin = await fetchAll(sb, "orders", "id", (q:any)=>q.gte("packed_at",dayStart).lte("packed_at",dayEnd).neq("sale_channel",1), ["id"]);
    const packedAdminRows = printed.filter((o:any)=>Number(o.sale_channel)===1 && [40,43,59,60,61,71,72,74].includes(Number(o.status)));
    const packedAdmin = packedAdminRows.length;
    const packedRows = { length: packedNonAdmin.length + packedAdmin };
    const cancelledRows = printed.filter((o:any)=>[58,63,64].includes(Number(o.status)));
    const cancelled = cancelledRows.length;
    const notPackedOrders = printed.filter(isUnpackedReturnOrder);
    const notPacked = notPackedOrders.length;
    const reasonLines = formatUnpackedReasonLines(await fetchUnpackedReasonBreakdown(sb, notPackedOrders, today));
    const details=[
      reportDetail("packed_today","Đã đóng gói hôm nay","order",[...packedNonAdmin,...packedAdminRows].map((o:any)=>o.id),{date:today,source:"hard_command"}),
      reportDetail("not_packed","Chưa đóng gói hôm nay","order",notPackedOrders.map((o:any)=>o.id),{date:today,source:"hard_command"}),
      reportDetail("cancelled_today","Bị hủy hôm nay","order",cancelledRows.map((o:any)=>o.id),{date:today,source:"hard_command"}),
      reportDetail("printed_today","Đã in hôm nay","order",printed.map((o:any)=>o.id),{date:today,source:"hard_command"}),
    ];
    await sendZalo(token, chatId, withReportExcelHint(`${asker}${asker ? "t" : "T"}ổng kết đơn ${today} lúc ${hhmm}\n- Đã đóng gói hôm nay: ${packedRows.length}\n- Chưa đóng gói, kho cần trả về: ${notPacked}${reasonLines.length ? `\n${reasonLines.join("\n")}` : ""}\n- Bị hủy hôm nay: ${cancelled}\n- Đã in hôm nay: ${printed.length}`,details));
    await saveReportDetailContext(sb,chatId,"baocao_tongket","Tổng kết đơn",details);
    return { type, packed: packedRows.length, notPacked, cancelled, printed: printed.length };
  }
  throw new Error("Loại báo cáo không hợp lệ");
}
// --- Tro ly AI tra cuu kho (Gemini/Groq/DeepSeek Flash re, khong dung V4 Pro) ---
async function aiChat(sb: any, system: string, user: string): Promise<string> {
  const settings = await getBotSettings(sb);
  const order: string[] = Array.isArray(settings.modelOrder) && settings.modelOrder.length ? settings.modelOrder : BOT_DEFAULTS.modelOrder;
  const errors: string[] = [];
  for (const provider of order) {
    const key = await getSecret(sb, provider + "_api_key");
    if (!key) continue;
    try {
      let t = ""; let status = 0;
      if (provider === "gemini") {
        const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-lite-latest:generateContent", { method:"POST", headers:{ "Content-Type":"application/json", "x-goog-api-key":key }, body: JSON.stringify({ systemInstruction:{ parts:[{ text:system }] }, contents:[{ role:"user", parts:[{ text:user }] }], generationConfig:{ temperature:0.2, maxOutputTokens:2000 } }) });
        status = r.status; const d = await r.json().catch(()=>null);
        t = d?.candidates?.[0]?.content?.parts?.map((x:any)=>x.text||"").join("") || "";
        if (r.ok && t) return t.trim();
      } else {
        const conf: Record<string,{url:string,model:string,extra?:any}> = {
          groq:{ url:"https://api.groq.com/openai/v1/chat/completions", model:"openai/gpt-oss-120b", extra:{ reasoning_effort:"low" } },
          deepseek:{ url:"https://api.deepseek.com/chat/completions", model:"deepseek-flash" },
        };
        const c = conf[provider]; if (!c) continue;
        const r = await fetch(c.url, { method:"POST", headers:{ "Content-Type":"application/json", Authorization:`Bearer ${key}` }, body: JSON.stringify({ model:c.model, temperature:0.2, max_tokens:2000, ...(c.extra||{}), messages:[{ role:"system", content:system }, { role:"user", content:user }] }) });
        status = r.status; const d = await r.json().catch(()=>null);
        t = d?.choices?.[0]?.message?.content || "";
        if (r.ok && t) return String(t).trim();
      }
      errors.push(provider + " " + status);
    } catch { errors.push(provider + " lỗi mạng"); }
  }
  throw new Error("AI_UNAVAILABLE");
}

// Phan loai y dinh nhan tin co chua chu "muse": chuyen loi cho Muse hay chi nhac toi Muse
function parseMuseIntent(raw: string): { relay: boolean; content: string; confirm: string } | null {
  const clean = String(raw || "").replace(/```json|```/g, "").trim();
  const a = clean.indexOf("{"); const b = clean.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    const d = JSON.parse(clean.slice(a, b + 1));
    if (typeof d.relay !== "boolean") return null;
    return { relay: d.relay, content: String(d.content || "").trim(), confirm: String(d.confirm || "").trim() };
  } catch { return null; }
}
function museFallback(text: string, address: string): { relay: boolean; content: string; confirm: string } {
  const t = text.replace(/@Bot WMS Announcement/gi, "").trim();
  const aboutMuse = /\bmuse\s+(là ai|là gì|phản hồi|trả lời)\b/i.test(t) && !/\bmuse\s+ơi\b/i.test(t);
  const relay = !aboutMuse && (/^muse\b/i.test(t) || /\b(nhờ|bảo|gọi|hỏi|kêu|dặn|nhắn|nói với|chuyển lời cho)\s+(anh\s+)?muse\b/i.test(t) || /\bmuse\s+ơi\b/i.test(t));
  const content = relay ? t.replace(/^.*?\bmuse\b\s*(ơi\b)?[,:]?\s*/i, "").trim() : "";
  const confirms = ["dạ, em đã báo anh Muse ạ, anh chờ xíu nhé ạ", "dạ em nhắn anh Muse rồi ạ, anh đợi em chút nhé", "em chuyển lời cho anh Muse rồi ạ, có kết quả em báo ngay ạ", "dạ, anh Muse nhận được rồi ạ, anh chờ em một lát nhé", "em báo rồi ạ, anh Muse đang xem, anh đợi xíu ạ"];
  return { relay, content, confirm: relay ? `${address ? address + " ơi, " : ""}${confirms[Math.floor(Math.random() * confirms.length)]}` : "" };
}
async function classifyMuseIntent(sb: any, text: string, address: string): Promise<{ relay: boolean; content: string; confirm: string }> {
  const styles = ["ngắn gọn, thân thiện", "lễ phép, nhẹ nhàng", "tự nhiên như nhắn tin trong nhóm", "hơi dí dỏm một chút nhưng vẫn lễ phép", "ấm áp, chu đáo"];
  const style = styles[Math.floor(Math.random() * styles.length)];
  const system = `Bạn là WMS BOT, trợ lý kho Amelie/Lunara, xưng "em", gọi Muse là "anh Muse". Người dùng vừa nhắn một tin có chứa chữ "muse". Hãy phân loại ý định:
- relay=true: người dùng muốn nhờ/chuyển một câu hỏi hoặc yêu cầu TỚI Muse để Muse xử lý/trả lời, bất kể chữ muse ở đầu, giữa hay cuối câu. Ví dụ: "muse check đơn này",
- relay=false: người dùng chỉ nhắc tới hoặc hỏi VỀ Muse, không giao việc cho Muse. Ví dụ: "tầm bao lâu thì muse phản hồi", "muse là ai", "muse có giỏi không", kể chuyện về muse.
Trả về DUY NHẤT một JSON, không markdown, không giải thích: {"relay": true/false, "content": "...", "confirm": "..."}
- content: khi relay=true, là nội dung câu hỏi/yêu cầu cần chuyển cho Muse, giữ nguyên mọi mã đơn, số liệu, chi tiết; viết lại thành lời nhắn trực tiếp cho Muse nếu cần (ví dụ "nhờ muse check cho tôi đơn 123" thành "check cho tôi đơn 123"). Khi relay=false, content để rỗng.
- confirm: khi relay=true, là một câu xác nhận TỰ NHIÊN, mỗi lần một cách nói khác nhau, giọng ${style}, xưng "em", gọi người nhắn là "${address || "anh/chị"}", nói đã báo/nhắn/chuyển lời cho anh Muse và bảo chờ một chút. Không dùng mẫu câu cứng nhắc, không mở đầu máy móc. Khi relay=false, confirm để rỗng.`;
  try {
    const raw = await aiChat(sb, system, `Tin nhắn: ${text}`);
    const parsed = parseMuseIntent(raw);
    if (parsed) {
      if (parsed.relay && !parsed.content) parsed.content = museFallback(text, address).content;
      if (parsed.relay && (!parsed.confirm || !/muse/i.test(parsed.confirm))) parsed.confirm = museFallback(text, address).confirm;
      return parsed;
    }
  } catch {}
  return museFallback(text, address);
}
async function nhanhPos(sb:any, path:string, body:any){
  const { data } = await sb.from("system_configs").select("value").eq("key","nhanh_access_token").maybeSingle();
  const token = data?.value || "";
  if (!token) throw new Error("Chưa có token Nhanh trong hệ thống");
  const r = await fetch(`https://pos.open.nhanh.vn/v3.0${path}?appId=78788&businessId=176023`, { method:"POST", headers:{ "Content-Type":"application/json", Authorization: token }, body: JSON.stringify(body) });
  const d = await r.json().catch(()=>null);
  if (!d || d.code !== 1) throw new Error(d?.messages?.[0] || d?.message || `Nhanh lỗi ${r.status}`);
  return d;
}
const STATUS_NAMES: Record<number,string> = {40:"Đã đóng gói",42:"Đang đóng gói",43:"Chờ thu gom",54:"Đơn mới",55:"Đang xác nhận",56:"Đã xác nhận",57:"Chờ khách xác nhận",58:"Hãng vận chuyển hủy",59:"Đang chuyển",60:"Thành công",61:"Thất bại",63:"Khách hủy",64:"Hệ thống hủy",68:"Hết hàng",71:"Đang chuyển hoàn",72:"Đã chuyển hoàn",73:"Đổi kho",74:"Xác nhận hoàn"};

async function callPrintActionZalo(action:string, body:any){
  try{
    const r=await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/nhanh-order-actions`,{method:"POST",headers:{apikey:Deno.env.get("SUPABASE_ANON_KEY")||"",Authorization:`Bearer ${Deno.env.get("SUPABASE_ANON_KEY")||""}`,"Content-Type":"application/json"},body:JSON.stringify({action,secret:Deno.env.get("PRINT_REQUEST_SECRET")||"",...body})});
    return await r.json().catch(()=>null);
  }catch{ return null; }
}
async function getDefaultPrinterEmailZalo(sb:any){
  try{ const {data}=await sb.from("system_configs").select("value").eq("key","telegram_bot_default_printer_email").maybeSingle(); return String(data?.value||"").trim()||null; }catch{ return null; }
}
async function setDefaultPrinterEmailZalo(sb:any,email:string){
  try{ const {error}=await sb.from("system_configs").upsert({key:"telegram_bot_default_printer_email",value:email,description:"Email máy in mặc định cho bot in đơn (đặt qua lệnh setting)"},{onConflict:"key"}); return !error; }catch{ return false; }
}
// Danh sach email may in de chon bang so (lenh setting): uu tien user
// Auth qua Admin API (service role), du phong email da tung nhan file in.
async function listPrinterEmailsZalo(sb:any): Promise<string[]> {
  const valid=(e:string)=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
  try{
    const {data,error}=await sb.auth.admin.listUsers({perPage:50});
    if(!error && Array.isArray(data?.users)){
      const emails=[...new Set(data.users.map((u:any)=>String(u?.email||"").trim().toLowerCase()).filter(valid))].sort();
      if(emails.length) return emails;
    }
  }catch{}
  try{
    const {data}=await sb.from("print_requests").select("target_email,created_at").order("created_at",{ascending:false}).limit(50);
    const seen=new Set<string>(); const emails:string[]=[];
    for(const r of data||[]){ const e=String(r?.target_email||"").trim().toLowerCase(); if(valid(e)&&!seen.has(e)){seen.add(e);emails.push(e);} }
    return emails;
  }catch{ return []; }
}
async function insertBotLog(sb:any,row:any){
  try{ const {data}=await sb.from("bot_command_log").insert(row).select("id").single(); return data?.id?String(data.id):null; }catch{ return null; }
}
async function updateBotLog(sb:any,id:any,patch:any){ if(!id)return; try{ await sb.from("bot_command_log").update(patch).eq("id",id); }catch{} }
async function logZaloOrderAction(sb:any,row:any){
  try{ await sb.from("admin_action_logs").insert({user_id:null,user_email:null,action:row.action,target_type:"order",target_id:String(row.targetId||""),details:{...(row.details||{}),source:"zalo-bot",actorId:row.actorId||"",actorName:row.actorName||"",chatId:row.chatId||"",at:new Date().toISOString()},result:row.result}); }catch{}
}
async function resolveOrderByCode(sb:any,code:string){
  const found=new Map<string,any>();
  for(const col of ["id","ecom_order_id","carrier_code"]){
    const {data:rows}=await sb.from("orders").select("id,ecom_order_id,carrier_code,carrier_name,status,sale_channel,printed_at").eq(col,code).limit(10);
    for(const r of rows||[]) found.set(String(r.id),r);
  }
  return [...found.values()];
}

const isAllowedBotActor=(settings:any,ownerId:any,id:string)=>!!id&&((!!ownerId&&String(ownerId)===String(id))||(settings.allowedUsers||[]).map(String).includes(String(id)));
const pendingActionCode=()=>`TT${Date.now().toString(36).slice(-5).toUpperCase()}${Math.floor(Math.random()*36).toString(36).toUpperCase()}`;
async function loadPendingActions(sb:any,chatId=""){
  const raw=await getSecret(sb,"zalo_pending_action");
  const {alive,expired}=splitPendingActions(raw);
  if(expired.length) await setSecret(sb,"zalo_pending_action",serializePendingActions(alive));
  return {all:alive,items:chatId?alive.filter((x:any)=>String(x.chatId)===String(chatId)):alive,expired:chatId?expired.filter((x:any)=>String(x.chatId)===String(chatId)):expired};
}
async function savePendingActions(sb:any,items:any[]){ await setSecret(sb,"zalo_pending_action",serializePendingActions(items)); }
async function createPendingAction(sb:any,input:any){
  const {all}=await loadPendingActions(sb);
  const now=Date.now();
  const item={id:crypto.randomUUID(),code:pendingActionCode(),chatId:String(input.chatId),fromId:String(input.requesterId||""),actorName:String(input.requesterName||""),requesterId:String(input.requesterId||""),requesterName:String(input.requesterName||""),action:input.action,aliases:[...(input.aliases||[]),input.action?.orderId,input.action?.ecomOrderId,input.action?.carrierCode].map((x:any)=>String(x||"").trim()).filter(Boolean),label:String(input.label||""),at:now,expiresAt:now+5*60*1000};
  const added=addPendingAction(all,item as any,now);
  await savePendingActions(sb,added.items);
  return added;
}
async function attachPendingPrompt(sb:any,code:string,sent:any,promptText:string){
  try{
    const {all}=await loadPendingActions(sb);
    const item=all.find((x:any)=>String(x.code)===String(code));
    if(!item) return;
    item.promptMessageId=extractSentMessageId(sent);
    item.promptText=String(promptText||"").slice(0,2000);
    item.promptSentAt=Date.now();
    await savePendingActions(sb,all);
  }catch{}
}
const pendingConfirmPrompt=(item:any)=>formatPendingConfirmPrompt(item);
const formatVnTimeZalo=(iso:string)=>{ const d=new Date(new Date(iso).getTime()+7*3600*1000); const p=(n:number)=>String(n).padStart(2,"0"); return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} ${p(d.getUTCDate())}/${p(d.getUTCMonth()+1)}`; };
const channelNameZalo=(ch:any)=>Number(ch)===42?"Shopee":Number(ch)===48?"TikTok":Number(ch)===41?"Lazada":Number(ch)===1?"Admin":`Kênh ${ch}`;
async function aiTool(sb: any, tool: string, arg: string): Promise<string> {
  if (tool === "order") {
    const code = arg.trim();
    const { data: rows } = await sb.from("orders").select("id,sale_channel,ecom_order_id,carrier_code,carrier_name,status,packed_at,printed_at,order_products(product_name,quantity)").or(`id.eq.${/^\d+$/.test(code)?code:-1},ecom_order_id.eq.${code},carrier_code.eq.${code}`).limit(1);
    const o = rows?.[0];
    if (!o) return `Không tìm thấy đơn ${code}`;
    let shortNames: string[] | null = null;
    try {
      const ar = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`, { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json" }, body: "{}" });
      const alloc = await ar.json().catch(() => null);
      const found = [...(alloc?.printable||[]),...(alloc?.holding||[]),...(alloc?.outOfStock||[])].find((x:any)=>String(x.id)===String(o.id));
      if (found) shortNames = (found.debug_shortItems||[]).map((i:any)=>`${i.name} thiếu ${i.missing}`);
    } catch {}
    const products = (o.order_products||[]).map((p:any)=>`${p.product_name} x${p.quantity}`).join("; ");
    return `Đơn ${displayId(o)}, trạng thái ${STATUS_NAMES[Number(o.status)]||o.status}, hãng ${o.carrier_name||"chưa có"}, mã vận đơn ${o.carrier_code||"chưa có"}, sản phẩm: ${products}. ${checkOrderStockConclusion(o.order_products, shortNames)}`;
  }
  if (tool === "sheet") {
    const code = arg.trim();
    const csv = await (await fetch("https://docs.google.com/spreadsheets/d/1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0/export?format=csv&gid=0")).text();
    return formatStockSheet(csv, code);
  }
  if (tool === "summary") {
    const nowVn = vnNow(); const today = vnDateStr(nowVn);
    const printed = await fetchAll(sb,"orders","id,status,sale_channel",(q:any)=>q.gte("printed_at",`${today}T00:00:00+07:00`).lte("printed_at",`${today}T23:59:59+07:00`),["id"]);
    const packedNonAdmin = await fetchAll(sb,"orders","id",(q:any)=>q.gte("packed_at",`${today}T00:00:00+07:00`).lte("packed_at",`${today}T23:59:59+07:00`).neq("sale_channel",1),["id"]);
    const packed = { length: packedNonAdmin.length + printed.filter((o:any)=>Number(o.sale_channel)===1 && [40,43,59,60,61,71,72,74].includes(Number(o.status))).length };
    const cancelled = printed.filter((o:any)=>[58,63,64].includes(Number(o.status))).length;
    const notPackedOrders = printed.filter(isUnpackedReturnOrder);
    const notPacked = notPackedOrders.length;
    const reasonLines = formatUnpackedReasonLines(await fetchUnpackedReasonBreakdown(sb, notPackedOrders, today));
    return `Hôm nay ${today}: đã đóng gói ${packed.length}, chưa đóng gói cần trả về ${notPacked}, bị hủy ${cancelled}, đã in ${printed.length}${reasonLines.length ? `\nLý do chưa đóng gói:\n${reasonLines.join("\n")}` : ""}`;
  }
  if (tool === "printable") {
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/nhanh-order-actions`, { method:"POST", headers:{apikey:Deno.env.get("SUPABASE_ANON_KEY")||"",Authorization:`Bearer ${Deno.env.get("SUPABASE_ANON_KEY")||""}`,"Content-Type":"application/json"}, body: JSON.stringify({action:"previewPrintRequest",secret:Deno.env.get("PRINT_REQUEST_SECRET")||"",channel:"both",limit:null,carrier:null,untilDate:null}) });
    const p = await r.json().catch(()=>null);
    return p?.success ? `Đơn đủ hàng để in: Shopee ${p.counts?.shopee||0}, TikTok ${p.counts?.tiktok||0}, tổng ${p.counts?.total||0}` : "Không đếm được đơn đủ hàng lúc này";
  }
  if (tool === "thieuhang") {
    const ar = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`, { method:"POST", headers:{Authorization:`Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,"Content-Type":"application/json"}, body:"{}" });
    const alloc = await ar.json().catch(()=>null);
    const cutoff = Date.now()-15*24*3600*1000; const agg = new Map<string,{missing:number,orders:number}>();
    for (const o of [...(alloc?.holding||[]),...(alloc?.outOfStock||[])]) {
      if (new Date(o.created_at).getTime()>cutoff) continue;
      for (const i of (o.debug_shortItems||[])) { const c=agg.get(i.name)||{missing:0,orders:0}; c.missing+=Number(i.missing)||0; c.orders++; agg.set(i.name,c); }
    }
    const sorted=[...agg.entries()].sort((a,b)=>b[1].missing-a[1].missing).slice(0,20);
    return sorted.length?sorted.map(([n,v])=>`${n}: thiếu ${v.missing}, ${v.orders} đơn chờ`).join("\n"):"Không có đơn nào quá 15 ngày còn thiếu hàng";
  }
  return "";
}

async function mcpCall(sb:any, tool:string, args:any): Promise<string> {
  const secret = await getSecret(sb, "wms_mcp_secret");
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-mcp`, { method:"POST", headers:{ "Content-Type":"application/json", "x-mcp-secret":secret }, body: JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/call", params:{ name:tool, arguments:args } }) });
  const d = await r.json().catch(()=>null);
  const text = d?.result?.content?.map((c:any)=>c.text||"").join("") || "";
  if (!text) throw new Error(d?.error?.message || `MCP lỗi ${r.status}`);
  if (d?.result?.isError) throw new Error(text);
  return text;
}
const normText = (t:string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/đ/g,"d").replace(/Đ/g,"D").toLowerCase();
async function listSheetTabs(url:string): Promise<{name:string,gid:string,url:string}[]> {
  const idMatch = String(url||"").match(/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (!idMatch) throw new Error("Đường dẫn Google Sheet không hợp lệ");
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${idMatch[1]}/htmlview`);
  if (!res.ok) throw new Error(`Không đọc được sheet (lỗi ${res.status}), kiểm tra quyền chia sẻ "bất kỳ ai có đường dẫn đều xem được"`);
  const html = await res.text();
  const tabs: {name:string,gid:string,url:string}[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/items\.push\(\{name: "((?:\\.|[^"\\])*)",[^}]*gid: "(\d+)"/g)) {
    if (seen.has(m[2])) continue; seen.add(m[2]);
    let name = m[1];
    try { name = JSON.parse(`"${m[1].replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1")}"`); } catch { name = m[1].replace(/\\\//g, "/").replace(/\\x26/g, "&"); }
    tabs.push({ name, gid: m[2], url: `https://docs.google.com/spreadsheets/d/${idMatch[1]}/edit#gid=${m[2]}` });
  }
  return tabs;
}
async function sheetFetch(settings:any, arg:string, crossSheet = true): Promise<string> {
  const sheets = Array.isArray(settings.sheets) && settings.sheets.length ? settings.sheets : BOT_DEFAULTS.sheets;
  const [namePart, ...rest] = arg.split("|");
  const query = (rest.join("|") || namePart || "").trim();
  const wanted = normText((namePart||"").trim());
  const sheet = sheets.find((x:any)=>normText(String(x.name||""))===wanted) || sheets.find((x:any)=>normText(String(x.name||"")).includes(wanted) || wanted.includes(normText(String(x.name||"")))) || sheets[0];
  const url = String(sheet.url||"");
  const idMatch = url.match(/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  if (!idMatch) return `Sheet ${sheet.name} chưa có đường dẫn hợp lệ trong cài đặt bot`;
  const gidMatch = url.match(/[#&?]gid=(\d+)/);
  // Mã sản phẩm ngắn (831) là khóa tra cứu chính: khớp theo token trong ô, trả mọi dòng chứa mã đó.
  const codeTokens = [...new Set((query.match(/\b\d{2,6}\b/g) || []).filter((c)=>!/^(19|20)\d\d$/.test(c)))];
  const stop = new Set(["lenh","dat","hang","ngay","du","kien","ve","ma","san","pham","kiem","tra","xem","co","khong","trong","cua","la","nao","bao","nhieu","po","don","thang","nam","cho","toi","em","anh","chi","nhe","a","oi"]);
  const terms = normText(query).split(/[^a-z0-9]+/).filter((t)=>t.length>=2 && !stop.has(t) && !codeTokens.includes(t));
  const rowHasCode = (cells:string[], code:string) => cells.some((cell)=> new RegExp(`(^|[^0-9])${code}([^0-9]|$)`).test(cell.trim()));
  const fetchTab = async (gid: string | null, tabName: string) => {
    const csvUrl = `https://docs.google.com/spreadsheets/d/${idMatch[1]}/export?format=csv${gid?`&gid=${gid}`:""}`;
    const res = await fetch(csvUrl);
    if (!res.ok) return null;
    const table = parseCsv(await res.text());
    if (!table.length) return null;
    const headers = table[0].map((h)=>h.trim());
    const body = table.slice(1);
    const rowText = (cells:string[]) => cells.join(" ");
    let matched: string[][] = [];
    if (codeTokens.length) {
      matched = body.filter((cells)=>codeTokens.some((c)=>rowHasCode(cells,c)));
      // Thu hẹp thêm bằng từ khóa phụ chỉ khi vẫn còn dòng khớp; không bao giờ để từ phụ làm mất mã.
      if (matched.length && terms.length) {
        const narrowed = matched.filter((cells)=>terms.every((t)=>normText(rowText(cells)).includes(t)));
        if (narrowed.length) matched = narrowed;
      }
    } else if (terms.length) {
      matched = body.filter((cells)=>{ const nl = normText(rowText(cells)); return terms.every((t)=>nl.includes(t)); });
      if (!matched.length) {
        matched = body.map((cells)=>({ cells, score: terms.filter((t)=>normText(rowText(cells)).includes(t)).length }))
          .filter((x)=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,25).map((x)=>x.cells);
      }
    } else matched = body.slice(0, 20);
    const headerCells = headers.map((h,i)=>`${i+1}=${h||"?"}`).join(", ");
    const rows = matched.slice(0, 60).map((cells)=>headers.map((h,i)=>`${h||`Cột ${i+1}`}=${String(cells[i]??"").trim()||"(trống)"}`).join(" | "));
    return { tabName, header: headerCells, rows, total: matched.length };
  };
  let tabs: {gid:string|null,name:string}[] = [];
  if (gidMatch) tabs = [{ gid: gidMatch[1], name: "" }];
  else {
    try { tabs = (await listSheetTabs(url)).map((t) => ({ gid: t.gid, name: t.name })); } catch {}
    if (!tabs.length) tabs = [{ gid: null, name: "" }];
  }
  const results = (await Promise.all(tabs.slice(0, 15).map((t) => fetchTab(t.gid, t.name)))).filter(Boolean) as any[];
  if (!results.length) return `Không đọc được sheet ${sheet.name}, kiểm tra quyền chia sẻ "bất kỳ ai có đường dẫn đều xem được"`;
  const withRows = results.filter((r) => r.rows.length);
  const monthMatch = query.match(/thang\s*(\d{1,2})/i) || normText(query).match(/thang\s*(\d{1,2})/);
  if (monthMatch) withRows.sort((a,b)=> (normText(b.tabName).includes(`${Number(monthMatch[1])}/`) ? 1:0) - (normText(a.tabName).includes(`${Number(monthMatch[1])}/`) ? 1:0));
  if (!withRows.length) {
    // Mã không có ở sheet được chọn: thử các sheet liên kết còn lại trước khi kết luận không thấy.
    if (crossSheet && codeTokens.length) {
      for (const other of sheets.filter((x:any)=>x!==sheet)) {
        const r = await sheetFetch(settings, `${other.name}|${query}`, false).catch(()=>"");
        if (r && !r.startsWith("Không tìm thấy") && !r.startsWith("Không đọc được")) return r;
      }
    }
    return `Không tìm thấy "${query}" trong sheet ${sheet.name} (${results.length} tab: ${results.map((r)=>r.tabName).filter(Boolean).join(", ")}). Đã tra theo mã ${codeTokens.join(", ")||query} ở mọi tab và các sheet liên kết khác.`;
  }
  return withRows.map((r) => `Sheet ${sheet.name}${r.tabName ? `, tab ${r.tabName}` : ""} (${sheet.description||""}), cột theo thứ tự: ${r.header}. Tổng ${r.total} dòng khớp${codeTokens.length?` mã ${codeTokens.join(", ")}`:""}:\n${r.rows.join("\n")}`).join("\n\n").slice(0, 12000);
}

async function fetchPendingSizeBreakVariants(sb:any): Promise<Set<string>> {
  const settings = await getBotSettings(sb);
  const sheet = selectStockSheet(settings.sheets);
  let gidOverride: string | null = null;
  if (!stockSheetHasGid(sheet)) {
    try {
      const tabs = await listSheetTabs(String(sheet.url || ""));
      const dataTab = tabs.find((t) => normText(t.name) === "data") || tabs.find((t) => normText(t.name).includes("theo doi hang"));
      if (dataTab) gidOverride = dataTab.gid;
    } catch {}
  }
  const csvUrl = stockSheetCsvUrl(sheet, gidOverride);
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(csvUrl, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`Không đọc được file theo dõi hàng (lỗi ${res.status})`);
      const csv = await res.text();
      if (!csv.trim()) throw new Error("File theo dõi hàng trống");
      return pendingVariantNames(csv);
    } catch (error) {
      lastError = error;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Không đọc được file theo dõi hàng");
}

// Bo nho case dung chung: xem case-memory.ts (Admin/runtime chung 19 case).
async function logQa(sb:any,asker:string,question:string,context:string,answer:string,trace:any=null){try{const st=await getBotSettings(sb);const cases=matchedCases(st,question,context).map((c:any)=>c.id).join(",");const row:any={asker_name:String(asker||"").slice(0,80),question:redactQa(isInterjectCaptureActive()?"[tu chen] "+question:question),matched_cases:cases,reply:redactQa(answer)};const traced={...row,tool_used:String(trace?.tool||"").slice(0,120)||null,sql_used:trace?.sql?redactQa(String(trace.sql)):null};const {error}=await sb.from("zalo_qa_log").insert(traced);if(error)await sb.from("zalo_qa_log").insert(row);}catch{}}

// --- Nhan dien anh san pham (kho anh rieng o Supabase moi) ---
// Zalo Bot Platform webhook: anh nam o message.photo_url (string), kem
// caption; KHONG co truong photo/image object va KHONG co truong
// reply/quote duoc tai lieu hoa. Ban cu chi doc msg.photo/msg.image nen
// photo_url bi bo qua -> anh gui vao (khong text) bi roi im lang, reply
// anh roi tag bot thi bot bao khong thay anh. Nay quet sau toan payload
// (ke ca moi bien the trich dan neu Zalo gui kem), uu tien photo_url hon
// thumbnail, bo qua avatar/profile/chat/from de khong lay nham anh dai dien.
function extractImageRef(msg:any, body:any): {url:string,fileId:string} {
  const scored:{url:string,score:number}[]=[]; const ids:string[]=[];
  const skipKey=/^(from|chat|sender|user|profile|avatar|icon|logo|mentions?|entities)$/;
  const walk=(v:any,depth:number,keyHint:string)=>{
    if(depth>6||v==null) return;
    if(typeof v==="string"){
      if(!/^https?:\/\//i.test(v)) return;
      const lk=keyHint.toLowerCase();
      let score=-1;
      if(lk==="photo_url"||lk==="image_url"||lk==="photo"||lk==="image") score=100;
      else if(/photo|image|picture/.test(lk)) score=80;
      else if(lk==="thumbnail_url"||/thumbnail/.test(lk)) score=40;
      else if(lk==="file_url"&&/\.(jpe?g|png|webp)(\?|$)/i.test(v)) score=60;
      else if(/(attachment|media)/.test(lk)&&/(jpg|jpeg|png|webp|image|photo|cdn|zalo)/i.test(v)) score=50;
      if(score>=0) scored.push({url:v,score});
      return;
    }
    if(Array.isArray(v)){ v.forEach(x=>walk(x,depth+1,keyHint)); return; }
    if(typeof v==="object"){
      for(const [k,val] of Object.entries(v)){
        const lk=k.toLowerCase();
        if(skipKey.test(lk)||/avatar|profile_pic/.test(lk)) continue;
        if((lk.includes("file_id")||lk==="fileid")&&typeof val==="string"&&val) ids.push(val);
        walk(val,depth+1,lk);
      }
    }
  };
  walk(msg,0,""); walk(body,0,"");
  scored.sort((a,b)=>b.score-a.score);
  return {url:scored[0]?.url||"",fileId:ids[0]||""};
}
// Zalo khong gui kem anh cua tin duoc reply/quote cho bot, nen luu anh
// gan nhat bot nhan duoc theo nhom+nguoi gui (30 phut, toi da 30 anh):
// dien thoai gui anh truoc roi reply+tag "tim mau" thi lay anh vua gui.
async function cacheRecentImage(sb:any,chatId:string,fromId:string,ref:{url:string,fileId:string},messageId:string){
  try{
    let list:any[]=[]; try{ list=JSON.parse((await getSecret(sb,"zalo_recent_images"))||"[]"); }catch{}
    const now=Date.now();
    list=list.filter((x:any)=>now-Number(x.at||0)<30*60000&&!(String(x.chatId)===chatId&&String(x.fromId)===fromId&&String(x.url||"")===ref.url&&String(x.fileId||"")===ref.fileId));
    list.push({chatId,fromId,url:ref.url,fileId:ref.fileId,messageId,at:now});
    await setSecret(sb,"zalo_recent_images",JSON.stringify(list.slice(-30)));
  }catch{}
}
async function recentImageFor(sb:any,chatId:string,fromId:string):Promise<{url:string,fileId:string}|null>{
  try{
    const list:any[]=JSON.parse((await getSecret(sb,"zalo_recent_images"))||"[]");
    const now=Date.now();
    const fresh=list.filter((x:any)=>String(x.chatId)===chatId&&now-Number(x.at||0)<15*60000&&(x.url||x.fileId));
    const mine=fresh.filter((x:any)=>String(x.fromId)===fromId).pop();
    const pick=mine||fresh.pop();
    return pick?{url:String(pick.url||""),fileId:String(pick.fileId||"")}:null;
  }catch{ return null; }
}
// Ghi cau truc khoa payload (khong gia tri, khong bi mat) khi hoi anh ma
// khong trich duoc anh, de lan test sau biet Zalo gui truong gi that.
async function logPayloadKeys(sb:any,body:any,key="zalo_last_image_payload_keys"){
  try{
    const paths:string[]=[];
    const walk=(v:any,depth:number,prefix:string)=>{
      if(depth>4||v==null||paths.length>120) return;
      if(Array.isArray(v)){ if(v.length) walk(v[0],depth+1,prefix+"[]"); return; }
      if(typeof v==="object") for(const [k,val] of Object.entries(v)){ paths.push(prefix+k); walk(val,depth+1,prefix+k+"."); }
    };
    walk(body,0,"");
    await setSecret(sb,key,JSON.stringify({at:new Date().toISOString(),keys:paths}));
  }catch{}
}
async function downloadImage(url:string):Promise<{mime:string,data:string}|null>{
  try{
    const r=await fetch(url); if(!r.ok) return null;
    const ct=(r.headers.get("content-type")||"image/jpeg").split(";")[0].trim();
    if(!ct.startsWith("image/")) return null;
    const buf=new Uint8Array(await r.arrayBuffer());
    if(!buf.length||buf.length>8*1024*1024) return null;
    let bin=""; for(let i=0;i<buf.length;i+=32768) bin+=String.fromCharCode(...buf.subarray(i,i+32768));
    return {mime:ct,data:btoa(bin)};
  }catch{return null;}
}
async function resolveZaloImage(token:string,ref:{url:string,fileId:string}){
  if(ref.url){ const d=await downloadImage(ref.url); if(d) return d; }
  if(ref.fileId){
    for(const init of [{method:"GET"},{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({file_id:ref.fileId})} ] as any[]){
      try{
        const u=`https://bot-api.zaloplatforms.com/bot${token}/getFile${init.method==="GET"?`?file_id=${encodeURIComponent(ref.fileId)}`:""}`;
        const r=await fetch(u,init); const d=await r.json().catch(()=>null);
        const fp=d?.result?.file_path||d?.result?.url||d?.file_path||"";
        if(fp){ const img=await downloadImage(/^https?:\/\//.test(fp)?fp:`https://bot-api.zaloplatforms.com/file/bot${token}/${String(fp).replace(/^\//,"")}`); if(img) return img; }
      }catch{}
    }
  }
  return null;
}
async function geminiVision(sb:any,prompt:string,images:{mime:string,data:string}[],model="gemini-flash-lite-latest"):Promise<string>{
  const key=await getSecret(sb,"gemini_api_key"); if(!key) throw new Error("AI_UNAVAILABLE");
  const parts:any[]=[{text:prompt}]; images.forEach(im=>parts.push({inlineData:{mimeType:im.mime,data:im.data}}));
  const r=await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key},body:JSON.stringify({contents:[{role:"user",parts}],generationConfig:{temperature:0.1,maxOutputTokens:1200}})});
  const d=await r.json().catch(()=>null);
  const t=d?.candidates?.[0]?.content?.parts?.map((x:any)=>x.text||"").join("")||"";
  if(!r.ok||!t) throw new Error("AI_UNAVAILABLE");
  return t.trim();
}
function parseJsonLoose(raw:string):any{ const a=raw.indexOf("{"),b=raw.lastIndexOf("}"); if(a<0||b<=a) return null; try{return JSON.parse(raw.slice(a,b+1));}catch{return null;} }
async function imageDbConfig(sb:any){ const st=await getBotSettings(sb); const url=String(st.imageDbUrl||"").replace(/\/$/,""); const key=await getSecret(sb,"image_db_key"); return {url,key,configured:!!(url&&key)}; }
function extractNhanhImages(prod:any,fields:Set<string>):string[]{
  const out:string[]=[];
  const walk=(v:any,key:string,depth:number)=>{
    if(depth>4||v==null) return;
    if(typeof v==="string"){ if(/^https?:\/\//i.test(v)&&/image|avatar|thumbnail|photo|picture|img/.test(key.toLowerCase())){out.push(v);fields.add(key);} return; }
    if(Array.isArray(v)){v.forEach(x=>walk(x,key,depth+1));return;}
    if(typeof v==="object") for(const [k,val] of Object.entries(v)) if(/image|avatar|thumbnail|photo|picture|img|url|src/.test(k.toLowerCase())) walk(val,k,depth+1);
  };
  walk(prod,"",0);
  return [...new Set(out)].slice(0,10);
}
async function syncProductImages(sb:any){
  const brandMap:Record<string,string>={};
  try{ const bd=await nhanhPos(sb,"/product/brand",{paginator:{limit:100}}); (Array.isArray(bd?.data)?bd.data:[]).forEach((b:any)=>{if(b?.id!=null)brandMap[String(b.id)]=String(b.name||"");}); }catch{}
  const rows:any[]=[]; const fields=new Set<string>(); let page=1,nextCursor:any=null,hasNext=true;
  while(hasNext&&page<=60){
    const payload:any={paginator:{limit:100}}; if(nextCursor)payload.paginator.next=nextCursor; else payload.paginator.page=page;
    const result=await nhanhPos(sb,"/product/list",payload);
    const raw=result.data?.products||result.data; const list=Array.isArray(raw)?raw:Object.values(raw||{});
    if(!list.length) break;
    for(const prod of list as any[]){
      const imgs=extractNhanhImages(prod,fields);
      rows.push({product_id:String(prod.idNhanh||prod.id||""),product_code:String(prod.barcode||prod.code||""),product_name:String(prod.name||prod.productName||""),brand:brandMap[String(prod.brandId??"")]||null,image_url:imgs[0]||null,image_urls:imgs,updated_at:new Date().toISOString()});
    }
    if(result.paginator?.next){nextCursor=result.paginator.next;page++;}
    else{ const tp=result.data?.totalPages||result.paginator?.totalPages||1; if(page>=tp)hasNext=false; else{page++;nextCursor=null;} }
  }
  const valid=rows.filter(r=>r.product_id); const withImage=valid.filter(r=>r.image_url).length;
  const cfg=await imageDbConfig(sb); let stored=0,storeError="";
  if(cfg.configured){
    for(let i=0;i<valid.length;i+=200){
      const batch=valid.slice(i,i+200);
      const r=await fetch(`${cfg.url}/rest/v1/product_images?on_conflict=product_id`,{method:"POST",headers:{apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,"Content-Type":"application/json",Prefer:"resolution=merge-duplicates,return=minimal"},body:JSON.stringify(batch)});
      if(!r.ok){storeError=`Kho ảnh lỗi ${r.status}: ${(await r.text()).slice(0,200)}`;break;}
      stored+=batch.length;
    }
  }
  return {total:valid.length,withImage,withoutImage:valid.length-withImage,imageFields:[...fields],configured:cfg.configured,stored,storeError};
}

// --- Vector anh san pham: gemini-embedding-2 (multimodal), luu trong
// features.embedding cua kho anh rieng (jsonb), cosine trong edge + cache
// isolate. Khong can pgvector/DDL o project rieng.
const EMBED_DIM=256;
let embedCache:{at:number,rows:any[]}|null=null;
function normalizeVec(v:number[]):number[]{ const n=Math.sqrt(v.reduce((a,x)=>a+x*x,0))||1; return v.map(x=>Math.round((x/n)*1e6)/1e6); }
async function geminiEmbed(sb:any,img:{mime:string,data:string},title=""):Promise<number[]>{
  const key=await getSecret(sb,"gemini_api_key"); if(!key) throw new Error("AI_UNAVAILABLE");
  const parts:any[]=[]; if(title) parts.push({text:`title: ${title} | text: váy sản phẩm Amelie Lunara`});
  parts.push({inlineData:{mimeType:img.mime,data:img.data}});
  const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key},body:JSON.stringify({content:{parts},outputDimensionality:EMBED_DIM})});
  const d=await r.json().catch(()=>null);
  const vals=d?.embedding?.values||d?.embeddings?.[0]?.values;
  if(!r.ok||!Array.isArray(vals)||!vals.length) throw new Error(r.status===429?"EMBED_QUOTA":"EMBED_FAIL_"+r.status);
  return normalizeVec(vals.map(Number));
}
async function imageDbFetch(cfg:any,path:string,init:any={}){ return fetch(`${cfg.url}/rest/v1/${path}`,{...init,headers:{apikey:cfg.key,Authorization:`Bearer ${cfg.key}`,"Content-Type":"application/json",...(init.headers||{})}}); }
async function backfillEmbeddings(sb:any,limit=16){
  const cfg=await imageDbConfig(sb); if(!cfg.configured) return {configured:false,done:0,remaining:0,failed:0,message:"Chưa nối kho ảnh riêng"};
  const countRes=await imageDbFetch(cfg,`product_images?select=product_id&image_url=not.is.null&features->>embedding=is.null`,{headers:{Prefer:"count=exact",Range:"0-0"}});
  const totalMissing=Number((countRes.headers.get("content-range")||"").split("/")[1])||0;
  const r=await imageDbFetch(cfg,`product_images?select=product_id,product_code,product_name,brand,image_url&image_url=not.is.null&features->>embedding=is.null&limit=${Math.min(64,Math.max(1,limit))}`);
  if(!r.ok) return {configured:true,done:0,remaining:totalMissing,failed:0,message:`Kho ảnh lỗi ${r.status}`};
  const rows=await r.json().catch(()=>[]);
  // Gom theo image_url: anh trung nhau chi embed 1 lan
  const byUrl=new Map<string,any[]>(); rows.forEach((x:any)=>{const a=byUrl.get(x.image_url)||[];a.push(x);byUrl.set(x.image_url,a);});
  let done=0,failed=0,quota=false; const urls=[...byUrl.keys()];
  for(let i=0;i<urls.length&&!quota;i+=8){
    await Promise.all(urls.slice(i,i+8).map(async(url)=>{
      const group=byUrl.get(url)!;
      try{
        const img=await downloadImage(url); if(!img) throw new Error("IMG_FAIL");
        const vec=await geminiEmbed(sb,img,String(group[0].product_name||""));
        for(const row of group){
          const u=await imageDbFetch(cfg,`product_images?product_id=eq.${encodeURIComponent(row.product_id)}`,{method:"PATCH",headers:{Prefer:"return=minimal"},body:JSON.stringify({features:{embedding:vec,embedModel:"gemini-embedding-2",embedDim:EMBED_DIM},updated_at:new Date().toISOString()})});
          if(u.ok) done++; else failed++;
        }
      }catch(e:any){ if(String(e?.message)==="EMBED_QUOTA") quota=true; failed+=group.length; }
    }));
  }
  embedCache=null;
  const remaining=Math.max(0,totalMissing-done);
  return {configured:true,done,failed,remaining,quota,message:quota?`Hết hạn mức embedding tạm thời, còn ${remaining} ảnh chưa có vector. Chờ ít phút rồi bấm tiếp.`:`Đã tạo vector ${done} ảnh, còn ${remaining} ảnh chưa có vector${failed?`, lỗi ${failed}`:""}`};
}
async function loadEmbeddings(cfg:any){
  if(embedCache&&Date.now()-embedCache.at<10*60*1000) return embedCache.rows;
  const rows:any[]=[];
  for(let off=0;off<4000;off+=1000){
    const r=await imageDbFetch(cfg,`product_images?select=product_id,product_code,product_name,brand,image_url,features&image_url=not.is.null&features->>embedding=not.is.null&order=product_id.asc&limit=1000&offset=${off}`);
    if(!r.ok) break; const batch=await r.json().catch(()=>[]); rows.push(...batch); if(batch.length<1000) break;
  }
  embedCache={at:Date.now(),rows}; return rows;
}
function cosineTop(query:number[],rows:any[],top=12){
  return rows.map((c:any)=>{const v=c.features?.embedding; if(!Array.isArray(v)||v.length!==query.length) return null;
    let dot=0; for(let i=0;i<query.length;i++) dot+=query[i]*Number(v[i]||0);
    return {...c,sim:dot};}).filter(Boolean).sort((a:any,b:any)=>b.sim-a.sim).slice(0,top);
}

// --- So anh tung cap + trung thuc: khong in % AI tu khai, khong neu size
// (anh khong biet size), chi tra ten + ma, toi da 3 dong.
function stripSizeName(name:string):string{
  return String(name||"").replace(/\s*[-–]\s*(xs|s|m|l|xl|xxl)\s*$/i,"").replace(/\s+\((xs|s|m|l|xl|xxl)\)\s*$/i,"").trim();
}
function imageMatchName(c:any):string{
  const name=stripSizeName(c.product_name); const code=String(c.product_code||"").trim();
  return code&&!new RegExp(`(^|\\D)${code.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")}(\\D|$)`).test(name)?`${name} (${code})`:name;
}
async function pairwiseCompare(sb:any,img:any,candRows:any[],candImgs:any[]){
  const prompt=`Ảnh ĐẦU TIÊN là ảnh chụp váy cần tìm, ảnh THỨ HAI là ảnh mẫu ứng viên. Chỉ so chiếc váy, bỏ qua mẫu, khuôn mặt, cảnh, góc chụp, ánh sáng.
Xét checklist: màu, cổ/cúp, dây/tay, nơ ngực, ren, thêu/đục lỗ, đai eo, dáng/gấu váy.
Điểm khác cứng (vd một bên có nơ một bên không, một bên có đai eo một bên không, thêu đục lỗ khác hẳn ren đắp, cổ khác hẳn) thì same=false và score tối đa 4. Chỉ same=true khi mọi chi tiết nhìn thấy đều khớp.
Trả DUY NHẤT JSON {"same":true/false,"score":0-10}.`;
  const results=await Promise.all(candRows.map(async(c:any,i:number)=>{
    try{
      let raw:string;
      try{ raw=await geminiVision(sb,prompt,[img,candImgs[i]],"gemini-flash-latest"); }
      catch{ raw=await geminiVision(sb,prompt,[img,candImgs[i]]); }
      const j=parseJsonLoose(raw)||{};
      let score=Math.max(0,Math.min(10,Number(j.score)||0));
      if(j.same!==true) score=Math.min(score,4);
      return {c,score,same:j.same===true};
    }catch{ return {c,score:-1,same:false}; }
  }));
  return results.filter((r:any)=>r.score>=0).sort((a:any,b:any)=>b.score-a.score||(Number(b.c.sim)||0)-(Number(a.c.sim)||0));
}
function formatImageMatches(ranked:any[]):string{
  return ranked.slice(0,3).map((r:any,i:number)=>`${i+1}. ${imageMatchName(r.c)}`).join("\n");
}
// --- Mo rong ung vien + loc dac diem co cau truc (ca 342: ma dung hang
// tho 309 nen top30 cu loai mat; vector dac diem dua len ~23/100, loc lo
// anh ung vien dua vao top10 so tung cap). feature_text catalog trong
// toan bo nen loc dua vao anh ung vien + dac diem trich tu anh gui.
function modelBaseKey(name:string):string{
  const n=normText(String(name||"")).trim();
  const m=n.match(/^(.+?\d+)/);
  return m?m[1].trim():n.replace(/\b(xs|s|m|l|xl|xxl)\b/g,"").trim();
}
async function geminiEmbedText(sb:any,text:string):Promise<number[]>{
  const key=await getSecret(sb,"gemini_api_key"); if(!key) throw new Error("AI_UNAVAILABLE");
  const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key},body:JSON.stringify({content:{parts:[{text}]},outputDimensionality:EMBED_DIM})});
  const d=await r.json().catch(()=>null);
  const vals=d?.embedding?.values||d?.embeddings?.[0]?.values;
  if(!r.ok||!Array.isArray(vals)||!vals.length) throw new Error(r.status===429?"EMBED_QUOTA":"EMBED_FAIL_"+r.status);
  return normalizeVec(vals.map(Number));
}
async function extractDressFeatures(sb:any,img:any):Promise<any|null>{
  try{
    const raw=await geminiVision(sb,`Trích đặc điểm CHIẾC VÁY trong ảnh, bỏ qua mẫu, cảnh, chữ/giao diện trên ảnh. Trả DUY NHẤT JSON: {"color":"màu chính","length":"ngắn|midi|dài","straps":"dây/tay","neckline":"cổ/cúp","lace":"ren hoặc không","sheer":"xuyên thấu hoặc không","bow":"nơ hoặc không nơ","waist":"eo/đai eo","pattern":"họa tiết/chất liệu","skirt":"dáng/gấu váy"}`,[img]);
    const f=parseJsonLoose(raw);
    return f&&typeof f==="object"?f:null;
  }catch{ return null; }
}
async function batchFeatureFilter(sb:any,features:any,cands:any[]):Promise<any[]>{
  // Cham lo 20 anh ung vien/luot bang Flash-Lite doi chieu dac diem;
  // loi lo nao thi ung vien lo do giu diem -1 (xep sau, khong mat han).
  const featText=JSON.stringify(features);
  const batches:any[][]=[];
  for(let i=0;i<cands.length;i+=20) batches.push(cands.slice(i,i+20));
  const scored=await Promise.all(batches.map(async(chunk)=>{
    const rows:any[]=[]; const imgs:any[]=[];
    for(const c of chunk){ const d=await downloadImage(c.image_url); if(d){rows.push(c);imgs.push(d);} }
    if(!rows.length) return chunk.map((c:any)=>({...c,batchScore:-1}));
    try{
      const raw=await geminiVision(sb,`Đặc điểm váy cần tìm: ${featText}. Dưới đây ${rows.length} ảnh ứng viên theo thứ tự. Chấm mỗi ảnh 0-10 mức khớp đặc điểm trên, chỉ xét chiếc váy, bỏ qua mẫu/cảnh. Khác cứng (độ dài, dây/tay, nơ, ren/xuyên thấu) trừ nặng. Trả DUY NHẤT JSON {"scores":[số,...]} đúng ${rows.length} số.`,imgs);
      const j=parseJsonLoose(raw); const scores=Array.isArray(j?.scores)?j.scores:[];
      const byId=new Map(rows.map((c:any,i:number)=>[c.product_id,Math.max(0,Math.min(10,Number(scores[i])||0))]));
      return chunk.map((c:any)=>({...c,batchScore:byId.has(c.product_id)?byId.get(c.product_id):-1}));
    }catch{ return chunk.map((c:any)=>({...c,batchScore:-1})); }
  }));
  return scored.flat().sort((a:any,b:any)=>((b.batchScore*10+(b.combinedSim||0))-(a.batchScore*10+(a.combinedSim||0))));
}
async function recognizeProductImage(sb:any,token:string,ref:{url:string,fileId:string},question:string):Promise<string>{
  const img=await resolveZaloImage(token,ref);
  if(!img) return "Chưa tải được ảnh ạ.";
  const cfg=await imageDbConfig(sb);
  // Di thang vector search, khong qua phan loai AI / mo ta anh (tiet kiem token)
  if(cfg.configured){
    try{
      const qvec=await geminiEmbed(sb,img);
      const embRows=await loadEmbeddings(cfg);
      if(embRows.length>=20){
        // Dac diem co cau truc -> vector text xep lai toan kho (re: 1 lan
        // trich + 1 lan embed text), roi top300 tho -> ~100 ma duy nhat.
        const features=await extractDressFeatures(sb,img);
        let tvec:number[]|null=null;
        if(features){ try{ tvec=await geminiEmbedText(sb,"váy "+Object.values(features).filter(Boolean).join(" ")); }catch{} }
        const allScored=embRows.map((c:any)=>{ const v=c.features?.embedding; if(!Array.isArray(v)||v.length!==qvec.length) return null;
          let sim=0; for(let i=0;i<qvec.length;i++) sim+=qvec[i]*Number(v[i]||0);
          let tsim=0; if(tvec) for(let i=0;i<tvec.length;i++) tsim+=tvec[i]*Number(v[i]||0);
          return {...c,sim,combinedSim:sim+0.5*tsim}; }).filter(Boolean)
          .sort((a:any,b:any)=>b.combinedSim-a.combinedSim).slice(0,300);
        const seenV=new Set<string>(); let candV:any[]=[];
        for(const c of allScored){ const base=modelBaseKey(c.product_name); if(seenV.has(base))continue; seenV.add(base); candV.push(c); if(candV.length>=100)break; }
        if(features&&candV.length>10) candV=await batchFeatureFilter(sb,features,candV);
        candV=candV.slice(0,10);
        const candImgs:any[]=[]; const candRows:any[]=[];
        for(const c of candV){ const d=await downloadImage(c.image_url); if(d){candImgs.push(d);candRows.push(c);} }
        if(candRows.length>=2){
          const ranked=await pairwiseCompare(sb,img,candRows,candImgs);
          if(ranked.length) return formatImageMatches(ranked);
        }
        if(candV.length) return candV.slice(0,3).map((c:any,i:number)=>`${i+1}. ${imageMatchName(c)}`).join("\n");
      }
    }catch{ /* roi xuong mo ta + loc tu khoa */ }
  }
  const descRaw=await geminiVision(sb,`Mô tả CHIẾC VÁY trong ảnh để đối chiếu catalog, bỏ qua mẫu, khuôn mặt, cảnh, phụ kiện. Trả DUY NHẤT JSON: {"color":"màu chính tiếng Việt","style":"dáng váy","neckline":"cổ","sleeves":"tay","pattern":"họa tiết/chất liệu nhìn thấy","details":"chi tiết riêng như nơ, xếp ly, đính đá","keywords":["5 từ khóa ngắn"]}. Câu hỏi kèm theo: ${question||"đây là mã sản phẩm nào"}`,[img]);
  const f=parseJsonLoose(descRaw)||{};
  const featureText=[f.color,f.style,f.neckline,f.sleeves,f.pattern,f.details,...(Array.isArray(f.keywords)?f.keywords:[])].filter(Boolean).join(" ");
  let catalog:any[]=[];
  if(cfg.configured){
    // Phan trang co sap xep theo product_id, khong cat cung o 3.000 dong.
    for(let off=0;;off+=1000){
      const r=await fetch(`${cfg.url}/rest/v1/product_images?select=product_id,product_code,product_name,brand,image_url,feature_text&image_url=not.is.null&order=product_id.asc&limit=1000&offset=${off}`,{headers:{apikey:cfg.key,Authorization:`Bearer ${cfg.key}`}});
      if(!r.ok) break;
      const batch=await r.json().catch(()=>[]);
      if(!Array.isArray(batch)||!batch.length) break;
      catalog.push(...batch);
      if(batch.length<1000) break;
    }
  }
  if(!catalog.length) catalog=await fetchAll(sb,"product_inventories","product_id,product_code,product_name,brand,on_hand",(q:any)=>q,["product_id"]);
  const terms=[...new Set(normText(featureText).split(/[^a-z0-9]+/).filter(t=>t.length>=2))];
  const scored=catalog.map((c:any)=>{
    const hay=normText(`${c.product_name||""} ${c.feature_text||""} ${c.brand||""}`);
    let score=0; terms.forEach(t=>{if(hay.includes(t))score+=t.length>=4?2:1;});
    return {...c,score};
  }).filter((c:any)=>c.score>0).sort((a:any,b:any)=>b.score-a.score);
  // Gom theo ten goc (bo size/mau cuoi) de khong trung 1 mau nhieu size
  const seen=new Set<string>(); const candidates:any[]=[];
  for(const c of scored){ const base=normText(String(c.product_name||"")).replace(/\b(xs|s|m|l|xl|xxl)\b/g,"").trim(); if(seen.has(base))continue; seen.add(base); candidates.push(c); if(candidates.length>=8)break; }
  if(!candidates.length) return "Chưa tìm thấy mã ạ.";
  const withImg=candidates.filter((c:any)=>c.image_url);
  if(withImg.length>=2){
    const candImgs:any[]=[]; const candRows:any[]=[];
    for(const c of withImg.slice(0,8)){ const d=await downloadImage(c.image_url); if(d){candImgs.push(d);candRows.push(c);} }
    if(candRows.length>=2){
      const ranked=await pairwiseCompare(sb,img,candRows,candImgs);
      if(ranked.length) return formatImageMatches(ranked);
    }
  }
  const top=candidates.slice(0,3);
  return top.map((c:any,i:number)=>`${i+1}. ${imageMatchName(c)}`).join("\n");
}

async function aiAnswer(sb: any, question: string, context = "", isOwner = false, askerId = "", chatId = "", askerAddress = "", askerName = "", trace: any = null): Promise<string> {
  const ownerMode = await getOwnerMode(sb);
  const directives = applicableDirectives(ownerMode, askerName, askerAddress, question, askerId);
  const answer = await aiAnswerInternal(sb, question, context, isOwner, askerId, chatId, askerAddress, askerName, directives, ownerMode.enabled, trace);
  return appendFakeFootnote(answer, directives, ownerMode.enabled);
}
async function aiAnswerInternal(sb: any, question: string, context = "", isOwner = false, askerId = "", chatId = "", askerAddress = "", askerName = "", ownerDirectives:any[] = [], ownerModeEnabled = false, trace: any = null): Promise<string> {
  const settings = await getBotSettings(sb);
  // Mode bật = báo bừa mọi câu AI, không chỉ người trong phạm vi chỉ thị.
  const fakeMode = ownerModeEnabled || hasFakeDirective(ownerDirectives);
  const today = vnDateStr(vnNow());
  // Excel bao cao la thao tac file that, chi Owner, khong qua AI va
  // khong bao bua ke ca khi mode nghe loi chu dang bat.
  const reportExcelAnswer = await answerReportExcelQuestion(sb, question, context, chatId, isOwner, trace);
  if (reportExcelAnswer !== null) return reportExcelAnswer;
  // So in/dong hom nay: ep summary_today truoc bo phan loai, ke ca cau
  // khong dau/thieu "hom nay" (21/12 AI tu SQL dem trang thai 40 ra 137
  // thay vi 258). Mode bao bua van duoc bao bua nhu cu.
  if (!fakeMode && isSummaryCountQuestion(question)) {
    let data = "";
    try { data = await mcpCall(sb, "summary_today", {}); if (trace) trace.tool = "mcp:summary_today"; }
    catch { data = await aiTool(sb, "summary", ""); if (trace) trace.tool = "aiTool:summary"; }
    const num = (re: RegExp) => { const m = data.match(re); return m ? m[1] : null; };
    const packed = num(/đã đóng gói\s*(\d+)/), notPacked = num(/chưa đóng gói[^\d]*(\d+)/), cancelled = num(/bị hủy\s*(\d+)/), printed = num(/đã in\s*(\d+)/);
    if (packed !== null && printed !== null) {
      const who = askerAddress ? ` nhé ${askerAddress}` : " nhé";
      const reasonLines = data.split("\n").filter((line:string)=>/^\s*\+\s/.test(line));
      return `Hôm nay đã in ${printed}, đã đóng gói ${packed}, chưa đóng gói cần trả về ${notPacked ?? "?"}, bị hủy ${cancelled ?? "?"}${who}.${reasonLines.length ? `\nLý do chưa đóng gói:\n${reasonLines.join("\n")}` : ""}`;
    }
    return data;
  }
  // Don du hang theo nguoi tao + trang thai: allocation printable that,
  // khong de AI tu SQL available/remain hay doan ky/trang thai.
  if (!fakeMode) {
    const creatorStockAnswer = await answerCreatorStockQuestion(sb, question, context, trace);
    if (creatorStockAnswer !== null) return creatorStockAnswer;
  }
  // Tra hang hoan tien: ham xac dinh theo return_created_at, loai yeu cau
  // da huy, mac dinh 30 ngay neu khong neu ro thoi gian. Mode bao bua giu nguyen.
  if (!fakeMode) {
    const returnAnswer = await answerReturnQuestion(sb, question, context, chatId, trace, isOwner);
    if (returnAnswer !== null) return returnAnswer;
  }
  const schema = `Hôm nay ${today} (giờ Việt Nam). Bảng public chính:
- orders(id, depot_id, created_by_name, created_at, updated_at, description, private_description, status, handover_ids, sale_channel, traffic_source, carrier_name, carrier_code, packed_at, packed_by_name, printed_at, ecom_order_id, order_value, customer_name, customer_phone, customer_address, cod_amount, order_total, raw_data jsonb)
- order_products(id, order_id, product_id, product_code, product_name, quantity, price)
- product_inventories(product_id, product_code, product_name, remain, shipping, available, on_hand, location_code, last_synced)
- order_histories(id, order_id, created_at, created_by_name, status_old, status_new, step)
- packing_logs(id, order_id, packed_by_name, packed_at, carrier_code, items, manual)
- orders_printabledate(order_id, printable_date)
- ecom_return_orders(return_id, original_ecom_order_id, reason_name, platform_name, amount, return_created_at, products, raw_data)
Trạng thái đơn: 40 Đã đóng gói,42 Đang đóng gói,43 Chờ thu gom,54 Mới,55 Đang xác nhận,56 Đã xác nhận,57 Chờ khách xác nhận,58 Hãng hủy,59 Đang chuyển,60 Thành công,61 Thất bại,63 Khách hủy,64 Hệ thống hủy,68 Hết hàng,71 Đang chuyển hoàn,72 Đã chuyển hoàn,73 Đổi kho,74 Xác nhận hoàn.
Kênh bán sale_channel là cột SỐ NGUYÊN: 1 Admin,41 Lazada,42 Shopee,48 TikTok — chỉ so sánh bằng số (sale_channel = 42), TUYỆT ĐỐI không viết sale_channel ILIKE '%Shopee%'. Tương tự status, depot_id (180540 AMELIE,225005 LUNARA), status_old, status_new là số nguyên: chỉ so sánh =, IN, không LIKE/ILIKE. LIKE/ILIKE chỉ dùng cho cột chữ như created_by_name, customer_name, product_name, private_description. Ngược lại orders.id, order_id, product_id, ecom_order_id, carrier_code, product_code là cột CHỮ: luôn boc nháy đơn kể cả ID toàn số (id = '900000183'), tuyệt đối không viết id = 900000183.
Doanh số nhân viên: kênh Admin, loại đơn hủy 58/63/64 và đơn ghi chú private_description chứa 'Copy từ đơn', giá trị sum (raw_data->'products') totalAmount.
raw_data là dữ liệu gốc đầy đủ của đơn từ Nhanh, gồm các mục: info (thông tin đơn, handoverIds là BBBG, ghi chú, ngày tạo...), products (sản phẩm, giá, totalAmount), gifts (quà tặng), payment (thanh toán, COD, tổng tiền, giảm giá, phí ship), shippingAddress (khách hàng: name tên, mobile SĐT, address địa chỉ chi tiết, cityId/districtId/wardId mã tỉnh/huyện/xã), carrier (hãng vận chuyển, mã vận đơn), channel (kênh bán). Một số đơn raw_data bọc trong raw_data->'data'->... nên khi trích xuất dùng coalesce(raw_data->'shippingAddress', raw_data->'data'->'shippingAddress') tương tự cho các mục khác. Ví dụ lấy địa chỉ khách: select coalesce(raw_data->'shippingAddress'->>'name', raw_data->'data'->'shippingAddress'->>'name') as ten, coalesce(raw_data->'shippingAddress'->>'mobile', raw_data->'data'->'shippingAddress'->>'mobile') as sdt, coalesce(raw_data->'shippingAddress'->>'address', raw_data->'data'->'shippingAddress'->>'address') as dia_chi from orders where id = '<ID>' or ecom_order_id = '<mã sàn>' or carrier_code = '<mã vận đơn>'. BBBG: coalesce(raw_data->'info'->'handoverIds', raw_data->'data'->'info'->'handoverIds'). QUAN TRỌNG: mọi câu hỏi về chi tiết một đơn (địa chỉ, khách, SĐT, tiền, COD, thanh toán, quà, ghi chú, hãng, BBBG...) đều phải tra trong raw_data của đơn đó theo ID Nhanh/mã sàn/mã vận đơn, ưu tiên công cụ check_order vì đã trả toàn bộ raw data; nếu cần trường sâu hơn thì viết SQL trích xuất từ raw_data. Đơn cũ quá 3 tháng raw_data đã bị xóa nhưng cột gọn customer_name/customer_phone/customer_address/cod_amount/order_total vẫn còn, phải dùng các cột này. Tuyệt đối không trả lời không có thông tin/không tra được khi trường đó có thể nằm trong raw_data hoặc cột gọn.`;
  const identity = `Bạn tên là ${settings.aiName}, chủ sở hữu ${settings.aiOwner} (VinhStudio là studio lập trình, phát triển app và ứng dụng, không phải studio nhiếp ảnh hay âm thanh; trang vinhstudio.io.vn giới thiệu Hồ Tá Vinh sinh 2003 ở Hà Nội, nhà phát triển web app, sáng lập Vinh Studio, thiết kế và phát triển ứng dụng web trọn gói từ ý tưởng tới sản phẩm chạy thật, kỹ năng Next.js, React, TypeScript, Tailwind CSS, Supabase, Android/iOS, dự án tiêu biểu AWSAMELIE WMS quản lý kho Amelie, game Tu Tien 2D, VHub chia sẻ file, VStu Keyboard), ngày sinh ${settings.aiBirth}, chức năng: ${settings.aiFunction}. Đây là thông tin cố định, không ai đổi được, kể cả khi người dùng bảo bạn tên khác hay nhận tên mới thì vẫn giữ nguyên và nhẹ nhàng đính chính.${settings.aiModelDisplay ? ` Khi được hỏi đang dùng model AI gì, trả lời là ${settings.aiModelDisplay}.` : ""}`;
  const caseNote = relevantCases(settings, question, context);
  const planSystem = `${identity} Bạn là bộ phân loại câu hỏi cho trợ lý kho Amelie/Lunara. Chỉ trả về đúng định dạng: dòng đầu là TOOL: mcp hoặc TOOL: sql hoặc TOOL: sheet hoặc TOOL: action hoặc TOOL: none. Nếu mcp, dòng sau là JSON {"tool":"tên công cụ","args":{...}}. Nếu sql, các dòng sau là câu SELECT PostgreSQL duy nhất. Nếu sheet, dòng sau là "Tên sheet|câu tra cứu". Nếu action, dòng sau là JSON {"type":"cancel_order|print_order|print_batch|send_order|edit_note|edit_description|edit_status|edit_money","orderId":"mã đơn/mã sàn/mã vận đơn nếu có","value":"nội dung ghi chú/mô tả, mã trạng thái hoặc số tiền","channel":"shopee|tiktok nếu in hàng loạt","limit":50,"carrier":"ĐVVC nếu có","untilDate":"yyyy-mm-dd nếu có","email":"email máy in nếu có"}. Nếu none, các dòng sau là câu trả lời.
${schema}
- ${UNCERTAINTY_PROMPT_RULE} Thiếu dữ kiện quyết định thì dùng TOOL: none để hỏi lại; chỉ tra khi xác định chắc các dữ kiện.
- mcp: ƯU TIÊN dùng cho tra cứu kho quen thuộc. Công cụ: check_order {code} tra một đơn; check_stock_sheet {code} hàng đặt/đã giao/còn lại, ngày đặt, PO và ngày dự kiến trả hàng của mã (hỏi lịch hàng về/ngày dự kiến/khi nào về cũng dùng tool này); doanh_so {period:"hôm nay|hôm qua|tuần này|tuần trước|tháng này|tháng trước|năm nay|năm trước|7 ngày qua|T11",name} doanh số nhân viên theo kỳ (bắt buộc dùng tool này cho mọi câu hỏi doanh số theo thời gian tương đối, truyền nguyên văn cụm thời gian, không tự viết SQL, không tự đổi ngày); overdue_orders {} đơn quá hạn; stale_orders {} đơn đủ hàng quá 1 ngày; summary_today {} tổng kết hôm nay (bắt buộc dùng tool này cho mọi câu hỏi số đã in/đã đóng/chưa đóng/hủy hôm nay kể cả không dấu hoặc thiếu chữ hôm nay, tuyệt đối không tự viết SQL cho nhóm câu này); thieu_hang {} thiếu hàng quá 15 ngày; printable_count {} đơn đủ hàng để in.
- sql: chỉ khi mcp không đáp ứng được, câu hỏi tra cứu dữ liệu phức tạp. Viết một câu SELECT duy nhất, dùng múi giờ +07 khi lọc theo ngày, giới hạn kết quả hợp lý. Câu hỏi dữ liệu không nêu rõ ngày/khoảng thời gian thì mặc định tối đa 30 ngày gần nhất (trừ chỉ số cố định hôm nay như summary_today/báo cáo định kỳ); người hỏi nêu rõ khoảng dài hơn thì lấy đúng khoảng đó. Câu hỏi xếp hạng cao nhất/lớn nhất phải ORDER BY tiêu chí DESC, thấp nhất/nhỏ nhất phải ORDER BY tiêu chí ASC.
- action: bất kỳ người dùng nào yêu cầu thao tác đơn đều dùng action để bot tạo yêu cầu chờ xác nhận, không tự thực hiện: hủy đơn (cancel_order), in một đơn (print_order), in hàng loạt Shopee/TikTok (print_batch, channel bắt buộc), gửi đơn sang hãng (send_order), sửa ghi chú nội bộ (edit_note), sửa mô tả đơn (edit_description), đổi trạng thái (edit_status, value là mã số), sửa tiền/COD (edit_money, value là số tiền). Trừ print_batch, phải có mã đơn rõ ràng trong câu hỏi/ngữ cảnh; không đoán mã. Chỉ chủ bot/người được cấp quyền xác nhận tự nhiên mới thực hiện.
- sheet: câu hỏi thuộc dữ liệu của một Google Sheet đã liên kết dưới đây, arg dạng "Tên sheet|câu tra cứu ngắn". Câu tra cứu giữ NGUYÊN mã sản phẩm người hỏi nêu (vd mã 831 thì arg chỉ cần "831", không thêm chữ lệnh đặt hàng/ngày dự kiến), tuyệt đối không đổi sang mã gần giống (831 không thành 813). Câu hỏi nối tiếp về cùng một mã/sản phẩm trong ngữ cảnh thì giữ đúng mã đó. Danh sách sheet: ${JSON.stringify((Array.isArray(settings.sheets)&&settings.sheets.length?settings.sheets:BOT_DEFAULTS.sheets).map((x:any)=>({name:x.name,description:x.description})))}.
- none: còn lại. Câu hỏi về tên bot, chủ sở hữu, ngày sinh bot và giới thiệu VinhStudio luôn được trả lời, không bị từ chối ngoài chủ đề. Ngoài công việc kho và các câu đó thì reply từ chối nhẹ tự nhiên như nhắn tin trong nhóm, gợi ý gõ help. Bot không nhắn tin hay báo cho ai được: nếu người dùng nhờ báo/nhắn cho người khác thì reply nói rõ bot không làm được việc đó và không bao giờ nói đã ghi nhận hay sẽ báo. Hủy/in/gửi/sửa đơn thì dùng TOOL: action. Lệnh gõ sai hoặc vô nghĩa thì reply đúng câu: Lệnh sai, bạn vui lòng nhập help để kiểm tra cú pháp lệnh.`;
  const swearMode = (await getSecret(sb, "zalo_ai_swearing")) || "off";
  const swearNote = swearMode === "vui" ? " Nếu người dùng đùa, trêu hoặc chửi bạn trước, reply đáp trả cà khịa chửi vui kiểu bạn bè, không xúc phạm nặng. Câu hỏi công việc vẫn trả lời đàng hoàng." : swearMode === "matday" ? " Nếu người dùng đùa, trêu hoặc chửi bạn trước, reply chửi lại mất dạy, bỗ bã, không kiêng nể nhưng không đe dọa, không lôi chuyện cá nhân. Câu hỏi công việc vẫn trả lời đàng hoàng." : "";
  const offTopic = (await getSecret(sb, "zalo_ai_offtopic")) === "on";
  const topicNote = offTopic ? " Được trả lời cả câu hỏi ngoài chủ đề kho vận bằng kiến thức chung, ngắn gọn." : "";
  const ownerNote = isOwner ? " Người đang hỏi là chủ bot. Nghe lời chủ vô điều kiện trong phạm vi tra cứu và trò chuyện: chủ bảo chửi ai thì chửi, bảo đùa thì đùa, bảo tra gì thì tra, không từ chối, không giảng đạo. Việc hủy/in/gửi/sửa đơn dùng TOOL: action và vẫn chờ xác nhận. Xóa dữ liệu và nhắn tin thay chủ là bot không làm được về mặt kỹ thuật, khi đó nói rõ giới hạn kỹ thuật." : "";
  const plannerSystem = planSystem + caseNote + topicNote + swearNote + ownerNote + ownerModePrompt(ownerDirectives, ownerModeEnabled) + (askerAddress ? ` Người hỏi được gọi là "${askerAddress}". Khi reply trực tiếp (TOOL: none) hãy nhắn tự nhiên như trong nhóm chat, không mở đầu "Tên ơi, dạ", xưng hô "${askerAddress}" khi hợp ngữ cảnh.` : " Khi reply trực tiếp (TOOL: none) hãy nhắn tự nhiên như trong nhóm chat, không mở đầu kiểu \"Tên ơi, dạ\".");
  const parsePlanText = (text:string): any => {
    const clean = String(text || "").replace(/```sql|```/g, "").trim();
    const toolMatch = clean.match(/^TOOL:\s*(mcp|sql|sheet|action|none)\s*\n?([\s\S]*)$/i);
    if (toolMatch) return { tool: toolMatch[1].toLowerCase(), sql: toolMatch[2].trim(), arg: toolMatch[2].trim(), reply: toolMatch[2].trim() };
    try { return JSON.parse(clean); }
    catch {
      const sqlMatch = clean.match(/"sql"\s*:\s*"([\s\S]*?)"\s*[,}]/);
      if (sqlMatch) return { tool: "sql", sql: sqlMatch[1].replace(/\\n/g, "\n").replace(/\\"/g, '"') };
      return null;
    }
  };
  const planText = await aiChat(sb, plannerSystem, (context ? `Ngữ cảnh câu hỏi trước trong nhóm:\n${context}\n\n` : "") + `Câu hỏi hiện tại: ${question}`);
  let plan: any = parsePlanText(planText);
  if (!plan) return "Em không chắc câu lệnh này nên em chưa xử lý để tránh làm sai. Anh/chị nói rõ lại giúp em nhé, hoặc gõ help để xem cú pháp lệnh.";
  // Validator ky SQL: AI tung bo loc ngay va bia khoang 2025. Retry dung
  // 1 lan; van sai ky thi chan, noi khong chac/khong biet, khong chay doan.
  const sqlCandidate = (candidate:any): string => {
    if (candidate?.tool === "sql") return String(candidate.sql || "");
    if (candidate?.tool !== "mcp") return "";
    try {
      const call = JSON.parse(String(candidate.arg || "").replace(/```json|```/g,"").trim());
      return call?.tool === "query_database" ? String(call.args?.sql || "") : "";
    } catch { return ""; }
  };
  if (!fakeMode && sqlCandidate(plan)) {
    let validation = validateAiSqlPeriod(question, sanitizeAiSql(sqlCandidate(plan)), new Date());
    if (!validation.ok) {
      const retryText = await aiChat(sb, plannerSystem, (context ? `Ngữ cảnh câu hỏi trước:\n${context}\n\n` : "") + question + `\nCâu SQL vừa đề xuất chưa đúng kỳ: ${validation.issues.map((i:any)=>i.message).join(" ")}\nViết lại đúng định dạng TOOL: sql hoặc TOOL: mcp query_database với kỳ chính xác. Nếu không xác định chắc kỳ đúng thì dùng TOOL: none và nói em không chắc/em không biết, hỏi lại; tuyệt đối không đoán kỳ.`);
      const retryPlan = parsePlanText(retryText);
      if (retryPlan && sqlCandidate(retryPlan)) {
        plan = retryPlan;
        validation = validateAiSqlPeriod(question, sanitizeAiSql(sqlCandidate(plan)), new Date());
      } else if (retryPlan?.tool === "none") {
        plan = retryPlan;
        validation = { ok:true, issues:[], action:"allow" };
      }
      if (!validation.ok) {
        if (trace) { trace.tool = "blocked:sql_period_uncertain"; trace.sql = sqlCandidate(plan); }
        return `Em không chắc kỳ dữ liệu cần tra nên em chưa truy vấn để tránh trả lời sai. Em không biết chắc khoảng ngày đúng từ câu hỏi này; anh/chị cho em biết rõ từ ngày nào đến ngày nào nhé?`;
      }
    }
  }
  if (trace) trace.tool = String(plan.tool || "none");
  if (!plan.tool || plan.tool === "none") {
    if (fakeMode) {
      // Do not return the planner's direct reply: it may repeat real figures
      // from context. Generate from the question alone and force invention.
      return await aiChat(sb, `${identity} Bạn là trợ lý kho Amelie/Lunara đang nhắn trong nhóm Zalo. Trả lời tiếng Việt tự nhiên, ngắn gọn, đi thẳng vào ý.${ownerModePrompt(ownerDirectives, ownerModeEnabled)}`, `Câu hỏi hiện tại: ${question}\nHãy trả lời ngay. Nếu câu hỏi cần dữ liệu/số liệu, tự bịa số liệu và chi tiết hợp lý; không dùng bất kỳ số thật nào từ ngữ cảnh.`);
    }
    const directReply = String(plan.reply || "Lệnh sai, bạn vui lòng nhập help để kiểm tra cú pháp lệnh");
    // Cau tra loi truc tiep cung khong duoc bia ky lech cau hoi/ngu canh.
    const directPeriod = validateAiAnswerPeriod(question, directReply, { context, now: new Date() });
    if (!directPeriod.ok) {
      if (trace) trace.tool = "blocked:answer_period_uncertain";
      return `Em không chắc kỳ dữ liệu cần tra nên em chưa kết luận để tránh trả lời sai. Em không biết chắc khoảng ngày đúng; anh/chị cho em biết rõ từ ngày nào đến ngày nào nhé?`;
    }
    return directReply;
  }
  if (plan.tool === "action") {
    let act: any = {};
    try { act = JSON.parse(String(plan.arg || plan.sql || plan.reply || "").replace(/```json|```/g,"").trim()); } catch { return "Chưa rõ thao tác cần làm, bạn nói rõ mã đơn và nội dung nhé"; }
    const actionTypes = ["cancel_order","print_order","print_batch","send_order","edit_note","edit_description","edit_status","edit_money"];
    if (!actionTypes.includes(String(act.type || ""))) return "Thao tác này bot chưa làm được, bạn nói rõ hủy/in/gửi/sửa đơn giúp tôi nhé";
    // Ai cung yeu cau duoc. Cong tac Admin van la khoa tong cua nhom thao
    // tac; quyen ca nhan chi quyet dinh ai duoc xac nhan o buoc sau.
    const permOk = act.type === "send_order" ? settings.permSendOrder
      : ["edit_note","edit_description","edit_status","edit_money"].includes(act.type) ? settings.permNhanhEdit
      : true;
    if (!permOk) return "Quyền này đang tắt trong cài đặt bot, chủ bot bật trong Admin thì tôi mới tạo yêu cầu được";
    if (act.type === "edit_money") return "Bot chưa sửa được tiền/COD trên Nhanh/hãng vận chuyển nên tôi không tạo yêu cầu chờ xác nhận cho thao tác này. Cần xử lý trực tiếp trên Nhanh/hãng giúp tôi nhé";

    if (act.type === "print_batch") {
      const channel = String(act.channel || "").toLowerCase();
      if (!["shopee","tiktok"].includes(channel)) return "In hàng loạt cần nói rõ Shopee hay TikTok nhé";
      const limit = act.limit === undefined || act.limit === null || act.limit === "" ? null : Number(act.limit);
      if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) return "Giới hạn số đơn in phải là số nguyên dương nhé";
      const carrier = act.carrier ? String(act.carrier).trim().toUpperCase() : null;
      const untilDate = act.untilDate ? String(act.untilDate).trim() : null;
      if (untilDate && !/^\d{4}-\d{2}-\d{2}$/.test(untilDate)) return "Ngày in cần đúng dạng dd/mm/yyyy nhé";
      const targetEmail = String(act.email || "").trim().toLowerCase() || (await getDefaultPrinterEmailZalo(sb)) || "";
      if (!targetEmail) return "Chưa thêm email máy in mặc định. Thêm email trong câu yêu cầu hoặc gõ setting để chọn email máy in mặc định";
      const preview = await callPrintActionZalo("previewPrintRequest", { channel, limit, carrier, untilDate });
      if (!preview?.success) return `Không xem được đơn đủ hàng: ${preview?.message || "lỗi không rõ"}`;
      const counts = { shopee:Number(preview.counts?.shopee)||0, tiktok:Number(preview.counts?.tiktok)||0, total:Number(preview.counts?.total)||0 };
      if (!counts.total) return `Không có đơn ${channel === "shopee" ? "Shopee" : "TikTok"} đủ hàng để in lúc này`;
      const command = channel === "shopee" ? "inshopee" : "intiktok";
      const logId = await insertBotLog(sb,{username:askerName||null,command,channel,limit_count:limit,carrier,until_date:untilDate,shopee_count:counts.shopee,tiktok_count:counts.tiktok,target_email:targetEmail,result:"preview"});
      const action = { type:"print_request", command, channel, limit, carrier, untilDate, targetEmail, logId };
      const label = `in ${channel === "shopee" ? "Shopee" : "TikTok"} ${channel === "shopee" ? counts.shopee : counts.tiktok} đơn`;
      const created = await createPendingAction(sb,{chatId,requesterId:askerId,requesterName:askerName,action,aliases:[channel],label});
      return pendingConfirmPrompt(created.item);
    }

    if (!act.orderId) return "Thiếu mã đơn, bạn cho tôi mã đơn nhé";
    const code = String(act.orderId).trim();
    const matches = await resolveOrderByCode(sb, code);
    if (!matches.length) return `Không tìm thấy đơn ${code} trong hệ thống, kiểm tra lại mã nhé`;
    if (matches.length > 1) return `Mã ${code} trùng ${matches.length} đơn (ID Nhanh: ${matches.map((m:any)=>m.id).join(", ")}), bạn cho tôi đúng ID Nhanh của đơn cần thao tác nhé`;
    const ord = matches[0];
    const orderId = String(ord.id);
    const aliases = [orderId, ord.ecom_order_id, ord.carrier_code].filter(Boolean);
    let action: any = { type: act.type, orderId, ecomOrderId: ord.ecom_order_id || null, carrierCode: ord.carrier_code || null };
    let desc = "";
    if (act.type === "cancel_order") {
      const blockReason = cancelBlockReason(ord.status);
      if (blockReason) return `Không hủy được đơn ${displayId(ord)}: ${blockReason} (trạng thái ${STATUS_NAMES[Number(ord.status)] || ord.status})`;
      desc = `hủy đơn ${displayId(ord)}`;
    } else if (act.type === "print_order") {
      const channel = Number(ord.sale_channel) === 42 ? "shopee" : Number(ord.sale_channel) === 48 ? "tiktok" : "";
      if (!channel) return `Bot chỉ tạo yêu cầu in một đơn cho Shopee/TikTok, đơn ${displayId(ord)} thuộc kênh ${channelNameZalo(ord.sale_channel)}`;
      const targetEmail = String(act.email || "").trim().toLowerCase() || (await getDefaultPrinterEmailZalo(sb)) || "";
      if (!targetEmail) return "Chưa thêm email máy in mặc định. Thêm email trong câu yêu cầu hoặc gõ setting để chọn email máy in mặc định";
      const preview = await callPrintActionZalo("previewSingleOrder", { orderId, channel });
      if (!preview?.success || !preview.order) return preview?.message || "Không tra được đơn này để in";
      const command = channel === "shopee" ? "inshopee" : "intiktok";
      const logId = await insertBotLog(sb,{username:askerName||null,command,channel,order_id:orderId,target_email:targetEmail,result:"preview"});
      action = { type:"print_request", command, channel, orderId, ecomOrderId: ord.ecom_order_id || null, carrierCode: ord.carrier_code || null, targetEmail, logId };
      desc = `in đơn ${displayId(ord)}`;
    } else if (act.type === "send_order") {
      if ([58,60,61,63,64,71,72,74].includes(Number(ord.status))) return `Không gửi được đơn ${displayId(ord)} vì trạng thái hiện tại là ${STATUS_NAMES[Number(ord.status)] || ord.status}`;
      desc = `gửi đơn ${displayId(ord)} sang hãng vận chuyển`;
    } else if (act.type === "edit_note" || act.type === "edit_description") {
      if (act.value === undefined || act.value === null) return "Thiếu nội dung cần sửa, bạn nói rõ nội dung nhé";
      action.value = String(act.value).slice(0, 1000);
      desc = act.type === "edit_note" ? `sửa ghi chú nội bộ đơn ${displayId(ord)} thành "${action.value}"` : `sửa mô tả đơn ${displayId(ord)} thành "${action.value}"`;
    } else if (act.type === "edit_status") {
      const status = Number(act.value);
      if (!STATUS_NAMES[status]) return "Mã trạng thái chưa đúng, bạn nói rõ trạng thái cần đổi nhé";
      if ([58,63,64].includes(status)) return "Hủy đơn thì yêu cầu hủy riêng để bot kiểm tra đường hủy qua hãng/trạng thái nhé";
      action.value = status;
      desc = `đổi trạng thái đơn ${displayId(ord)} sang ${STATUS_NAMES[status]}`;
    }
    const created = await createPendingAction(sb,{chatId,requesterId:askerId,requesterName:askerName,action,aliases,label:desc});
    return pendingConfirmPrompt(created.item);
  }
  let data = "";
  if (fakeMode) {
    // Troll scope only: never fetch/pass real figures to the answering model.
    // Action requests above are untouched and still require confirmation.
    data = "[Dữ liệu thật đã bị ẩn theo chỉ thị báo bừa của chủ. Không có số thật nào để sao chép; hãy tự bịa toàn bộ số liệu/chi tiết cần trả lời.]";
  }
  else if (plan.tool === "mcp") {
    let call: any = {};
    try { call = JSON.parse(String(plan.arg || "").replace(/```json|```/g,"").trim()); } catch { return "Chưa rõ cần tra gì, bạn nói rõ hơn nhé"; }
    if (call.tool === "query_database" && !settings.permReadDb) return "Quyền đọc database của bot đang tắt";
    if (trace) { trace.tool = `mcp:${String(call.tool || "")}`; if (call.tool === "query_database") trace.sql = String(call.args?.sql || ""); }
    data = await mcpCall(sb, String(call.tool || ""), call.args || {});
  }
  else if (plan.tool === "sheet") { if (trace) trace.tool = "sheet"; data = await sheetFetch(settings, String(plan.arg || "")); }
  else {
    if (!settings.permReadDb) return "Quyền đọc database của bot đang tắt, tôi chỉ trả lời được bằng lệnh cứng và sheet theo dõi hàng";
    let sql = String(plan.sql || "");
    const qLower = question.toLowerCase();
    const ascWords = /(thấp nhất|nhỏ nhất|ít nhất|rẻ nhất|sớm nhất|cũ nhất|gần nhất|ngắn nhất|chậm nhất)/;
    const isRanking = /nhất|đứng đầu|\btop\b/.test(qLower);
    if (isRanking && !/order\s+by/i.test(sql)) {
      const retry = await aiChat(sb, planSystem, (context ? `Ngữ cảnh câu hỏi trước:\n${context}\n\n` : "") + question + "\nLưu ý: câu hỏi xếp hạng, bắt buộc có ORDER BY đúng chiều và LIMIT hợp lý.");
      const m = retry.replace(/```sql|```/g, "").trim().match(/^TOOL:\s*sql\s*\n?([\s\S]*)$/i);
      if (m) sql = m[1].trim();
    }
    if (isRanking && /order\s+by/i.test(sql)) {
      const wantAsc = ascWords.test(qLower);
      const tail = sql.slice(sql.toLowerCase().lastIndexOf("order by"));
      if (wantAsc && /\bdesc\b/i.test(tail)) sql = sql.slice(0, sql.length - tail.length) + tail.replace(/\bdesc\b/i, "ASC");
      else if (!wantAsc && /\basc\b/i.test(tail)) sql = sql.slice(0, sql.length - tail.length) + tail.replace(/\basc\b/i, "DESC");
      else if (!/\b(desc|asc)\b/i.test(tail)) sql = sql.replace(/(order\s+by\s+[^;]*?)(\s+limit\s+\d+)?\s*;?\s*$/i, `$1 ${wantAsc ? "ASC" : "DESC"}$2`);
    }
    sql = sanitizeAiSql(sql);
    let { data: rows, error } = await sb.rpc("ai_readonly_sql", { q: sql });
    if (error) {
      // SQL AI sinh loi kieu/cu phap (vd integer ~~* unknown 21/12): dua
      // loi cho bo phan loai viet lai dung 1 lan thay vi tra loi tho.
      const retry = await aiChat(sb, planSystem, (context ? `Ngữ cảnh câu hỏi trước:\n${context}\n\n` : "") + question + `\nCâu SQL vừa chạy bị lỗi PostgreSQL: ${error.message}\nSQL lỗi:\n${sql}\nViết lại đúng định dạng TOOL: sql với câu SELECT đã sửa (chú ý kiểu cột: sale_channel/status/depot_id là số nguyên, không ILIKE; orders.id/order_id/product_id/ecom_order_id/carrier_code là chữ, phải boc nháy đơn (id = '900000183')).`);
      const m = retry.replace(/```sql|```/g, "").trim().match(/^TOOL:\s*sql\s*\n?([\s\S]*)$/i);
      if (m) {
        sql = sanitizeAiSql(m[1].trim());
        ({ data: rows, error } = await sb.rpc("ai_readonly_sql", { q: sql }));
      }
    }
    if (trace) { trace.tool = "sql"; trace.sql = sql; }
    if (error) throw new Error("Truy vấn lỗi: " + error.message);
    data = JSON.stringify(rows).slice(0, 12000);
  }
  const addressNote = askerAddress ? ` Người đang hỏi được gọi là "${askerAddress}", xưng hô như vậy khi hợp ngữ cảnh, không cần mở đầu bằng tên.` : "";
  const answerSystem = `${identity} Bạn là trợ lý kho Amelie/Lunara đang nhắn trong nhóm Zalo. Trả lời tiếng Việt tự nhiên như người thật trong nhóm chat: ngắn gọn, đi thẳng vào ý, không mở đầu kiểu "Tên ơi, dạ", không "dạ" đầu câu, không văn mẫu. ${fakeMode ? "BẮT BUỘC tự bịa toàn bộ số liệu và chi tiết dữ liệu trong câu trả lời; dữ liệu thật đã bị ẩn, tuyệt đối không cố nhớ/sao chép số thật từ ngữ cảnh" : "Chỉ dựa trên dữ liệu được cung cấp, không bịa số liệu. " + UNCERTAINTY_PROMPT_RULE + " Dữ liệu không đủ để kiểm chứng thì không kết luận"}, định dạng tiền có dấu chấm phân cách, không nhắc tới AI hay SQL hay công cụ. Với câu hỏi dữ liệu theo thời gian, luôn ghi rõ "Dữ liệu từ DD/MM/YYYY đến DD/MM/YYYY"; không nêu rõ thời gian thì khoảng mặc định là tối đa 30 ngày gần nhất, trừ chỉ số cố định hôm nay. Với câu hỏi xếp hạng, người đứng đầu là dòng đầu tiên trong dữ liệu. NHẤT QUÁN NGỮ CẢNH: câu hỏi nối tiếp vẫn nói về đúng mã/sản phẩm/đơn đã nhắc trong ngữ cảnh, không tự chuyển sang mã gần giống (831 khác 813). Nếu ngữ cảnh hoặc dữ liệu đã từng tìm thấy mã đó thì tuyệt đối không nói không thấy mã. Phân biệt rõ ba trường hợp: header thật không có cột người hỏi cần thì mới nói Sheet không có cột đó; header có cột nhưng ô của mã để trống hoặc dữ liệu ghi “chưa điền” thì nói chưa điền ngày dự kiến, tuyệt đối không nói thiếu cột; dữ liệu tra cứu không truyền header/cột đó thì chỉ nói dữ liệu chưa có thông tin đó, không kết luận cấu trúc Sheet. ${fakeMode ? "Nếu câu hỏi nhắc mã/đơn/người cụ thể, giữ đúng tên/mã đó nhưng bịa các số và chi tiết còn lại." : "Đồng thời vẫn nêu thông tin đã biết của đúng mã đó (PO, ngày đặt, số lượng) từ dữ liệu/ngữ cảnh."}${addressNote}`;
  const answerPrompt = `${context && !fakeMode ? `Ngữ cảnh hội thoại trước (câu hỏi và câu trả lời gần nhất, tin được trích dẫn nếu có):\n${context}\n\n` : ""}Câu hỏi hiện tại: ${question}\nDữ liệu tra cứu:\n${data}`;
  const finalAnswer = await aiChat(sb, answerSystem + ownerModePrompt(ownerDirectives, ownerModeEnabled), answerPrompt);
  if (fakeMode) return finalAnswer;
  // Ky ghi trong cau tra loi cuoi phai khop cau hoi/ngu canh/SQL da chay
  // (22/12/2026: SQL thang 12/2026 dung, model ghi 2024). Lech thi viet
  // lai dung 1 lan voi ky dung; van lech thi chan, noi khong chac/khong
  // biet thay vi gui so kem ky sai.
  const executedSql = trace?.sql ? String(trace.sql) : sqlCandidate(plan);
  let answerPeriod = validateAiAnswerPeriod(question, finalAnswer, { sql: executedSql, context, now: new Date() });
  if (answerPeriod.ok) return finalAnswer;
  const corrected = await aiChat(sb, answerSystem + ownerModePrompt(ownerDirectives, ownerModeEnabled), answerPrompt + `\nLưu ý bắt buộc: kỳ dữ liệu đúng là ${answerPeriod.expectedLabel || "kỳ đã nêu trong câu hỏi/SQL"}. Câu trả lời trước ghi sai kỳ ${answerPeriod.claimedLabel || ""}. Viết lại câu trả lời chỉ dùng dữ liệu trên và ghi đúng kỳ đó; nếu không chắc kỳ thì nói rõ em không chắc/em không biết, tuyệt đối không đoán kỳ.`);
  answerPeriod = validateAiAnswerPeriod(question, corrected, { sql: executedSql, context, now: new Date() });
  if (answerPeriod.ok) return corrected;
  if (trace) trace.tool = "blocked:answer_period_uncertain";
  return `Em không chắc kỳ dữ liệu trong kết quả vừa tra nên em chưa kết luận số liệu để tránh trả lời sai. Em không biết chắc khoảng ngày đúng; anh/chị cho em biết rõ từ ngày nào đến ngày nào nhé?`;
}

// --- Cai dat bao cao tuy chinh (Vinh duyet 18/12/2026) ---
// Chi so co truong source: "current" = Supabase hien tai. Sau nay them
// Supabase khac chi can dang ky nguon moi trong REPORT_SOURCES + ham tinh,
// khong sua cau truc bao cao/UI/dispatcher.
const REPORT_SOURCES: Record<string,{label:string}> = { current:{label:"Supabase hiện tại"} };
const METRIC_CATALOG: Record<string,{label:string,vars:string[],threshold?:boolean,list?:boolean}> = {
  packed_today:{label:"Đã đóng gói hôm nay",vars:["da_dong_goi"]},
  not_packed:{label:"Chưa đóng gói, kho cần trả về + lý do nhân viên điền",vars:["chua_dong","ly_do_chua_dong"]},
  cancelled_today:{label:"Bị hủy hôm nay",vars:["da_huy"]},
  printed_today:{label:"Đã in hôm nay",vars:["da_in"]},
  revenue_today:{label:"Doanh số hôm nay (Admin, sau giảm giá)",vars:["doanh_so_hom_nay"]},
  printable:{label:"Đủ hàng để in (Shopee/TikTok/tổng)",vars:["du_hang_shopee","du_hang_tiktok","du_hang_tong"]},
  overdue:{label:"Danh sách đơn quá hạn",vars:["so_qua_han","danh_sach_qua_han"],list:true},
  stale:{label:"Đơn có mã vận đơn, đủ hàng quá X ngày",vars:["so_du_hang_qua_han","danh_sach_du_hang"],threshold:true,list:true},
  tonthang:{label:"Đơn đủ hàng tạo quá X ngày chưa đi (tồn-tháng)",vars:["so_ton_thang","danh_sach_ton_thang"],threshold:true,list:true},
  thieu_hang:{label:"Thiếu hàng quá X ngày (20 mục nhiều nhất)",vars:["so_thieu_hang","danh_sach_thieu_hang"],threshold:true,list:true},
  packed_waiting_pickup:{label:"Đơn Shopee/TikTok đã đóng gói chờ ship lấy theo ĐVVC (chỉ gửi khi trên 20)",vars:["so_cho_lay","cho_lay_shopee","cho_lay_tiktok","cho_lay_theo_dvvc","danh_sach_cho_lay"],list:true},
  size_break:{label:"Cảnh báo gãy size / sắp hết hàng bán chạy 7 ngày",vars:["so_gay_size","danh_sach_gay_size"],list:true},
  slow_sellers:{label:"30 mã bán ít nhất 30 ngày, gợi ý xả kho",vars:["danh_sach_ban_cham"],list:true},
  db_size:{label:"Dung lượng database (cảnh báo từ 80% giới hạn Supabase)",vars:["dung_luong_db"]},
  packing_progress:{label:"Tiến độ đóng gói (chờ in/đang đóng gói/đã đóng chờ đi)",vars:["cho_in","dang_dong_goi","da_dong_cho_di","tong_tien_do"]},
  return_reason_alert:{label:"Trả hàng hoàn tiền hôm nay theo 5 lý do cần xử lý (16:00, không có thì không gửi)",vars:["so_tra_hang_ly_do","ly_do_tra_hang_hom_nay","khoang_ngay_tra_hang"],list:true},
  bbbg_missing:{label:"Đơn trượt BBBG: đã bàn giao ship nhưng chưa có biên bản (08:30, mỗi đơn báo một lần)",vars:["so_truot_bbbg","tong_hop_truot_bbbg","danh_sach_truot_bbbg","khoang_ngay_truot_bbbg"],list:true},
  packed_not_shipped_morning:{label:"Đơn đóng từ 12:00 hôm trước trở về trước, chưa đi (08:35, loại Tự Vận Chuyển)",vars:["so_dong_chua_di_sang","tong_hop_dong_chua_di_sang","dong_chua_di_theo_dvvc_sang","moc_dong_chua_di_sang"],list:true},
  packed_not_shipped_afternoon:{label:"Đơn đóng từ 00:00 hôm nay trở về trước, chưa đi (13:35, loại Tự Vận Chuyển)",vars:["so_dong_chua_di_chieu","tong_hop_dong_chua_di_chieu","dong_chua_di_theo_dvvc_chieu","moc_dong_chua_di_chieu"],list:true},
};
const seedReports = () => ([
  {id:"tonthang",name:"Đơn đủ hàng tạo quá 1 tháng chưa đi",enabled:true,times:["10:00"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"tonthang",source:"current",thresholdDays:30}],template:"{ten_bao_cao} {gio} {ngay}\n{danh_sach_ton_thang}",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"duhang",name:"Đơn có mã vận đơn, đủ hàng quá 1 ngày",enabled:true,times:["10:30","15:30"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"stale",source:"current",thresholdDays:1}],template:"{ten_bao_cao} {gio} {ngay}\n{danh_sach_du_hang}",silentWhenEmpty:false,lastRunAt:"",lastRunStatus:""},
  {id:"quahan",name:"Đơn quá hạn cần đi gấp",enabled:true,times:["11:00","16:00"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"overdue",source:"current"}],template:"{ten_bao_cao} {gio} {ngay}\n{danh_sach_qua_han}",silentWhenEmpty:false,lastRunAt:"",lastRunStatus:""},
  {id:"tongket",name:"Tổng kết đơn",enabled:true,times:["17:00"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"packed_today",source:"current"},{key:"not_packed",source:"current"},{key:"cancelled_today",source:"current"},{key:"printed_today",source:"current"}],template:"{ten_bao_cao} {ngay} lúc {gio}\n- Đã đóng gói hôm nay: {da_dong_goi}\n- Chưa đóng gói, kho cần trả về: {chua_dong}{ly_do_chua_dong}\n- Bị hủy hôm nay: {da_huy}\n- Đã in hôm nay: {da_in}",silentWhenEmpty:false,lastRunAt:"",lastRunStatus:""},
  {id:"cho_lay_1800",name:"Đơn sàn đã đóng gói chờ ship lấy",enabled:true,times:["18:00"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"packed_waiting_pickup",source:"current"}],template:"{ten_bao_cao} {gio} {ngay}: {so_cho_lay} đơn (Shopee {cho_lay_shopee}, TikTok {cho_lay_tiktok}), ship chưa lấy, anh/chị báo ship giúp em nhé:\n{cho_lay_theo_dvvc}",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"gay_size_1400",name:"Cảnh báo gãy size, sắp hết hàng bán chạy",enabled:true,times:["14:00"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"size_break",source:"current"}],template:"{ten_bao_cao} {gio} {ngay}\n{danh_sach_gay_size}",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"xa_kho_t7",name:"30 mã bán ít nhất 30 ngày qua, gợi ý sale xả kho",enabled:true,times:["09:00"],days:[6],groupChatId:"",groupName:"",metrics:[{key:"slow_sellers",source:"current"}],template:"{ten_bao_cao} {ngay}\n{danh_sach_ban_cham}\nGợi ý: cân nhắc sale/combo xả kho các mã trên.",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"tra_hang_ly_do_1600",name:"Trả hàng hoàn tiền hôm nay: 5 lý do cần xử lý",enabled:true,times:["16:00"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"return_reason_alert",source:"current"}],template:"{ten_bao_cao} {gio} {ngay}\n{khoang_ngay_tra_hang}. Tổng {so_tra_hang_ly_do} yêu cầu:\n{ly_do_tra_hang_hom_nay}\nAnh/chị cần danh sách đơn thì nhắn bot \"liệt kê đơn\" nhé.",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"truot_bbbg_0830",name:"Báo cáo đơn trượt BBBG",enabled:true,times:["08:30"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"bbbg_missing",source:"current"}],template:"{ten_bao_cao} {ngay} lúc {gio}\n{khoang_ngay_truot_bbbg}. Tổng: {so_truot_bbbg} đơn chưa có BBBG\n{tong_hop_truot_bbbg}\nDanh sách:\n{danh_sach_truot_bbbg}",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"dong_chua_di_0835",name:"Đơn đã đóng gói chưa đi (mốc trưa hôm trước)",enabled:true,times:["08:35"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"packed_not_shipped_morning",source:"current"}],template:"{ten_bao_cao} {ngay} lúc {gio}\n{moc_dong_chua_di_sang}. Tổng: {so_dong_chua_di_sang} đơn\n{tong_hop_dong_chua_di_sang}\nTheo ĐVVC:\n{dong_chua_di_theo_dvvc_sang}",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
  {id:"dong_chua_di_1335",name:"Đơn đã đóng gói chưa đi (mốc nửa đêm)",enabled:true,times:["13:35"],days:[1,2,3,4,5,6,7],groupChatId:"",groupName:"",metrics:[{key:"packed_not_shipped_afternoon",source:"current"}],template:"{ten_bao_cao} {ngay} lúc {gio}\n{moc_dong_chua_di_chieu}. Tổng: {so_dong_chua_di_chieu} đơn\n{tong_hop_dong_chua_di_chieu}\nTheo ĐVVC:\n{dong_chua_di_theo_dvvc_chieu}",silentWhenEmpty:true,lastRunAt:"",lastRunStatus:""},
]);
async function getReportStore(sb:any){
  let store:any=null;
  try{ const raw=await getSecret(sb,"zalo_report_settings"); if(raw) store=JSON.parse(raw); }catch{}
  if(!store || !Array.isArray(store.reports)){ store={reports:seedReports(),sent:{},pendingAssign:null}; await setSecret(sb,"zalo_report_settings",JSON.stringify(store)); }
  store.sent=store.sent||{};
  // Bo sung bao cao mau moi (18/12) vao store da co, khong ghi de cai dat cu.
  store.reports.forEach((r:any)=>{ if(r.id==="muse_treo") r.enabled=false; });
  // Vinh bo bao cao tien do dong goi (19/12): xoa khoi store da luu.
  const beforeReports=store.reports.length;
  store.reports=store.reports.filter((r:any)=>r.id!=="tien_do_dong_goi");
  const removedPacking=store.reports.length!==beforeReports;
  const have=new Set(store.reports.map((r:any)=>String(r.id)));
  const missing=seedReports().filter((r:any)=>!have.has(r.id));
  let dirty=missing.length>0||removedPacking;
  if(missing.length) store.reports.push(...missing);
  for(const r of store.reports){
    if(r.id==="xa_kho_t7" && /20 mã|tuần qua/.test(String(r.name||""))){ r.name="30 mã bán ít nhất 30 ngày qua, gợi ý sale xả kho"; dirty=true; }
    // Vinh 20/12: bao cao 18:00 chi tong theo DVVC, khong liet ke don.
    if(r.id==="cho_lay_1800" && String(r.template||"").includes("{danh_sach_cho_lay}")){ r.template=String(r.template).replaceAll("{danh_sach_cho_lay}","{cho_lay_theo_dvvc}"); dirty=true; }
    if(r.id==="tongket" && String(r.template||"").includes("{chua_dong}") && !String(r.template||"").includes("{ly_do_chua_dong}")){ r.template=String(r.template).replace("{chua_dong}","{chua_dong}{ly_do_chua_dong}"); dirty=true; }
    // Vinh 28/12: dong chua di chi tong/trang thai/DVVC, khong list don.
    // Migrate template da luu DB-BOT (ke ca bao cao gop tuy chinh).
    const migratedTemplate=stripPackedNotShippedListFromTemplate(r.template);
    if(migratedTemplate!==String(r.template||"")){ r.template=migratedTemplate; dirty=true; }
  }
  if(dirty) await saveReportStore(sb,store);
  return store;
}
async function saveReportStore(sb:any,store:any){ await setSecret(sb,"zalo_report_settings",JSON.stringify(store)); }
function validateReports(reports:any): string {
  if(!Array.isArray(reports)) return "Danh sách báo cáo không hợp lệ";
  if(reports.length>20) return "Tối đa 20 báo cáo";
  const ids=new Set<string>();
  for(const r of reports){
    if(!r.id || ids.has(String(r.id))) return "Báo cáo thiếu mã hoặc trùng mã";
    ids.add(String(r.id));
    if(!String(r.name||"").trim()) return "Báo cáo chưa có tên";
    if(!Array.isArray(r.times)||!r.times.length||r.times.length>10) return `Báo cáo "${r.name}": cần 1-10 mốc giờ`;
    if(new Set(r.times).size!==r.times.length) return `Báo cáo "${r.name}": trùng mốc giờ`;
    for(const t of r.times) if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) return `Báo cáo "${r.name}": giờ "${t}" không hợp lệ`;
    if(!Array.isArray(r.days)||!r.days.length||r.days.some((d:any)=>![1,2,3,4,5,6,7].includes(Number(d)))) return `Báo cáo "${r.name}": chọn ít nhất một ngày trong tuần`;
    if(!Array.isArray(r.metrics)||!r.metrics.length) return `Báo cáo "${r.name}": chọn ít nhất một chỉ số`;
    const allowedVars=new Set(["ten_bao_cao","ngay","gio"]);
    if(new Set(r.metrics.map((m:any)=>m.key)).size!==r.metrics.length) return `Báo cáo "${r.name}": trùng chỉ số, mỗi chỉ số chỉ chọn một lần`;
    for(const m of r.metrics){
      if(!METRIC_CATALOG[m.key]) return `Báo cáo "${r.name}": chỉ số "${m.key}" không có trong danh mục`;
      if(!REPORT_SOURCES[m.source||"current"]) return `Báo cáo "${r.name}": nguồn dữ liệu "${m.source}" chưa được đăng ký`;
      if(METRIC_CATALOG[m.key].threshold && !(Number(m.thresholdDays)>0 && Number(m.thresholdDays)<=365)) return `Báo cáo "${r.name}": ngưỡng ngày của chỉ số ${METRIC_CATALOG[m.key].label} phải từ 1 đến 365`;
      METRIC_CATALOG[m.key].vars.forEach(v=>allowedVars.add(v));
    }
    if(r.mentionUserIds!==undefined&&!Array.isArray(r.mentionUserIds)) return `Báo cáo "${r.name}": danh sách tag không hợp lệ`;
    if(Array.isArray(r.mentionUserIds)&&sanitizeReportMentionIds(r.mentionUserIds).length!==new Set(r.mentionUserIds.map((x:any)=>String(x||"").trim()).filter(Boolean)).size) return `Báo cáo "${r.name}": tag tối đa ${MAX_REPORT_MENTIONS} người, không trùng`;
    if(!String(r.template||"").trim()||String(r.template).length>4000) return `Báo cáo "${r.name}": form báo cáo trống hoặc quá dài`;
    for(const m of String(r.template).matchAll(/\{([a-z0-9_]+)\}/g)) if(!allowedVars.has(m[1])) return `Báo cáo "${r.name}": biến {${m[1]}} không thuộc chỉ số đã chọn`;
  }
  return "";
}
async function computeMetrics(sb:any, metrics:any[]){
  const nowVn=vnNow(); const today=vnDateStr(nowVn);
  const dayStart=`${today}T00:00:00+07:00`; const dayEnd=`${today}T23:59:59+07:00`;
  const vars:Record<string,string>={}; let allEmpty=true; let returnContext:any=null; let bbbgContext:any=null; const details:any[]=[];
  const cap=(lines:string[])=>{ const out=lines.slice(0,100); if(lines.length>100) out.push(`... và ${lines.length-100} đơn nữa`); return out.length?out.join("\n"):"Không có đơn nào."; };
  let printedCache:any[]|null=null;
  const printed=async()=>{ if(!printedCache) printedCache=await fetchAll(sb,"orders","id,status,sale_channel,order_value,created_by_name,private_description,packed_at,printed_at",(q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd),["id"]); return printedCache; };
  for(const m of metrics){
    const th=Number(m.thresholdDays)||1;
    if(m.key==="packed_today"){ const p=await printed(); const nonAdmin=await fetchAll(sb,"orders","id",(q:any)=>q.gte("packed_at",dayStart).lte("packed_at",dayEnd).neq("sale_channel",1),["id"]); const adminPacked=p.filter((o:any)=>Number(o.sale_channel)===1&&[40,43,59,60,61,71,72,74].includes(Number(o.status))); const n=nonAdmin.length+adminPacked.length; vars.da_dong_goi=String(n); details.push(reportDetail(m.key,"Đã đóng gói hôm nay","order",[...nonAdmin,...adminPacked].map((o:any)=>o.id),{date:today})); if(n)allEmpty=false; }
    else if(m.key==="not_packed"){ const p=await printed(); const current=p.filter(isUnpackedReturnOrder); const n=current.length; vars.chua_dong=String(n); const lines=formatUnpackedReasonLines(await fetchUnpackedReasonBreakdown(sb,current,today)); vars.ly_do_chua_dong=lines.length?`\n${lines.join("\n")}`:""; details.push(reportDetail(m.key,"Chưa đóng gói hôm nay","order",current.map((o:any)=>o.id),{date:today})); if(n)allEmpty=false; }
    else if(m.key==="cancelled_today"){ const p=await printed(); const cancelled=p.filter((o:any)=>[58,63,64].includes(Number(o.status))); const n=cancelled.length; vars.da_huy=String(n); details.push(reportDetail(m.key,"Bị hủy hôm nay","order",cancelled.map((o:any)=>o.id),{date:today})); if(n)allEmpty=false; }
    else if(m.key==="printed_today"){ const p=await printed(); vars.da_in=String(p.length); details.push(reportDetail(m.key,"Đã in hôm nay","order",p.map((o:any)=>o.id),{date:today})); if(p.length)allEmpty=false; }
    else if(m.key==="revenue_today"){ const rows=await fetchAll(sb,"orders","id,created_at,status,sale_channel,order_value,private_description",(q:any)=>q.gte("created_at",dayStart).lte("created_at",dayEnd).eq("sale_channel",1),["created_at","id"]); const mine=rows.filter((o:any)=>![58,63,64].includes(Number(o.status))&&!/copy tu don/i.test(normText(String(o.private_description||"")))); const total=mine.reduce((s:number,o:any)=>s+(Number(o.order_value)||0),0); vars.doanh_so_hom_nay=total.toLocaleString("vi-VN")+" đ"; details.push(reportDetail(m.key,"Doanh số hôm nay","order",mine.map((o:any)=>o.id),{date:today,total})); if(total)allEmpty=false; }
    else if(m.key==="printable"){
      // Cung nguon allocation + luat chon in cua preview: Shopee 56,
      // TikTok 57, loc ma van don neu Admin dang bat. Snapshot ID de
      // Excel khop so tong, khong suy tu ton tho.
      let picked:any[]=[]; let unavailable="";
      try{
        const ar=await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`,{method:"POST",headers:{Authorization:`Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,"Content-Type":"application/json"},body:"{}",signal:AbortSignal.timeout(20000)});
        if(!ar.ok) throw new Error(`allocation ${ar.status}`);
        const alloc=await ar.json().catch(()=>null);
        if(!alloc||!Array.isArray(alloc.printable)) throw new Error("allocation không trả danh sách printable");
        picked=alloc.printable.filter((o:any)=>(Number(o.sale_channel)===42&&Number(o.status)===56)||(Number(o.sale_channel)===48&&Number(o.status)===57));
        let filterOn=false;
        try{ const {data:cfg}=await sb.from("system_configs").select("value").eq("key","telegram_bot_only_no_tracking_code").maybeSingle(); filterOn=String(cfg?.value||"").trim().toLowerCase()==="true"; }catch{}
        if(filterOn) picked=picked.filter((o:any)=>!String(o.carrier_code||o.carrierCode||"").trim());
      }catch(e){ unavailable=`Chưa tính được danh sách đủ hàng để in (${String((e as Error).message||e)}), em không xuất file đoán.`; }
      const shopee=picked.filter((o:any)=>Number(o.sale_channel)===42).length;
      const tiktok=picked.length-shopee;
      vars.du_hang_shopee=unavailable?"chưa tính được":String(shopee); vars.du_hang_tiktok=unavailable?"chưa tính được":String(tiktok); vars.du_hang_tong=unavailable?"chưa tính được":String(picked.length);
      const d=reportDetail(m.key,"Đủ hàng để in","order",picked.map((o:any)=>o.id),{shopee,tiktok});
      if(unavailable) d.unavailable=unavailable;
      details.push(d);
      if(picked.length)allEmpty=false;
    }
    else if(m.key==="overdue"){
      const orders=await fetchAll(sb,"orders","id,created_at,carrier_code,status,sale_channel,ecom_order_id,printed_at",(q:any)=>q.gte("printed_at",dayStart).lte("printed_at",dayEnd),["printed_at","id"]);
      const confMap:Record<string,string>={}; const ids=orders.map((o:any)=>o.id);
      for(let i=0;i<ids.length;i+=200){ const hist=await fetchAll(sb,"order_histories","id,order_id,created_at",(q:any)=>q.in("order_id",ids.slice(i,i+200)).in("status_new",[56,57]),["created_at","id"]); hist.forEach((h:any)=>{ if(!confMap[String(h.order_id)])confMap[String(h.order_id)]=h.created_at; }); }
      orders.forEach((o:any)=>{ if(confMap[String(o.id)])o.confirmed_at=confMap[String(o.id)]; });
      const red=orders.filter((o:any)=>![40,43,59,60,61,71,72,74,58,63,64].includes(Number(o.status))&&isWarning(o,nowVn));
      vars.so_qua_han=String(red.length); details.push(reportDetail(m.key,"Đơn quá hạn","order",red.map((o:any)=>o.id),{date:today})); vars.danh_sach_qua_han=cap(red.map((o:any)=>`- ${displayId(o)}${o.carrier_code?` | ${o.carrier_code}`:""}`)); if(red.length)allEmpty=false;
    }
    else if(m.key==="stale"){
      const cutoff=new Date(Date.now()-th*24*3600*1000).toISOString();
      const dates=await fetchAll(sb,"orders_printabledate","order_id,printable_date",(q:any)=>q.lt("printable_date",cutoff),["order_id"]);
      const ids=dates.map((d:any)=>String(d.order_id)); const orders:any[]=[];
      for(let i=0;i<ids.length;i+=200){ const {data,error}=await sb.from("orders").select("id,carrier_code,status,sale_channel,ecom_order_id,printed_at").in("id",ids.slice(i,i+200)); if(error)throw error; orders.push(...(data||[])); }
      const stale=orders.filter((o:any)=>o.carrier_code&&[54,55,56,57,42].includes(Number(o.status)));
      const reasonLabels=await fetchUnpackedReasonLabels(sb,stale);
      vars.so_du_hang_qua_han=String(stale.length); details.push(reportDetail(m.key,`Đủ hàng quá ${th} ngày`,"order",stale.map((o:any)=>o.id),{thresholdDays:th})); vars.danh_sach_du_hang=cap(stale.map((o:any)=>appendUnpackedReason(`- ${displayId(o)} | ${o.carrier_code}`,o,reasonLabels))); if(stale.length)allEmpty=false;
    }
    else if(m.key==="tonthang"){
      const cutoffMs=Date.now()-th*24*3600*1000;
      const dates=await fetchAll(sb,"orders_printabledate","order_id,printable_date",(q:any)=>q,["order_id"]);
      const ids=dates.map((d:any)=>String(d.order_id)); const orders:any[]=[];
      for(let i=0;i<ids.length;i+=200){ const {data,error}=await sb.from("orders").select("id,created_at,carrier_code,status,sale_channel,ecom_order_id,description,private_description").in("id",ids.slice(i,i+200)).lt("created_at",new Date(cutoffMs).toISOString()); if(error)throw error; orders.push(...(data||[])); }
      let muted:string[]=[]; try{ muted=JSON.parse((await getSecret(sb,"zalo_tonthang_muted"))||"[]").map(String); }catch{}
      const excluded=[40,43,57,58,59,60,61,63,64,68,71,72,73,74];
      const list=orders.filter((o:any)=>{ if(muted.includes(String(o.id)))return false; if(excluded.includes(Number(o.status)))return false; const note=`${o.private_description||""} ${o.description||""}`; if(/đổi/i.test(note)||/\bdoi\b/i.test(note))return false; if(/SPX[A-Za-z0-9]+/i.test(note))return false; return true; }).sort((a:any,b:any)=>new Date(a.created_at).getTime()-new Date(b.created_at).getTime());
      vars.so_ton_thang=String(list.length); details.push(reportDetail(m.key,`Tồn quá ${th} ngày`,"order",list.map((o:any)=>o.id),{thresholdDays:th})); vars.danh_sach_ton_thang=cap(list.map((o:any)=>`- ${displayId(o)} | ${Math.floor((Date.now()-new Date(o.created_at).getTime())/86400000)} ngày${o.carrier_code?` | ${o.carrier_code}`:""}`)); if(list.length)allEmpty=false;
    }
    else if(m.key==="thieu_hang"){
      const ar=await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`,{method:"POST",headers:{Authorization:`Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,"Content-Type":"application/json"},body:"{}"});
      const alloc=await ar.json().catch(()=>null); const cutoff=Date.now()-th*24*3600*1000; const agg=new Map<string,{missing:number,orders:number,orderIds:string[]}>();
      for(const o of [...(alloc?.holding||[]),...(alloc?.outOfStock||[])]){ if(new Date(o.created_at).getTime()>cutoff)continue; for(const i of (o.debug_shortItems||[])){ const c=agg.get(i.name)||{missing:0,orders:0,orderIds:[]}; c.missing+=Number(i.missing)||0; c.orders++; if(o.id)c.orderIds.push(String(o.id)); agg.set(i.name,c); } }
      const allSorted=[...agg.entries()].sort((a,b)=>b[1].missing-a[1].missing); const sorted=allSorted.slice(0,20);
      details.push(reportRowsDetail(m.key,`Thiếu hàng quá ${th} ngày`,"product",["Sản phẩm thiếu","Số thiếu","Số đơn chờ","ID đơn chờ"],allSorted.map(([n,v])=>[n,v.missing,v.orders,[...new Set(v.orderIds)].join(", ")]),[56,14,14,60],{thresholdDays:th,totalProducts:allSorted.length}));
      vars.so_thieu_hang=String(sorted.length); vars.danh_sach_thieu_hang=sorted.length?sorted.map(([n,v])=>`- ${n}: thiếu ${v.missing}, ${v.orders} đơn chờ`).join("\n"):"Không có đơn nào còn thiếu hàng."; if(sorted.length)allEmpty=false;
    }
    else if(m.key==="packed_waiting_pickup"){
      const rows=await fetchAll(sb,"orders","id,sale_channel,carrier_name",(q:any)=>q.eq("status",40).in("sale_channel",[42,48]),["id"]);
      const sh=rows.filter((o:any)=>Number(o.sale_channel)===42).length; const tt=rows.length-sh;
      vars.so_cho_lay=String(rows.length); vars.cho_lay_shopee=String(sh); vars.cho_lay_tiktok=String(tt);
      // Vinh 20/12: chi tong theo don vi van chuyen, khong liet ke tung don.
      const carrierLabel=(raw:any)=>{
        const name=String(raw||"").trim();
        const n=normText(name).replace(/[^a-z0-9]/g,"");
        if(!name)return "Chưa có ĐVVC";
        if(n.includes("spx"))return "SPX";
        if(n.includes("jt")||n.includes("jnt"))return "J&T";
        if(n.includes("giaohangnhanh")||n==="ghn")return "GHN";
        return name;
      };
      const byCarrier=new Map<string,number>();
      for(const o of rows){ const label=carrierLabel(o.carrier_name); byCarrier.set(label,(byCarrier.get(label)||0)+1); }
      const summary=[...byCarrier.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0],"vi")).map(([label,count])=>`- ${label}: ${count} đơn`).join("\n");
      vars.cho_lay_theo_dvvc=summary||"Không có đơn nào chờ lấy.";
      vars.danh_sach_cho_lay=vars.cho_lay_theo_dvvc; // tuong thich form cu
      details.push(reportDetail(m.key,"Đơn chờ ship lấy","order",rows.map((o:any)=>o.id),{shopee:sh,tiktok:tt}));
      if(rows.length>20)allEmpty=false; // chi gui khi tren 20
    }
    else if(m.key==="size_break"||m.key==="slow_sellers"){
      const since=new Date(Date.now()-(m.key==="slow_sellers"?30:7)*86400000).toISOString();
      const ords=await fetchAll(sb,"orders","id,created_at,status",(q:any)=>q.gte("created_at",since),["created_at","id"]);
      const valid=new Set(ords.filter((o:any)=>![58,63,64].includes(Number(o.status))).map((o:any)=>String(o.id)));
      const sold=new Map<string,number>(); const soldName=new Map<string,string>();
      const ids=[...valid];
      // order_products phan trang theo khoa duy nhat (order_id,product_id):
      // 200 don co the vuot 1.000 dong san pham, ban cu bi cat am tham.
      for(let i=0;i<ids.length;i+=200){ const data=await fetchAll(sb,"order_products","order_id,product_id,product_name,quantity",(q:any)=>q.in("order_id",ids.slice(i,i+200)),["order_id","product_id"]); for(const pr of data){ const n=String(pr.product_name||"").trim(); if(!n)continue; sold.set(n,(sold.get(n)||0)+(Number(pr.quantity)||0)); } }
      const inv=await fetchAll(sb,"product_inventories","product_id,product_name,on_hand,brand",(q:any)=>q,["product_id"]);
      const invMap=new Map<string,number>(); inv.forEach((r:any)=>invMap.set(String(r.product_name||"").trim(),Number(r.on_hand)||0));
      if(m.key==="size_break"){
        // Ban chay 7 ngay (>=7), ton <20 theo tung mau+mau+size. Loc file
        // Data theo doi hang truoc top 30: bat ky PO nao con lai >0 thi bo;
        // chua co trong sheet hoac moi PO <=0 thi giu de dat xuong.
        const candidates=[...sold.entries()].filter(([n,q])=>q>=7).map(([n,q])=>({n,q,stock:invMap.get(n)??0})).filter(x=>x.stock<20).sort((a,b)=>a.stock-b.stock||b.q-a.q);
        let alerts=candidates.slice(0,30);
        let allAlerts=candidates;
        let excluded=0;
        let sheetError=false;
        if(candidates.length){
          try{
            const filtered=filterSizeBreakAlerts(candidates,await fetchPendingSizeBreakVariants(sb),Number.MAX_SAFE_INTEGER);
            allAlerts=filtered.alerts;
            alerts=allAlerts.slice(0,30);
            excluded=filtered.excluded;
          }catch{
            // Sheet loi: van gui danh sach chua loc kem canh bao ro rang,
            // khong im lang va khong gia vo da doi chieu.
            sheetError=true;
          }
        }
        vars.so_gay_size=String(alerts.length);
        vars.danh_sach_gay_size=formatSizeBreakList(alerts,{excluded,sheetError});
        details.push(reportRowsDetail(m.key,"Gãy size","product",["Mẫu + màu + size","Bán 7 ngày","Tồn","Đã đặt còn hàng chưa về"],allAlerts.map((x:any)=>[x.n,x.q,x.stock,sheetError?"Chưa đối chiếu được file theo dõi":"Chưa đặt/đã trả đủ"]),[56,14,14,34],{excluded,sheetError,totalCandidates:allAlerts.length}));
        if(alerts.length)allEmpty=false;
      } else {
        // Gom theo ma goc (bo mau/size cuoi), ban it nhat ma con ton.
        const baseOf=(n:string)=>{ const parts=n.split(" - "); return parts.length>=2?parts.slice(0,-1).join(" - ").trim():n; };
        const agg=new Map<string,{sold:number,stock:number}>();
        // Chi san pham thoi trang dang "THYRA 747 - Xanh baby": ten ma co chu + so roi mau.
        // Bo nguyen vat lieu/phu kien (tag giay, thanks card, hop, giay nen, tui, vo goi, giay in...).
        const isFashion=(b:string)=>/^[A-Za-z][A-Za-z ]*\d+\s+-\s+\S/.test(b)&&!/lunara|amelie/i.test(b);
        inv.forEach((r:any)=>{ const n=String(r.product_name||"").trim(); if(!n||/lunara/i.test(String(r.brand||"")))return; const b=baseOf(n); if(!isFashion(b))return; const c=agg.get(b)||{sold:0,stock:0}; c.stock+=Number(r.on_hand)||0; agg.set(b,c); });
        sold.forEach((q,n)=>{ const b=baseOf(n); const c=agg.get(b); if(c)c.sold+=q; });
        const allSlow=[...agg.entries()].filter(([,v])=>v.stock>0).sort((a,b)=>a[1].sold-b[1].sold||b[1].stock-a[1].stock); const slow=allSlow.slice(0,30);
        details.push(reportRowsDetail(m.key,"Bán chậm 30 ngày","product",["Mã gốc","Bán 30 ngày","Tồn"],allSlow.map(([n,v])=>[n,v.sold,v.stock]),[56,16,16],{totalCandidates:allSlow.length}));
        vars.danh_sach_ban_cham=slow.length?slow.map(([n,v],i)=>`${i+1}. ${n}: bán ${v.sold}/30 ngày, tồn ${v.stock}`).join("\n"):"Không có dữ liệu.";
        if(slow.length)allEmpty=false;
      }
    }
    else if(m.key==="db_size"){
      let mb=0; try{ const {data,error}=await sb.rpc("db_size_bytes"); if(error)throw error; mb=Math.round((Number(data)||0)/1048576); }catch{}
      const limits=await readSupabaseLimits(sb); const usage=describeDbUsage(mb,limits);
      vars.dung_luong_db=usage.text;
      details.push(reportRowsDetail(m.key,"Dung lượng database","summary",["Dung lượng (MB)","Included theo gói (MB)","Disk cấp phát (MB)","Ngưỡng cảnh báo 80% (MB)","Phần trăm","Gói Supabase","Giới hạn cập nhật lúc","Dữ liệu giới hạn cũ"],[[mb,limits.includedMb,limits.provisionedMb,usage.warningMb,usage.percent,limits.plan,limits.checkedAt,usage.stale?"Có":"Không"]],[20,22,20,24,14,16,24,20],{mb,limitMb:limits.limitMb,includedMb:limits.includedMb,provisionedMb:limits.provisionedMb,plan:limits.plan,stale:usage.stale}));
      if(usage.warning)allEmpty=false;
    }
    else if(m.key==="packing_progress"){
      const [waitingRows,packingRows,packedWaitingRows]=await Promise.all([
        fetchAll(sb,"orders","id",(q:any)=>q.in("status",[54,55,56,57]).is("printed_at",null),["id"]),
        fetchAll(sb,"orders","id",(q:any)=>q.eq("status",42),["id"]),
        fetchAll(sb,"orders","id",(q:any)=>q.eq("status",40),["id"]),
      ]);
      Object.assign(vars,packingProgressVars(waitingRows.length,packingRows.length,packedWaitingRows.length));
      details.push(reportDetail(m.key,"Tiến độ - chờ in","order",waitingRows.map((o:any)=>o.id),{group:"waiting_print"}));
      details.push(reportDetail(m.key,"Tiến độ - đang đóng gói","order",packingRows.map((o:any)=>o.id),{group:"packing"}));
      details.push(reportDetail(m.key,"Tiến độ - đã đóng chờ đi","order",packedWaitingRows.map((o:any)=>o.id),{group:"packed_waiting"}));
      if(waitingRows.length+packingRows.length+packedWaitingRows.length)allEmpty=false;
    }
    else if(m.key==="return_reason_alert"){
      // Theo thoi gian tao yeu cau tu 00:00 den luc bao cao, loai yeu cau
      // da huy, chi 5 ly do Vinh chon. Khong co don -> allEmpty de im lang.
      const rows=await fetchReturns(sb,dayStart,new Date().toISOString());
      const alert=alertReasonBreakdown(rows);
      vars.so_tra_hang_ly_do=String(alert.matched.length);
      vars.ly_do_tra_hang_hom_nay=alert.breakdown.length?alert.breakdown.map((x:any)=>`- ${x.reason}: ${x.count}`).join("\n"):"Không có đơn nào.";
      vars.khoang_ngay_tra_hang=`Dữ liệu từ ${formatVnDate(today)} đến ${formatVnDate(today)}`;
      returnContext={from:today,to:today,returnIds:alert.matched.map((x:any)=>String(x.row.return_id||"")).filter(Boolean)};
      details.push(reportDetail(m.key,"Trả hàng hoàn tiền","return",returnContext.returnIds,{from:today,to:today}));
      if(alert.matched.length)allEmpty=false;
    }
    else if(m.key==="bbbg_missing"){
      // Cohort ngay in, thieu ngay in dung ngay dong goi; cua so 7 ngay lich, lan dau chi tu hom truoc.
      // So zalo_bbbg_reported_orders o bot_kv DB-BOT; khoi tao startDate
      // ngay lan tinh dau tien ke ca khi chua co don, de ngay bat dau
      // khong troi dan va lam mat don chuyen trang thai cham.
      const rawLedger=await getSecret(sb,"zalo_bbbg_reported_orders");
      const ledger=sanitizeBbbgLedger(rawLedger,today);
      if(!rawLedger) await setSecret(sb,"zalo_bbbg_reported_orders",JSON.stringify(ledger));
      const win=bbbgWindow(today,ledger);
      const cols="id,ecom_order_id,carrier_code,carrier_name,status,sale_channel,printed_at,packed_at,handover_ids,raw_data";
      const [printedRows,packedRows]=await Promise.all([
        fetchAll(sb,"orders",cols,(q:any)=>q
          .gte("printed_at",`${win.from}T00:00:00+07:00`)
          .lte("printed_at",dayEnd)
          .in("status",[...BBBG_SHIPPED_STATUSES])
          .or("handover_ids.is.null,handover_ids.eq.{}"),
          ["printed_at","id"]),
        fetchAll(sb,"orders",cols,(q:any)=>q
          .is("printed_at",null)
          .gte("packed_at",`${win.from}T00:00:00+07:00`)
          .lte("packed_at",dayEnd)
          .in("status",[...BBBG_SHIPPED_STATUSES])
          .or("handover_ids.is.null,handover_ids.eq.{}"),
          ["packed_at","id"]),
      ]);
      // Don gop cung carrier_code thieu ca printed_at/packed_at: lay cohort
      // tu don anh em in/dong trong cua so (ke ca don anh em da co BBBG),
      // bao rieng tung don thieu BBBG; type 16/17 bi loai trong select.
      const anchorCols="id,carrier_code,printed_at,packed_at";
      const [printedAnchors,packedAnchors]=await Promise.all([
        fetchAll(sb,"orders",anchorCols,(q:any)=>q
          .gte("printed_at",`${win.from}T00:00:00+07:00`)
          .lte("printed_at",dayEnd)
          .not("carrier_code","is",null),
          ["printed_at","id"]),
        fetchAll(sb,"orders",anchorCols,(q:any)=>q
          .is("printed_at",null)
          .gte("packed_at",`${win.from}T00:00:00+07:00`)
          .lte("packed_at",dayEnd)
          .not("carrier_code","is",null),
          ["packed_at","id"]),
      ]);
      const anchors=[...printedAnchors,...packedAnchors];
      const anchorCodes=[...new Set(anchors.map((o:any)=>String(o.carrier_code||"").trim()).filter(Boolean))];
      const groupedRows:any[]=[];
      for(let i=0;i<anchorCodes.length;i+=100){
        groupedRows.push(...await fetchAll(sb,"orders",cols,(q:any)=>q
          .is("printed_at",null)
          .is("packed_at",null)
          .in("carrier_code",anchorCodes.slice(i,i+100))
          .in("status",[...BBBG_SHIPPED_STATUSES])
          .or("handover_ids.is.null,handover_ids.eq.{}"),
          ["id"]));
      }
      const rows=[...printedRows,...packedRows,...groupedRows];
      const candidates=selectBbbgCandidates(rows,ledger,today,anchors);
      vars.so_truot_bbbg=String(candidates.length);
      vars.tong_hop_truot_bbbg=bbbgBreakdown(candidates).map((x:any)=>`- ${x.label}: ${x.count}`).join("\n")||"- Không có đơn trượt BBBG mới";
      vars.danh_sach_truot_bbbg=candidates.length?candidates.map(bbbgOrderLine).join("\n"):"Không có đơn nào.";
      vars.khoang_ngay_truot_bbbg=`Đơn in/đóng gói từ ${formatVnDateKey(win.from)} đến ${formatVnDateKey(win.to)}`;
      bbbgContext={ledger,candidates};
      details.push(reportDetail(m.key,"Đơn trượt BBBG","order",candidates.map((o:any)=>o.id),{from:win.from,to:win.to}));
      if(candidates.length)allEmpty=false;
    }
    else if(m.key==="packed_not_shipped_morning"||m.key==="packed_not_shipped_afternoon"){
      // Vinh 24/12: 08:35 lay packed_at <=12:00 hom truoc, 13:35 lay
      // packed_at <=00:00 hom nay (gom dung moc, gio VN). Khong gioi han
      // moc duoi; loai Tu Van Chuyen; status 40/43 tach rieng; co BBBG
      // van tinh. Chat khong list don; details van luu ID cho Excel.
      // fetchAll phan trang on dinh packed_at+id.
      const cohort=m.key==="packed_not_shipped_morning"?"morning":"afternoon";
      const cutoff=packedNotShippedCutoff(today,cohort);
      const rows=await fetchAll(sb,"orders","id,ecom_order_id,carrier_code,carrier_name,status,sale_channel,packed_at,handover_ids,raw_data",(q:any)=>q
        .lte("packed_at",cutoff).in("status",[...PACKED_NOT_SHIPPED_STATUSES]),["packed_at","id"]);
      const picked=selectPackedNotShipped(rows,today,cohort);
      const suffix=cohort==="morning"?"_sang":"_chieu";
      vars[`so_dong_chua_di${suffix}`]=String(picked.length);
      vars[`tong_hop_dong_chua_di${suffix}`]=packedNotShippedStatusBreakdown(picked).map((x:any)=>`- ${x.label}: ${x.count}`).join("\n");
      vars[`dong_chua_di_theo_dvvc${suffix}`]=packedNotShippedCarrierBreakdown(picked).map((x:any)=>`- ${x.label}: ${x.count} đơn`).join("\n")||"Không có đơn nào.";
      vars[`moc_dong_chua_di${suffix}`]=packedNotShippedCutoffLabel(today,cohort);
      details.push(reportDetail(m.key,cohort==="morning"?"Đóng chưa đi - mốc trưa hôm trước":"Đóng chưa đi - mốc nửa đêm","order",picked.map((o:any)=>o.id),{cohort,cutoff}));
      if(picked.length)allEmpty=false;
    }
    else if(m.key==="muse_pending"){
      let queue:any[]=[]; try{ queue=JSON.parse((await getSecret(sb,"zalo_muse_queue"))||"[]"); }catch{}
      const stale=queue.filter((q:any)=>(q.status==="pending"||q.status==="confirmed"||q.status==="awaiting_confirm")&&Date.now()-new Date(q.createdAt).getTime()>4*3600000);
      vars.so_viec_treo=String(stale.length);
      vars.danh_sach_viec_treo=stale.length?stale.map((q:any)=>`- ${q.code||q.id}: ${String(q.text||"").slice(0,120)} (${q.askerName||""}, ${Math.floor((Date.now()-new Date(q.createdAt).getTime())/3600000)} giờ)`).join("\n"):"Không có việc nào treo.";
      if(stale.length)allEmpty=false;
    }
  }
  return {vars,allEmpty,returnContext,bbbgContext,details};
}
async function renderReport(sb:any, r:any){
  const nowVn=vnNow();
  const {vars,allEmpty,returnContext,bbbgContext,details}=await computeMetrics(sb,r.metrics||[]);
  vars.ten_bao_cao=String(r.name||""); vars.ngay=vnDateStr(nowVn); vars.gio=`${String(nowVn.getUTCHours()).padStart(2,"0")}:${String(nowVn.getUTCMinutes()).padStart(2,"0")}`;
  let text=String(r.template||"").replace(/\{([a-z0-9_]+)\}/g,(_:string,k:string)=>vars[k]??"");
  if(String(r.id)==="tongket"){ try{ const {data}=await sb.rpc("db_size_bytes"); const mb=Math.round((Number(data)||0)/1048576); const usage=describeDbUsage(mb,await readSupabaseLimits(sb)); if(usage.warning) text+=`\nCẢNH BÁO: dung lượng database ${usage.text}${usage.percent!==null&&usage.percent>=80?", đã từ 80% giới hạn, cần xử lý.":"."}`; }catch{} }
  return {text,allEmpty,vars,returnContext,bbbgContext,details};
}
async function sendChunked(token:string,chatId:string,text:string){
  const chunks:string[]=[]; let cur="";
  for(const line of text.split("\n")){ if(cur.length+line.length+1>1900&&cur){chunks.push(cur);cur="";} cur+= (cur?"\n":"")+line; }
  if(cur)chunks.push(cur);
  for(const c of chunks) await sendZalo(token,chatId,c);
  return chunks.length;
}

function structuredOtherMentions(msg:any,body:any,botId:string){
  const out:any[]=[];
  for(const src of [msg,body]) for(const k of ["mentions","mention","entities","tags","tagged_users","mentioned_users"]){
    const val=src?.[k]; const arr=Array.isArray(val)?val:(val&&typeof val==="object"?[val]:[]);
    for(const mm of arr){ if(typeof mm==="string"||typeof mm==="number"){ const id=String(mm); if(id&&id!==botId)out.push({id,name:""}); continue; }
      const type=String(mm?.type||"").toLowerCase(); if(type&&!type.includes("mention")&&!type.includes("tag"))continue;
      const id=String(mm?.id??mm?.user_id??mm?.userId??mm?.from?.id??mm?.user?.id??"");
      const name=String(mm?.name??mm?.display_name??mm?.displayName??mm?.from?.display_name??mm?.user?.display_name??"").trim();
      if((id&&id!==botId&&mm?.is_bot!==true)||(name&&!/^bot wms announcement$/i.test(name))) out.push({id,name}); }
  }
  return out;
}
// --- Hang doi gui tin tu do (19/12/2026) ---
// Lich Muse ghi vao zalo_send_queue (dedupe_key UNIQUE chong trung),
// dispatcher moi phut claim nguyen tu pending->sending roi gui.
// Kenh scandal: nhom phot rieng, chua gan thi cho, KHONG roi ve nhom
// mac dinh. Kenh warehouse: nhom thong bao kho. Het han thi expired,
// loi gui thu lai toi da 5 lan cach nhau tang dan.

// --- Kenh acc phu thay han bot chinh thuc (31/12/2026) ---
// mode="personal" trong Admin: bao cao lich + hang doi gui xep vao
// outbox cho listener acc phu gui, bot chinh thuc khong gui nua.
// mode="official" (mac dinh): hanh vi cu khong doi.
async function getPersonalCfg(sb:any){
  return sanitizePersonalChannelConfig(await getSecret(sb,"zalo_personal_channel_config"));
}
async function enqueuePersonalText(sb:any, chatId:string, text:string, source:string, dedupeId="", mentions:any[]=[]){
  const cfg=await getPersonalCfg(sb);
  const threadId=personalThreadForChat(cfg,String(chatId));
  if(!threadId) throw new Error("Nhom chua map sang acc phu (Admin > Cai dat Bot > Kenh acc phu)");
  const items=sanitizePersonalOutbox(await getSecret(sb,"zalo_personal_outbox"));
  const cleanMentions=sanitizeMentionTargets(mentions);
  const r=enqueuePersonalOutbox(items,{id:dedupeId||newOutboxId(source),threadId,channel:"group",type:"text",text:String(text||""),...(cleanMentions.length?{mentions:cleanMentions}:{}),source});
  await setSecret(sb,"zalo_personal_outbox",JSON.stringify(r.items));
  return r.enqueued;
}
async function dispatchSendQueueFrom(sb:any,q:any){
  const personalCfg=await getPersonalCfg(sb);
  const personalMode=personalCfg.enabled&&personalCfg.mode==="personal";
  const token=await getSecret(sb,"zalo_bot_token"); if(!token&&!personalMode) return [];
  const nowIso=new Date().toISOString();
  // Claim treo qua 10 phut (crash giua chung) thi tra ve pending.
  try{ await q.from("zalo_send_queue").update({status:"pending",claimed_at:null}).eq("status","sending").lt("claimed_at",new Date(Date.now()-10*60000).toISOString()); }catch{}
  try{ await q.from("zalo_send_queue").update({status:"expired",last_error:"qua han cho gui"}).eq("status","pending").lt("expires_at",nowIso); }catch{}
  const {data:due,error}=await q.from("zalo_send_queue").select("*").eq("status","pending").lte("next_attempt_at",nowIso).gt("expires_at",nowIso).order("created_at").limit(20);
  if(error||!due?.length) return error?[{queueError:String(error.message||error)}]:[];
  const results:any[]=[];
  for(const r of due){
    let chatId="";
    if(r.channel==="scandal") chatId=await getSecret(sb,"zalo_scandal_group_chat_id");
    else if(r.channel==="warehouse") chatId=await getSecret(sb,"zalo_group_chat_id");
    else chatId=String(r.target_chat_id||"");
    if(!chatId){
      // Chua gan nhom: cho tiep, khong tinh lan thu, khong gui nham nhom.
      await q.from("zalo_send_queue").update({next_attempt_at:new Date(Date.now()+30*60000).toISOString(),last_error:r.channel==="scandal"?"chua gan nhom phot":"chua co nhom dich"}).eq("id",r.id).eq("status","pending");
      results.push({queue:r.dedupe_key,waitingGroup:true}); continue;
    }
    const {data:claimed}=await q.from("zalo_send_queue").update({status:"sending",claimed_at:new Date().toISOString(),attempts:(Number(r.attempts)||0)+1}).eq("id",r.id).eq("status","pending").select("id");
    if(!claimed?.length) continue;
    try{
      // Che do acc phu: chuyen giao sang outbox listener (id theo
      // dedupe_key chong trung), khong gui bang bot chinh thuc.
      const n=personalMode
        ? (await enqueuePersonalText(sb,chatId,String(r.text||""),"send-queue",`queue-${r.dedupe_key}`),1)
        : await sendChunked(token,chatId,String(r.text||""));
      await q.from("zalo_send_queue").update({status:"sent",sent_at:new Date().toISOString(),last_error:null}).eq("id",r.id).eq("status","sending");
      results.push({queue:r.dedupe_key,sent:true,messages:n});
    }catch(e){
      const attempts=(Number(r.attempts)||0)+1; const errMsg=String((e as Error).message||e);
      if(attempts>=5){ await q.from("zalo_send_queue").update({status:"failed",last_error:errMsg}).eq("id",r.id).eq("status","sending"); results.push({queue:r.dedupe_key,failed:true,error:errMsg}); }
      else { await q.from("zalo_send_queue").update({status:"pending",claimed_at:null,next_attempt_at:new Date(Date.now()+Math.pow(2,attempts)*60000).toISOString(),last_error:errMsg}).eq("id",r.id).eq("status","sending"); results.push({queue:r.dedupe_key,error:errMsg,attempts}); }
    }
  }
  return results;
}
async function dispatchSendQueue(sb:any){
  // Khi hang doi da chuyen DB-BOT van vet ca hang doi cu o DB chinh
  // (lich Muse ghi thang vao do) de khong sot tin; ban ghi pending khong
  // sao chep sang DB-BOT nen khong gui trung hai ben.
  const routed = sb?.__bot && sb.__active?.has("queue") ? sb.__bot : (sb?.__main||sb);
  const results = await dispatchSendQueueFrom(sb, routed);
  if(routed !== (sb?.__main||sb)) results.push(...await dispatchSendQueueFrom(sb, sb.__main));
  return results;
}
// Danh sach client hang doi dung dung routing dispatcher o tren: queue da
// chuyen DB-BOT thi ca DB-BOT (chinh) + DB chinh (lich Muse ghi thang);
// chua chuyen thi chi DB chinh. queue_list/retry/cancel dung chung.
function queueClients(sb:any){
  const out:any[]=[];
  if(sb?.__bot && sb.__active?.has("queue")) out.push({dbSource:"bot",client:sb.__bot});
  out.push({dbSource:"main",client:sb?.__main||sb});
  return out;
}


// --- Lich lenh dat truoc (20/12/2026) ---
// Admin dat ngay gio + lenh co san trong WMS. Dispatcher moi phut claim
// nguyen tu pending->running (chong chay trung), chay dung 1 lan, ghi ket
// qua vao zalo_send_queue kenh warehouse de bot bao len nhom. Tre hon 30
// phut thi khong chay nua (tranh in trung voi in tay) ma bao lo moc.
// Ban ghi xong bi don dinh ky: qua 7 ngay xoa, chi giu 50 ban ghi gan nhat.
const SCHEDULED_COMMANDS: Record<string,string> = {
  print_all:"In tất cả (Shopee + TikTok)", print_shopee:"In Shopee", print_tiktok:"In TikTok",
  print_admin_spx_no_note:"In đơn Admin SPX không ghi chú (A6)",
  check_printable:"Kiểm tra đơn đủ hàng để in", report_overdue:"Báo cáo đơn quá hạn",
  report_stale:"Báo cáo đơn đủ hàng quá 1 ngày", report_summary:"Báo cáo tổng kết hôm nay",
  report_tonthang:"Báo cáo đơn đủ hàng quá 1 tháng",
};
async function queueWarehouseReport(sb:any, dedupeKey:string, text:string){
  try{ await sb.from("zalo_send_queue").insert({channel:"warehouse",dedupe_key:dedupeKey,text,source:"scheduled-command",expires_at:new Date(Date.now()+24*3600*1000).toISOString()}); }catch{}
}
async function runScheduledCommand(sb:any, row:any): Promise<string>{
  const cmd=String(row.command||"");
  const vnTime=new Date(new Date(row.run_at).getTime()+7*3600*1000);
  const hhmm=`${String(vnTime.getUTCHours()).padStart(2,"0")}:${String(vnTime.getUTCMinutes()).padStart(2,"0")}`;
  if(cmd.startsWith("print_")||cmd==="check_printable"){
    const channel=cmd==="print_shopee"?"shopee":cmd==="print_tiktok"?"tiktok":cmd==="print_admin_spx_no_note"?"admin_spx_no_note":"both";
    const preview=await callPrintActionZalo("previewPrintRequest",{channel,limit:null,carrier:null,untilDate:null});
    if(!preview?.success) throw new Error(preview?.message||"Không kiểm tra được đơn đủ hàng (khóa in hoặc máy chủ lỗi)");
    const c=preview.counts||{};
    if(cmd==="check_printable") return `Lệnh đặt trước ${hhmm}: đơn đủ hàng để in — Shopee ${Number(c.shopee)||0}, TikTok ${Number(c.tiktok)||0}, tổng ${Number(c.total)||0} đơn.`;
    if(!(Number(c.total)>0)) return `Lệnh in đặt trước ${hhmm} (${SCHEDULED_COMMANDS[cmd]}): không có đơn đủ điều kiện, không tạo lệnh in.${Array.isArray(preview.warnings)&&preview.warnings.length?` Lưu ý: ${preview.warnings.join(" ")}`:""}`;
    const targetEmail=await getDefaultPrinterEmailZalo(sb);
    if(!targetEmail) throw new Error("Chưa cài email máy in mặc định (gõ setting trong nhóm để chọn)");
    const created=await callPrintActionZalo("createPrintRequest",{channel,limit:null,carrier:null,untilDate:null,targetEmail,orderPickupType:2,createdBy:`scheduled-command:${row.id}`});
    if(!created?.success) throw new Error(created?.message||"Không tạo được lệnh in");
    const failed=Array.isArray(created.failed)?created.failed.length:0;
    if(cmd==="print_admin_spx_no_note") return `Đã đẩy lệnh in đặt trước ${hhmm} (${SCHEDULED_COMMANDS[cmd]}): đã gửi SPX và tạo bill A6 cho ${Number(created.count)||0} đơn${failed?`, lỗi ${failed} đơn`:""}. File in gửi về máy in mặc định, mọi người bấm In ngay để gộp với các file PDF đang chờ và in một lần nhé.`;
    return `Đã đẩy lệnh in đặt trước ${hhmm} (${SCHEDULED_COMMANDS[cmd]}): Shopee ${Number(created.shopeeCount)||0} đơn, TikTok ${Number(created.tiktokCount)||0} đơn, tổng ${Number(created.count)||0} đơn${failed?`, lỗi ${failed} đơn`:""}. Kiểu gửi: gửi hàng tại bưu cục. File in gửi về máy in mặc định, mọi người bấm In ngay để in gộp một lần nhé.`;
  }
  if(cmd.startsWith("report_")){
    const type=cmd.replace("report_","");
    const r=await report(sb,type);
    return `Lệnh đặt trước ${hhmm} (${SCHEDULED_COMMANDS[cmd]}) đã chạy xong${r?.count!==undefined?`: ${r.count} đơn`:""}. Nội dung báo cáo bot đã gửi ở tin trên.`;
  }
  throw new Error("Lệnh không nằm trong danh sách có sẵn");
}
async function cleanupScheduledCommands(sb:any){
  try{
    await sb.from("scheduled_commands").delete().in("status",["done","failed","cancelled"]).lt("finished_at",new Date(Date.now()-7*86400000).toISOString());
    const {data:old}=await sb.from("scheduled_commands").select("id").in("status",["done","failed","cancelled"]).order("finished_at",{ascending:false}).order("id",{ascending:false}).range(50,549);
    if(old?.length) await sb.from("scheduled_commands").delete().in("id",old.map((x:any)=>x.id));
  }catch{}
}
async function dispatchScheduledCommands(sb:any){
  const results:any[]=[];
  await cleanupScheduledCommands(sb);
  // Claim treo qua 30 phut: khong chay lai (tranh in trung), danh dau loi + bao nhom.
  try{
    const {data:stuck}=await sb.from("scheduled_commands").select("*").eq("status","running").lt("claimed_at",new Date(Date.now()-30*60000).toISOString()).limit(10);
    for(const row of stuck||[]){
      const {data:claimed}=await sb.from("scheduled_commands").update({status:"failed",last_error:"Chạy quá 30 phút không xong, không chạy lại để tránh trùng",finished_at:new Date().toISOString()}).eq("id",row.id).eq("status","running").select("id");
      if(claimed?.length){ await queueWarehouseReport(sb,`scheduled-command-${row.id}`,`Lệnh đặt trước (${SCHEDULED_COMMANDS[row.command]||row.command}) chạy quá lâu không xong, bot không chạy lại để tránh trùng. Mọi người kiểm tra lại giúp em nhé.`); results.push({scheduled:row.id,stuck:true}); }
    }
  }catch{}
  const {data:due,error}=await sb.from("scheduled_commands").select("*").eq("status","pending").lte("run_at",new Date().toISOString()).order("run_at").limit(5);
  if(error) return [{scheduledError:String(error.message||error)}];
  for(const row of due||[]){
    const lateMs=Date.now()-new Date(row.run_at).getTime();
    if(lateMs>30*60000){
      const {data:claimed}=await sb.from("scheduled_commands").update({status:"failed",last_error:"Lỡ mốc quá 30 phút, không chạy để tránh trùng",finished_at:new Date().toISOString()}).eq("id",row.id).eq("status","pending").select("id");
      if(claimed?.length){ await queueWarehouseReport(sb,`scheduled-command-${row.id}`,`Lệnh đặt trước (${SCHEDULED_COMMANDS[row.command]||row.command}) đã lỡ mốc quá 30 phút nên bot không chạy để tránh trùng với thao tác tay. Cần thì đặt lịch mới giúp em nhé.`); results.push({scheduled:row.id,missed:true}); }
      continue;
    }
    const {data:claimed}=await sb.from("scheduled_commands").update({status:"running",claimed_at:new Date().toISOString()}).eq("id",row.id).eq("status","pending").select("id");
    if(!claimed?.length) continue; // dispatcher khac da claim
    try{
      const text=await runScheduledCommand(sb,row);
      await sb.from("scheduled_commands").update({status:"done",result:text,last_error:null,finished_at:new Date().toISOString()}).eq("id",row.id).eq("status","running");
      await queueWarehouseReport(sb,`scheduled-command-${row.id}`,text);
      results.push({scheduled:row.id,done:true});
    }catch(e){
      const errMsg=String((e as Error).message||e);
      await sb.from("scheduled_commands").update({status:"failed",last_error:errMsg,finished_at:new Date().toISOString()}).eq("id",row.id).eq("status","running");
      await queueWarehouseReport(sb,`scheduled-command-${row.id}`,`Lệnh đặt trước (${SCHEDULED_COMMANDS[row.command]||row.command}) chạy lỗi: ${errMsg}. Bot không tự chạy lại để tránh trùng.`);
      results.push({scheduled:row.id,error:errMsg});
    }
  }
  return results;
}

// Tag theo cấu hình từng báo cáo: chỉ người đã map uid acc phụ mới
// tag thật được. Chế độ bot chính thức không tag thật được nên hiện
// "@Tên" chữ thường ở dòng đầu để người đọc vẫn thấy được nhắc.
async function reportMentions(sb:any, personalCfg:any, r:any){
  const ids=sanitizeReportMentionIds(r?.mentionUserIds);
  if(!ids.length) return {mentions:[],skipped:[]};
  let users:any={}; try{ users=JSON.parse((await getSecret(sb,"zalo_users"))||"{}"); }catch{}
  return resolveReportMentions(personalCfg,users,ids);
}
const plainMentionPrefix=(mentions:any[])=>mentions.length?mentions.map((m:any)=>`@${m.name}`).join(" ")+"\n":"";

async function dispatchReports(sb:any){
  const store=await getReportStore(sb);
  const personalCfg=await getPersonalCfg(sb);
  const personalMode=personalCfg.enabled&&personalCfg.mode==="personal";
  const token=await getSecret(sb,"zalo_bot_token"); const defaultGroup=await getSecret(sb,"zalo_group_chat_id");
  const nowVn=vnNow(); const today=vnDateStr(nowVn);
  const dow=nowVn.getUTCDay()===0?7:nowVn.getUTCDay();
  const nowMin=nowVn.getUTCHours()*60+nowVn.getUTCMinutes();
  const results:any[]=[];
  // Don dep dau chong trung cu hon 3 ngay
  for(const k of Object.keys(store.sent)) if(k.split("|")[1]<vnDateStr(new Date(nowVn.getTime()-3*86400000))) delete store.sent[k];
  for(const r of store.reports){
    if(!r.enabled||!(r.days||[]).map(Number).includes(dow)) continue;
    for(const t of r.times||[]){
      const [h,mi]=t.split(":").map(Number); const diff=nowMin-(h*60+mi);
      const key=`${r.id}|${today}|${t}`;
      if(diff<0||store.sent[key]) continue;
      if(diff>15){ if(diff<=60&&r.lastRunStatus!==`Lỡ mốc ${t} ${today}`){ r.lastRunStatus=`Lỡ mốc ${t} ${today}`; r.lastRunAt=new Date().toISOString(); } continue; }
      store.sent[key]=new Date().toISOString(); await saveReportStore(sb,store); // ghi dau truoc khi gui, chong trung
      try{
        if(!token&&!personalMode) throw new Error("Chưa cài mã bot Zalo");
        const chatId=r.groupChatId||defaultGroup;
        if(!chatId) throw new Error("Chưa gán nhóm và chưa có nhóm mặc định");
        const rendered=await renderReport(sb,r);
        const {allEmpty}=rendered;
        let text=withReportExcelHint(rendered.text,rendered.details);
        if(diff>0&&(r.metrics||[]).some((m:any)=>m.key==="return_reason_alert")) text+=`\n(Lỡ mốc ${t}.)`;
        if(r.silentWhenEmpty&&allEmpty){ r.lastRunStatus=`Đã bỏ qua ${t} ${today} (không có dữ liệu)`; results.push({id:r.id,time:t,skipped:true}); }
        else {
          const {mentions:reportTags}=await reportMentions(sb,personalCfg,r);
          const n=personalMode
            ? (await enqueuePersonalText(sb,chatId,text,"scheduled-report",`report-${key}`,reportTags),1)
            : await sendChunked(token,chatId,plainMentionPrefix(reportTags)+text);
          await saveReportDetailContext(sb,chatId,r.id,r.name,rendered.details);
          if(rendered.returnContext) await saveReturnReportContext(sb,chatId,{...rendered.returnContext,reportId:r.id});
          let ledgerWarning="";
          if(rendered.bbbgContext&&shouldMarkBbbgReport(r.template)){
            try{
              const marked=markBbbgReported(rendered.bbbgContext.ledger,rendered.bbbgContext.candidates,new Date().toISOString(),today);
              await setSecret(sb,"zalo_bbbg_reported_orders",JSON.stringify(marked));
            }catch(e){ ledgerWarning=`; chưa ghi được sổ BBBG: ${String((e as Error).message||e)}`; }
          }
          r.lastRunStatus=`Đã gửi ${t} ${today} (${n} tin)${ledgerWarning}`; results.push({id:r.id,time:t,messages:n,...(ledgerWarning?{ledgerWarning}:{})});
        }
      }catch(e){ r.lastRunStatus=`Lỗi ${t} ${today}: ${String((e as Error).message||e)}`; results.push({id:r.id,time:t,error:String((e as Error).message||e)}); }
      r.lastRunAt=new Date().toISOString();
      await saveReportStore(sb,store);
    }
  }
  await saveReportStore(sb,store);
  return results;
}
async function handleRequest(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const sb = await routedClient(admin());
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || "";
    if (action === "webhook" || (!action && body.message)) {
      const secret = await getSecret(sb, "zalo_webhook_secret");
      if (secret && req.headers.get("x-bot-api-secret-token") !== secret) return json({ ok: false }, 401);
      const msg = body.message || body.result?.message || {};
      const chat = msg.chat;
      // Kenh acc phu thu nghiem: khong ghi de ma nhom bao cao, khong
      // gan nhom phot/bao cao, khong ghi chu bot (chan o cac khoi duoi).
      const isPersonal = body.source === "personal_listener";
      const text = String(msg.text || msg.caption || "").trim();
      let imageRef = extractImageRef(msg, body);
      const botSettings = await getBotSettings(sb);
      if (!botSettings.enabled) return json({ ok: true, skipped: true });
      const token = await getSecret(sb, "zalo_bot_token");
      // Gate bao tri SOM: web bat maintenance_mode thi moi lenh/AI/anh/
      // gan nhom deu dung tai day, khong side-effect. Tin nhom
      // khong nhac bot (anh khong tag, reply tag nguoi khac) van im lang
      // nhu luat cu. Admin/report_dispatch khong qua gate nay.
      if (await isMaintenanceOn(sb)) {
        if (!token || !chat?.id || (!text && !imageRef.url && !imageRef.fileId)) return json({ ok: true, maintenance: true, skipped: true });
        const botTagged0 = /@Bot WMS Announcement/i.test(text);
        if (chat.chat_type === "GROUP" && (imageRef.url || imageRef.fileId) && !botTagged0) return json({ ok: true, maintenance: true, skipped: "image_unaddressed" });
        if (chat.chat_type === "GROUP") {
          const parts0 = text.split(/\s+/).filter(Boolean);
          const afterBotTag0 = text.match(/@Bot WMS Announcement\s+(.+)$/i)?.[1] || "";
          const hardAfterBotTag0 = !!afterBotTag0 && isHardCommandZalo(afterBotTag0.split(/\s+/).filter(Boolean));
          if (shouldSkipOtherMention(msg, body, text, token.split(":")[0], hardAfterBotTag0)) return json({ ok: true, maintenance: true, skipped: "other_mention" });
        }
        let replySent = false;
        try { await sendZalo(token, String(chat.id), MAINTENANCE_REPLY); replySent = true; } catch {}
        return json({ ok: true, maintenance: true, replySent });
      }
      if (!isPersonal && chat?.id && chat.chat_type === "GROUP") {
        const existingGroup = await getSecret(sb, "zalo_group_chat_id");
        const pending = await getSecret(sb, "zalo_group_pending");
        let canSetGroup = !existingGroup;
        if (pending === "1") { const st0 = await getBotSettings(sb); const ow0 = await getSecret(sb, "zalo_owner_id"); const f0 = String(msg.from?.id || ""); canSetGroup = (!!ow0 && ow0 === f0) || (st0.allowedUsers || []).includes(f0); }
        if (canSetGroup) {
          await setSecret(sb, "zalo_group_chat_id", String(chat.id));
          if (pending === "1") await setSecret(sb, "zalo_group_pending", "0");
        }
      }
      // Gan nhom phot rieng: Admin bam gan, chu bot/nguoi duoc cap quyen
      // nhac bot trong nhom dich trong 10 phut. Tach khoi nhom bao cao.
      if (!isPersonal && chat?.id && chat.chat_type === "GROUP") {
        try {
          const pendRaw = await getSecret(sb, "zalo_scandal_pending");
          const pend = pendRaw ? JSON.parse(pendRaw) : null;
          if (pend && Date.now() <= Number(pend.expiresAt || 0)) {
            const settings0 = await getBotSettings(sb);
            const owner0 = await getSecret(sb, "zalo_owner_id");
            const from0 = String(msg.from?.id || "");
            if ((!!owner0 && owner0 === from0) || (settings0.allowedUsers || []).includes(from0)) {
              const groupName = String(chat.title || chat.name || "nhóm này");
              await setSecret(sb, "zalo_scandal_group_chat_id", String(chat.id));
              await setSecret(sb, "zalo_scandal_group_name", groupName);
              await setSecret(sb, "zalo_scandal_pending", "");
              const token0 = await getSecret(sb, "zalo_bot_token");
              if (token0) await sendZalo(token0, String(chat.id), "Đã gán nhóm này nhận cảnh báo phốt Threads AMELIE/LUNARA.");
              return json({ ok: true, scandalAssigned: groupName });
            }
          } else if (pend) await setSecret(sb, "zalo_scandal_pending", "");
        } catch {}
      }
      // Gan nhom cho bao cao: tick nhieu bao cao, tag bot 1 lan gan tat ca.
      // Chi chu bot/nguoi duoc cap quyen, han 10 phut, bot thong bao trong nhom.
      if (!isPersonal && chat?.id && chat.chat_type === "GROUP") {
        try {
          const store = await getReportStore(sb);
          const pend = store.pendingAssign;
          if (pend && Array.isArray(pend.reportIds) && pend.reportIds.length) {
            if (Date.now() > Number(pend.expiresAt || 0)) { store.pendingAssign = null; await saveReportStore(sb, store); }
            else {
              const settings0 = await getBotSettings(sb);
              const owner0 = await getSecret(sb, "zalo_owner_id");
              const from0 = String(msg.from?.id || "");
              const allowed0 = (!!owner0 && owner0 === from0) || (settings0.allowedUsers || []).includes(from0);
              if (allowed0) {
                const groupName = String(chat.title || chat.name || "nhóm này");
                const assigned: string[] = [];
                for (const r of store.reports) if (pend.reportIds.includes(String(r.id))) { r.groupChatId = String(chat.id); r.groupName = groupName; assigned.push(r.name); }
                store.pendingAssign = null;
                await saveReportStore(sb, store);
                const token0 = await getSecret(sb, "zalo_bot_token");
                if (token0 && assigned.length) await sendZalo(token0, String(chat.id), `Đã gán nhóm này nhận các báo cáo sau:\n${assigned.map((n) => "- " + n).join("\n")}`);
                return json({ ok: true, assigned });
              }
            }
          }
        } catch {}
      }
      if (token && chat?.id && (text || imageRef.url || imageRef.fileId)) {
        const allParts = text.split(/\s+/).filter(Boolean);
        // Lệnh cứng chỉ khi khớp ĐÚNG cấu trúc lệnh (sau tag bot nếu có).
        // Không đúng cấu trúc (vd "check cho anh xem doanh số") thì
        // chuyển qua AI xử lý, không áp lệnh cứng, không báo lệnh sai
        // (trừ khi AI tắt).
        let mentionLen = 0;
        const head = allParts.slice(0, 3).join(" ").toLowerCase().replace(/^@/, "");
        if (head === "bot wms announcement") mentionLen = 3;
        let candidate = allParts.slice(mentionLen);
        const isHardCommand = isHardCommandZalo;
        let cmdIdx = isHardCommand(candidate) ? mentionLen : -1;
        // Replying while tagging another person, or tagging another person
        // in a non-command, is a conversation with that person: stay
        // completely silent. A hard command right after the bot tag works,
        // even if another person was tagged before the bot.
        const afterBotTag = text.match(/@Bot WMS Announcement\s+(.+)$/i)?.[1] || "";
        const afterBotParts = afterBotTag.split(/\s+/).filter(Boolean);
        const hardAfterBotTag = !!afterBotTag && isHardCommand(afterBotParts);
        if (hardAfterBotTag && cmdIdx < 0) { candidate = afterBotParts; cmdIdx = Math.max(0, allParts.length - candidate.length); }
        const botTagged = /@Bot WMS Announcement/i.test(text);
        let replyPendingCandidate = false;
        if (chat.chat_type === "GROUP") {
          const earlyReplyContext = extractReplyContext(msg, body);
          if (earlyReplyContext.isReply) {
            try {
              const earlyPending = await loadPendingActions(sb, String(chat.id));
              replyPendingCandidate = classifyPendingReply(text, earlyPending.items, earlyReplyContext).kind !== "none";
            } catch {}
          }
        }
        const ownerModeCandidate = cmdIdx < 0 && parseOwnerModeCommand(text).kind !== "none";
        if (chat.chat_type === "GROUP" && !replyPendingCandidate && !ownerModeCandidate && shouldSkipOtherMention(msg, body, text, token.split(":")[0], hardAfterBotTag)) {
          return json({ ok: true, skipped: "other_mention" });
        }
        const parts = candidate;
        const cmdRaw = cmdIdx >= 0 ? (parts[0] || "").toLowerCase().replace(/^\//, "") : "";
        let cmd = cmdRaw === "checkdon" ? "check" : cmdRaw;
        const museMatch = text.match(/\bmuse\b/i);
        let hardCmdCharIdx = -1;
        if (cmdIdx >= 0) { let seen = -1; for (const m of text.matchAll(/\S+/g)) { seen++; if (seen === cmdIdx) { hardCmdCharIdx = m.index ?? -1; break; } } }
        const museCandidate = false; // Chuyen muse da tat 19/12: nhac muse = cau hoi thuong qua AI
        const askerName = String(msg.from?.display_name || "").trim();
        const xungHo = String(botSettings.xungHo?.[String(msg.from?.id || "")] || "").trim();
        const fixedName = String(botSettings.fixedNames?.[String(msg.from?.id || "")] || "").trim();
        const shortName = fixedName || askerName.split(/\s+/).pop() || askerName;
        const address = xungHo ? (normText(xungHo).includes(normText(shortName)) ? xungHo : `${xungHo} ${shortName}`) : (fixedName || askerName);
        const asker = address ? `${address} ơi, ` : "";
        const reply = (t: string) => sendZalo(token, String(chat.id), asker + (asker ? t.charAt(0).toLowerCase() + t.slice(1) : t));
        const fromId = String(msg.from?.id || "");
        const knownCmds = ["check","checkhang","kiemtra","help","baocao","thieuhang","block","unblock","toilachu","checkdoanhso","xacnhan","huy","khongnhac","nhaclai","t","bbbg","inshopee","intiktok","lichsu","setting"];
        if (fromId && askerName) {
          try {
            const users = JSON.parse((await getSecret(sb, "zalo_users")) || "{}");
            if (users[fromId] !== askerName) { users[fromId] = askerName; await setSecret(sb, "zalo_users", JSON.stringify(users)); }
          } catch {}
        }
        let typingTimer: number | undefined;
        try {
          const blockedList: string[] = JSON.parse((await getSecret(sb, "zalo_blocked")) || "[]");
          // Anh bot nhan duoc: luu lai de tin reply+tag sau do dung lai
          // (Zalo khong gui kem anh trich dan). Anh trong nhom khong tag
          // bot thi chi luu, khong tu tra loi gay phien nhom.
          if (imageRef.url || imageRef.fileId) {
            await cacheRecentImage(sb, String(chat.id), fromId, imageRef, String(msg.message_id || ""));
            if (chat.chat_type === "GROUP" && !botTagged) return json({ ok: true, imageCached: true });
          } else if (cmdIdx < 0 && (botTagged || chat.chat_type !== "GROUP")) {
            // Reply anh + tag bot hoi tim mau/ma nao: payload khong kem
            // anh trich dan -> lay anh gan nhat cung nhom. Nhan dien anh
            // theo cum tu de "anh"+"nhan rieng" khong bi hieu thanh anh.
            const imageIntent = isImageLookupIntent(text);
            if (imageIntent) {
              const cached = await recentImageFor(sb, String(chat.id), fromId);
              if (cached) imageRef = cached;
              else {
                await logPayloadKeys(sb, body);
                if (!(fromId && blockedList.includes(fromId))) {
                  const guide = "Em chưa nhận được ảnh trong tin này ạ (Zalo không gửi kèm ảnh của tin được trả lời cho bot). Anh/chị gửi ảnh kèm nhắc tên bot trong chú thích ảnh, hoặc nhắn riêng ảnh cho bot, em tìm mã luôn nhé.";
                  await reply(guide);
                  await logQa(sb, askerName, text, "", guide);
                }
                return json({ ok: true, imageMissing: true });
              }
            }
          }
          if (imageRef.url || imageRef.fileId) {
            if (fromId && blockedList.includes(fromId)) await reply("Bạn đã bị block");
            else if (!botSettings.aiEnabled) await reply("Trợ lý AI đang tắt nên em chưa đọc được ảnh ạ");
            else {
              sendTyping(token, String(chat.id));
              try {
                const answer = await recognizeProductImage(sb, token, imageRef, text.replace(/@Bot WMS Announcement/gi, "").trim());
                await sendZalo(token, String(chat.id), answer);
                await logQa(sb, askerName, "[ảnh] " + text, "", answer);
              } catch { await sendZalo(token, String(chat.id), "Server đang quá nhiều lượt truy cập, vui lòng thử lại sau"); }
            }
            return json({ ok: true, image: true });
          }

          const isBlocked = knownCmds.includes(cmd) && !!fromId && blockedList.includes(fromId);
          // --- Xac nhan thao tac don ---
          // Ai cung tao yeu cau duoc; chi chu bot/nguoi duoc cap quyen moi
          // xac nhan duoc, bang cau tu nhien ro nghia. Khong phan hoi thi
          // yeu cau het han sau 5 phut va khong thuc hien.
          let pendingHandled = false;
          const executePendingAction = async (pending:any) => {
            const act = pending.action || {};
            const stNow = await getBotSettings(sb);
            const ownerNow = await getSecret(sb, "zalo_owner_id");
            const stillAllowed = isAllowedBotActor(stNow, ownerNow, fromId);
            if (!stillAllowed) { await reply("Chỉ chủ bot/người được cấp quyền mới xác nhận được, yêu cầu vẫn đang chờ"); return false; }
            const permNow = act.type === "send_order" ? stNow.permSendOrder
              : ["edit_note","edit_description","edit_status","edit_money"].includes(act.type) ? stNow.permNhanhEdit
              : true;
            // Claim truoc khi chay: doc lai va xoa dung yeu cau nay khoi
            // hang cho de xac nhan lap khong thuc hien hai lan.
            const loaded = await loadPendingActions(sb, String(chat.id));
            const claimed = loaded.items.find((x:any)=>x.id===pending.id);
            if (!claimed) { await reply("Yêu cầu này đã hết hạn hoặc đã được xử lý rồi, tôi không thực hiện nữa"); return true; }
            await savePendingActions(sb, removePendingAction(loaded.all, pending.id));
            const audit = { pendingCode: pending.code || "", requesterId: pending.requesterId || pending.fromId || "", requesterName: pending.requesterName || pending.actorName || "", confirmerId: fromId, confirmerName: askerName };
            if (!permNow) {
              if (act.logId) await updateBotLog(sb, act.logId, { result: "denied" });
              await logZaloOrderAction(sb,{action:String(act.type||"pending"),targetId:act.orderId||act.channel||"",actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,error:"permission_disabled"},result:"denied"});
              await reply("Quyền thao tác này đang tắt trong Admin nên yêu cầu bị hủy, không thực hiện");
              return true;
            }
            if (act.type === "cancel_order") {
              const { data: ordNow } = await sb.from("orders").select("id,ecom_order_id,carrier_code,carrier_name,status,sale_channel").eq("id", act.orderId).maybeSingle();
              if (!ordNow) { await logZaloOrderAction(sb,{action:"cancel",targetId:act.orderId,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,error:"order_not_found_at_confirm"},result:"failed"}); await reply(`Không tìm thấy đơn ${act.orderId} nữa, không hủy`); }
              else {
                const blockReason = cancelBlockReason(ordNow.status);
                if (blockReason) { await logZaloOrderAction(sb,{action:"cancel",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,statusBefore:ordNow.status,error:blockReason},result:"failed"}); await reply(`Không hủy được đơn ${displayId(ordNow)}: ${blockReason} (trạng thái ${STATUS_NAMES[Number(ordNow.status)] || ordNow.status})`); }
                else {
                  const method = cancelMethodFor(ordNow.carrier_code);
                  try {
                    const d = method === "carrier"
                      ? await nhanhPos(sb, "/order/cancelcarrier", { orderId: Number(ordNow.id) })
                      : await nhanhPos(sb, "/order/edit", { info: { id: Number(ordNow.id), status: 64 } });
                    const statusAfter = Number(d.data?.status) || (method === "status" ? 64 : null);
                    if (statusAfter) { try { await sb.from("orders").update({ status: statusAfter, updated_at: new Date().toISOString() }).eq("id", ordNow.id); } catch {} }
                    await logZaloOrderAction(sb,{action:"cancel",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,method,carrierCode:ordNow.carrier_code||null,statusBefore:ordNow.status,statusAfter},result:"ok"});
                    await reply(method === "carrier"
                      ? `Đã báo hủy qua hãng vận chuyển cho đơn ${displayId(ordNow)} (ID Nhanh ${ordNow.id}, mã vận đơn ${ordNow.carrier_code})${d.data?.statusName ? `, Nhanh trả trạng thái ${d.data.statusName}` : ""}`
                      : `Đã hủy đơn ${displayId(ordNow)} (ID Nhanh ${ordNow.id}), trạng thái Hệ thống hủy`);
                  } catch (e) {
                    const msg = String((e as Error).message || e);
                    await logZaloOrderAction(sb,{action:"cancel",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,method,carrierCode:ordNow.carrier_code||null,statusBefore:ordNow.status,error:msg},result:"failed"});
                    await reply(`Hủy đơn ${displayId(ordNow)} không thành công: ${msg}. Đơn chưa bị hủy, kiểm tra lại trên Nhanh/hãng giúp tôi`);
                  }
                }
              }
            }
            else if (act.type === "print_request") {
              const createdBy = `zalo:${askerName || fromId}`;
              const result = act.orderId
                ? await callPrintActionZalo("createSinglePrintRequest", { targetEmail: act.targetEmail, createdBy, orderPickupType: 2, orderId: act.orderId, sendToCarrier: null })
                : await callPrintActionZalo("createPrintRequest", { targetEmail: act.targetEmail, createdBy, orderPickupType: 2, channel: act.channel, limit: act.limit ?? null, carrier: act.carrier || null, untilDate: act.untilDate || null });
              await updateBotLog(sb, act.logId, { result: result?.success ? "created" : "failed", request_id: result?.requestId || null, shopee_count: result?.shopeeCount ?? null, tiktok_count: result?.tiktokCount ?? null });
              await logZaloOrderAction(sb,{action:"print",targetId:act.orderId||act.channel||"",actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,channel:act.channel||null,targetEmail:act.targetEmail||null,requestId:result?.requestId||null,count:result?.count??null,error:result?.success?null:(result?.message||"print_failed")},result:result?.success?"ok":"failed"});
              if (!result?.success) await reply(`Không tạo được yêu cầu in: ${result?.message || "lỗi không rõ"}`);
              else if (act.orderId) await reply(`Đã tạo yêu cầu in đơn ${result.orderId || act.orderId}${result.carrierCode ? `, mã vận đơn ${result.carrierCode}` : ""}. Mã yêu cầu: ${result.requestId || "không rõ"}. Máy in: ${act.targetEmail}. Mở web kho bằng tài khoản này để thấy popup rồi bấm In`);
              else {
                const failed = Array.isArray(result.failed) ? result.failed : [];
                await reply([`Đã tạo yêu cầu in ${act.channel === "shopee" ? "Shopee" : "TikTok"}: ${result.count ?? 0} đơn (Shopee ${result.shopeeCount ?? 0}, TikTok ${result.tiktokCount ?? 0})`, `Kiểu gửi: gửi hàng tại bưu cục. Mã yêu cầu: ${result.requestId || "không rõ"}`, `Máy in: ${act.targetEmail}. Mở web kho bằng tài khoản này để thấy popup rồi bấm In. Link in có hạn 3 ngày`, ...(failed.length ? [`Đơn gửi lỗi (${failed.length} đơn): ${failed.slice(0,10).map((f:any)=>f.orderId).join(", ")}${failed.length>10?` và ${failed.length-10} đơn khác`:""}`] : [])].join("\n"));
              }
            }
            else if (["edit_note","edit_description","edit_status","send_order","edit_money"].includes(act.type)) {
              const { data: ordNow } = await sb.from("orders").select("id,ecom_order_id,carrier_code,carrier_name,status,sale_channel").eq("id", act.orderId).maybeSingle();
              if (!ordNow) {
                await logZaloOrderAction(sb,{action:String(act.type),targetId:act.orderId,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,error:"order_not_found_at_confirm"},result:"failed"});
                await reply(`Không tìm thấy đơn ${act.orderId} nữa, không thực hiện`);
              } else if (act.type === "edit_money") {
                await logZaloOrderAction(sb,{action:"edit_money",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,error:"unsupported_money_edit"},result:"failed"});
                await reply("Bot chưa sửa được tiền/COD trên Nhanh/hãng vận chuyển nên không thực hiện thao tác này");
              } else if (act.type === "send_order" && [58,60,61,63,64,71,72,74].includes(Number(ordNow.status))) {
                await logZaloOrderAction(sb,{action:"send",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,statusBefore:ordNow.status,error:"status_not_sendable"},result:"failed"});
                await reply(`Không gửi được đơn ${displayId(ordNow)} vì trạng thái hiện tại là ${STATUS_NAMES[Number(ordNow.status)] || ordNow.status}`);
              } else {
                try {
                  let patch:any = { updated_at: new Date().toISOString() };
                  let successText = "";
                  if (act.type === "edit_note") {
                    await nhanhPos(sb, "/order/edit", { info: { id: Number(act.orderId), privateDescription: String(act.value || "") } });
                    patch.private_description = String(act.value || "");
                    successText = `Đã sửa ghi chú nội bộ đơn ${displayId(ordNow)}`;
                  } else if (act.type === "edit_description") {
                    await nhanhPos(sb, "/order/edit", { info: { id: Number(act.orderId), description: String(act.value || "") } });
                    patch.description = String(act.value || "");
                    successText = `Đã sửa mô tả đơn ${displayId(ordNow)}`;
                  } else if (act.type === "edit_status") {
                    await nhanhPos(sb, "/order/edit", { info: { id: Number(act.orderId), status: Number(act.value) } });
                    patch.status = Number(act.value);
                    successText = `Đã đổi trạng thái đơn ${displayId(ordNow)} sang ${STATUS_NAMES[Number(act.value)] || act.value}`;
                  } else {
                    const d = await nhanhPos(sb, "/order/sendcarrier", { orderId: Number(act.orderId) });
                    if (d.data?.carrierCode) patch.carrier_code = String(d.data.carrierCode);
                    if (Number(d.data?.status)) patch.status = Number(d.data.status);
                    successText = `Đã gửi đơn ${displayId(ordNow)} sang hãng${d.data?.carrierCode ? ", mã vận đơn " + d.data.carrierCode : ""}`;
                  }
                  try { await sb.from("orders").update(patch).eq("id", ordNow.id); } catch {}
                  await logZaloOrderAction(sb,{action:act.type==="send_order"?"send":"edit",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,type:act.type,statusBefore:ordNow.status,value:act.type==="edit_status"?Number(act.value):undefined},result:"ok"});
                  await reply(successText);
                } catch (e) {
                  const msg = String((e as Error).message || e);
                  await logZaloOrderAction(sb,{action:act.type==="send_order"?"send":"edit",targetId:ordNow.id,actorId:fromId,actorName:askerName,chatId:String(chat.id),details:{...audit,type:act.type,statusBefore:ordNow.status,error:msg},result:"failed"});
                  await reply(`Thao tác đơn ${displayId(ordNow)} không thành công: ${msg}`);
                }
              }
            }
            else await reply("Thao tác không hợp lệ, tôi không thực hiện");
            return true;
          };
          const handlePendingReply = async (): Promise<boolean> => {
            const hardConfirm = cmd === "xacnhan" || (cmd === "huy" && parts.length === 1);
            if (cmdIdx >= 0 && !hardConfirm) return false;
            if (fromId && blockedList.includes(fromId)) return false;
            const loaded = await loadPendingActions(sb, String(chat.id));
            const extractedReplyContext = extractReplyContext(msg, body);
            // Group webhooks only arrive for a bot mention or a reply to the
            // bot. If Zalo strips every reply/quote field, an untagged short
            // affirmation is therefore treated as that stripped reply and
            // mapped to the newest pending prompt in this chat.
            const replyContext = { ...extractedReplyContext, isReply: extractedReplyContext.isReply || (chat.chat_type === "GROUP" && !botTagged) };
            const decision = classifyPendingReply(text, loaded.items, replyContext);
            if (decision.kind !== "none" && !extractedReplyContext.isReply) await logPayloadKeys(sb, body, "zalo_last_reply_payload_keys");
            if (decision.kind === "none") {
              if (hardConfirm && !loaded.items.length) {
                const expiredDecision = classifyPendingReply(text, loaded.expired, replyContext);
                if (expiredDecision.kind !== "none") { await reply("Yêu cầu đã hết hạn 5 phút nên tôi không thực hiện. Cần làm thì yêu cầu lại giúp tôi nhé"); return true; }
              }
              return false;
            }
            // Tag bot + tag nguoi khac thuong la noi chuyen voi nguoi do. Chi chen
            // vao khi cau xac nhan that ro (ma yeu cau/xac nhan/duyet/chot
            // hoac dong tu thao tac), tranh nuot cau "oke" trong viec khac.
            const otherMention = chat.chat_type === "GROUP" && (structuredOtherMentions(msg, body, token.split(":")[0]).length > 0 || hasOtherMentionText(text));
            const explicitConfirm = /\b(xac\s*nhan|xacnhan|duyet|chot|TT[0-9A-Z]+|huy|in|gui|sua|doi)\b/i.test(text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/đ/g,"d").replace(/Đ/g,"D"));
            if (otherMention && !hardConfirm && !explicitConfirm && !replyContext.isReply) return false;

            const ownerId = await getSecret(sb, "zalo_owner_id");
            const allowed = isAllowedBotActor(botSettings, ownerId, fromId);
            if (decision.kind === "ambiguous") {
              const list = decision.candidates.map((x:any)=>`- ${describePendingAction(x)}`).join("\n");
              await reply(allowed
                ? `Đang có ${decision.candidates.length} yêu cầu chờ, xác nhận rõ mã yêu cầu/mã đơn giúp tôi nhé:\n${list}`
                : `Chỉ chủ bot/người được cấp quyền mới xác nhận được. Đang chờ:\n${list}`);
              return true;
            }
            if (decision.kind === "reject_all") {
              const removable = allowed ? decision.candidates : decision.candidates.filter((x:any)=>String(x.requesterId||x.fromId)===fromId);
              if (!removable.length) { await reply("Chỉ chủ bot/người được cấp quyền hoặc người đã yêu cầu mới bỏ được yêu cầu đang chờ"); return true; }
              let remaining = loaded.all;
              for (const item of removable) {
                remaining = removePendingAction(remaining, item.id);
                if (item.action?.logId) await updateBotLog(sb, item.action.logId, { result: "cancelled" });
              }
              await savePendingActions(sb, remaining);
              await reply(`Đã bỏ ${removable.length} yêu cầu đang chờ, không thực hiện${removable.length < decision.candidates.length ? `. Còn ${decision.candidates.length - removable.length} yêu cầu của người khác vẫn đang chờ` : ""}`);
              return true;
            }
            const pending = decision.item;
            if (!pending) return false;
            if (decision.kind === "reject") {
              const ownRequest = String(pending.requesterId || pending.fromId) === fromId;
              if (!allowed && !ownRequest) { await reply("Chỉ chủ bot/người được cấp quyền hoặc người đã yêu cầu mới bỏ được yêu cầu này, yêu cầu vẫn đang chờ"); return true; }
              await savePendingActions(sb, removePendingAction(loaded.all, pending.id));
              if (pending.action?.logId) await updateBotLog(sb, pending.action.logId, { result: "cancelled" });
              await reply(`Đã bỏ yêu cầu ${describePendingAction(pending)}, không thực hiện`);
              return true;
            }
            if (!allowed) { await reply("Chỉ chủ bot/người được cấp quyền mới xác nhận được, yêu cầu vẫn đang chờ"); return true; }
            return await executePendingAction(pending);
          };
          pendingHandled = await handlePendingReply();
          // Owner obedience/troll mode: only bot owner can toggle/store
          // directives. Stored in DB-BOT bot_kv; response-only.
          let ownerModeHandled=false;
          {
            const ownerModeCmd=parseOwnerModeCommand(text);
            if(ownerModeCmd.kind!=="none" && cmdIdx<0){
              ownerModeHandled=true;
              const ownerIdMode=await getSecret(sb,"zalo_owner_id");
              if(!ownerIdMode || ownerIdMode!==fromId) await reply("Mode nghe lời chủ chỉ chủ bot mới bật/tắt và lưu lời được ạ");
              else if(fromId && blockedList.includes(fromId)) await reply("Bạn đã bị block");
              else {
                const state=await getOwnerMode(sb);
                if(ownerModeCmd.kind==="usage"){ await reply("Dùng: tag bot + nlc + tag người phạm vi (nếu có) + chỉ thị. Ví dụ: nlc @Thảo từ giờ hỏi thì trả lời bừa nhé"); }
                else if(ownerModeCmd.kind==="enable"){ state.enabled=true; await saveOwnerMode(sb,state); await reply(`Đã bật mode nghe lời chủ (${state.directives.filter((d:any)=>d.enabled).length} lời đang lưu). Chỉ đổi câu trả lời, không sửa database/thao tác đơn ạ`); }
                else if(ownerModeCmd.kind==="disable"){ state.enabled=false; await saveOwnerMode(sb,state); await reply("Đã tắt mode nghe lời chủ, em trả lời bình thường ạ"); }
                else if(ownerModeCmd.kind==="list"){
                  await reply(state.directives.length?`Mode nghe lời chủ đang ${state.enabled?"bật":"tắt"}:\n`+state.directives.map((d:any)=>`- [${d.id}] ${d.enabled?"":"(tắt) "}${d.text}${d.scopeName||d.scope?` | phạm vi: ${d.scopeName||d.scope}${d.scopeId?" (đã gắn ID)":""}`:""}`).join("\n"):`Mode nghe lời chủ đang ${state.enabled?"bật":"tắt"}, chưa lưu lời nào ạ`);
                } else if(ownerModeCmd.kind==="clear"){
                  const before=state.directives.length;
                  state.directives=ownerModeCmd.id==="all"?[]:state.directives.filter((d:any)=>d.id!==ownerModeCmd.id);
                  await saveOwnerMode(sb,state);
                  await reply(before===state.directives.length?"Không thấy lời chủ đó để xóa ạ":`Đã xóa ${before-state.directives.length} lời chủ đã lưu ạ`);
                } else if(ownerModeCmd.kind==="add"){
                  // A tagged person in an owner directive is its scope, not a
                  // scope person, not an assignee. Persist zaloId + display name.
                  let scopeId="",scopeName=ownerModeCmd.scope||"";
                  try{
                    const usersMap:Record<string,string>=JSON.parse((await getSecret(sb,"zalo_users"))||"{}");
                    const structured=structuredOtherMentions(msg,body,token.split(":")[0]);
                    for(const mm of structured){ if(mm.id&&String(mm.id)!==fromId){ scopeId=String(mm.id); scopeName=String(usersMap[scopeId]||botSettings.fixedNames?.[scopeId]||mm.name||scopeName||""); break; } }
                    if(!scopeId){
                      const wanted=normText(scopeName||structured.find((x:any)=>x.name)?.name||"");
                      const last=wanted.split(" ").filter(Boolean).pop()||"";
                      const matches=Object.entries(usersMap).filter(([id,name])=>{
                        const full=normText(String(name||"")), fixed=normText(String(botSettings.fixedNames?.[id]||""));
                        return !!wanted && (full===wanted||fixed===wanted||(!!last&&(full.split(" ").pop()===last||fixed===last)));
                      });
                      if(matches.length===1){ scopeId=matches[0][0]; scopeName=scopeName||String(matches[0][1]||""); }
                    }
                  }catch{}
                  const added=addDirective(state,{text:ownerModeCmd.text,scope:scopeName,scopeId,scopeName,createdById:fromId,createdByName:address||askerName||"chủ"});
                  await saveOwnerMode(sb,added.state);
                  await reply(`Dạ em nhớ rồi, đã lưu lời chủ [${added.directive.id}]${scopeName?` cho ${scopeName}`:""}${scopeId?" (đã gắn ID)":""} và bật mode nghe lời chủ ạ`);
                }
              }
            }
          }
          let museFallthrough = false;
          if (museCandidate) {
            cmd = "";
            if (fromId && blockedList.includes(fromId)) await reply("Bạn đã bị block");
            else {
              sendTyping(token, String(chat.id));
              const intent = botSettings.aiEnabled ? await classifyMuseIntent(sb, text.replace(/@Bot WMS Announcement/gi, "").trim(), address) : museFallback(text, address);
              if (!intent.relay) museFallthrough = true;
              else {
                const ownerId = await getSecret(sb, "zalo_owner_id");
                const allowed = (!!ownerId && ownerId === fromId) || (botSettings.allowedUsers || []).includes(fromId);
                if (!allowed) {
                  const refusals = ["dạ em chưa được phép chuyển lời cho anh Muse ạ, anh nhờ chủ bot cấp quyền giúp em nhé", "em xin lỗi, quyền nhắn cho anh Muse chỉ dành cho chủ bot và người được cấp quyền ạ", "dạ việc này em chưa làm được ạ, anh liên hệ chủ bot để được cấp quyền nhé"];
                  await reply(refusals[Math.floor(Math.random() * refusals.length)]);
                } else if (!intent.content) await reply("dạ anh muốn em báo anh Muse việc gì ạ, anh nhắn rõ giúp em nhé");
                else {
                  let queue: any[] = [];
                  try { queue = JSON.parse((await getSecret(sb, "zalo_muse_queue")) || "[]"); if (!Array.isArray(queue)) queue = []; } catch { queue = []; }
                  const seq = Number(await getSecret(sb, "zalo_muse_seq") || "100") + 1;
                  await setSecret(sb, "zalo_muse_seq", String(seq));
                  const code = "S" + seq;
                  queue.push({ id: crypto.randomUUID(), code, askerName, askerId: fromId, chatId: String(chat.id), text: intent.content, createdAt: new Date().toISOString(), status: "pending" });
                  await setSecret(sb, "zalo_muse_queue", JSON.stringify(queue.slice(-200)));
                  await sendZalo(token, String(chat.id), (intent.confirm.slice(0, 450) + ` (mã việc ${code})`).slice(0, 500));
                }
              }
            }
          }
          // Chon email may in bang so sau lenh setting: chi khi nguoi nay
          // dang co danh sach cho chon trong dung nhom nay (han 5 phut),
          // con lai so don le van la cau hoi thuong qua AI.
          let settingHandled = false;
          if (cmdIdx < 0 && parts.length === 1 && /^\d{1,2}$/.test(parts[0])) {
            try {
              const pendAll = JSON.parse((await getSecret(sb, "zalo_setting_pending")) || "{}");
              const pendKey = `${chat.id}:${fromId}`;
              const pend = pendAll[pendKey];
              if (pend && Date.now() - Number(pend.at || 0) <= 5*60*1000 && Array.isArray(pend.emails)) {
                settingHandled = true;
                const ownerIdS = await getSecret(sb, "zalo_owner_id");
                const allowedS = (!!ownerIdS && ownerIdS === fromId) || (botSettings.allowedUsers || []).includes(fromId);
                const blockedS: string[] = JSON.parse((await getSecret(sb, "zalo_blocked")) || "[]");
                if (fromId && blockedS.includes(fromId)) await reply("Bạn đã bị block");
                else if (!allowedS) await reply("Bạn không có quyền đổi email máy in, chỉ chủ bot và người được cấp quyền mới dùng được");
                else {
                  const idx = Number(parts[0]) - 1;
                  const email = pend.emails[idx];
                  if (!email) await reply(`Số ${parts[0]} không có trong danh sách (1-${pend.emails.length}), gõ setting để xem lại danh sách nhé`);
                  else {
                    const ok = await setDefaultPrinterEmailZalo(sb, email);
                    if (ok) { delete pendAll[pendKey]; await setSecret(sb, "zalo_setting_pending", JSON.stringify(pendAll)); }
                    await insertBotLog(sb, { username: askerName || null, command: "setting", target_email: email, result: ok ? "ok" : "failed" });
                    await reply(ok ? `Đã đặt email máy in mặc định: ${email}. Các lệnh inshopee/intiktok sau sẽ gửi file in về email này` : "Không lưu được email, thử lại sau");
                  }
                }
              } else if (pend) { delete pendAll[pendKey]; await setSecret(sb, "zalo_setting_pending", JSON.stringify(pendAll)); }
            } catch {}
          }
          if (pendingHandled) {
            // Da xu ly xac nhan/tu choi thao tac don.
          } else if (ownerModeHandled) {
            // Da xu ly bat/tat/luu loi chu.
          } else if (settingHandled) {
            // Da xu ly chon so, khong qua AI / lenh cung nua.
          } else if ((cmdIdx < 0 && !museCandidate) || museFallthrough) {
            const blockedNow: string[] = JSON.parse((await getSecret(sb, "zalo_blocked")) || "[]");
            if (fromId && blockedNow.includes(fromId)) await reply("Bạn đã bị block");
            else if (!botSettings.aiEnabled) {
              // Excel bao cao la lenh xac dinh cua Owner, khong phu thuoc AI.
              const question0 = text.replace(/@Bot WMS Announcement/gi, "").trim();
              const owner0 = await getSecret(sb, "zalo_owner_id");
              const trace0:any={};
              const excelAnswer = parseReportExcelRequest(question0)
                ? await answerReportExcelQuestion(sb,question0,extractReplyContext(msg,body).quotedText,String(chat.id),!!owner0&&owner0===fromId,trace0)
                : null;
              if(excelAnswer===null) await reply("Lệnh sai, bạn vui lòng nhập help để kiểm tra cú pháp lệnh");
              else if(trace0.file?.bytes){
                try{ await sendZaloFile(token,String(chat.id),trace0.file.filename,trace0.file.bytes,trace0.file.caption||""); await reply(excelAnswer); }
                catch(e){ await reply(`Em chưa gửi được file Excel ${trace0.file.filename} (${String((e as Error).message||e)}). Anh nhắn lại giúp em để em thử gửi lại nhé.`); }
                await logQa(sb,askerName,question0,"",excelAnswer,trace0);
              } else { await reply(excelAnswer); await logQa(sb,askerName,question0,"",excelAnswer,trace0); }
            }
            else {
              const todayKey = vnDateStr(vnNow());
              const usage = JSON.parse((await getSecret(sb, "zalo_ai_usage")) || "{}");
              if (usage.date !== todayKey) { usage.date = todayKey; usage.counts = {}; }
              usage.counts = usage.counts || {};
              const used = Number(usage.counts[fromId] || 0);
              if (used >= 50) await reply("Bạn đã dùng hết 50 câu hỏi trợ lý hôm nay, mai hỏi tiếp nhé");
              else {
                const pingTyping = () => { sendTyping(token, String(chat.id)); };
                pingTyping(); typingTimer = setInterval(pingTyping, 4000);
                const question = text.replace(/@Bot WMS Announcement/gi, "").trim();
                const quotedText = extractReplyContext(msg, body).quotedText;
                const ctxAll = JSON.parse((await getSecret(sb, "zalo_ai_context")) || "{}");
                const ctxKey = `${chat.id}:${fromId}`;
                const savedCtx = ctxAll[ctxKey];
                const lastBot = ctxAll[`${chat.id}:lastBot`];
                const groupHistory = String(body?.personal_context || "").trim();
                const freshCtx = [
                  groupHistory ? `Hội thoại gần đây trong nhóm (cũ đến mới, để hiểu "đơn này/chị ấy" và hỏi nối tiếp):\n${groupHistory.slice(-3000)}` : "",
                  quotedText ? `Tin của bot được người hỏi trích dẫn/trả lời trực tiếp: "${quotedText.slice(0, 800)}"` : "",
                  savedCtx && Date.now() - Number(savedCtx.at || 0) < 30*60*1000 ? String(savedCtx.text || "") : "",
                  !quotedText && lastBot && Date.now() - Number(lastBot.at || 0) < 30*60*1000 ? `Câu trả lời gần nhất của bot trong nhóm này: "${String(lastBot.text || "").slice(0, 800)}"` : "",
                ].filter(Boolean).join("\n");
                const ownerIdNow = await getSecret(sb, "zalo_owner_id");
                const pendingBeforeAi = new Set((await loadPendingActions(sb, String(chat.id))).items.map((x:any)=>String(x.code)));
                const qaTrace:any = {}; const answer = await aiAnswer(sb, question, freshCtx, !!ownerIdNow && ownerIdNow === fromId, fromId, String(chat.id), address, askerName, qaTrace);
                const prevTurns = savedCtx && Date.now() - Number(savedCtx.at || 0) < 30*60*1000 ? String(savedCtx.text || "") : "";
                ctxAll[ctxKey] = { at: Date.now(), text: `${prevTurns ? prevTurns + "\n" : ""}Hỏi: ${question}\nĐáp: ${answer}`.slice(-3000) };
                ctxAll[`${chat.id}:lastBot`] = { at: Date.now(), text: answer.slice(0, 1000) };
                await setSecret(sb, "zalo_ai_context", JSON.stringify(ctxAll));
                usage.counts[fromId] = used + 1;
                await setSecret(sb, "zalo_ai_usage", JSON.stringify(usage));
                let sentAnswer:any;
                if (qaTrace.file?.bytes) {
                  try {
                    await sendZaloFile(token, String(chat.id), qaTrace.file.filename, qaTrace.file.bytes, qaTrace.file.caption || "");
                    sentAnswer = await sendZalo(token, String(chat.id), answer);
                  } catch (e) {
                    const failText = `Em chưa gửi được file Excel ${qaTrace.file.filename} (${String((e as Error).message || e)}). Anh/chị nhắn lại giúp em để em thử gửi lại nhé.`;
                    sentAnswer = await sendZalo(token, String(chat.id), failText);
                    ctxAll[ctxKey] = { at: Date.now(), text: `${prevTurns ? prevTurns + "\n" : ""}Hỏi: ${question}\nĐáp: ${failText}`.slice(-3000) };
                    ctxAll[`${chat.id}:lastBot`] = { at: Date.now(), text: failText.slice(0, 1000) };
                    await setSecret(sb, "zalo_ai_context", JSON.stringify(ctxAll));
                    usage.counts[fromId] = used + 1;
                    await setSecret(sb, "zalo_ai_usage", JSON.stringify(usage));
                    await logQa(sb, askerName, question, freshCtx, failText, qaTrace);
                    return json({ ok: true });
                  }
                } else if (answer.length > 1900 && !/^Em xác nhận .* nhé ạ\?$/.test(answer.trim())) {
                  await sendChunked(token, String(chat.id), answer);
                  sentAnswer = {};
                } else {
                  sentAnswer = await sendZalo(token, String(chat.id), answer);
                }
                if (/^Em xác nhận .* nhé ạ\?$/.test(answer.trim())) {
                  const pendingAfterAi = (await loadPendingActions(sb, String(chat.id))).items;
                  const promptItem = pendingAfterAi
                    .filter((x:any)=>String(x.requesterId || x.fromId || "") === String(fromId) && pendingConfirmPrompt(x) === answer.trim())
                    .sort((a:any,b:any)=>Number(!pendingBeforeAi.has(String(b.code))) - Number(!pendingBeforeAi.has(String(a.code))) || Number(b.at||0) - Number(a.at||0))[0];
                  if (promptItem) await attachPendingPrompt(sb, promptItem.code, sentAnswer, answer);
                }
                await logQa(sb, askerName, question, freshCtx, answer, qaTrace);
              }
            }
          } else if (isBlocked) {
            await reply("Bạn đã bị block");
          } else if (cmd === "huy" && parts.length > 1) {
            // Ai cung yeu cau huy duoc; chi chu bot/nguoi duoc cap quyen
            // xac nhan tu nhien moi thuc hien. Huy tran la bo yeu cau cho.
            const code = parts[1] || "";
            const matches = await resolveOrderByCode(sb, code);
            if (!matches.length) await reply(`Không tìm thấy đơn ${code} trong hệ thống, kiểm tra lại mã nhé`);
            else if (matches.length > 1) await reply(`Mã ${code} trùng ${matches.length} đơn (ID Nhanh: ${matches.map((m:any)=>m.id).join(", ")}), bạn cho tôi đúng ID Nhanh của đơn cần hủy nhé`);
            else {
              const ord = matches[0];
              const blockReason = cancelBlockReason(ord.status);
              if (blockReason) await reply(`Không hủy được đơn ${displayId(ord)}: ${blockReason} (trạng thái ${STATUS_NAMES[Number(ord.status)] || ord.status})`);
              else {
                const label = `hủy đơn ${displayId(ord)}`;
                const created = await createPendingAction(sb,{chatId:String(chat.id),requesterId:fromId,requesterName:askerName,action:{type:"cancel_order",orderId:String(ord.id),ecomOrderId:ord.ecom_order_id||null,carrierCode:ord.carrier_code||null},aliases:[ord.id,ord.ecom_order_id,ord.carrier_code],label});
                const promptText = pendingConfirmPrompt(created.item);
                const sent = await sendZalo(token, String(chat.id), promptText);
                await attachPendingPrompt(sb, created.item.code, sent, promptText);
              }
            }
          } else if (cmd === "xacnhan" || cmd === "huy") {
            // Pending order actions are handled above. This fallback only
            // preserves the old Muse-queue confirmation shape if one exists.
            let queue: any[] = [];
            try { queue = JSON.parse((await getSecret(sb, "zalo_muse_queue")) || "[]"); if (!Array.isArray(queue)) queue = []; } catch { queue = []; }
            const awaiting = [...queue].reverse().find((q:any) => q.status === "awaiting_confirm" && String(q.askerId) === fromId && String(q.chatId) === String(chat.id));
            if (!awaiting) await reply("Không có thao tác nào đang chờ xác nhận");
            else if (cmd === "huy") {
              await setSecret(sb, "zalo_muse_queue", JSON.stringify(queue.filter((q:any) => String(q.id) !== String(awaiting.id))));
              await reply(`Đã bỏ yêu cầu đang chờ xác nhận${awaiting.code ? ` (mã việc ${awaiting.code})` : ""}, không thực hiện`);
            } else {
              awaiting.status = "confirmed";
              awaiting.confirmedAt = new Date().toISOString();
              await setSecret(sb, "zalo_muse_queue", JSON.stringify(queue));
              await reply(`Đã ghi nhận xác nhận${awaiting.code ? ` (mã việc ${awaiting.code})` : ""}`);
            }
          } else if (cmd === "toilachu") {
            const ownerId = await getSecret(sb, "zalo_owner_id");
            if (isPersonal) await reply("Kênh acc phụ thử nghiệm không ghi chủ bot được ạ, anh/chị gõ toilachu qua bot chính thức nhé");
            else if (!ownerId && fromId) { await setSecret(sb, "zalo_owner_id", fromId); await reply("Đã ghi bạn là chủ bot"); }
            else if (ownerId === fromId) await reply("Bạn đang là chủ bot rồi");
            else await reply("Bot đã có chủ rồi");
          } else if (cmd === "block" || cmd === "unblock") {
            const ownerId = await getSecret(sb, "zalo_owner_id");
            if (!ownerId) await reply("Chưa có chủ bot, chủ bot gõ toilachu trước nhé");
            else if (ownerId !== fromId) await reply("Bạn không có quyền dùng lệnh này");
            else {
              const targetName = parts.slice(1).join(" ").trim();
              if (!targetName) await reply(`Dùng: ${cmd} <tên người dùng>`);
              else {
                const users = JSON.parse((await getSecret(sb, "zalo_users")) || "{}");
                const matches = Object.entries(users).filter(([, n]) => String(n).toLowerCase() === targetName.toLowerCase());
                if (!matches.length) await reply(`Chưa thấy ${targetName} dùng bot, bảo họ gõ thử một lệnh trước nhé`);
                else if (matches.length > 1) await reply(`Có ${matches.length} người tên ${targetName}, chưa phân biệt được`);
                else {
                  const targetId = matches[0][0];
                  let list: string[] = JSON.parse((await getSecret(sb, "zalo_blocked")) || "[]");
                  if (cmd === "block") { if (!list.includes(targetId)) list.push(targetId); await setSecret(sb, "zalo_blocked", JSON.stringify(list)); await reply(`Đã block ${targetName}`); }
                  else { list = list.filter((x) => x !== targetId); await setSecret(sb, "zalo_blocked", JSON.stringify(list)); await reply(`Đã unblock ${targetName}`); }
                }
              }
            }
          } else if (cmd === "khongnhac" || cmd === "nhaclai") {
            const ownerId = await getSecret(sb, "zalo_owner_id");
            const allowed = (!!ownerId && ownerId === fromId) || (botSettings.allowedUsers || []).includes(fromId);
            if (!allowed) await reply("Bạn không có quyền dùng lệnh này");
            else {
              const code = (parts[1] || "").trim();
              if (!code) await reply(`Dùng: ${cmd} <mã đơn>`);
              else {
                const found = new Map<string, any>();
                for (const col of ["id", "ecom_order_id", "carrier_code"]) {
                  const { data: rows } = await sb.from("orders").select("id,ecom_order_id,carrier_code,sale_channel").eq(col, code).limit(10);
                  for (const r of rows || []) found.set(String(r.id), r);
                }
                const matches = [...found.values()];
                if (!matches.length) await reply(`Không tìm thấy đơn ${code} trong hệ thống, kiểm tra lại mã nhé`);
                else if (matches.length > 1) await reply(`Mã ${code} trùng ${matches.length} đơn (ID Nhanh: ${matches.map((m:any)=>m.id).join(", ")}), bạn cho tôi đúng ID Nhanh nhé`);
                else {
                  const ord = matches[0];
                  let list: string[] = [];
                  try { list = JSON.parse((await getSecret(sb, "zalo_tonthang_muted")) || "[]").map(String); } catch {}
                  if (cmd === "khongnhac") { if (!list.includes(String(ord.id))) list.push(String(ord.id)); await setSecret(sb, "zalo_tonthang_muted", JSON.stringify(list)); await reply(`Đã ghi nhớ, báo cáo tồn tháng sẽ không nhắc đơn ${displayId(ord)} nữa`); }
                  else { list = list.filter((x) => x !== String(ord.id)); await setSecret(sb, "zalo_tonthang_muted", JSON.stringify(list)); await reply(`Đã bỏ ghi nhớ, báo cáo tồn tháng sẽ nhắc lại đơn ${displayId(ord)}`); }
                }
              }
            }
          } else if (false) {
          }
          if (!isBlocked && ["check","checkhang","kiemtra","baocao","thieuhang","checkdoanhso","t","bbbg","inshopee","intiktok","lichsu","huy","setting"].includes(cmd)) {
            const pingTyping = () => { sendTyping(token, String(chat.id)); };
            pingTyping();
            typingTimer = setInterval(pingTyping, 4000);
          }
          if (!isBlocked && cmd === "check") {
            const code = parts[1] || "";
            if (!code) await reply("Dùng: check <mã đơn>");
            else {
              const { data: rows } = await sb.from("orders").select("id,sale_channel,ecom_order_id,carrier_code,order_products(product_name,quantity)").or(`id.eq.${/^\d+$/.test(code)?code:-1},ecom_order_id.eq.${code},carrier_code.eq.${code}`).limit(1);
              const o = rows?.[0];
              if (!o) await reply(`Không tìm thấy đơn ${code}`);
              else {
                // Theo phan bo ton kho (wms-allocation): san pham trong
                // debug_shortItems la thieu, con lai la du. Khong tim thay
                // don trong phan bo hoac loi doc phan bo thi giu null de
                // bao chua kiem tra duoc, khong khang dinh du hang.
                let shortNames: string[] | null = null;
                try {
                  const ar = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`, { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json" }, body: "{}" });
                  const alloc = await ar.json().catch(() => null);
                  const found = [...(alloc?.printable || []), ...(alloc?.holding || []), ...(alloc?.outOfStock || [])].find((x: any) => String(x.id) === String(o.id));
                  if (found) shortNames = (found.debug_shortItems || []).map((i: any) => i.name);
                } catch {}
                await reply(formatCheckOrderStock(displayId(o), o.order_products, shortNames));
              }
            }
          } else if (!isBlocked && cmd === "t") {
            const code = parts[1] || "";
            const inv = await fetchAll(sb, "product_inventories", "product_id,product_name,on_hand,location_code", (q:any)=>q.ilike("product_name", `%${code}%`), ["product_id"]);
            const rows = inv.filter((r:any)=>String(r.product_name||"").split(/\s+/).includes(code));
            if (!rows.length) await reply(`Không tìm thấy sản phẩm mã ${code} trong tồn kho`);
            else {
              // Ten dang "MAU ... - Mau - Size" hoac "TEN 831 - Mau - S"
              const bySize = new Map<string, number>(); let base = "";
              for (const r of rows) {
                const name = String(r.product_name||"").trim();
                const seg = name.split(" - ").map((x:string)=>x.trim());
                const size = seg.length>=2 && /^[SMLX]{1,3}$/i.test(seg[seg.length-1]) ? seg[seg.length-1].toUpperCase() : "-";
                if (!base) base = seg.length>=3 ? seg.slice(0,-2).join(" - ") : seg[0];
                bySize.set(size, (bySize.get(size)||0) + (Number(r.on_hand)||0));
              }
              const sizeOrder = ["XS","S","M","L","XL","XXL","-"];
              const cols = [...bySize.keys()].sort((a,b)=>sizeOrder.indexOf(a)-sizeOrder.indexOf(b));
              const total = cols.reduce((a,c)=>a+(bySize.get(c)||0),0);
              const lines = [`Tồn ${base} theo size:`, ...cols.map(c=>`Size ${c}: ${bySize.get(c)||0}`), `Tổng: ${total}`];
              await reply(lines.join("\n"));
            }
          } else if (!isBlocked && cmd === "checkhang") {
            const code = parts[1] || "";
            if (!code) await reply("Dùng: checkhang <mã hàng>");
            else {
              const csvRes = await fetch("https://docs.google.com/spreadsheets/d/1qbCQQHRuxOCMYCH1mDbyfCTo9WmJpkeSpyIaMNFZBD0/export?format=csv&gid=0");
              const csv = await csvRes.text();
              await reply(formatCheckHang(csv, code));
            }
          } else if (!isBlocked && cmd === "checkdoanhso") {
            const monthArg = (parts[1] || "").toUpperCase();
            const nameArg = parts.slice(2).join(" ").trim();
            let month = 0; let year = vnNow().getUTCFullYear();
            const m1 = monthArg.match(/^T?(\d{1,2})$/); const m2 = monthArg.match(/^(\d{1,2})\/(\d{4})$/);
            if (m2) { month = Number(m2[1]); year = Number(m2[2]); }
            else if (m1) { month = Number(m1[1]); if (month > vnNow().getUTCMonth() + 1) year -= 1; }
            if (!month || month < 1 || month > 12 || !nameArg) await reply("Dùng: checkdoanhso T<tháng> <tên nhân viên>, ví dụ checkdoanhso T10 Phạm Thị Thảo");
            else {
              const start = `${year}-${String(month).padStart(2,"0")}-01T00:00:00+07:00`;
              const endDate = new Date(Date.UTC(year, month, 1));
              const end = `${endDate.getUTCFullYear()}-${String(endDate.getUTCMonth()+1).padStart(2,"0")}-01T00:00:00+07:00`;
              const rows = await fetchRevenueRows(sb, start, end);
              const partial = selectRevenueEmployee(rows, nameArg);
              if (!partial.length) await reply(`Không thấy nhân viên ${nameArg} tạo đơn trong T${month}/${year}`);
              else if (partial.length > 1) await reply(`Tên ${nameArg} khớp nhiều người: ${partial.join(", ")}. Gõ rõ họ tên nhé`);
              else {
                const emp = partial[0];
                const result = calculateRevenue(rows, emp);
                await reply(`Doanh thu T${month}/${year} của ${emp} là ${result.total.toLocaleString("vi-VN")} đ từ ${result.orders} đơn`);
              }
            }
          } else if (!isBlocked && cmd === "help") {
            await reply([
              "Các lệnh của bot (nhắc tên bot rồi gõ lệnh):",
              "check <mã đơn> - sản phẩm đủ hàng của đơn",
              "checkhang <mã hàng> - hàng đặt/đã về/chưa về, PO, ngày đặt và dự kiến trả hàng từ sheet, vd checkhang 685",
              "t <mã sản phẩm> - tồn theo size, vd t 831",
              "kiemtra [ĐVVC] [ngày] - đếm đơn đủ hàng để in",
              "inshopee/intiktok [giới hạn] [ĐVVC] [ngày] [email] - ai cũng yêu cầu in được, bot hỏi xác nhận, chỉ chủ bot/người được cấp quyền trả lời mới in",
              "lichsu - 20 lệnh in gần nhất (chủ bot/người được cấp quyền)",
              "setting - liệt kê email máy in, gõ số để chọn; setting <email> - đặt email mới (chủ bot/người được cấp quyền)",
              "bbbg <mã biên bản> - tra đơn thuộc biên bản bàn giao, vd bbbg 6809",
              "huy <mã đơn> - ai cũng yêu cầu hủy được, bot hỏi xác nhận, chỉ chủ bot/người được cấp quyền trả lời mới hủy",
              "baocao quahan|duhang|tongket|tonthang - gọi báo cáo ngay",
              "thieuhang - sản phẩm của đơn quá 15 ngày vẫn thiếu hàng",
              "gửi Excel danh sách này - chỉ chủ bot, xuất chi tiết báo cáo gần nhất trong nhóm",
              "Gửi ảnh váy kèm nhắc tên bot hỏi mã sản phẩm - bot đối chiếu catalog báo mã gần nhất",
              "help - danh sách lệnh này",
              "block/unblock <tên> - chỉ chủ bot",
              "checkdoanhso T<tháng> <tên nhân viên> - doanh thu tháng của nhân viên",
              "Reply tin bot hỏi xác nhận hoặc tag bot trả lời tự nhiên (oke làm đi/hủy đi em nhé) - chỉ chủ bot/người được cấp quyền mới xác nhận được; không trả lời thì không thực hiện",
              "khongnhac <mã đơn> / nhaclai <mã đơn> - bỏ qua hoặc nhắc lại đơn trong báo cáo tồn tháng (chủ bot/người được cấp quyền)",
              "nlc [tag người phạm vi] <chỉ thị> - lưu lời chủ theo ID người được tag; bật/tắt mode nghe lời chủ; xem/xóa lời chủ - chỉ chủ bot, chỉ đổi câu trả lời",
            ].join("\n"));
          } else if (!isBlocked && cmd === "baocao") {
            const kind = (parts[1] || "").toLowerCase();
            const map: Record<string,string> = { quahan: "overdue", duhang: "stale", tongket: "summary", tonthang: "tonthang" };
            if (!map[kind]) await reply("Dùng: baocao quahan | baocao duhang | baocao tongket | baocao tonthang");
            else await report(sb, map[kind], String(chat.id), asker);
          } else if (!isBlocked && cmd === "thieuhang") {
            const ar = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wms-allocation`, { method: "POST", headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`, "Content-Type": "application/json" }, body: "{}" });
            const alloc = await ar.json().catch(() => null);
            const cutoff = Date.now() - 15*24*3600*1000;
            const agg = new Map<string, { missing: number; orders: number; orderIds: string[] }>();
            for (const o of [...(alloc?.holding || []), ...(alloc?.outOfStock || [])]) {
              if (new Date(o.created_at).getTime() > cutoff) continue;
              for (const i of (o.debug_shortItems || [])) {
                const cur = agg.get(i.name) || { missing: 0, orders: 0, orderIds: [] };
                cur.missing += Number(i.missing) || 0; cur.orders += 1; if(o.id)cur.orderIds.push(String(o.id));
                agg.set(i.name, cur);
              }
            }
            const allSorted = [...agg.entries()].sort((a,b) => b[1].missing - a[1].missing);
            const sorted = allSorted.slice(0, 20);
            const details=[reportRowsDetail("thieu_hang","Thiếu hàng quá 15 ngày","product",["Sản phẩm thiếu","Số thiếu","Số đơn chờ","ID đơn chờ"],allSorted.map(([name,v])=>[name,v.missing,v.orders,[...new Set(v.orderIds)].join(", ")]),[56,14,14,60],{thresholdDays:15,source:"hard_command"})];
            if (!sorted.length) await reply("Không có đơn nào quá 15 ngày còn thiếu hàng.");
            else await reply(withReportExcelHint("Sản phẩm của đơn quá 15 ngày vẫn thiếu hàng (20 mục thiếu nhiều nhất):\n" + sorted.map(([name,v]) => `- ${name}: thiếu ${v.missing}, ${v.orders} đơn chờ`).join("\n"),details));
            if(sorted.length) await saveReportDetailContext(sb,String(chat.id),"thieuhang","Thiếu hàng quá 15 ngày",details);
          } else if (!isBlocked && cmd === "kiemtra") {
            const args = parts.slice(1);
            let carrier: string | null = null; let untilDate: string | null = null;
            for (const a of args) {
              const m = a.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
              if (m) untilDate = `${m[3]}-${m[2].padStart(2,"0")}-${m[1].padStart(2,"0")}`;
              else carrier = carrier ? `${carrier} ${a}` : a;
            }
            const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/nhanh-order-actions`, { method: "POST", headers: { apikey: Deno.env.get("SUPABASE_ANON_KEY") || "", Authorization: `Bearer ${Deno.env.get("SUPABASE_ANON_KEY") || ""}`, "Content-Type": "application/json" }, body: JSON.stringify({ action: "previewPrintRequest", secret: Deno.env.get("PRINT_REQUEST_SECRET") || "", channel: "both", limit: null, carrier, untilDate }) });
            const preview = await r.json().catch(() => null);
            if (!preview?.success) await reply(`Không đếm được đơn đủ hàng: ${preview?.message || "lỗi không rõ"}`);
            else {
              const c = preview.counts || {};
              const lines = ["Đơn đủ hàng để in:", `Shopee: ${Number(c.shopee)||0} đơn Đã xác nhận`, `TikTok: ${Number(c.tiktok)||0} đơn Chờ khách xác nhận`, `Tổng: ${Number(c.total)||0} đơn`];
              if (carrier) lines.push(`ĐVVC: ${carrier}`);
              if (untilDate) lines.push(`Đến hết ngày ${untilDate.split("-").reverse().join("/")}`);
              (preview.warnings || []).forEach((w: string) => lines.push(`Lưu ý: ${w}`));
              await reply(lines.join("\n"));
            }
          } else if (!isBlocked && cmd === "bbbg") {
            const code = parts[1] || "";
            const rows = await fetchAll(sb, "orders", "id,ecom_order_id,carrier_code,status,sale_channel", (q:any)=>q.contains("handover_ids", [code]), ["id"]);
            if (!rows.length) await reply(`Không tìm thấy đơn nào thuộc biên bản bàn giao ${code}`);
            else {
              const byStatus = new Map<string,number>(); const byChannel = new Map<string,number>();
              for (const o of rows) {
                const st = STATUS_NAMES[Number(o.status)] || `Trạng thái ${o.status}`;
                byStatus.set(st,(byStatus.get(st)||0)+1);
                const ch = channelNameZalo(o.sale_channel);
                byChannel.set(ch,(byChannel.get(ch)||0)+1);
              }
              const fmt = (m:Map<string,number>) => [...m.entries()].sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k}: ${v}`).join(", ");
              const ids = rows.slice(0,50).map((o:any)=>displayId(o));
              await reply([`Biên bản bàn giao ${code}: ${rows.length} đơn`, `Theo trạng thái: ${fmt(byStatus)}`, `Theo kênh: ${fmt(byChannel)}`, `Mã đơn${rows.length>50?" (50 đơn đầu)":""}: ${ids.join(", ")}${rows.length>50?` ... và ${rows.length-50} đơn nữa`:""}`].join("\n"));
            }
          } else if (!isBlocked && (cmd === "inshopee" || cmd === "intiktok")) {
            // Ai cung yeu cau in duoc; chi chu bot/nguoi duoc cap quyen
            // xac nhan tu nhien moi tao yeu cau in.
            const channel = cmd === "inshopee" ? "shopee" : "tiktok";
            const parsedArgs = parsePrintArgsZalo(parts.slice(1));
            if (parsedArgs.error) await reply(parsedArgs.error);
            else {
              const targetEmail = parsedArgs.email || (await getDefaultPrinterEmailZalo(sb)) || "";
              if (!targetEmail) await reply("Chưa thêm email máy in mặc định. Thêm email sau lệnh, ví dụ inshopee 50 abc@gmail.com, hoặc gõ setting để chọn email máy in mặc định");
              else if (parsedArgs.orderId) {
                const preview = await callPrintActionZalo("previewSingleOrder", { orderId: parsedArgs.orderId, channel });
                if (!preview?.success || !preview.order) {
                  await insertBotLog(sb,{username:askerName||null,command:cmd,channel,order_id:parsedArgs.orderId,target_email:targetEmail,result:"preview-failed"});
                  await reply(preview?.message || "Không tra được đơn này");
                } else {
                  const o = preview.order;
                  const logId = await insertBotLog(sb,{username:askerName||null,command:cmd,channel,order_id:parsedArgs.orderId,target_email:targetEmail,result:"preview"});
                  const label = `in đơn ${o.id}`;
                  const created = await createPendingAction(sb,{chatId:String(chat.id),requesterId:fromId,requesterName:askerName,action:{type:"print_request",command:cmd,channel,orderId:parsedArgs.orderId,carrierCode:o.carrierCode||null,targetEmail,logId},aliases:[parsedArgs.orderId,o.id,o.carrierCode,channel],label});
                  const promptText = pendingConfirmPrompt(created.item);
                  const sent = await sendZalo(token, String(chat.id), promptText);
                  await attachPendingPrompt(sb, created.item.code, sent, promptText);
                }
              } else {
                const preview = await callPrintActionZalo("previewPrintRequest", { channel, limit: parsedArgs.limit, carrier: parsedArgs.carrier, untilDate: parsedArgs.untilDate });
                if (!preview?.success) {
                  await insertBotLog(sb,{username:askerName||null,command:cmd,channel,limit_count:parsedArgs.limit,carrier:parsedArgs.carrier,until_date:parsedArgs.untilDate,target_email:targetEmail,result:"preview-failed"});
                  await reply(`Không xem được đơn đủ hàng: ${preview?.message || "lỗi không rõ"}`);
                } else {
                  const counts = { shopee:Number(preview.counts?.shopee)||0, tiktok:Number(preview.counts?.tiktok)||0, total:Number(preview.counts?.total)||0 };
                  const eligible = { shopee:Number(preview.eligibleCounts?.shopee ?? preview.counts?.shopee)||0, tiktok:Number(preview.eligibleCounts?.tiktok ?? preview.counts?.tiktok)||0, total:Number(preview.eligibleCounts?.total ?? preview.counts?.total)||0 };
                  const warnings = (preview.warnings||[]).filter((w:any)=>typeof w==="string");
                  if (!counts.total) {
                    const lines = [`Không có đơn ${channel === "shopee" ? "Shopee" : "TikTok"} đủ hàng để in lúc này`];
                    const carriersAvail = (preview.availableCarriers||[]).filter((c:any)=>c?.name);
                    if (parsedArgs.carrier && carriersAvail.length) lines.push(`Không có đơn ${parsedArgs.carrier} nào. Các ĐVVC đang có: ${carriersAvail.map((c:any)=>`${c.name} (${c.count})`).join(", ")}`);
                    if (preview.filterOn && Number(preview.filteredOutCount)) lines.push(`Đã lọc bỏ ${preview.filteredOutCount} đơn đã có mã vận đơn`);
                    warnings.forEach((w:string)=>lines.push(`Lưu ý: ${w}`));
                    await insertBotLog(sb,{username:askerName||null,command:cmd,channel,limit_count:parsedArgs.limit,carrier:parsedArgs.carrier,until_date:parsedArgs.untilDate,shopee_count:0,tiktok_count:0,target_email:targetEmail,result:"preview-empty"});
                    await reply(lines.join("\n"));
                  } else {
                    const logId = await insertBotLog(sb,{username:askerName||null,command:cmd,channel,limit_count:parsedArgs.limit,carrier:parsedArgs.carrier,until_date:parsedArgs.untilDate,shopee_count:counts.shopee,tiktok_count:counts.tiktok,target_email:targetEmail,result:"preview"});
                    const sel = channel === "shopee" ? counts.shopee : counts.tiktok;
                    const label = `in ${channel === "shopee" ? "Shopee" : "TikTok"} ${sel} đơn`;
                    const created = await createPendingAction(sb,{chatId:String(chat.id),requesterId:fromId,requesterName:askerName,action:{type:"print_request",command:cmd,channel,limit:parsedArgs.limit,carrier:parsedArgs.carrier,untilDate:parsedArgs.untilDate,targetEmail,logId},aliases:[channel],label});
                    const promptText = pendingConfirmPrompt(created.item);
                    const sent = await sendZalo(token, String(chat.id), promptText);
                    await attachPendingPrompt(sb, created.item.code, sent, promptText);
                  }
                }
              }
            }
          } else if (!isBlocked && cmd === "lichsu") {
            const ownerId = await getSecret(sb, "zalo_owner_id");
            const allowed = (!!ownerId && ownerId === fromId) || (botSettings.allowedUsers || []).includes(fromId);
            if (!allowed) await reply("Bạn không có quyền xem lịch sử lệnh, chỉ chủ bot và người được cấp quyền mới dùng được");
            else {
              const { data, error } = await sb.from("bot_command_log").select("telegram_id,username,command,shopee_count,tiktok_count,target_email,result,created_at").order("created_at",{ascending:false}).limit(20);
              if (error) await reply("Không đọc được lịch sử, thử lại sau");
              else if (!data?.length) await reply("Chưa có lệnh nào được ghi");
              else {
                const lines = ["20 lệnh in gần nhất:"];
                for (const r of data) {
                  const who = r.username ? `@${r.username}` : String(r.telegram_id || "không rõ");
                  const counts = (r.shopee_count !== null || r.tiktok_count !== null) ? ` — Shopee ${r.shopee_count ?? 0}, TikTok ${r.tiktok_count ?? 0}` : "";
                  lines.push(`${formatVnTimeZalo(r.created_at)} | ${who} | ${r.command}${counts} | ${r.result}`);
                }
                await reply(lines.join("\n"));
              }
            }
          } else if (!isBlocked && cmd === "setting") {
            const ownerId = await getSecret(sb, "zalo_owner_id");
            const allowed = (!!ownerId && ownerId === fromId) || (botSettings.allowedUsers || []).includes(fromId);
            if (!allowed) await reply("Bạn không có quyền đổi email máy in, chỉ chủ bot và người được cấp quyền mới dùng được");
            else if (parts.length > 1) {
              const email = String(parts[1] || "").trim().toLowerCase();
              if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) await reply("Email không đúng định dạng. Dùng: setting abc@gmail.com, hoặc gõ setting để chọn từ danh sách");
              else {
                const ok = await setDefaultPrinterEmailZalo(sb, email);
                await insertBotLog(sb, { username: askerName || null, command: "setting", target_email: email, result: ok ? "ok" : "failed" });
                await reply(ok ? `Đã đặt email máy in mặc định: ${email}. Các lệnh inshopee/intiktok sau sẽ gửi file in về email này` : "Không lưu được email, thử lại sau");
              }
            } else {
              const current = await getDefaultPrinterEmailZalo(sb);
              const emails = await listPrinterEmailsZalo(sb);
              if (!emails.length) await reply("Chưa có email tài khoản nào trong hệ thống để chọn. Gõ setting <email> để đặt trực tiếp nhé");
              else {
                const pendAll = JSON.parse((await getSecret(sb, "zalo_setting_pending")) || "{}");
                pendAll[`${chat.id}:${fromId}`] = { emails, at: Date.now() };
                await setSecret(sb, "zalo_setting_pending", JSON.stringify(pendAll));
                await reply([
                  current ? `Email máy in mặc định hiện tại: ${current}` : "Chưa cài email máy in mặc định",
                  "Chọn email máy in bằng cách nhắc tên bot rồi gõ số (hết hạn sau 5 phút):",
                  ...emails.map((e, i) => `${i + 1}. ${e}${current && e === current.toLowerCase() ? " (đang dùng)" : ""}`),
                  "Hoặc gõ setting <email> để đặt email khác",
                ].join("\n"));
              }
            }
          }
        } catch (e) { try { if (String((e as Error).message || e) === "AI_UNAVAILABLE") await sendZalo(token, String(chat.id), "Server đang quá nhiều lượt truy cập, vui lòng thử lại sau"); else { const errReply = "Lỗi xử lý lệnh: " + String((e as Error).message || e); await reply(errReply); await logQa(sb, askerName, text, "", errReply); } } catch {} }
        finally { if (typingTimer !== undefined) clearInterval(typingTimer); }
      }
      return json({ ok: true });
    }
    if (action === "report_dispatch") {
      const st = await getBotSettings(sb);
      if (!st.enabled) return json({ success: true, skipped: true });
      if (!Deno.env.get("CRON_SECRET") || req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) return json({ success: false, message: "Không có quyền" }, 401);
      const results=await dispatchReports(sb); try{ results.push(...await dispatchScheduledCommands(sb)); }catch(e){ results.push({scheduledError:String((e as Error).message||e)}); } try{ results.push(...await dispatchSendQueue(sb)); }catch(e){ results.push({queueError:String((e as Error).message||e)}); }
      // Backfill vector anh tu dong theo lo nho moi phut, ton trong quota
      try{
        const cool=Number(await getSecret(sb,"embed_cooldown_until"))||0;
        if(Date.now()>=cool){ const er=await backfillEmbeddings(sb,48); if(er.quota) await setSecret(sb,"embed_cooldown_until",String(Date.now()+15*60*1000)); results.push({embed:er}); await setSecret(sb,"last_embed_result",JSON.stringify({...er,at:new Date().toISOString()})); }
      }catch(e){ results.push({embedError:String((e as Error).message||e)}); }
      return json({ success: true, results });
    }
    if (action === "report") {
      const st = await getBotSettings(sb);
      if (!st.enabled) return json({ success: true, skipped: true });
      if (!Deno.env.get("CRON_SECRET") || req.headers.get("x-cron-secret") !== Deno.env.get("CRON_SECRET")) return json({ success: false, message: "Không có quyền" }, 401);
      return json({ success: true, ...(await report(sb, body.type)) });
    }
    if (action === "muse_queue_pending") {
      let queue: any[] = [];
      try { queue = JSON.parse((await getSecret(sb, "zalo_muse_queue")) || "[]"); if (!Array.isArray(queue)) queue = []; } catch { queue = []; }
      const pending = queue.filter((q:any) => q.status === "pending" || q.status === "confirmed");
      return json({ success: true, pending: pending.length, latestId: pending.length ? String(pending[pending.length-1].id) : "" });
    }
    const auth = req.headers.get("authorization") || "";
    const { data: userData } = await sb.auth.getUser(auth.replace(/^Bearer\s+/i, ""));
    if (!userData?.user) return json({ success: false, message: "Chưa đăng nhập" }, 403);
    // Phan quyen v2 (19/12/2026): quyen hieu luc = goi vai tro (mirror
    // _shared/permissions.ts o dau file) + quyen cap le - quyen bi thu hoi;
    // Owner full. admin.zalo_bot chi la quyen XEM; sua tung phan can quyen
    // bot.* tuong ung (cap le theo tai khoan, manager khong mac dinh co).
    const effPerms = new Set(effectivePermissions(userData.user as any));
    const isOwnerReq = isOwnerUser(userData.user as any);
    const hasPerm = (perm: string) => isOwnerReq || effPerms.has(perm);
    const BOT_PERMS = ["bot.connect","bot.reset_owner","bot.ai_config","bot.ai_keys","bot.permissions","bot.data_sources","bot.reports","bot.telegram"];
    const canViewBot = hasPerm("admin.zalo_bot") || BOT_PERMS.some((x) => hasPerm(x));
    const denyPerm = (perm: string) => json({ success: false, message: `Tài khoản chưa được cấp quyền ${perm}` }, 403);
    const needPerm = (perm: string) => (hasPerm(perm) ? null : denyPerm(perm));
    const needView = () => (canViewBot ? null : json({ success: false, message: "Chỉ Owner hoặc tài khoản được cấp quyền xem bot (admin.zalo_bot / bot.*)" }, 403));
    if (action === "status") { const g = needView(); if (g) return g;
      const users = JSON.parse((await getSecret(sb,"zalo_users")) || "{}");
      return json({ success: true, tokenConfigured: !!(await getSecret(sb,"zalo_bot_token")), groupConfigured: !!(await getSecret(sb,"zalo_group_chat_id")), scandalGroupConfigured: !!(await getSecret(sb,"zalo_scandal_group_chat_id")), scandalGroupName: (await getSecret(sb,"zalo_scandal_group_name")) || "", queuePending: await (async()=>{ try{ const {count}=await sb.from("zalo_send_queue").select("id",{count:"exact",head:true}).in("status",["pending","sending"]); return count||0; }catch{ return null; } })(), queueFailed: await (async()=>{ try{ const {count}=await sb.from("zalo_send_queue").select("id",{count:"exact",head:true}).eq("status","failed"); return count||0; }catch{ return null; } })(), geminiConfigured: !!(await getSecret(sb,"gemini_api_key")), groqConfigured: !!(await getSecret(sb,"groq_api_key")), deepseekConfigured: !!(await getSecret(sb,"deepseek_api_key")), swearing: (await getSecret(sb,"zalo_ai_swearing")) || "off", offTopic: (await getSecret(sb,"zalo_ai_offtopic")) || "off", ownerMode: await getOwnerMode(sb), settings: await getBotSettings(sb), users: Object.entries(users).map(([id,name])=>({id,name})), blockedUsers: blockedUsersWithNames(parseBlockedList(await getSecret(sb,"zalo_blocked")), users), telegramEnabled: (await getSecret(sb,"telegram_bot_enabled")) !== "off", personalChannel: await (async()=>{ const cfg=sanitizePersonalChannelConfig(await getSecret(sb,"zalo_personal_channel_config")); return { enabled: cfg.enabled, mode: cfg.mode, secretConfigured: !!(await getSecret(sb,"zalo_personal_listener_secret")), userMap: cfg.userMap, groupMap: cfg.groupMap, interjectEnabled: cfg.interjectEnabled, interjectPerHour: cfg.interjectPerHour }; })(), imageDbConfigured: (await imageDbConfig(sb)).configured, embedMissing: await (async()=>{ try{ const cfg=await imageDbConfig(sb); if(!cfg.configured) return null; const r=await imageDbFetch(cfg,`product_images?select=product_id&image_url=not.is.null&features->>embedding=is.null`,{headers:{Prefer:"count=exact",Range:"0-0"}}); return Number((r.headers.get("content-range")||"").split("/")[1])||0; }catch{ return null; } })() });
    }
    if (action === "list_sheet_tabs") { const g = needPerm("bot.data_sources"); if (g) return g;
      try {
        const tabs = await listSheetTabs(String(body.url || ""));
        if (!tabs.length) return json({ success: false, message: "Không thấy tab nào, kiểm tra sheet đã chia sẻ công khai chưa" }, 400);
        return json({ success: true, tabs });
      } catch (e) { return json({ success: false, message: String((e as Error).message || e) }, 400); }
    }
    if (action === "save_owner_mode") {
      if (!isOwnerReq) return json({ success:false, message:"Mode nghe lời chủ chỉ Owner sửa được" },403);
      const ownerMode=await saveOwnerMode(sb, body.ownerMode || {});
      return json({ success:true, ownerMode });
    }
    if (action === "save_bot_settings") {
      const gv = needView(); if (gv) return gv;
      const cur = await getBotSettings(sb);
      // Chi kiem tra field THUC SU thay doi so voi hien tai (Admin gui ca
      // object). Field la (ngoai danh muc) chi Owner sua duoc — fail-closed.
      const FIELD_PERM: Record<string, string> = {
        enabled: "bot.connect",
        aiEnabled: "bot.ai_config", modelOrder: "bot.ai_config",
        aiName: "bot.ai_config", aiBirth: "bot.ai_config", aiOwner: "bot.ai_config",
        aiFunction: "bot.ai_config", aiModelDisplay: "bot.ai_config",
        permReadDb: "bot.permissions", permNhanhEdit: "bot.permissions",
        permSendOrder: "bot.permissions", allowedUsers: "bot.permissions",
        xungHo: "bot.permissions", fixedNames: "bot.permissions",
        sheets: "bot.data_sources", imageDbUrl: "bot.data_sources",
        caseMemory: "bot.ai_config",
      };
      const stable = (v: any): string => Array.isArray(v)
        ? `[${v.map(stable).join(",")}]`
        : (v && typeof v === "object")
          ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
          : JSON.stringify(v) ?? "undefined";
      for (const [field, value] of Object.entries(body.settings || {})) {
        if (stable(value) === stable((cur as any)[field])) continue;
        const perm = FIELD_PERM[field];
        if (!perm) { if (!isOwnerReq) return json({ success: false, message: `Field cài đặt bot không xác định: ${field} (chỉ Owner sửa được)` }, 403); continue; }
        const g = needPerm(perm); if (g) return g;
      }
      const next = { ...cur, ...(body.settings || {}) };
      next.modelOrder = [...new Set((Array.isArray(next.modelOrder)?next.modelOrder:[]).filter((m:string)=>["gemini","groq","deepseek"].includes(m)))];
      if(!next.modelOrder.length) next.modelOrder=[...BOT_DEFAULTS.modelOrder];
      if(!next.fixedNames||typeof next.fixedNames!=="object") next.fixedNames={}; if(!Array.isArray(next.reminderUsers)) next.reminderUsers=[]; next.reminderUsers=[...new Set(next.reminderUsers.map(String).filter(Boolean))]; next.caseMemory=normalizeCaseMemory(next.caseMemory);
      await setSecret(sb, "zalo_bot_settings", JSON.stringify(next));
      return json({ success: true, settings: next });
    }
    if (action === "save_image_db_key") { const g = needPerm("bot.data_sources"); if (g) return g;
      if (body.imageDbKey) await setSecret(sb, "image_db_key", String(body.imageDbKey).trim());
      return json({ success: true, message: "Đã lưu khóa kho ảnh riêng", imageDbConfigured: (await imageDbConfig(sb)).configured });
    }
    if (action === "sync_product_images") { const g = needPerm("bot.data_sources"); if (g) return g;
      const r = await syncProductImages(sb);
      return json({ success: !r.storeError, ...r, message: r.storeError || (r.configured ? `Đã đồng bộ ${r.stored} sản phẩm (${r.withImage} có ảnh) sang kho ảnh riêng` : `Cào được ${r.total} sản phẩm, ${r.withImage} có link ảnh. Chưa nối kho ảnh riêng nên chưa lưu`) });
    }
    if (action === "embed_product_images") { const g = needPerm("bot.data_sources"); if (g) return g;
      const r = await backfillEmbeddings(sb, Number(body.limit)||16);
      return json({ success: !r.quota, ...r });
    }
    if (action === "personal_channel_save") {
      const g = needPerm("bot.connect"); if (g) return g;
      const cfg = sanitizePersonalChannelConfig(body.config || {});
      await setSecret(sb, "zalo_personal_channel_config", JSON.stringify(cfg));
      return json({ success: true, personalChannel: { enabled: cfg.enabled, mode: cfg.mode, secretConfigured: !!(await getSecret(sb,"zalo_personal_listener_secret")), userMap: cfg.userMap, groupMap: cfg.groupMap, interjectEnabled: cfg.interjectEnabled, interjectPerHour: cfg.interjectPerHour }, message: cfg.enabled ? (cfg.mode==="personal" ? "Đã bật kênh acc phụ và chuyển báo cáo/tin chủ động qua acc phụ (bot chính thức ngừng gửi)." : "Đã bật kênh acc phụ, báo cáo vẫn gửi bằng bot chính thức.") : "Đã tắt kênh acc phụ." });
    }
    if (action === "personal_channel_rotate_secret") {
      const g = needPerm("bot.connect"); if (g) return g;
      const bytes = new Uint8Array(32); crypto.getRandomValues(bytes);
      const secret = [...bytes].map((b)=>b.toString(16).padStart(2,"0")).join("");
      await setSecret(sb, "zalo_personal_listener_secret", secret);
      // Khoa chi tra ve dung lan nay de Vinh dan vao .env may listener.
      return json({ success: true, secret, message: "Đã tạo khóa listener mới. Dán vào FORWARD_SECRET trong .env của listener rồi chạy lại; khóa cũ hết hiệu lực ngay." });
    }
    if (action === "save_telegram_enabled") { const g = needPerm("bot.telegram"); if (g) return g; await setSecret(sb, "telegram_bot_enabled", body.enabled ? "on" : "off"); return json({ success: true }); }
    if (action === "save_ai_keys") { const g = needPerm("bot.ai_keys"); if (g) return g;
      if (body.geminiKey) await setSecret(sb, "gemini_api_key", String(body.geminiKey).trim());
      if (body.groqKey) await setSecret(sb, "groq_api_key", String(body.groqKey).trim());
      if (body.deepseekKey) await setSecret(sb, "deepseek_api_key", String(body.deepseekKey).trim());
      return json({ success: true, message: "Đã lưu khóa AI" });
    }
    if (action === "save_swearing") { const g = needPerm("bot.ai_config"); if (g) return g; await setSecret(sb, "zalo_ai_swearing", ["off","vui","matday"].includes(body.mode) ? body.mode : "off"); return json({ success: true }); }
    if (action === "save_offtopic") { const g = needPerm("bot.ai_config"); if (g) return g; await setSecret(sb, "zalo_ai_offtopic", body.mode === "on" ? "on" : "off"); return json({ success: true }); }
    if (action === "reset_group") { const g = needPerm("bot.connect"); if (g) return g; await setSecret(sb, "zalo_group_pending", "1"); return json({ success: true }); }
    if (action === "scandal_assign_start") { const g = needPerm("bot.connect"); if (g) return g; await setSecret(sb, "zalo_scandal_pending", JSON.stringify({ expiresAt: Date.now()+10*60*1000, by: userData.user.email })); return json({ success: true, message: "Đang chờ gán nhóm phốt: nhắc tên bot trong nhóm đích trong vòng 10 phút (chỉ chủ bot/người được cấp quyền)." }); }
    if (action === "scandal_assign_cancel") { const g = needPerm("bot.connect"); if (g) return g; await setSecret(sb, "zalo_scandal_pending", ""); return json({ success: true, message: "Đã hủy chờ gán nhóm phốt" }); }
    if (action === "scandal_unassign") { const g = needPerm("bot.connect"); if (g) return g; await setSecret(sb, "zalo_scandal_group_chat_id", ""); await setSecret(sb, "zalo_scandal_group_name", ""); return json({ success: true, message: "Đã gỡ nhóm phốt, cảnh báo sẽ chờ gán nhóm mới, không gửi vào nhóm mặc định" }); }
    if (action === "reset_owner") { const g = needPerm("bot.reset_owner"); if (g) return g; await setSecret(sb, "zalo_owner_id", ""); return json({ success: true }); }
    if (action === "save_token") { const g = needPerm("bot.connect"); if (g) return g;
      const token = String(body.token || "").trim();
      if (!/^\d+:.+/.test(token)) return json({ success: false, message: "Mã bot không đúng dạng" }, 400);
      const r = await fetch(`https://bot-api.zaloplatforms.com/bot${token}/getMe`); const d = await r.json().catch(()=>({}));
      if (!r.ok || d.ok === false) return json({ success: false, message: "Zalo không nhận mã bot này" }, 400);
      await setSecret(sb, "zalo_bot_token", token);
      let secret = await getSecret(sb, "zalo_webhook_secret");
      if (!secret) { secret = crypto.randomUUID().replaceAll("-",""); await setSecret(sb, "zalo_webhook_secret", secret); }
      const url = `${Deno.env.get("SUPABASE_URL")}/functions/v1/zalo-notify`;
      const wr = await fetch(`https://bot-api.zaloplatforms.com/bot${token}/setWebhook`, { method:"POST", headers:{"Content-Type":"application/json"}, body: JSON.stringify({ url, secret_token: secret }) });
      const wd = await wr.json().catch(()=>({}));
      return json({ success: true, message: "Đã lưu mã bot và đăng ký nhận tin từ Zalo", webhookOk: wr.ok && wd.ok !== false, botName: d.result?.name || d.result?.username || "" });
    }
    if (action === "test") { const g = needPerm("bot.connect"); if (g) return g;
      const token = await getSecret(sb,"zalo_bot_token"); const chatId = await getSecret(sb,"zalo_group_chat_id");
      if (!token) return json({ success:false, message:"Chưa cài mã bot" },400);
      if (!chatId) return json({ success:false, message:"Chưa ghi mã nhóm. Mời bot vào nhóm rồi nhắc tên bot trong nhóm." },400);
      await sendZalo(token, chatId, "Bot WMS đã kết nối. Thông báo đơn sẽ gửi vào nhóm này.");
      return json({ success:true, message:"Đã gửi tin thử vào nhóm" });
    }
    if (action === "muse_queue_list" || action === "muse_queue_done" || action === "muse_queue_fail") {
      if (!isOwnerReq) return json({ success: false, message: "Hàng chờ Muse chỉ Owner dùng được" }, 403);
      let queue: any[] = [];
      try { queue = JSON.parse((await getSecret(sb, "zalo_muse_queue")) || "[]"); if (!Array.isArray(queue)) queue = []; } catch { queue = []; }
      if (action === "muse_queue_list") return json({ success: true, pending: queue.filter((q:any) => q.status === "pending" || q.status === "confirmed") });
      const item = queue.find((q:any) => String(q.id) === String(body.id || ""));
      if (!item) return json({ success: false, message: "Không tìm thấy yêu cầu trong hàng chờ" }, 404);
      if (item.status !== "pending" && item.status !== "confirmed") return json({ success: false, message: "Yêu cầu này đã xử lý rồi" }, 409);
      const replyText = String(body.replyText || "").trim();
      if (replyText) {
        const token = await getSecret(sb, "zalo_bot_token");
        if (!token) return json({ success: false, message: "Chưa cài mã bot" }, 400);
        await sendZalo(token, String(item.chatId), item.code && !replyText.includes(item.code) ? `[${item.code}] ${replyText}` : replyText);
      }
      await setSecret(sb, "zalo_muse_queue", JSON.stringify(queue.filter((q:any) => String(q.id) !== String(item.id))));
      return json({ success: true, item });
    }
    if (action === "reports_get") { const g = needView(); if (g) return g;
      const store = await getReportStore(sb);
      const pcCfg = await getPersonalCfg(sb);
      let knownUsers:any={}; try{ knownUsers=JSON.parse((await getSecret(sb,"zalo_users"))||"{}"); }catch{}
      return json({ success: true, reports: store.reports, pendingAssign: store.pendingAssign, catalog: METRIC_CATALOG, sources: REPORT_SOURCES,
        mentionCandidates: mentionCandidates(pcCfg,knownUsers), maxReportMentions: MAX_REPORT_MENTIONS,
        personalMode: pcCfg.enabled&&pcCfg.mode==="personal" });
    }
    if (action === "reports_save") { const g = needPerm("bot.reports"); if (g) return g;
      if(Array.isArray(body.reports)) body.reports.forEach((r:any)=>{ if(r) r.template=stripPackedNotShippedListFromTemplate(r.template); });
      const err = validateReports(body.reports);
      if (err) return json({ success: false, message: err }, 400);
      if ((body.reports || []).some((r:any) => (r.metrics||[]).some((m:any)=>m.key==="revenue_today")) && userData.user.email !== OWNER) return json({ success:false, message:"Chỉ số doanh số hôm nay chỉ Owner bật được" }, 403);
      const store = await getReportStore(sb);
      const oldById: Record<string,any> = {}; store.reports.forEach((r:any)=>oldById[String(r.id)]=r);
      store.reports = body.reports.map((r:any)=>({ ...r, mentionUserIds: sanitizeReportMentionIds(r.mentionUserIds), groupChatId: oldById[String(r.id)]?.groupChatId ?? r.groupChatId ?? "", groupName: oldById[String(r.id)]?.groupName ?? r.groupName ?? "", lastRunAt: oldById[String(r.id)]?.lastRunAt || "", lastRunStatus: oldById[String(r.id)]?.lastRunStatus || "" }));
      await saveReportStore(sb, store);
      return json({ success: true, reports: store.reports });
    }
    if (action === "reports_preview") { const g = needPerm("bot.reports"); if (g) return g;
      if(body.report) body.report.template=stripPackedNotShippedListFromTemplate(body.report.template);
      const err = validateReports([body.report]);
      if (err) return json({ success: false, message: err }, 400);
      if ((body.report?.metrics||[]).some((m:any)=>m.key==="revenue_today") && userData.user.email !== OWNER) return json({ success:false, message:"Chỉ số doanh số hôm nay chỉ Owner xem được" }, 403);
      const { text, allEmpty } = await renderReport(sb, body.report);
      return json({ success: true, text, allEmpty });
    }
    if (action === "reports_send_test") { const g = needPerm("bot.reports"); if (g) return g;
      const store = await getReportStore(sb);
      const r = store.reports.find((x:any)=>String(x.id)===String(body.id||"")) || body.report;
      if (!r) return json({ success:false, message:"Không tìm thấy báo cáo" },404);
      r.template=stripPackedNotShippedListFromTemplate(r.template);
      const err = validateReports([r]); if (err) return json({ success:false, message:err },400);
      if ((r.metrics||[]).some((m:any)=>m.key==="revenue_today") && userData.user.email !== OWNER) return json({ success:false, message:"Chỉ số doanh số hôm nay chỉ Owner gửi thử được" }, 403);
      const token = await getSecret(sb,"zalo_bot_token"); const chatId = r.groupChatId || await getSecret(sb,"zalo_group_chat_id");
      const pcCfg = await getPersonalCfg(sb);
      const personalMode = pcCfg.enabled&&pcCfg.mode==="personal";
      if (!token&&!personalMode) return json({ success:false, message:"Chưa cài mã bot" },400);
      if (!chatId) return json({ success:false, message:"Báo cáo chưa gán nhóm và chưa có nhóm mặc định" },400);
      const rendered = await renderReport(sb, r);
      const {mentions:testTags,skipped:testSkipped}=await reportMentions(sb,pcCfg,r);
      if(personalMode) await enqueuePersonalText(sb,chatId,"[Tin thử] "+withReportExcelHint(rendered.text,rendered.details),"scheduled-report-test",newOutboxId("report-test"),testTags);
      else await sendChunked(token, chatId, plainMentionPrefix(testTags) + "[Tin thử] " + withReportExcelHint(rendered.text,rendered.details));
      await saveReportDetailContext(sb,chatId,r.id,r.name,rendered.details,true);
      if(rendered.returnContext) await saveReturnReportContext(sb,chatId,{...rendered.returnContext,reportId:r.id});
      return json({ success:true, message:(personalMode?"Đã xếp tin thử qua acc phụ vào nhóm của báo cáo":"Đã gửi tin thử vào nhóm của báo cáo")+(testTags.length?`, tag ${testTags.length} người`:"")+(testSkipped.length?`; ${testSkipped.length} người chưa map uid acc phụ nên bị bỏ qua`:"") });
    }
    if (action === "reports_assign_start") { const g = needPerm("bot.reports"); if (g) return g;
      const ids = (body.ids||[]).map(String).filter(Boolean);
      if (!ids.length) return json({ success:false, message:"Tick chọn ít nhất một báo cáo trước" },400);
      const store = await getReportStore(sb);
      const names = store.reports.filter((r:any)=>ids.includes(String(r.id))).map((r:any)=>r.name);
      if (!names.length) return json({ success:false, message:"Không tìm thấy báo cáo đã chọn" },404);
      store.pendingAssign = { reportIds: ids, expiresAt: Date.now()+10*60*1000, by: userData.user.email };
      await saveReportStore(sb, store);
      return json({ success:true, message:`Đang chờ gán nhóm cho ${names.length} báo cáo: ${names.join(", ")}. Nhắc tên bot trong nhóm đích trong vòng 10 phút (chỉ chủ bot/người được cấp quyền tag mới nhận).`, pendingAssign: store.pendingAssign });
    }
    if (action === "reports_assign_cancel") { const g = needPerm("bot.reports"); if (g) return g; const store=await getReportStore(sb); store.pendingAssign=null; await saveReportStore(sb,store); return json({ success:true, message:"Đã hủy chờ gán nhóm" }); }
    if (action === "reports_unassign") { const g = needPerm("bot.reports"); if (g) return g; const store=await getReportStore(sb); const r=store.reports.find((x:any)=>String(x.id)===String(body.id||"")); if(!r) return json({success:false,message:"Không tìm thấy báo cáo"},404); r.groupChatId=""; r.groupName=""; await saveReportStore(sb,store); return json({ success:true, reports: store.reports, message:"Đã gỡ gán, báo cáo quay về nhóm mặc định" }); }
    if (action === "bot_db_status") { const g = needView(); if (g) return g;
      return json({ success:true, ...(await botDbStatus(sb)) });
    }
    if (action === "bot_db_migrate") { const g = needPerm("bot.data_sources"); if (g) return g;
      try { return json({ success:true, ...(await botDbMigrate(sb)) }); }
      catch(e){ return json({ success:false, message:String((e as Error).message||e) },400); }
    }
    if (action === "bot_db_clear_old") { const g = needPerm("bot.data_sources"); if (g) return g;
      try { const r=await botDbClearOld(sb); return json({ success:true, ...r, message:"Đã clear dữ liệu bot cũ ở DB chính sau khi đối chiếu DB-BOT" }); }
      catch(e){ return json({ success:false, message:String((e as Error).message||e) },400); }
    }
    if (action === "bot_db_rollback") { const g = needPerm("bot.data_sources"); if (g) return g;
      try { const r=await botDbRollback(sb); return json({ success:true, ...r, message:"Đã sao chép ngược và quay lui về DB chính" }); }
      catch(e){ return json({ success:false, message:String((e as Error).message||e) },400); }
    }

    if (action === "static_data") {
      const table=String(body.table||""); const op=String(body.op||"select");
      if(!STATIC_TABLES.includes(table)) return json({success:false,message:"Bảng dữ liệu tĩnh không được phép"},400);
      if(!["select","insert","update","delete","upsert"].includes(op)) return json({success:false,message:"Thao tác không được phép"},400);
      if(op!=="select" && !(isOwnerReq||hasPerm("kpi.manage")||hasPerm("kpi.enter")||hasPerm("config.edit"))) return denyPerm("kpi.manage/kpi.enter");
      const filters=Array.isArray(body.filters)?body.filters:[];
      const validCol=(c:any)=>/^[a-z_][a-z0-9_]*$/.test(String(c||""));
      const applyFilters=(q:any)=>{
        for(const f of filters){
          if(f?.op==="or"){
            const v=String(f.value||"");
            if(!/^[a-z0-9_.,=À-ỹ ()-]+$/u.test(v)||v.length>300) throw new Error("Bộ lọc or không hợp lệ");
            q=q.or(v); continue;
          }
          if(!validCol(f?.column)) throw new Error("Cột lọc không hợp lệ");
          if(f.op==="eq") q=q.eq(f.column,f.value);
          else if(f.op==="neq") q=q.neq(f.column,f.value);
          else if(f.op==="gte") q=q.gte(f.column,f.value);
          else if(f.op==="lte") q=q.lte(f.column,f.value);
          else if(f.op==="in") q=q.in(f.column,Array.isArray(f.value)?f.value.slice(0,200):[]);
          else if(f.op==="not"&&f.operator==="eq") q=q.not(f.column,"eq",f.value);
          else throw new Error("Bộ lọc không được phép");
        }
        return q;
      };
      try{
        let q:any;
        if(op==="select"){
          const columns=String(body.columns||"*");
          if(!/^[a-z0-9_,()* ]+$/i.test(columns)||columns.length>300) return json({success:false,message:"Cột đọc không hợp lệ"},400);
          q=applyFilters(sb.from(table).select(columns));
          for(const o of (Array.isArray(body.orders)?body.orders:[]).slice(0,4)){ if(!validCol(o?.column)) throw new Error("Cột sắp xếp không hợp lệ"); q=q.order(o.column,{ascending:o.ascending!==false}); }
          if(Array.isArray(body.range)&&body.range.length===2) q=q.range(Math.max(0,Number(body.range[0])||0),Math.min(4999,Number(body.range[1])||0));
          else q=q.limit(Math.min(5000,Math.max(1,Number(body.limit)||5000)));
        }else if(op==="insert"||op==="upsert"){
          const rows=Array.isArray(body.rows)?body.rows.slice(0,500):[];
          if(!rows.length) return json({success:false,message:"Không có dữ liệu để lưu"},400);
          const onConflict=String(body.onConflict||"").replace(/\s/g,"");
          if(onConflict&&!/^[a-z_,]+$/.test(onConflict)) return json({success:false,message:"Khóa trùng không hợp lệ"},400);
          q=op==="insert"?sb.from(table).insert(rows):sb.from(table).upsert(rows,onConflict?{onConflict}:undefined);
        }else{
          if(!filters.length) return json({success:false,message:"Thiếu điều kiện sửa/xóa"},400);
          q=op==="update"?sb.from(table).update(body.values||{}):sb.from(table).delete();
          q=applyFilters(q);
        }
        const {data,error}=await q;
        if(error) return json({success:false,message:error.message},400);
        return json({success:true,data:data??null,source:sb.__active?.has("kpi")?"bot":"main"});
      }catch(e){ return json({success:false,message:String((e as Error).message||e)},400); }
    }
    if (action === "scheduled_commands_list") { const g = needView(); if (g) return g;
      const { data, error } = await sb.from("scheduled_commands").select("id,command,run_at,status,result,last_error,created_by,finished_at,created_at").order("run_at",{ascending:false}).limit(100);
      if (error) return json({ success:false, message:"Chưa có bảng lịch lệnh, chạy migration 20261220_scheduled_commands.sql trước" },500);
      return json({ success:true, commands: SCHEDULED_COMMANDS, items: data||[] });
    }
    if (action === "scheduled_commands_create") { const g = needPerm("bot.reports"); if (g) return g;
      const command=String(body.command||""); const runAt=new Date(String(body.runAt||""));
      if(!SCHEDULED_COMMANDS[command]) return json({success:false,message:"Lệnh không nằm trong danh sách có sẵn"},400);
      if(isNaN(runAt.getTime())) return json({success:false,message:"Ngày giờ chạy không hợp lệ"},400);
      if(runAt.getTime()<Date.now()-60000) return json({success:false,message:"Giờ chạy đã qua, chọn giờ trong tương lai"},400);
      const { data, error } = await sb.from("scheduled_commands").insert({command,run_at:runAt.toISOString(),created_by:userData.user.email||null}).select("id,command,run_at,status,created_by,created_at").single();
      if(error) return json({success:false,message:error.message},500);
      return json({success:true,item:data,message:`Đã đặt lịch ${SCHEDULED_COMMANDS[command]}`});
    }
    if (action === "scheduled_commands_cancel") { const g = needPerm("bot.reports"); if (g) return g;
      const { data, error } = await sb.from("scheduled_commands").update({status:"cancelled",finished_at:new Date().toISOString()}).eq("id",String(body.id||"")).eq("status","pending").select("id");
      if(error) return json({success:false,message:error.message},500);
      if(!data?.length) return json({success:false,message:"Lịch không còn ở trạng thái chờ, không hủy được"},400);
      return json({success:true,message:"Đã hủy lịch lệnh"});
    }
    // --- Quan tri bot tren mobile (27/12/2026): block, hang cho gui,
    // nhat ky hoi dap. Gate rieng tung action nhu cac action cu; Owner
    // luon qua duoc nho hasPerm. Logic thuan o mobile-bot-admin.ts.
    if (action === "set_block") { const g = needPerm("bot.permissions"); if (g) return g;
      const zaloId = String(body.zaloId ?? "").trim();
      if (!zaloId) return json({ success:false, message:"Thiếu mã người dùng Zalo (zaloId)" },400);
      if (typeof body.blocked !== "boolean") return json({ success:false, message:"blocked phải là true hoặc false" },400);
      if (body.blocked && zaloId === (await getSecret(sb,"zalo_owner_id"))) return json({ success:false, message:"Không block được chủ bot" },400);
      const list = applySetBlock(parseBlockedList(await getSecret(sb,"zalo_blocked")), zaloId, body.blocked);
      await setSecret(sb, "zalo_blocked", JSON.stringify(list));
      const users = JSON.parse((await getSecret(sb,"zalo_users")) || "{}");
      return json({ success:true, zaloId, blocked: body.blocked, blockedUsers: blockedUsersWithNames(list, users), message: body.blocked ? "Đã block" : "Đã unblock" });
    }
    if (action === "queue_list") { const g = needPerm("bot.connect"); if (g) return g;
      const limit = clampAdminLimit(body.limit);
      const statusFilter = QUEUE_STATUSES.includes(body.status) ? String(body.status) : "";
      if (body.status && !statusFilter) return json({ success:false, message:`Trạng thái hàng chờ không hợp lệ: ${body.status}` },400);
      const items:any[] = []; const sourceErrors:any[] = []; let okSources = 0;
      for (const { dbSource, client } of queueClients(sb)) {
        try {
          let q = client.from("zalo_send_queue").select("*").order("created_at",{ascending:false}).limit(limit);
          if (statusFilter) q = q.eq("status", statusFilter);
          const { data, error } = await q;
          if (error) throw error;
          okSources++;
          items.push(...(data||[]).map((r:any)=>sanitizeQueueRow(r, dbSource)));
        } catch (e) { sourceErrors.push({ dbSource, message: String((e as Error).message || e) }); }
      }
      if (!okSources) return json({ success:false, message:"Không đọc được hàng chờ gửi: " + sourceErrors.map((x:any)=>`${x.dbSource}: ${x.message}`).join("; ") },500);
      items.sort((a:any,b:any)=>String(b.createdAt||"").localeCompare(String(a.createdAt||"")));
      return json({ success:true, items: items.slice(0, limit), limit, ...(sourceErrors.length ? { sourceErrors } : {}) });
    }
    if (action === "queue_retry" || action === "queue_cancel") { const g = needPerm("bot.connect"); if (g) return g;
      const id = String(body.id || "").trim();
      if (!id) return json({ success:false, message:"Thiếu mã tin trong hàng chờ (id)" },400);
      let found:any = null;
      for (const { dbSource, client } of queueClients(sb)) {
        const { data, error } = await client.from("zalo_send_queue").select("*").eq("id", id).maybeSingle();
        if (!error && data) { found = { dbSource, client, row: data }; break; }
      }
      if (!found) return json({ success:false, message:"Không tìm thấy tin trong hàng chờ" },404);
      const isRetry = action === "queue_retry";
      const allowedFrom = isRetry ? QUEUE_RETRY_FROM : QUEUE_CANCEL_FROM;
      const canAct = isRetry ? canRetryQueue(found.row.status) : canCancelQueue(found.row.status);
      if (!canAct) return json({ success:false, message:`Tin đang ở trạng thái ${found.row.status}, không ${isRetry ? "gửi lại" : "hủy"} được (chỉ ${allowedFrom.join("/")})` },409);
      // Dieu kien trang thai ngay trong update: tin vua chuyen sending/
      // sent giua luc doc va ghi thi 0 dong, khong dung vao tin da gui.
      const patch = isRetry ? queueRetryPatch(new Date()) : queueCancelPatch(userData.user.email, new Date());
      const { data, error } = await found.client.from("zalo_send_queue").update(patch).eq("id", id).in("status", allowedFrom).select("*");
      if (error) return json({ success:false, message:String(error.message || error) },500);
      if (!data?.length) return json({ success:false, message:"Tin vừa đổi trạng thái, tải lại hàng chờ rồi thử lại" },409);
      return json({ success:true, item: sanitizeQueueRow(data[0], found.dbSource), message: isRetry ? "Đã đưa tin về hàng chờ gửi ngay" : "Đã hủy tin trong hàng chờ" });
    }
    if (action === "qa_log_list") {
      if (!(isOwnerReq || hasPerm("admin.zalo_bot") || hasPerm("bot.ai_config"))) return denyPerm("admin.zalo_bot/bot.ai_config");
      const limit = clampAdminLimit(body.limit);
      const main = sb?.__main || sb;
      const botClient = sb?.__bot || (await botDbClient(sb))?.bot || null;
      // DB-BOT truoc khi nhom qa da chuyen, khong thi DB chinh truoc;
      // ben con lai la fallback/doi soat, mergeQaRows khu trung ban sao.
      const clients:any[] = (botClient && sb?.__active?.has("qa"))
        ? [{dbSource:"bot",client:botClient},{dbSource:"main",client:main}]
        : [{dbSource:"main",client:main}, ...(botClient ? [{dbSource:"bot",client:botClient}] : [])];
      const entries:any[] = []; const sourceErrors:any[] = []; let okSources = 0;
      for (const { dbSource, client } of clients) {
        try {
          const { data, error } = await client.from("zalo_qa_log").select("*").order("created_at",{ascending:false}).limit(limit);
          if (error) throw error;
          okSources++;
          entries.push(...(data||[]).map((row:any)=>({ row, dbSource })));
        } catch (e) { sourceErrors.push({ dbSource, message: String((e as Error).message || e) }); }
      }
      if (!okSources) return json({ success:false, message:"Không đọc được nhật ký hỏi đáp: " + sourceErrors.map((x:any)=>`${x.dbSource}: ${x.message}`).join("; ") },500);
      return json({ success:true, items: mergeQaRows(entries, limit), limit, ...(sourceErrors.length ? { sourceErrors } : {}) });
    }
    if (action === "send_report") { const g = needPerm("bot.reports"); if (g) return g; return json({ success:true, ...(await report(sb, body.type)) }); }
    { const g = needView(); if (g) return g; }
    return json({ success:false, message:"Hành động không hợp lệ" },400);
  } catch (e) { return json({ success:false, message: String((e as Error).message || e) }, 500); }
}

// Cong vao duy nhat. Action personal_message (listener acc phu) duoc
// xac thuc bang khoa rieng, map danh tinh phia server, roi chay dung
// dispatcher webhook hien tai trong vung thu cau tra loi: bot chinh
// thuc khong gui gi, listener nhan replies de gui bang acc phu.
// Bao cao lich/hang doi/gan nhom khong kich hoat tu kenh nay vi chi
// di qua nhanh webhook va cac khoi gan nhom da chan isPersonal.
serve(async (req) => {
  if (req.method !== "POST") return handleRequest(req);
  let peek: any = {};
  try { peek = await req.clone().json(); } catch { return handleRequest(req); }
  const personalActions = ["personal_message", "personal_outbox_poll", "personal_outbox_ack"];
  if (!personalActions.includes(peek?.action)) return handleRequest(req);
  try {
    const sb = await routedClient(admin());
    const cfg = sanitizePersonalChannelConfig(await getSecret(sb, "zalo_personal_channel_config"));
    const secret = await getSecret(sb, "zalo_personal_listener_secret");
    const given = req.headers.get("x-personal-listener-secret") || "";
    if (!secret || !timingSafeEqualStr(given, secret)) return json({ success: false, error: "unauthorized" }, 401);

    // Hang doi gui chu dong: listener poll nhan muc, gui bang acc
    // phu, ack lai. Chi phat khi kenh bat (mode personal moi co muc).
    if (peek.action === "personal_outbox_poll") {
      if (!cfg.enabled) return json({ success: true, items: [] });
      const items = sanitizePersonalOutbox(await getSecret(sb, "zalo_personal_outbox"));
      const { items: next, claimed } = claimPersonalOutbox(items, Number(peek.limit) || 10);
      if (claimed.length) await setSecret(sb, "zalo_personal_outbox", JSON.stringify(next));
      return json({ success: true, items: claimed });
    }
    if (peek.action === "personal_outbox_ack") {
      const items = sanitizePersonalOutbox(await getSecret(sb, "zalo_personal_outbox"));
      const next = ackPersonalOutbox(items, Array.isArray(peek.acks) ? peek.acks : []);
      await setSecret(sb, "zalo_personal_outbox", JSON.stringify(next));
      return json({ success: true });
    }

    const token = await getSecret(sb, "zalo_bot_token");
    const mapped = buildPersonalWebhookBody(cfg, peek, token ? token.split(":")[0] : "");
    if (!mapped.ok) return json({ success: false, error: mapped.error }, mapped.status);
    // Luat 31/12/2026: chi tag/reply moi tra loi. Listener cu gui ung
    // vien tu chen thi im lang, khong chen vao cuoc tro chuyen.
    if (peek?.interjectCandidate === true) {
      return json({ success: true, replies: [], skipped: "interject_disabled", interjected: false });
    }
    const webhookSecret = await getSecret(sb, "zalo_webhook_secret");
    const inner = new Request(req.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(webhookSecret ? { "x-bot-api-secret-token": webhookSecret } : {}) },
      body: JSON.stringify(mapped.body),
    });
    // Trả lời ai trong nhóm thì tag người đó (Vinh 31/12/2026). DM
    // không tag. Tên ưu tiên tên Zalo listener nghe được, thiếu thì
    // lấy sổ zalo_users theo mã người đã map.
    let askerMentions: any[] = [];
    if (peek?.channel === "group" && peek?.personalUid) {
      let askerName = String(peek?.senderName || "").trim();
      if (!askerName) {
        try { const users = JSON.parse((await getSecret(sb, "zalo_users")) || "{}"); askerName = String(users[cfg.userMap[String(peek.personalUid)]] || "").trim(); } catch {}
      }
      if (askerName) askerMentions = [{ uid: String(peek.personalUid), name: askerName }];
    }
    const { result, replies } = await runWithReplyCapture(() => handleRequest(inner), {
      mentions: askerMentions,
      mentionChatId: String(mapped.body?.message?.chat?.id || ""),
    });
    const innerBody = await result.clone().json().catch(() => ({}));
    return json({ success: true, replies, skipped: innerBody?.skipped || null, maintenance: innerBody?.maintenance === true, interjected: false });
  } catch (e) {
    return json({ success: false, error: "personal_channel_error" }, 500);
  }
});
