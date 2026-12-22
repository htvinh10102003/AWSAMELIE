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
export const DEFAULT_UNPACKED_REASONS = UNPACKED_REASONS;
export const reasonLabel = (code, catalog = UNPACKED_REASONS, snapshot = '') =>
  snapshot || (catalog || []).find((r) => r.code === code)?.label
  || UNPACKED_REASONS.find((r) => r.code === code)?.label || code || '';
export function unpackedReasonBreakdown(orders = [], reasonRows = [], catalog = UNPACKED_REASONS) {
  const currentIds = new Set((orders || []).map((o) => String(o.id)));
  const byOrder = new Map();
  for (const row of reasonRows || []) {
    const id = String(row?.order_id ?? '');
    if (currentIds.has(id) && row?.reason_code) byOrder.set(id, row);
  }
  const catalogByCode = new Map((catalog || []).map((r) => [r.code, r]));
  const groups = new Map();
  for (const row of byOrder.values()) {
    const label = reasonLabel(row.reason_code, catalog, row.reason_label_snapshot);
    const key = `${row.reason_code}\u0000${label}`;
    const current = groups.get(key) || {
      code: row.reason_code,
      label,
      count: 0,
      sortOrder: Number(catalogByCode.get(row.reason_code)?.sort_order ?? catalogByCode.get(row.reason_code)?.sortOrder ?? 9999),
    };
    current.count += 1;
    groups.set(key, current);
  }
  const reasonCounts = [...groups.values()].sort((a, b) =>
    a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, 'vi'));
  const counts = {};
  for (const item of reasonCounts) counts[item.code] = (counts[item.code] || 0) + item.count;
  const filled = byOrder.size;
  const total = currentIds.size;
  return { total, filled, unfilled: Math.max(0, total - filled), counts, reasonCounts, byOrder };
}
export function formatUnpackedReasonLines(breakdown, indent = '  + ') {
  const lines = (breakdown.reasonCounts || [])
    .filter((r) => r.count > 0)
    .map((r) => `${indent}${r.label}: ${r.count}`);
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
// Mobile gửi từng lô tuần tự; Edge sync-orders-by-ids tự chạy 8 đơn
// song song trong mỗi lô. Lô 40 đủ nhỏ để tiến độ cập nhật đều trên điện thoại.
export const UNPACKED_WEBHOOK_BATCH_SIZE = 40;

export function chunkUnpackedOrderIds(orderIds = [], batchSize = UNPACKED_WEBHOOK_BATCH_SIZE) {
  const size = Math.max(1, Math.floor(Number(batchSize) || UNPACKED_WEBHOOK_BATCH_SIZE));
  const uniqueIds = [...new Set((orderIds || []).map((id) => String(id ?? '').trim()).filter(Boolean))];
  const batches = [];
  for (let i = 0; i < uniqueIds.length; i += size) batches.push(uniqueIds.slice(i, i + size));
  return batches;
}

export function formatUnpackedWebhookSyncMessage({ total = 0, updated = 0, remaining = 0, errors = 0, notFound = 0 } = {}) {
  const parts = [
    `Đã cập nhật webhook ${updated}/${total} đơn`,
    `còn ${remaining} đơn chưa đóng gói`,
  ];
  if (notFound > 0) parts.push(`${notFound} đơn Nhanh không tìm thấy`);
  if (errors > 0) parts.push(`${errors} đơn lỗi`);
  return `${parts.join(' · ')}.`;
}

export function matchesUnpackedSearch(order, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [order?.id, order?.ecom_order_id, order?.carrier_code]
    .some((v) => String(v || '').toLowerCase().includes(q))
    || (order?.order_products || []).some((p) =>
      String(p.product_name || '').toLowerCase().includes(q)
      || String(p.product_code || '').toLowerCase().includes(q));
}
