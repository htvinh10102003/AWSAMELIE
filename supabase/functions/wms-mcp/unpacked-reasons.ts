export const UNPACKED_REASONS = [
  { code: "lech_kho", label: "Lệch kho" },
  { code: "ban_dang_xu_ly", label: "Bẩn đang xử lý" },
  { code: "ban_khong_xu_ly_duoc", label: "Bẩn không xử lý được" },
  { code: "loi_tra_ve_xuong", label: "Lỗi trả về xưởng" },
  { code: "dang_dong_goi", label: "Đang đóng gói" },
  { code: "khong_dong_kip", label: "Không đóng kịp" },
  { code: "chua_kcs_xong", label: "Chưa KCS xong" },
  { code: "mat_don", label: "Mất đơn" },
] as const;
export const UNPACKED_REASON_CODES = UNPACKED_REASONS.map((r) => r.code) as string[];
export const isUnpackedReturnOrder = (order: any) =>
  ![40,43,59,60,61,71,72,74,58,63,64].includes(Number(order?.status));
export function unpackedReasonBreakdown(orders: any[] = [], reasonRows: any[] = []) {
  const currentIds = new Set((orders || []).map((o) => String(o.id)));
  const byOrder = new Map<string, any>();
  for (const row of reasonRows || []) {
    const id = String(row?.order_id ?? "");
    if (currentIds.has(id) && UNPACKED_REASON_CODES.includes(row?.reason_code)) byOrder.set(id, row);
  }
  const counts: Record<string, number> = Object.fromEntries(UNPACKED_REASONS.map((r) => [r.code, 0]));
  for (const row of byOrder.values()) counts[row.reason_code] += 1;
  const filled = byOrder.size;
  const total = currentIds.size;
  return { total, filled, unfilled: Math.max(0, total - filled), counts, byOrder };
}
export function formatUnpackedReasonLines(breakdown: any, indent = "  + ") {
  const lines = UNPACKED_REASONS
    .filter((r) => breakdown.counts[r.code] > 0)
    .map((r) => `${indent}${r.label}: ${breakdown.counts[r.code]}`);
  if (breakdown.unfilled > 0) lines.push(`${indent}Chưa điền lý do: ${breakdown.unfilled}`);
  return lines;
}
export async function fetchUnpackedReasonBreakdown(sb: any, orders: any[], dateKey: string) {
  const current = (orders || []).filter(isUnpackedReturnOrder);
  let rows: any[] = [];
  try {
    const { data, error } = await sb.from("order_unpacked_reasons")
      .select("order_id,reason_code").eq("operation_date", dateKey);
    if (error) throw error;
    rows = data || [];
  } catch {
    // Migration chưa chạy: báo cáo vẫn gửi, toàn bộ tập hiện tại là chưa điền.
    rows = [];
  }
  return unpackedReasonBreakdown(current, rows);
}
