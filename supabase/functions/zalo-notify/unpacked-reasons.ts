export const UNPACKED_REASONS = [
  { code: "lech_kho", label: "Lệch kho", sort_order: 10 },
  { code: "ban_dang_xu_ly", label: "Bẩn đang xử lý", sort_order: 20 },
  { code: "ban_khong_xu_ly_duoc", label: "Bẩn không xử lý được", sort_order: 30 },
  { code: "loi_tra_ve_xuong", label: "Lỗi trả về xưởng", sort_order: 40 },
  { code: "dang_dong_goi", label: "Đang đóng gói", sort_order: 50 },
  { code: "khong_dong_kip", label: "Không đóng kịp", sort_order: 60 },
  { code: "chua_kcs_xong", label: "Chưa KCS xong", sort_order: 70 },
  { code: "mat_don", label: "Mất đơn", sort_order: 80 },
] as const;
export const UNPACKED_REASON_CODES = UNPACKED_REASONS.map((r) => r.code) as string[];
export const isUnpackedReturnOrder = (order: any) =>
  ![40,43,59,60,61,71,72,74,58,63,64].includes(Number(order?.status));
export function unpackedReasonBreakdown(orders: any[] = [], reasonRows: any[] = [], catalog: any[] = [...UNPACKED_REASONS]) {
  const currentIds = new Set((orders || []).map((o) => String(o.id)));
  const byOrder = new Map<string, any>();
  for (const row of reasonRows || []) {
    const id = String(row?.order_id ?? "");
    if (currentIds.has(id) && row?.reason_code) byOrder.set(id, row);
  }
  const catalogByCode = new Map((catalog || []).map((r: any) => [r.code, r]));
  const groups = new Map<string, any>();
  for (const row of byOrder.values()) {
    const label = row.reason_label_snapshot || catalogByCode.get(row.reason_code)?.label
      || UNPACKED_REASONS.find((r) => r.code === row.reason_code)?.label || row.reason_code;
    const key = `${row.reason_code}\u0000${label}`;
    const current = groups.get(key) || {
      code: row.reason_code, label, count: 0,
      sortOrder: Number(catalogByCode.get(row.reason_code)?.sort_order ?? 9999),
    };
    current.count += 1;
    groups.set(key, current);
  }
  const reasonCounts = [...groups.values()].sort((a, b) =>
    a.sortOrder - b.sortOrder || a.label.localeCompare(b.label, "vi"));
  const counts: Record<string, number> = {};
  for (const item of reasonCounts) counts[item.code] = (counts[item.code] || 0) + item.count;
  const filled = byOrder.size;
  const total = currentIds.size;
  return { total, filled, unfilled: Math.max(0, total - filled), counts, reasonCounts, byOrder };
}
export function formatUnpackedReasonLines(breakdown: any, indent = "  + ") {
  const lines = (breakdown.reasonCounts || [])
    .filter((r: any) => r.count > 0)
    .map((r: any) => `${indent}${r.label}: ${r.count}`);
  if (breakdown.unfilled > 0) lines.push(`${indent}Chưa điền lý do: ${breakdown.unfilled}`);
  return lines;
}
export async function fetchUnpackedReasonBreakdown(sb: any, orders: any[], dateKey: string) {
  const current = (orders || []).filter(isUnpackedReturnOrder);
  let rows: any[] = [];
  let catalog: any[] = [...UNPACKED_REASONS];
  try {
    const { data, error } = await sb.from("order_unpacked_reasons")
      .select("order_id,reason_code,reason_label_snapshot").eq("operation_date", dateKey);
    if (error) {
      // Catalog migration chưa chạy thì cột snapshot chưa có: đọc bản cũ.
      const fallback = await sb.from("order_unpacked_reasons")
        .select("order_id,reason_code").eq("operation_date", dateKey);
      if (fallback.error) throw fallback.error;
      rows = fallback.data || [];
    } else rows = data || [];
  } catch {
    rows = [];
  }
  try {
    const { data, error } = await sb.from("order_unpacked_reason_catalog")
      .select("code,label,sort_order,is_active")
      .order("sort_order", { ascending: true });
    if (!error && data?.length) catalog = data;
  } catch { /* dùng catalog mặc định */ }
  return unpackedReasonBreakdown(current, rows, catalog);
}
