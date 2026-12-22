export const UNPACKED_REASONS = [
  { code: 'lech_kho', label: 'Lệch kho' },
  { code: 'ban_dang_xu_ly', label: 'Bẩn đang xử lý' },
  { code: 'ban_khong_xu_ly_duoc', label: 'Bẩn không xử lý được' },
  { code: 'loi_tra_ve_xuong', label: 'Lỗi trả về xưởng' },
  { code: 'dang_dong_goi', label: 'Đang đóng gói' },
  { code: 'khong_dong_kip', label: 'Không đóng kịp' },
  { code: 'chua_kcs_xong', label: 'Chưa KCS xong' },
  { code: 'mat_don', label: 'Mất đơn' },
];
export const UNPACKED_REASON_CODES = UNPACKED_REASONS.map((r) => r.code);
export const PACKED_OR_DONE_STATUS = [40, 43, 59, 60, 61, 71, 72, 74];
export const CANCELLED_STATUS = [58, 63, 64];
export const isUnpackedReturnOrder = (order) => {
  const status = Number(order?.status);
  return !PACKED_OR_DONE_STATUS.includes(status) && !CANCELLED_STATUS.includes(status);
};
export const reasonLabel = (code) => UNPACKED_REASONS.find((r) => r.code === code)?.label || '';
export function unpackedReasonBreakdown(orders = [], reasonRows = []) {
  const currentIds = new Set((orders || []).map((o) => String(o.id)));
  const byOrder = new Map();
  for (const row of reasonRows || []) {
    const id = String(row?.order_id ?? '');
    if (currentIds.has(id) && UNPACKED_REASON_CODES.includes(row?.reason_code)) byOrder.set(id, row);
  }
  const counts = Object.fromEntries(UNPACKED_REASONS.map((r) => [r.code, 0]));
  for (const row of byOrder.values()) counts[row.reason_code] += 1;
  const filled = byOrder.size;
  const total = currentIds.size;
  return { total, filled, unfilled: Math.max(0, total - filled), counts, byOrder };
}
export function formatUnpackedReasonLines(breakdown, indent = '  + ') {
  const lines = UNPACKED_REASONS
    .filter((r) => breakdown.counts[r.code] > 0)
    .map((r) => `${indent}${r.label}: ${breakdown.counts[r.code]}`);
  if (breakdown.unfilled > 0) lines.push(`${indent}Chưa điền lý do: ${breakdown.unfilled}`);
  return lines;
}
export const vnDateKey = (date = new Date()) => {
  const vn = new Date(date.getTime() + 7 * 3600 * 1000);
  return `${vn.getUTCFullYear()}-${String(vn.getUTCMonth() + 1).padStart(2, '0')}-${String(vn.getUTCDate()).padStart(2, '0')}`;
};
export const isAfterVn1630 = (date = new Date()) => {
  const vn = new Date(date.getTime() + 7 * 3600 * 1000);
  return vn.getUTCHours() > 16 || (vn.getUTCHours() === 16 && vn.getUTCMinutes() >= 30);
};
export function matchesUnpackedSearch(order, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [order?.id, order?.ecom_order_id, order?.carrier_code]
    .some((v) => String(v || '').toLowerCase().includes(q))
    || (order?.order_products || []).some((p) =>
      String(p.product_name || '').toLowerCase().includes(q)
      || String(p.product_code || '').toLowerCase().includes(q));
}
