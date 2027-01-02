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
  bill_note_mode?: string | null;
  bill_note_text?: string | null;
  bill_note_marker?: string | null;
  bill_note_template?: string | null;
  bill_note_html?: string | null;
  bill_note_style?: unknown;
  bill_note_position?: unknown;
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
  description?: string | null;
  private_description?: string | null;
  ecom_order_id?: string | null;
  carrier_code?: string | null;
}

export function alertActionOfRule(rule: AlertRule): string {
  return ["remind", "note", "both"].includes(String(rule?.action || "")) ? String(rule.action) : "both";
}
export function ruleInsertsNote(rule: AlertRule): boolean {
  return ["note", "both"].includes(alertActionOfRule(rule));
}
export function billNoteModeOfRule(rule: AlertRule): string {
  return ["fixed", "extract"].includes(String(rule?.bill_note_mode || "")) ? String(rule.bill_note_mode) : "fixed";
}
const stripNoteHtml = (raw: unknown): string => String(raw ?? "")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
  .replace(/[ \t]+/g, " ").trim();
export function orderNoteText(order: AlertOrder): string {
  return [order?.description, order?.private_description].map(stripNoteHtml).filter(Boolean).join("\n");
}
export function extractBillNoteValue(text: unknown, marker = "#"): string {
  const source = stripNoteHtml(text);
  const mark = String(marker || "#").trim() || "#";
  const at = source.indexOf(mark);
  if (at < 0) return "";
  const hit = source.slice(at + mark.length).trimStart().match(/^[^\s,;|]+/);
  return hit ? hit[0].replace(/[.)\]}]+$/, "") : "";
}
export function resolveBillNote(rule: AlertRule, order: AlertOrder): string {
  if (!ruleInsertsNote(rule)) return "";
  if (billNoteModeOfRule(rule) === "extract") {
    const value = extractBillNoteValue(orderNoteText(order), rule?.bill_note_marker || "#");
    if (!value) return "";
    const template = String(rule?.bill_note_template || "{value}").trim() || "{value}";
    return template.split("{value}").join(value).trim();
  }
  return String(rule?.bill_note_text || rule?.note || "").trim();
}


export interface BillNoteStyle {
  borderColor: string; backgroundColor: string; textColor: string;
  borderWidth: number; fontSize: number; icon: string; iconSize: number;
}
export interface BillNotePosition { x: number; yTop: number; width: number; anchor?: string }
export type BillNotePositionMap = Record<string, BillNotePosition>;
export interface BillNoteItem { text: string; html: string; style: BillNoteStyle; position: BillNotePositionMap | null }
export const DEFAULT_BILL_NOTE_HTML = '<div><strong>!</strong><span>{note}</span></div>';
const safeHex = (v: unknown, fallback: string): string =>
  /^#[0-9a-f]{6}$/i.test(String(v || "")) ? String(v).toLowerCase() : fallback;
const clampNum = (v: unknown, fallback: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, Number(v) || fallback));
export function normalizeBillNoteStyle(raw: unknown): BillNoteStyle {
  const src: any = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    borderColor: safeHex(src.borderColor, "#dc2626"),
    backgroundColor: safeHex(src.backgroundColor, "#fef08a"),
    textColor: safeHex(src.textColor, "#111827"),
    borderWidth: clampNum(src.borderWidth, 3, 1, 8),
    fontSize: clampNum(src.fontSize, 18, 10, 28),
    icon: String(src.icon ?? "!").trim().slice(0, 3) || "!",
    iconSize: clampNum(src.iconSize, 34, 18, 48),
  };
}
export const escapeBillNoteHtml = (raw: unknown): string => String(raw ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
export function sanitizeBillNoteHtml(raw: unknown): string {
  let html = String(raw ?? "").slice(0, 2000);
  html = html.replace(/<(script|style|iframe|object|embed|link|meta)[\s\S]*?(?:<\/\1\s*>|\/?>)/gi, "");
  html = html.replace(/<!--[\s\S]*?-->/g, "");
  html = html.replace(/<\/?([a-z][a-z0-9-]*)([^>]*)>/gi, (whole, tagRaw, attrsRaw) => {
    const tag = String(tagRaw).toLowerCase();
    if (!["div", "span", "b", "strong", "br"].includes(tag)) return "";
    if (whole.startsWith("</")) return tag === "br" ? "" : `</${tag}>`;
    if (tag === "br") return "<br>";
    const styleHit = String(attrsRaw || "").match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const styleRaw = styleHit ? (styleHit[1] ?? styleHit[2] ?? "") : "";
    const allowed = new Set(["color", "background-color", "font-size", "font-weight", "text-align", "border", "border-color", "border-width", "border-radius", "padding"]);
    const decls: string[] = [];
    for (const part of styleRaw.split(";")) {
      const [propRaw, ...rest] = part.split(":");
      const prop = String(propRaw || "").trim().toLowerCase();
      const value = rest.join(":").trim();
      if (!allowed.has(prop) || !value || /url\s*\(|expression|javascript:|[<>{}]/i.test(value)) continue;
      if (/color/.test(prop) && !/^#[0-9a-f]{3,8}$|^(red|blue|green|black|white|yellow|orange)$/i.test(value)) continue;
      if (/font-size|border-width|border-radius|padding/.test(prop) && !/^\d{1,3}(px|pt)?(\s+\d{1,3}(px|pt)?){0,3}$/i.test(value)) continue;
      if (prop === "font-weight" && !/^(normal|bold|[1-9]00)$/i.test(value)) continue;
      if (prop === "text-align" && !/^(left|center|right)$/i.test(value)) continue;
      if (prop === "border" && !/^\d{1,2}px\s+(solid|dashed)\s+(#[0-9a-f]{3,8}|red|blue|green|black|white|yellow|orange)$/i.test(value)) continue;
      decls.push(`${prop}:${value}`);
    }
    return decls.length ? `<${tag} style="${escapeBillNoteHtml(decls.join(";"))}">` : `<${tag}>`;
  });
  return html.trim() || DEFAULT_BILL_NOTE_HTML;
}
export function renderBillNoteHtml(rule: AlertRule, order: AlertOrder): string {
  const note = resolveBillNote(rule, order);
  if (!note) return "";
  const template = sanitizeBillNoteHtml(rule?.bill_note_html || DEFAULT_BILL_NOTE_HTML);
  const safe = escapeBillNoteHtml(note).replace(/\n/g, "<br>");
  return template.includes("{note}") || template.includes("{value}")
    ? template.split("{note}").join(safe).split("{value}").join(safe)
    : `${template}<span>${safe}</span>`;
}
export function billNoteStyleOfRule(rule: AlertRule): BillNoteStyle {
  return normalizeBillNoteStyle(rule?.bill_note_style);
}

// Vị trí khung ghi chú lưu THEO RULE, riêng từng mặt in (pt, gốc trên-trái
// trang mẫu). Rule cũ chưa có -> null, dùng vùng mặc định chung.
export const BILL_NOTE_POSITION_SURFACES = [
  { id: "bill", label: "Bill Nhanh A6", pageWidth: 297, pageHeight: 420 },
  // K80: rộng 80mm (~227pt), dài theo nội dung. Preview mẫu cao
  // 420pt, nội dung mẫu kết thúc ở 330pt; Y của K80 là khoảng cách
  // từ cuối nội dung (anchor content), không phải từ đầu trang.
  { id: "k80", label: "Bill K80", pageWidth: 227, pageHeight: 420, variableHeight: true, contentBottom: 330 },
  { id: "shopee", label: "Nhãn Shopee", pageWidth: 283, pageHeight: 425 },
  { id: "tiktok", label: "Nhãn TikTok", pageWidth: 283, pageHeight: 425 },
  { id: "lazada", label: "Nhãn Lazada", pageWidth: 283, pageHeight: 425 },
];
export const DEFAULT_BILL_NOTE_POSITION: BillNotePositionMap = Object.fromEntries(
  BILL_NOTE_POSITION_SURFACES.map((m) => [m.id, m.id === "k80"
    ? { x: 8, yTop: 8, width: m.pageWidth - 16, anchor: "content" }
    : { x: 8, yTop: m.pageHeight - 68, width: m.pageWidth - 16, anchor: "page" }]),
);
const clampPos = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(v);
  return Math.round(Math.min(max, Math.max(min, Number.isFinite(n) ? n : fallback)));
};
export function normalizeBillNotePosition(raw: unknown): BillNotePositionMap {
  const src: any = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const flat = ["x", "yTop", "y", "width"].some((k) => src[k] !== undefined);
  const out: BillNotePositionMap = {};
  for (const m of BILL_NOTE_POSITION_SURFACES) {
    const cfg = (flat ? src : src[m.id]) || {};
    const d = DEFAULT_BILL_NOTE_POSITION[m.id];
    const width = clampPos(cfg.width, d.width, 90, m.pageWidth - 8);
    let yTop = clampPos(cfg.yTop ?? cfg.y, d.yTop, 0, m.pageHeight - 24);
    let anchor = "page";
    if (m.id === "k80") {
      anchor = cfg.anchor === "page" ? "page" : "content";
      if (anchor === "content") {
        if (cfg.anchor === "content") {
          yTop = clampPos(cfg.yTop ?? cfg.y, d.yTop, -320, 180);
        } else if (cfg.yTop === undefined && cfg.y === undefined) {
          yTop = d.yTop;
        } else {
          // Vị trí cũ lưu Y tuyệt đối trên preview 567pt (mặc định
          // 499). Quy về khoảng cách dưới nội dung mẫu 330pt; vị trí
          // mặc định/ở quá xa dưới nội dung thì về ngay dưới nội dung.
          const legacy = Number(cfg.yTop ?? cfg.y);
          const offset = Number.isFinite(legacy) ? legacy - 330 : d.yTop;
          yTop = offset > 80 ? d.yTop : clampPos(offset, d.yTop, -320, 80);
        }
      }
    }
    out[m.id] = {
      x: clampPos(cfg.x, d.x, 0, Math.max(0, m.pageWidth - width)),
      yTop,
      width,
      anchor,
    };
  }
  return out;
}
export function billNotePositionOfRule(rule: AlertRule): BillNotePositionMap | null {
  const raw: any = rule?.bill_note_position;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.keys(raw).length) return null;
  return normalizeBillNotePosition(raw);
}
export function resolveBillNotePosition(
  position: BillNotePositionMap | null,
  surface: string,
  pageWidth: number,
  pageHeight: number,
  contentBottom?: number,
): BillNotePosition | null {
  if (!position) return null;
  const meta = BILL_NOTE_POSITION_SURFACES.find((m) => m.id === surface) || BILL_NOTE_POSITION_SURFACES[0];
  const cfg = position[meta.id];
  if (!cfg) return null;
  const sx = pageWidth / meta.pageWidth;
  const sy = (meta as any).variableHeight ? 1 : pageHeight / meta.pageHeight;
  const width = Math.max(60, Math.min(cfg.width * sx, pageWidth - 8));
  const anchoredY = meta.id === "k80" && cfg.anchor !== "page" && Number.isFinite(contentBottom)
    ? Number(contentBottom) + cfg.yTop
    : cfg.yTop * sy;
  return {
    x: Math.max(0, Math.min(cfg.x * sx, Math.max(0, pageWidth - width))),
    yTop: Math.max(0, Math.min(anchoredY, Math.max(0, pageHeight - 24))),
    width,
    anchor: cfg.anchor,
  };
}

const SALE_CHANNEL_TO_ALERT: Record<string, string> = {
  // Admin/ngoài sàn: 1 Admin, 2 Website, 10 API (đơn HPW/Shopify),
  // 20 Facebook, 21 Instagram, 49 Zalo OA, 52 Zalo cá nhân.
  "1": "admin", "2": "admin", "10": "admin", "20": "admin",
  "21": "admin", "49": "admin", "52": "admin",
  "42": "shopee", "50": "shopee", "48": "tiktok",
  "41": "lazada", "51": "lazada",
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
  // "HPW" (bọc ngoặc kép) hiểu là chứa cụm HPW, tương đương *HPW*.
  const quoted = value.length > 1 && value.startsWith('"') && value.endsWith('"');
  const lead = quoted || value.startsWith("*") ? "*" : "";
  const trail = quoted || (value.length > 1 && value.endsWith("*")) ? "*" : "";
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
  const rulePhone = rule.phone ? normalizePhonePattern(rule.phone) : rule.normalized_phone;
  const ruleName = rule.customer_name ? normalizeNamePattern(rule.customer_name) : rule.normalized_name;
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

// Độ mạnh của rule chèn bill cho MỘT đơn. Một đơn chỉ in một khung:
// khớp toàn bộ > bắt đầu/kết thúc bằng > chứa cụm; SĐT mạnh hơn tên;
// khớp cả tên+SĐT, kênh riêng, cụm dài hơn đều cộng điểm. Rule trích
// dữ liệu riêng của đơn (ví dụ HPW #4436) mạnh hơn rule cố định cùng
// mức khớp (ví dụ *nước ngoài* -> ĐƠN NƯỚC NGOÀI), nên mã riêng của
// đơn không bị khung cố định chung chung che mất.
function patternStrength(pattern: string, value: string, fieldBonus: number): number {
  if (!patternMatches(pattern, value)) return -1;
  const lead = pattern.startsWith("*");
  const trail = pattern.length > 1 && pattern.endsWith("*");
  const core = pattern.replace(/^\*|\*$/g, "");
  const kind = !lead && !trail ? 400 : (lead && trail ? 200 : 300);
  return kind + fieldBonus + Math.min(core.length, 30) * 2;
}

export function billNoteRuleStrength(rule: AlertRule, order: AlertOrder): number {
  if (!ruleInsertsNote(rule) || !resolveBillNote(rule, order)) return -1;
  const cust = customerOfOrder(order);
  const rulePhone = rule.phone ? normalizePhonePattern(rule.phone) : rule.normalized_phone;
  const ruleName = rule.customer_name ? normalizeNamePattern(rule.customer_name) : rule.normalized_name;
  const phoneScore = patternStrength(rulePhone, normalizePhone(cust.phone), 40);
  const nameScore = patternStrength(ruleName, normalizeName(cust.name), 0);
  const best = Math.max(phoneScore, nameScore);
  if (best < 0) return -1;
  return best
    + (phoneScore >= 0 && nameScore >= 0 ? 25 : 0)
    + (ruleChannels(rule).includes("all") ? 0 : 10)
    + (billNoteModeOfRule(rule) === "extract" ? 30 : 0);
}

// Chọn đúng một rule chèn bill mạnh nhất cho mỗi đơn. Hòa điểm thì
// rule đứng trước trong danh sách thắng (ổn định, không đổi theo lần in).
function strongestBillNoteByOrderId(groups: AlertGroup[]) {
  const best = new Map<string, { rule: AlertRule; order: AlertOrder; strength: number }>();
  for (const g of groups || []) {
    if (!ruleInsertsNote(g.rule)) continue;
    for (const o of g.orders) {
      const strength = billNoteRuleStrength(g.rule, o);
      if (strength < 0) continue;
      const id = String(o.id);
      if (!best.has(id) || strength > best.get(id)!.strength) {
        best.set(id, { rule: g.rule, order: o, strength });
      }
    }
  }
  return best;
}

// Map orderId -> [note] cho overlay/bill: tối đa MỘT ghi chú/đơn.
export function notesByOrderId(groups: AlertGroup[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const [id, hit] of strongestBillNoteByOrderId(groups)) {
    map.set(id, [resolveBillNote(hit.rule, hit.order)]);
  }
  return map;
}

export function billNotesByOrderId(groups: AlertGroup[]): Map<string, BillNoteItem[]> {
  const map = new Map<string, BillNoteItem[]>();
  for (const [id, hit] of strongestBillNoteByOrderId(groups)) {
    const text = resolveBillNote(hit.rule, hit.order);
    map.set(id, [{
      text,
      html: renderBillNoteHtml(hit.rule, hit.order),
      style: billNoteStyleOfRule(hit.rule),
      position: billNotePositionOfRule(hit.rule),
    }]);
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
