import { fetchAll } from "./pagination.ts";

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
export function unpackedReasonLabel(row: any, catalog: any[] = [...UNPACKED_REASONS]) {
  const snapshot = String(row?.reason_label_snapshot || "").trim();
  if (snapshot) return snapshot;
  return (catalog || []).find((r: any) => r.code === row?.reason_code)?.label
    || UNPACKED_REASONS.find((r) => r.code === row?.reason_code)?.label
    || String(row?.reason_code || "").trim();
}
export function printedDateKeyVn(order: any) {
  const raw = String(order?.printed_at || "").trim();
  if (!raw) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const time = new Date(raw).getTime();
  if (!Number.isFinite(time)) return "";
  return new Date(time + 7 * 3600 * 1000).toISOString().slice(0, 10);
}
const reasonRowTime = (row: any) => {
  const updated = new Date(row?.updated_at || "").getTime();
  if (Number.isFinite(updated)) return updated;
  const created = new Date(row?.created_at || "").getTime();
  return Number.isFinite(created) ? created : 0;
};
export function chooseUnpackedReasonLabels(orders: any[] = [], reasonRows: any[] = [], catalog: any[] = [...UNPACKED_REASONS]) {
  const rowsByOrder = new Map<string, any[]>();
  for (const row of reasonRows || []) {
    const id = String(row?.order_id ?? "");
    if (!id || !row?.reason_code) continue;
    const rows = rowsByOrder.get(id) || [];
    rows.push(row);
    rowsByOrder.set(id, rows);
  }
  const labels = new Map<string, string>();
  for (const order of orders || []) {
    const id = String(order?.id ?? "");
    const rows = rowsByOrder.get(id) || [];
    if (!id || !rows.length) continue;
    const printedDate = printedDateKeyVn(order);
    const preferred = printedDate
      ? rows.filter((row) => String(row?.operation_date || "").slice(0, 10) === printedDate)
      : [];
    const candidates = preferred.length ? preferred : rows;
    const chosen = [...candidates].sort((a, b) =>
      String(b?.operation_date || "").slice(0, 10).localeCompare(String(a?.operation_date || "").slice(0, 10))
      || reasonRowTime(b) - reasonRowTime(a))[0];
    const label = unpackedReasonLabel(chosen, catalog);
    if (label) labels.set(id, label);
  }
  return labels;
}
export function appendUnpackedReason(line: string, order: any, labels: Map<string, string>) {
  const label = labels?.get(String(order?.id ?? ""));
  return label ? `${line} | Lý do: ${label}` : line;
}
export async function fetchUnpackedReasonLabels(sb: any, orders: any[] = []) {
  const ids = [...new Set((orders || []).map((o) => String(o?.id ?? "")).filter(Boolean))];
  if (!ids.length) return new Map<string, string>();
  let rows: any[] = [];
  try {
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      // Khoa chinh (operation_date, order_id): phan trang on dinh +
      // doi chieu count exact qua fetchAll, khong cat am tham o 1.000 dong.
      try {
        rows.push(...await fetchAll(sb, "order_unpacked_reasons",
          "operation_date,order_id,reason_code,reason_label_snapshot,created_at,updated_at",
          (q: any) => q.in("order_id", chunk), ["operation_date", "order_id"]));
      } catch {
        // Catalog migration chưa chạy thì cột snapshot chưa có: đọc bản cũ.
        rows.push(...await fetchAll(sb, "order_unpacked_reasons",
          "operation_date,order_id,reason_code,created_at,updated_at",
          (q: any) => q.in("order_id", chunk), ["operation_date", "order_id"]));
      }
    }
  } catch {
    return new Map<string, string>();
  }
  let catalog: any[] = [...UNPACKED_REASONS];
  try {
    const { data, error } = await sb.from("order_unpacked_reason_catalog")
      .select("code,label,sort_order,is_active")
      .order("sort_order", { ascending: true });
    if (!error && data?.length) catalog = data;
  } catch { /* dùng catalog mặc định */ }
  return chooseUnpackedReasonLabels(orders, rows, catalog);
}
export async function fetchUnpackedReasonBreakdown(sb: any, orders: any[], dateKey: string) {
  const current = (orders || []).filter(isUnpackedReturnOrder);
  let rows: any[] = [];
  let catalog: any[] = [...UNPACKED_REASONS];
  try {
    rows = await fetchAll(sb, "order_unpacked_reasons",
      "operation_date,order_id,reason_code,reason_label_snapshot",
      (q: any) => q.eq("operation_date", dateKey), ["operation_date", "order_id"]);
  } catch {
    try {
      // Catalog migration chưa chạy thì cột snapshot chưa có: đọc bản cũ.
      rows = await fetchAll(sb, "order_unpacked_reasons",
        "operation_date,order_id,reason_code",
        (q: any) => q.eq("operation_date", dateKey), ["operation_date", "order_id"]);
    } catch {
      rows = [];
    }
  }
  try {
    const { data, error } = await sb.from("order_unpacked_reason_catalog")
      .select("code,label,sort_order,is_active")
      .order("sort_order", { ascending: true });
    if (!error && data?.length) catalog = data;
  } catch { /* dùng catalog mặc định */ }
  return unpackedReasonBreakdown(current, rows, catalog);
}
