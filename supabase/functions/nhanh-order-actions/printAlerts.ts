// Cảnh báo khách/SĐT + manifest trang nhãn — logic thuần cho Edge
// nhanh-order-actions. Bản sao semantics của src/lib/printCustomerAlerts.js
// (web) — sửa 1 nơi phải sửa cả 2. index.ts nhúng nguyên văn khối này
// giữa marker BEGIN/END PRINT ALERTS (deploy 1 file), file này để test.

export interface AlertRule {
  id?: string;
  customer_name?: string | null;
  normalized_name?: string | null;
  phone?: string | null;
  normalized_phone?: string | null;
  note?: string | null;
  action?: string | null;
  channels?: string[] | null;
  enabled?: boolean | null;
}

export interface AlertOrder {
  id: string | number;
  sale_channel?: string | number | null;
  customer_name?: string | null;
  customer_phone?: string | null;
  raw_name?: string | null;
  raw_phone?: string | null;
  raw_name2?: string | null;
  raw_phone2?: string | null;
  raw_data?: unknown;
  shippingAddress?: { name?: string; mobile?: string } | null;
  ecom_order_id?: string | null;
  carrier_code?: string | null;
}

export function alertActionOfRule(rule: AlertRule): string {
  return ["remind", "note", "both"].includes(String(rule?.action || "")) ? String(rule.action) : "both";
}
export function ruleInsertsNote(rule: AlertRule): boolean {
  return ["note", "both"].includes(alertActionOfRule(rule));
}

const SALE_CHANNEL_TO_ALERT: Record<string, string> = {
  "1": "admin",
  "42": "shopee",
  "48": "tiktok",
  "41": "lazada",
};

export function alertChannelOfOrder(order: AlertOrder): string {
  return SALE_CHANNEL_TO_ALERT[String(order?.sale_channel ?? "")] || "other";
}

export function normalizePhone(raw: unknown): string {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("84") && digits.length >= 11) digits = "0" + digits.slice(2);
  return digits;
}

export function normalizeName(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeNamePattern(raw: unknown): string {
  const value = String(raw ?? "").trim();
  const lead = value.startsWith("*") ? "*" : "";
  const trail = value.length > 1 && value.endsWith("*") ? "*" : "";
  const core = normalizeName(value.replace(/\*/g, " "));
  return core ? `${lead}${core}${trail}` : "";
}
export function normalizePhonePattern(raw: unknown): string {
  const value = String(raw ?? "").trim();
  const lead = value.startsWith("*") ? "*" : "";
  const trail = value.length > 1 && value.endsWith("*") ? "*" : "";
  const core = normalizePhone(value.replace(/\*/g, ""));
  return core ? `${lead}${core}${trail}` : "";
}
function patternMatches(pattern: string, value: string): boolean {
  if (!pattern || !value) return false;
  const lead = pattern.startsWith("*");
  const trail = pattern.length > 1 && pattern.endsWith("*");
  const core = pattern.replace(/^\*|\*$/g, "");
  if (!core) return false;
  if (lead && trail) return value.includes(core);
  if (lead) return value.endsWith(core);
  if (trail) return value.startsWith(core);
  return value === core;
}

export function customerOfOrder(order: AlertOrder): { name: string; phone: string } {
  let raw: any = order?.raw_data;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { raw = null; }
  }
  const addr = raw?.data?.shippingAddress || raw?.shippingAddress || order?.shippingAddress || {};
  return {
    name: String(order?.customer_name || addr.name || order?.raw_name || order?.raw_name2 || "").trim(),
    phone: String(order?.customer_phone || addr.mobile || order?.raw_phone || order?.raw_phone2 || "").trim(),
  };
}

export function ruleChannels(rule: AlertRule): string[] {
  const list = Array.isArray(rule?.channels) ? rule.channels : [];
  const clean = [...new Set(list.map((c) => String(c).trim().toLowerCase()).filter(Boolean))];
  if (clean.length === 0 || clean.includes("all")) return ["all"];
  return clean.filter((c) => c !== "all");
}

export function ruleMatchesOrder(rule: AlertRule, order: AlertOrder): boolean {
  if (!rule || rule.enabled === false) return false;
  const chans = ruleChannels(rule);
  if (!chans.includes("all") && !chans.includes(alertChannelOfOrder(order))) return false;
  const cust = customerOfOrder(order);
  const rulePhone = rule.normalized_phone || normalizePhonePattern(rule.phone);
  const ruleName = rule.normalized_name || normalizeNamePattern(rule.customer_name);
  const phoneHit = patternMatches(rulePhone, normalizePhone(cust.phone));
  const nameHit = patternMatches(ruleName, normalizeName(cust.name));
  return phoneHit || nameHit;
}

export interface AlertGroup {
  rule: AlertRule;
  orders: AlertOrder[];
}

export function matchPrintCustomerAlerts(
  orders: AlertOrder[],
  rules: AlertRule[],
): AlertGroup[] {
  const seen = new Set<string>();
  const unique: AlertOrder[] = [];
  for (const o of orders || []) {
    const id = String(o?.id ?? "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(o);
  }
  const groups: AlertGroup[] = [];
  for (const rule of rules || []) {
    if (rule?.enabled === false) continue;
    const hit = unique.filter((o) => ruleMatchesOrder(rule, o));
    if (hit.length) groups.push({ rule, orders: hit });
  }
  return groups;
}

export function notesByOrderId(groups: AlertGroup[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const g of groups || []) {
    if (!ruleInsertsNote(g.rule)) continue;
    const note = String(g.rule?.note || "").trim();
    if (!note) continue;
    for (const o of g.orders) {
      const id = String(o.id);
      if (!map.has(id)) map.set(id, []);
      if (!map.get(id)!.includes(note)) map.get(id)!.push(note);
    }
  }
  return map;
}

// Tóm tắt cảnh báo trả cho bot/báo cáo in: nêu khách + note + đơn,
// không kèm SĐT.
export function summarizeAlertGroups(groups: AlertGroup[]) {
  return (groups || []).map((g) => ({
    customerName: customerOfOrder(g.orders[0]).name || g.rule.customer_name || null,
    note: String(g.rule.note || "").trim(),
    action: alertActionOfRule(g.rule),
    orderIds: g.orders.map((o) => String(o.id)),
  }));
}

export interface ManifestEntry {
  orderId: string | number;
  pageCount?: number;
  ok?: boolean;
  error?: string;
}

export interface PageManifest {
  pages: Array<{ orderId: string; pageIndex: number }>;
  totalPages: number;
  failures: Array<{ orderId: string; error: string }>;
  orderIds: string[];
}

export function buildPageManifest(entries: ManifestEntry[]): PageManifest {
  const pages: PageManifest["pages"] = [];
  const failures: PageManifest["failures"] = [];
  const orderIds: string[] = [];
  for (const e of entries || []) {
    const orderId = String(e?.orderId ?? "");
    const pageCount = Number(e?.pageCount) || 0;
    if (!e?.ok || pageCount < 1) {
      failures.push({ orderId, error: e?.error || "Không lấy được nhãn PDF." });
      continue;
    }
    orderIds.push(orderId);
    for (let i = 0; i < pageCount; i += 1) pages.push({ orderId, pageIndex: pages.length });
  }
  return { pages, totalPages: pages.length, failures, orderIds };
}

export function manifestMatchesPageCount(
  manifest: PageManifest | null,
  actualPageCount: number,
): boolean {
  return !!manifest && manifest.totalPages === actualPageCount &&
    manifest.pages.every((p, i) => p.pageIndex === i);
}

export interface OverlayCfg {
  x: number;
  yTop: number;
  width: number;
  fontSize: number;
  maxLines: number;
  boxHeight: number;
}

// Vùng overlay mặc định dải đáy nhãn; cấu hình theo kênh qua
// system_configs print_alert_overlay_config. Chưa duyệt nhãn thật.
export function resolveOverlayCfg(
  config: any,
  channel: string,
  pageWidth: number,
  pageHeight: number,
): OverlayCfg {
  const raw = (config && (config[channel] || config.default)) || {};
  const fontSize = Math.min(20, Math.max(10, Number(raw.fontSize) || 14));
  const maxLines = Math.min(4, Math.max(1, Number(raw.maxLines) || 3));
  const boxHeight = Math.ceil(maxLines * fontSize * 1.3 + 10);
  const x = Math.max(4, Math.min(Number(raw.x ?? 10) || 0, Math.max(4, pageWidth - 60)));
  const width = Math.max(60, Math.min(Number(raw.width) || (pageWidth - x - 10), pageWidth - x - 4));
  const yTop = raw.yTop === null || raw.yTop === undefined
    ? Math.max(4, pageHeight - boxHeight - 8)
    : Math.max(4, Math.min(Number(raw.yTop) || 0, Math.max(4, pageHeight - boxHeight - 4)));
  return { x, yTop, width, fontSize, maxLines, boxHeight };
}
