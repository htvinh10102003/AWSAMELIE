import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { nhanhOrderListByIdBody, pickExactNhanhOrder } from "./orderMatch.ts";
import { buildPrintPageManifest, chunkPrintOrderIds, estimatePdfContentBox, invalidPrintOrderIds, normalizePrintOrderIds, planK80PageNormalization, planPrintStatusTransition, PRINT_PACKING_STATUS, resolveNhanhPrintOptions, shouldSplitPrintChunk, splitPrintChunk } from "./printLabel.ts";
import { buildK80BillModel, code128BarWidths, layoutK80Bill } from "./k80Bill.ts";
import { buildEcomLabelManifest, encodeEcomLabelManifestHeader, formatEcomLabelManifestFailures, manifestMatchesActualPageCount } from "./labelManifest.ts";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, rgb } from 'https://esm.sh/pdf-lib@1.17.1';
import fontkit from 'https://esm.sh/@pdf-lib/fontkit@1.1.1';

// === BEGIN PRINT FILTERS (copied from supabase/functions/nhanh-order-actions/printFilters.ts — keep in sync, do not hand-edit) ===
// Hàm thuần cho lọc in đơn theo ĐVVC + ngày tạo — KHÔNG import gì,
// để kiểm thử offline bằng node và để edge nhanh-order-actions dùng.
// (File nằm cùng thư mục function nên deploy kèm index.ts.)

export const CARRIER_ALIASES: Record<string, string[]> = {
  // Mã người dùng gõ -> các mảnh tên hãng trong dữ liệu (carrier_name).
  // Dữ liệu thật (12/2026): "SPX Express", "Giaohangnhanh",
  // "JT Express", "Tự Vận Chuyển". Gõ mã ngắn (SPX, GHN, JT) là đủ.
  SPX: ["SPX"],
  GHN: ["Giaohangnhanh"],
  JT: ["JT Express"],
  "J&T": ["JT Express"],
  GHTK: ["Giaohangtietkiem", "GHTK"],
  VTP: ["Viettel"],
  BEST: ["Best Express"],
  NINJA: ["Ninja"],
};

function norm(s: string): string {
  return String(s || "").toLowerCase().replace(/\s+/g, "");
}

// Mã ĐVVC người dùng gõ có khớp tên hãng trong dữ liệu không?
// Khớp khi tên hãng (bỏ khoảng trắng, không phân biệt hoa thường)
// chứa 1 trong các mảnh của mã đó (theo bảng alias, hoặc chính mã gõ).
export function matchCarrierName(typedCode: string, carrierName: string): boolean {
  const typed = String(typedCode || "").trim().toUpperCase();
  const stored = norm(carrierName);
  if (!typed || !stored) return false;
  const fragments = CARRIER_ALIASES[typed] || [typed];
  return fragments.some((f) => stored.includes(norm(f)));
}

// Ngày ISO yyyy-mm-dd (ngày VN người dùng gõ) -> mốc cuối ngày đó
// theo giờ VN (23:59:59.999+07 = 16:59:59.999Z), dạng ms epoch UTC
// để so với created_at trong DB (lưu UTC). Trả null khi ngày sai.
export function untilDateCutoffMs(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(isoDate || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return Date.UTC(y, mo - 1, d, 16, 59, 59, 999);
}

// Đơn tạo đến hết ngày đó không? created_at sai/thiếu thì giữ lại
// (không loại đơn chỉ vì không đọc được ngày tạo).
export function isCreatedBy(order: any, cutoffMs: number | null): boolean {
  if (cutoffMs === null) return true;
  const t = new Date(order?.created_at || 0).getTime();
  return Number.isNaN(t) || t <= cutoffMs;
}

// Gom số đơn theo tên ĐVVC (để bot liệt kê khi lọc hãng không khớp
// đơn nào). Tên trống -> "(chưa có ĐVVC)". Tối đa 10 hãng, nhiều trước.
export function groupCarrierCounts(
  orders: any[],
): Array<{ name: string; count: number }> {
  const map = new Map<string, number>();
  for (const o of orders || []) {
    const name = String(o?.carrier_name || "").trim() || "(chưa có ĐVVC)";
    map.set(name, (map.get(name) || 0) + 1);
  }
  return [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
}

// Ghi chú đơn có trống không? Cả ghi chú thường (description) và ghi
// chú riêng (private_description) đều phải trống; thẻ HTML, &nbsp;
// và khoảng trắng không tính là ghi chú.
export function isBlankOrderNote(order: any): boolean {
  const clean = (value: unknown) =>
    String(value ?? "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .trim();
  return clean(order?.description) === "" && clean(order?.private_description) === "";
}

// Ứng viên in lịch Admin SPX không ghi chú: đúng kênh Admin (1),
// trạng thái Đơn mới (54), ĐVVC SPX, không ghi chú, chưa in.
// Điều kiện "đủ hàng" do caller kiểm tra bằng nhóm printable của
// wms-allocation trước khi đưa vào đây.
export function isAdminSpxNoNoteCandidate(order: any): boolean {
  return String(order?.sale_channel) === "1"
    && String(order?.status) === "54"
    && matchCarrierName("SPX", order?.carrier_name)
    && isBlankOrderNote(order)
    && !order?.printed_at;
}

// Chọn đơn Admin SPX không ghi chú từ nhóm đủ hàng: lọc đúng điều
// kiện, loại đơn đang nằm trong yêu cầu in chờ, khử trùng theo id,
// xếp cũ trước rồi mới cắt giới hạn (limit null = tất cả).
export function selectAdminSpxNoNoteOrders(
  printable: any[],
  pendingPrintOrderIds: Set<string> = new Set(),
  limit: number | null = null,
): any[] {
  const seen = new Set<string>();
  const eligible = (printable || []).filter((order: any) => {
    const id = String(order?.id ?? "");
    if (!id || seen.has(id) || pendingPrintOrderIds.has(id)) return false;
    if (!isAdminSpxNoNoteCandidate(order)) return false;
    seen.add(id);
    return true;
  });
  eligible.sort((a: any, b: any) => {
    const byDate = new Date(a?.created_at || 0).getTime()
      - new Date(b?.created_at || 0).getTime();
    return byDate !== 0 ? byDate : Number(a?.id || 0) - Number(b?.id || 0);
  });
  return limit !== null ? eligible.slice(0, limit) : eligible;
}

// Xếp đơn in: Shopee (kênh 42) trước, TikTok (kênh 48) sau; trong mỗi
// sàn đơn cũ trước. Nhãn gộp trong 1 file PDF cũng theo thứ tự này
// nên lúc in không lẫn sàn, đỡ nhầm đơn vị vận chuyển. Kênh lạ (nếu
// có) xếp cuối.
export function sortPrintOrders(orders: any[]): any[] {
  const channelRank = (o: any) => {
    const ch = String(o?.sale_channel);
    if (ch === "42") return 0;
    if (ch === "48") return 1;
    return 2;
  };
  return [...(orders || [])].sort((a: any, b: any) => {
    const r = channelRank(a) - channelRank(b);
    if (r !== 0) return r;
    return (
      new Date(a?.created_at || 0).getTime() -
      new Date(b?.created_at || 0).getTime()
    );
  });
}
// === END PRINT FILTERS ===

// === BEGIN PRINT ALERTS (copied from supabase/functions/nhanh-order-actions/printAlerts.ts — keep in sync, do not hand-edit) ===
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
// === END PRINT ALERTS ===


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
  { id: 'page.print_orders.bao_cao_dac_biet', group: 'Trang', label: 'Đơn in / Đơn hàng' },
  { id: 'page.print_orders.check_don', group: 'Trang', label: 'Đơn in / Check đơn' },
  { id: 'page.print_orders.check_hang_giuc_ve', group: 'Trang', label: 'Đơn in / Check hàng giục về' },
  { id: 'page.print_orders.don_da_in', group: 'Trang', label: 'Đơn in / Đơn đã in hôm nay' },
  { id: 'page.print_orders.loc_don_day_ke', group: 'Trang', label: 'Đơn in / Lọc đơn chia theo dãy kệ' },
  { id: 'page.print_orders.chen_vi_tri_awb', group: 'Trang', label: 'Đơn in / Chèn vị trí SP vào AWB' },
  { id: 'page.print_orders.in_don_spx', group: 'Trang', label: 'Đơn in / In Đơn SPX Tự Động' },
  { id: 'page.print_orders.don_da_xoa', group: 'Trang', label: 'Đơn in / Đơn đã xóa' },
  { id: 'page.print_orders.gui_don_san', group: 'Trang', label: 'Đơn in / Gửi đơn sàn' },
  { id: 'page.print_orders.in_bill', group: 'Trang', label: 'Đơn in / In bill Nhanh' },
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
  { id: 'orders.print_insert_location', group: 'Tác vụ', label: 'In bill/mã sàn chèn vị trí' },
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


// Proxy cho API v3 của Nhanh.vn dùng trong báo cáo đặc biệt:
// - Lịch sử đơn (order/history): thao tác trên Nhanh + lịch sử hãng VC.
// - Sửa đơn (order/edit): ghi chú, ghi chú nội bộ, trạng thái, nhãn.
// - Danh sách nhãn (order/tags): cache trong bảng nhanh_tags, mới hơn
//   24h thì dùng luôn, cũ hơn thì gọi API rồi ghi đè (theo tài liệu).
// - Chi tiết sản phẩm (product/detail): lấy 1 sản phẩm theo ID.
// - Đơn đã xóa (order/deleted): đồng bộ vào bảng deleted_orders để
//   wms-allocation loại khỏi phân bổ (action syncDeleted, không cần ID đơn).
// - Gửi đơn sàn (ecom/readytoship + ecom/getprintlabel): Shopee/TikTok/
//   Lazada, lấy mã vận đơn sàn + URL nhãn PDF (action ecomReadyToShip).
// - Danh sách gian hàng sàn (ecom/shop): Shopee/TikTok/Lazada, trả
//   tên shop theo ID để hiện tên thay cho ID dài (action shopList).
// - Gửi đơn sang hãng (order/sendcarrier) và hủy đơn (order/cancelcarrier):
//   chạy được 1 đơn hoặc nhiều đơn (mảng orderIds, chạy tuần tự từng
//   đơn). Đơn đã gửi rồi (ERR_ORDER_ALREADY_SENT_CARRIER) thì lấy lại
//   mã vận đơn cũ trong data thay vì tính là lỗi.
//   LƯU Ý 2026-11-03: trước đây gửi/hủy gọi shipment/send và
//   shipment/cancel trên host ship.open.nhanh.vn, nhưng host đó chết
//   DNS (NXDOMAIN từ 2026-11-02, đã xác nhận qua Google + Cloudflare
//   DoH); sample Postman chính thức của Nhanh + docs cho thấy đường
//   sống là 2 API POS trên (pos.open.nhanh.vn). API hủy không có tham
//   số lý do hủy nên lý do chỉ lưu trong log của mình, không đẩy sang
//   Nhanh.
// Token Nhanh lấy từ system_configs (do nhanh-auth ghi khi Vinh cấu
// hình ở Admin), không nằm trong code hay trả về frontend. Phân quyền
// Batch 2 (2026-12-07): moi action co gate rieng (xem dau serve):
// send/cancel/edit -> orders.send/cancel/edit; ecomReadyToShip/
// ecomGetLabel/ecomMergeLabels -> orders.print; history/shopList/
// sendHistory/tags -> chi can dang nhap; productDetail -> chi owner
// (gia von nhay cam); syncDeleted -> sync.trigger; 4 action in tu xa
// (createPrintRequest/previewPrintRequest/previewSingleOrder/
// createSinglePrintRequest) -> ma bi mat PRINT_REQUEST_SECRET (bot
// Telegram / Muse), khong co JWT user.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Gate 401/403 tra ve kem CORS headers de frontend doc duoc loi.
const withCors = async (r: Response) =>
  new Response(await r.text(), { status: r.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

// Kênh bán -> appId sàn trên Nhanh (không phải appId của mình):
// 42 Shopee -> 8195, 48 TikTok -> 8855, 41 Lazada -> 8142.
const ECOM_APP_IDS: Record<number, number> = { 42: 8195, 48: 8855, 41: 8142 };

// So sánh chuỗi không rò rỉ thời gian (dùng cho mã bí mật yêu cầu in).
const timingSafeEqual = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};

// Gửi 1 đơn sàn qua ecom/readytoship rồi lấy URL nhãn PDF qua
// ecom/getprintlabel — đúng logic của action ecomReadyToShip, tách ra để
// action createPrintRequest tái dùng. Trả về { result, appId } (appId để
// caller ghi log). Nhãn lỗi thì đơn vẫn tính là gửi thành công (đã có mã
// vận đơn), chỉ ghi labelError.
const sendEcomOrder = async (callPos: any, supabaseAdmin: any, nhanhErr: any, orderId: number, pickupType: number) => {
  // Edge chỉ nhận orderIds nên phải tra sale_channel từ bảng orders
  // của mình trước khi gọi Nhanh.
  let appIdForOrder: number | null = null;
  try {
    const { data: orderRow } = await supabaseAdmin
      .from('orders')
      .select('id, sale_channel')
      .eq('id', orderId)
      .maybeSingle();
    if (orderRow) {
      appIdForOrder = ECOM_APP_IDS[Number(orderRow.sale_channel)] ?? null;
    }
  } catch { /* Tra cứu lỗi thì coi như không tìm thấy đơn */ }
  if (!appIdForOrder) {
    return { result: { orderId, ok: false, existed: false, trackingNumber: null, labelUrl: null, labelError: null, error: 'Không tìm thấy đơn trong hệ thống hoặc kênh bán không phải Shopee/TikTok/Lazada.' }, appId: null };
  }
  try {
    const r = await callPos('/ecom/readytoship', { appId: appIdForOrder, orderId: Number(orderId), orderPickupType: pickupType });
    const alreadyHasTracking = r.errorCode === 'ERR_ECOM_ORDER_ALREADY_HAS_TRACKING_NUMBER';
    if (r.code !== 1 && !alreadyHasTracking) {
      return { result: { orderId, ok: false, existed: false, trackingNumber: null, labelUrl: null, labelError: null, error: nhanhErr(r) }, appId: appIdForOrder };
    }
    const existed = alreadyHasTracking;
    const trackingNumber = r.data?.trackingNumber || null;
    // Lấy nhãn PDF. Nhãn lỗi thì đơn vẫn tính là gửi thành công (đã có
    // mã vận đơn), chỉ ghi labelError để giao diện báo lại.
    // LƯU Ý 2026-11-09: lấy nhãn ngay sau readytoship hay bị RACE
    // (Nhanh chưa kịp sinh nhãn) nên thử lại tối đa 3 lần, cách nhau
    // ~3s; lần nào code 1 thì dừng ngay, chỉ giữ lỗi lần cuối.
    let labelUrl: string | null = null;
    let labelError: string | null = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const lr = await callPos('/ecom/getprintlabel', { appId: appIdForOrder, orderId: Number(orderId) });
        if (lr.code === 1) {
          labelUrl = lr.data?.url || null;
          labelError = null;
          break;
        }
        labelError = nhanhErr(lr);
      } catch (e: any) {
        labelError = e?.message || 'Lỗi kết nối tới Nhanh.vn khi lấy nhãn.';
      }
      if (attempt < 3) await new Promise(r => setTimeout(r, 3000));
    }
    return { result: { orderId, ok: true, existed, trackingNumber, labelUrl, labelError, error: null }, appId: appIdForOrder };
  } catch (e: any) {
    return { result: { orderId, ok: false, existed: false, trackingNumber: null, labelUrl: null, labelError: null, error: e?.message || 'Lỗi kết nối tới Nhanh.vn.' }, appId: appIdForOrder };
  }
};

// ---- Cảnh báo khách/SĐT + overlay ghi chú lên nhãn sàn ----
// FAIL-CLOSED: không tải được rule/dữ liệu khách thì ném lỗi, caller
// dừng tạo file in thay vì in thiếu ghi chú. Đơn khớp rule được vẽ
// khung ghi chú to lên mọi trang nhãn của đơn đó theo manifest trang.
const ALERT_ORDER_SELECT = 'id, sale_channel, ecom_order_id, carrier_code, customer_name, customer_phone, description, private_description, raw_name:raw_data->data->shippingAddress->>name, raw_phone:raw_data->data->shippingAddress->>mobile, raw_name2:raw_data->shippingAddress->>name, raw_phone2:raw_data->shippingAddress->>mobile';

interface AlertContext {
  groups: AlertGroup[];
  notes: Map<string, BillNoteItem[]>;
  channelByOrder: Map<string, string>;
  overlayConfig: any;
}

const loadAlertContext = async (supabaseAdmin: any, orderIds: Array<string | number>): Promise<AlertContext> => {
  const ids = [...new Set((orderIds || []).map((v) => String(v)).filter(Boolean))];
  const { data: rules, error: ruleErr } = await supabaseAdmin
    .from('print_customer_alerts')
    .select('id, customer_name, normalized_name, phone, normalized_phone, note, action, bill_note_mode, bill_note_text, bill_note_marker, bill_note_template, bill_note_html, bill_note_style, bill_note_position, channels, enabled')
    .eq('enabled', true);
  if (ruleErr) {
    throw new Error(`Không kiểm tra được cảnh báo khách/SĐT (bảng print_customer_alerts): ${ruleErr.message}. Chưa tạo file in để tránh sót ghi chú.`);
  }
  if (!rules?.length || ids.length === 0) {
    return { groups: [], notes: new Map(), channelByOrder: new Map(), overlayConfig: null };
  }
  const orders: any[] = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabaseAdmin.from('orders')
      .select(ALERT_ORDER_SELECT)
      .in('id', ids.slice(i, i + 200));
    if (error) {
      throw new Error(`Không tải được thông tin khách của đơn sắp in: ${error.message}. Chưa tạo file in để tránh sót ghi chú.`);
    }
    orders.push(...(data || []));
  }
  const found = new Set(orders.map((o) => String(o.id)));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) {
    throw new Error(`Không tìm thấy ${missing.length} đơn trong hệ thống để kiểm tra cảnh báo khách. Chưa tạo file in.`);
  }
  let overlayConfig: any = null;
  try {
    const { data: cfg } = await supabaseAdmin.from('system_configs')
      .select('value').eq('key', 'print_alert_overlay_config').maybeSingle();
    if (cfg?.value) overlayConfig = JSON.parse(cfg.value);
  } catch { overlayConfig = null; }
  const groups = matchPrintCustomerAlerts(orders, rules);
  return {
    groups,
    notes: billNotesByOrderId(groups),
    channelByOrder: new Map(orders.map((o) => [String(o.id), alertChannelOfOrder(o)])),
    overlayConfig,
  };
};

// Font Roboto-Bold cho overlay (tiếng Việt có dấu), cache trong function.
// URL mặc định là file public của web WMS; đổi qua system_configs
// print_alert_font_url. Lỗi tải font khi có đơn khớp rule -> ném lỗi
// (không in nhãn thiếu ghi chú một cách âm thầm).
let cachedOverlayFontBytes: ArrayBuffer | null = null;
const loadOverlayFontBytes = async (supabaseAdmin: any): Promise<ArrayBuffer> => {
  if (cachedOverlayFontBytes) return cachedOverlayFontBytes;
  let url = 'https://wms.vinhstudio.io.vn/Roboto-Bold.ttf';
  try {
    const { data: cfg } = await supabaseAdmin.from('system_configs')
      .select('value').eq('key', 'print_alert_font_url').maybeSingle();
    if (cfg?.value && /^https?:\/\//.test(cfg.value)) url = cfg.value;
  } catch { /* dùng mặc định */ }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Không tải được font ghi chú nhãn (${res.status}). Chưa tạo file in để tránh sót ghi chú.`);
  cachedOverlayFontBytes = await res.arrayBuffer();
  return cachedOverlayFontBytes;
};

// Font Roboto thường cho Bill K80 dựng lại (chữ thoáng như
// HTML Nhanh); tải không được thì caller dùng Roboto-Bold thay thế.
let cachedRegularFontBytes: ArrayBuffer | null = null;
const loadRegularFontBytes = async (): Promise<ArrayBuffer | null> => {
  if (cachedRegularFontBytes) return cachedRegularFontBytes;
  for (const url of [
    'https://wms.vinhstudio.io.vn/Roboto-Regular.ttf',
    'https://raw.githubusercontent.com/openmaptiles/fonts/master/roboto/Roboto-Regular.ttf',
  ]) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength < 10000) continue;
      cachedRegularFontBytes = bytes;
      return bytes;
    } catch { /* thử nguồn tiếp theo */ }
  }
  return null;
};

const drawAlertOverlay = async (
  merged: any,
  manifest: PageManifest,
  alertCtx: AlertContext,
  supabaseAdmin: any,
  docSurface: 'bill' | 'k80' | 'label' = 'label',
  contentBottomByOrder: Map<string, number> | null = null,
) => {
  const pages = merged.getPages();
  if (!manifestMatchesPageCount(manifest, pages.length)) {
    throw new Error('Manifest trang nhãn lệch số trang thật nên dừng overlay để tránh in ghi chú sang đơn khác.');
  }
  const needsOverlay = manifest.pages.some((p) => p.firstPage !== false && (alertCtx.notes.get(p.orderId) || []).length > 0);
  if (!needsOverlay) return;
  merged.registerFontkit(fontkit);
  const font = await merged.embedFont(await loadOverlayFontBytes(supabaseAdmin));
  for (const p of manifest.pages) {
    if (p.firstPage === false) continue;
    const notes = alertCtx.notes.get(p.orderId) || [];
    if (!notes.length) continue;
    const page = pages[p.pageIndex];
    const pageW = page.getWidth();
    const pageH = page.getHeight();
    const channel = alertCtx.channelByOrder.get(p.orderId) || 'default';
    const surface = docSurface === 'bill' || docSurface === 'k80' ? docSurface : (['shopee', 'tiktok', 'lazada'].includes(channel) ? channel : 'bill');
    const cfg = resolveOverlayCfg(alertCtx.overlayConfig, channel, pageW, pageH);
    const hexRgb = (hex: string) => {
      const n = parseInt(hex.slice(1), 16);
      return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
    };
    // Mỗi đơn chỉ một khung của rule mạnh nhất (billNotesByOrderId đã
    // chọn); khung to dấu ! để nhân viên chú ý ngay.
    type Prepared = { item: BillNoteItem; lines: string[]; boxHeight: number; iconWidth: number; x: number; yTop: number; width: number };
    const prepared: Prepared[] = notes.map((item) => {
      // Vị trí riêng của rule thắng vùng mặc định chung; rule cũ chưa
      // lưu vị trí thì giữ nguyên hành vi cũ.
      const contentBottom = contentBottomByOrder?.get(String(p.orderId));
      const own = resolveBillNotePosition(item.position, surface, pageW, pageH, contentBottom);
      // K80 rule cũ chưa lưu vị trí: neo ngay dưới nội dung bill,
      // không neo đáy trang như nhãn sàn.
      const k80Default = surface === 'k80' && Number.isFinite(contentBottom)
        ? { ...cfg, x: 8, yTop: Number(contentBottom) + 8, width: pageW - 16 }
        : cfg;
      const itemCfg = own ? { ...cfg, ...own } : k80Default;
      const style = item.style;
      const padding = 8;
      const iconWidth = Math.min(52, Math.max(30, style.iconSize + 12));
      const usable = Math.max(40, itemCfg.width - padding * 2 - iconWidth);
      const lines: string[] = [];
      let cur = '';
      for (const word of item.text.split(/\s+/)) {
        const next = cur ? `${cur} ${word}` : word;
        if (font.widthOfTextAtSize(next, style.fontSize) <= usable || !cur) cur = next;
        else { lines.push(cur); cur = word; }
        if (lines.length >= cfg.maxLines) break;
      }
      if (lines.length < cfg.maxLines && cur) lines.push(cur);
      const shown = lines.slice(0, cfg.maxLines);
      if (shown.join(' ').length < item.text.length && shown.length) {
        let last = shown[shown.length - 1];
        while (last.length > 1 && font.widthOfTextAtSize(`${last}…`, style.fontSize) > usable) last = last.slice(0, -1);
        shown[shown.length - 1] = `${last}…`;
      }
      const boxHeight = Math.ceil(Math.max(style.iconSize + padding * 2, shown.length * style.fontSize * 1.3 + padding * 2));
      return { item, lines: shown, boxHeight, iconWidth, x: itemCfg.x, yTop: itemCfg.yTop, width: itemCfg.width };
    });
    for (const prep of prepared) {
      prep.yTop = Math.min(prep.yTop, Math.max(4, pageH - prep.boxHeight - 4));
    }
    for (const prep of prepared) {
      const { item, lines: shown, boxHeight, iconWidth } = prep;
      const yTop = prep.yTop;
      const style = item.style;
      const padding = 8;
      const y = pageH - yTop - boxHeight;
      page.drawRectangle({
        x: prep.x, y, width: prep.width, height: boxHeight,
        color: hexRgb(style.backgroundColor), borderColor: hexRgb(style.borderColor), borderWidth: style.borderWidth,
      });
      const iconCx = prep.x + padding + iconWidth / 2;
      const iconCy = y + boxHeight / 2;
      const radius = Math.min(iconWidth / 2 - 2, boxHeight / 2 - padding);
      page.drawCircle({ x: iconCx, y: iconCy, size: Math.max(12, radius), color: hexRgb(style.borderColor) });
      const iconW = font.widthOfTextAtSize(style.icon, style.iconSize);
      page.drawText(style.icon, {
        x: iconCx - iconW / 2, y: iconCy - style.iconSize * 0.36,
        size: style.iconSize, font, color: rgb(1, 1, 1),
      });
      let textY = pageH - yTop - padding - style.fontSize;
      for (const line of shown) {
        page.drawText(line, {
          x: prep.x + padding + iconWidth, y: textY,
          size: style.fontSize, font, color: hexRgb(style.textColor),
        });
        textY -= style.fontSize * 1.3;
      }
    }
  }
};

// Gộp nhãn theo cặp (orderId, labelUrl) kèm manifest trang: nhãn lỗi
// tải/parse nằm trong manifest.failures (không âm thầm bỏ qua làm lệch
// trang), đơn thường giữ nguyên trang gốc, đơn khớp rule được overlay.
const mergeLabelEntries = async (
  entries: Array<{ orderId: string | number; labelUrl: string; error?: string }>,
  alertCtx: AlertContext | null,
  supabaseAdmin: any,
): Promise<{ bytes: Uint8Array; manifest: ReturnType<typeof buildEcomLabelManifest> }> => {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 200) {
    throw new Error('Danh sách nhãn phải gồm 1 đến 200 nhãn PDF.');
  }
  const hasBad = entries.some((e) => !e?.error && (typeof e?.labelUrl !== 'string'
    || (!e.labelUrl.startsWith('http://') && !e.labelUrl.startsWith('https://'))));
  if (hasBad) {
    throw new Error('Mỗi URL nhãn phải bắt đầu bằng http:// hoặc https://.');
  }
  const pdfBytesList: (ArrayBuffer | null)[] = new Array(entries.length).fill(null);
  for (let start = 0; start < entries.length; start += 10) {
    const batch = entries.slice(start, start + 10);
    const fetched = await Promise.all(batch.map(async (e) => {
      if (e.error) return null;
      try {
        const res = await fetch(e.labelUrl);
        if (!res.ok) return null;
        return await res.arrayBuffer();
      } catch { return null; }
    }));
    fetched.forEach((bytes, i) => { pdfBytesList[start + i] = bytes; });
  }
  const merged = await PDFDocument.create();
  const manifestEntries: ManifestEntry[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const bytes = pdfBytesList[i];
    if (!bytes) {
      manifestEntries.push({ orderId: entries[i].orderId, ok: false, error: entries[i].error || 'Không tải được nhãn PDF từ URL.' });
      continue;
    }
    try {
      const src = await PDFDocument.load(bytes);
      const pageCount = src.getPageCount();
      const pages = await merged.copyPages(src, src.getPageIndices());
      pages.forEach((p: any) => merged.addPage(p));
      manifestEntries.push({ orderId: entries[i].orderId, ok: true, pageCount });
    } catch {
      manifestEntries.push({ orderId: entries[i].orderId, ok: false, error: 'Nhãn PDF lỗi, không đọc được.' });
    }
  }
  const manifest = buildEcomLabelManifest(manifestEntries);
  if (manifest.orderIds.length === 0) {
    throw new Error(`Không tải/gộp được nhãn PDF nào. ${formatEcomLabelManifestFailures(manifest)}`);
  }
  if (!manifestMatchesActualPageCount(manifest, merged.getPageCount())) {
    throw new Error(`Manifest trang nhãn (${manifest.totalPages}) lệch PDF đã gộp (${merged.getPageCount()}) nên dừng để tránh in nhầm đơn.`);
  }
  if (alertCtx) await drawAlertOverlay(merged, manifest, alertCtx, supabaseAdmin);
  return { bytes: await merged.save(), manifest };
};

// Đường cũ chỉ có labelUrls (không biết đơn nào): gộp thường, không
// overlay. Caller mới phải truyền orderIds để có cảnh báo + overlay.
const mergeLabelPdfs = async (labelUrls: string[]) => {
  if (!Array.isArray(labelUrls) || labelUrls.length < 1 || labelUrls.length > 200) {
    throw new Error('labelUrls phải là mảng gồm 1 đến 200 URL nhãn PDF.');
  }
  return mergeLabelEntries(
    labelUrls.map((u, i) => ({ orderId: String(i), labelUrl: u })), null, null,
  );
};

// Kiểm tra tham số kênh + giới hạn cho 2 action yêu cầu in.
// channel: 'shopee' | 'tiktok' | 'both' (mặc định 'both') |
// 'admin_spx_no_note' (lịch in Admin SPX không ghi chú, bill A6).
// limit: số nguyên dương tùy chọn; null = in tất cả đơn đủ điều kiện.
// carrier: mã ĐVVC (SPX, GHN, JT...) tùy chọn; null = không lọc hãng.
// untilDate: ngày ISO yyyy-mm-dd tùy chọn; null = không lọc ngày tạo
// (có ngày thì chỉ in đơn tạo đến hết 23:59:59 giờ VN ngày đó).
const parseChannelLimit = (payload: any): { channel: string; limit: number | null; carrier: string | null; untilDate: string | null; error?: string } => {
  const rawChannel = typeof payload.channel === 'string' ? payload.channel.trim().toLowerCase() : 'both';
  const channel = rawChannel === '' ? 'both' : rawChannel;
  if (channel !== 'shopee' && channel !== 'tiktok' && channel !== 'both' && channel !== 'admin_spx_no_note') {
    return { channel: 'both', limit: null, carrier: null, untilDate: null, error: "Kênh in (channel) chỉ nhận 'shopee', 'tiktok', 'both' hoặc 'admin_spx_no_note'." };
  }
  let limit: number | null = null;
  if (payload.limit !== undefined && payload.limit !== null && String(payload.limit).trim() !== '') {
    const n = Number(payload.limit);
    if (!Number.isInteger(n) || n <= 0) {
      return { channel, limit: null, carrier: null, untilDate: null, error: 'Giới hạn số đơn (limit) phải là số nguyên dương. Ví dụ: 50.' };
    }
    limit = n;
  }
  let carrier: string | null = null;
  if (typeof payload.carrier === 'string' && payload.carrier.trim() !== '') {
    const c = payload.carrier.trim().toUpperCase();
    if (!/^[A-Z0-9&+.\-]{1,30}$/.test(c)) {
      return { channel, limit, carrier: null, untilDate: null, error: 'Mã ĐVVC chỉ nhận chữ, số và & + . -. Ví dụ: SPX, GHN.' };
    }
    carrier = c;
  }
  let untilDate: string | null = null;
  if (typeof payload.untilDate === 'string' && payload.untilDate.trim() !== '') {
    const d = payload.untilDate.trim();
    if (untilDateCutoffMs(d) === null) {
      return { channel, limit, carrier, untilDate: null, error: 'Ngày tạo (untilDate) phải dạng yyyy-mm-dd và là ngày thật. Ví dụ: 2026-12-05.' };
    }
    untilDate = d;
  }
  return { channel, limit, carrier, untilDate };
};

// Giới hạn hàng đợi in: tối đa 20 yêu cầu đang chờ cho 1 email nhận.
// Vượt thì từ chối để người ở máy in in bớt rồi hãy tạo thêm.
const PRINT_QUEUE_CAP = 20;

// Luật chọn đơn in (đã chốt): Shopee (kênh 42) trạng thái 56 'Đã xác
// nhận' + TikTok (kênh 48) trạng thái 57 'Chờ khách xác nhận', chỉ đơn
// đủ hàng (nhóm printable của wms-allocation). Gọi wms-allocation để
// tính phân bổ (giống hệt khi mở trang Đối soát) rồi lọc — không tự
// tính lại tồn kho ở đây. LƯU Ý: wms-allocation chỉ xét đơn có trạng
// thái nằm trong print_allowed_statuses (Admin > Lọc & Ưu tiên, mặc
// định '54,55,56,42,40'); nếu 57 chưa có trong đó thì đơn TikTok sẽ
// không bao giờ vào nhóm printable — cả preview lẫn create đều trả
// cảnh báo trong `warnings` khi gặp trường hợp này.
//
// channel: 'shopee' chỉ lấy Shopee, 'tiktok' chỉ lấy TikTok, 'both'
// lấy cả 2. limit: lấy N đơn ĐẦU TIÊN sau khi xếp cũ-trước; null là
// lấy tất cả. Thứ tự "cũ nhất trước": wms-allocation xếp đơn theo
// luật kéo thả của Admin (không chắc là cũ-trước) nên hàm này xếp
// lại theo created_at tăng dần rồi mới cắt limit — đơn nào tạo trước
// thì in trước. counts = số đơn ĐƯỢC CHỌN (sau khi cắt limit),
// eligibleCounts = số đơn đủ điều kiện (trước khi cắt limit).
const selectPrintOrders = async (supabaseAdmin: any, opts?: { channel?: string; limit?: number | null; carrier?: string | null; untilDate?: string | null }) => {
  const channel = opts?.channel || 'both';
  const limit = opts?.limit ?? null;
  const carrier = typeof opts?.carrier === 'string' && opts.carrier.trim() !== '' ? opts.carrier.trim().toUpperCase() : null;
  const untilDate = typeof opts?.untilDate === 'string' && opts.untilDate.trim() !== '' ? opts.untilDate.trim() : null;
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const allocRes = await fetch(`${supabaseUrl}/functions/v1/wms-allocation`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${serviceKey}`, 'apikey': serviceKey },
    body: JSON.stringify({}),
  });
  if (!allocRes.ok) throw new Error('Không gọi được wms-allocation để tính đơn đủ hàng.');
  const alloc = await allocRes.json().catch(() => ({}));
  const printable: any[] = Array.isArray(alloc.printable) ? alloc.printable : [];
  if (channel === 'admin_spx_no_note') {
    // Lịch in Admin SPX không ghi chú: chỉ đơn đủ hàng (printable)
    // thỏa đúng kênh Admin + Đơn mới 54 + SPX + ghi chú trống +
    // chưa in, và không đang nằm trong yêu cầu in chờ nào. Lỗi đọc
    // hàng đợi thì dừng (fail-closed) để không in trùng.
    const { data: pendingRows, error: pendingErr } = await supabaseAdmin
      .from('print_requests')
      .select('order_ids')
      .eq('status', 'pending')
      .limit(1000);
    if (pendingErr) throw new Error('Không kiểm tra được hàng đợi in để tránh in trùng.');
    const pendingIds = new Set<string>(
      (pendingRows || []).flatMap((row: any) => (row.order_ids || []).map(String)),
    );
    const eligible = selectAdminSpxNoNoteOrders(printable, pendingIds, null);
    const selected = limit !== null ? eligible.slice(0, limit) : eligible;
    const warnings: string[] = [];
    try {
      const { data: cfg } = await supabaseAdmin.from('system_configs').select('value').eq('key', 'print_allowed_statuses').maybeSingle();
      const allowedStatuses = String(cfg?.value || '54,55,56,42,40').split(',').map((s: string) => s.trim());
      if (!allowedStatuses.includes('54')) {
        warnings.push('Trạng thái 54 chưa nằm trong print_allowed_statuses (Admin > Lọc & Ưu tiên) nên đơn Admin Đơn mới chưa được tính đủ hàng.');
      }
    } catch { /* Không đọc được cấu hình thì bỏ qua cảnh báo */ }
    const countOf = (rows: any[]) => ({ shopee: 0, tiktok: 0, admin: rows.length, total: rows.length });
    return {
      selected,
      counts: countOf(selected),
      eligibleCounts: countOf(eligible),
      warnings,
      filteredOutCount: 0,
      filterOn: false,
      carrier: 'SPX',
      untilDate,
      availableCarriers: [],
    };
  }
  const inChannel = (o: any) => {
    const ch = String(o.sale_channel);
    const st = String(o.status);
    if (channel === 'shopee') return ch === '42' && st === '56';
    if (channel === 'tiktok') return ch === '48' && st === '57';
    return (ch === '42' && st === '56') || (ch === '48' && st === '57');
  };
  const eligible = printable.filter(inChannel);
  // Lọc chỉ in đơn chưa có mã vận đơn (bật qua bot /setting loc on):
  // đơn đã có carrier_code thì bỏ ra TRƯỚC khi sắp xếp/cắt giới hạn,
  // nên /inshopee 50 khi bật lọc là 50 đơn chưa có mã. Mặc định tắt.
  let filterOn = false;
  let filteredOutCount = 0;
  try {
    const { data: filterCfg } = await supabaseAdmin.from('system_configs').select('value').eq('key', 'telegram_bot_only_no_tracking_code').maybeSingle();
    filterOn = String(filterCfg?.value || '').trim().toLowerCase() === 'true';
  } catch { /* Không đọc được cấu hình thì coi như tắt lọc */ }
  const hasTrackingCode = (o: any) => String(o.carrier_code ?? o.carrierCode ?? '').trim() !== '';
  const withoutCode = filterOn ? eligible.filter((o: any) => !hasTrackingCode(o)) : eligible;
  filteredOutCount = eligible.length - withoutCode.length;
  // Lọc ngày tạo (nếu có): chỉ đơn tạo đến hết 23:59:59 giờ VN ngày đó.
  const cutoffMs = untilDate ? untilDateCutoffMs(untilDate) : null;
  const byDate = cutoffMs === null ? withoutCode : withoutCode.filter((o: any) => isCreatedBy(o, cutoffMs));
  // Lọc ĐVVC (nếu có): khớp mã gõ với tên hãng trong dữ liệu (SPX ->
  // "SPX Express", GHN -> "Giaohangnhanh"...). Liệt kê các hãng đang có
  // để bot gợi ý khi lọc không khớp đơn nào.
  const availableCarriers = carrier ? groupCarrierCounts(byDate) : [];
  const byCarrier = carrier ? byDate.filter((o: any) => matchCarrierName(carrier, o.carrier_name)) : byDate;
  // Xếp Shopee trước, TikTok sau (trong mỗi sàn đơn cũ trước) rồi
  // mới cắt giới hạn — /in 50 mà Shopee có 30 đơn thì lấy hết 30
  // Shopee + 20 TikTok. Nhãn gộp 1 file cũng theo thứ tự này.
  const sorted = sortPrintOrders(byCarrier);
  const selected = limit !== null ? sorted.slice(0, limit) : sorted;
  const countOf = (rows: any[]) => ({
    shopee: rows.filter((o: any) => String(o.sale_channel) === '42').length,
    tiktok: rows.filter((o: any) => String(o.sale_channel) === '48').length,
    admin: rows.filter((o: any) => String(o.sale_channel) === '1').length,
    total: rows.length,
  });
  const counts = countOf(selected);
  const eligibleCounts = countOf(eligible);
  const warnings: string[] = [];
  try {
    const { data: cfg } = await supabaseAdmin.from('system_configs').select('value').eq('key', 'print_allowed_statuses').maybeSingle();
    const allowedStatuses = String(cfg?.value || '54,55,56,42,40').split(',').map((s: string) => s.trim());
    if (!allowedStatuses.includes('57')) {
      warnings.push('Trạng thái 57 chưa nằm trong print_allowed_statuses (Admin > Lọc & Ưu tiên) nên đơn TikTok Chờ khách xác nhận chưa được tính đủ hàng.');
    }
  } catch { /* Không đọc được cấu hình thì bỏ qua cảnh báo */ }
  return { selected, counts, eligibleCounts, warnings, filteredOutCount, filterOn, carrier, untilDate, availableCarriers };
};

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

  try {
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
      { auth: { persistSession: false } }
    );

    // Đọc action trước để phân luồng xác thực:
    // - createPrintRequest / previewPrintRequest / previewSingleOrder /
    //   createSinglePrintRequest: Muse hoặc bot Telegram gọi bằng mã bí
    //   mật chung (PRINT_REQUEST_SECRET, Edge Secret), không có JWT
    //   user — mã chỉ có hiệu lực cho 4 action này, không phải đường
    //   tắt xác thực chung cho các action khác.
    // - Các action còn lại: gate theo từng action (Batch 2) — xem
    //   PERM_BY_ACTION. Thay check user_metadata.is_owner cu (user tu
    //   sua duoc qua auth.updateUser).
    const payload = await req.json().catch(() => ({}));
    const { action } = payload;
    const isPrintRequestAction = action === 'createPrintRequest' || action === 'previewPrintRequest' || action === 'previewSingleOrder' || action === 'createSinglePrintRequest';
    let user: any = null;
    if (isPrintRequestAction) {
      // Mã bí mật: đọc từ body (bot Telegram gửi kèm) hoặc header
      // Authorization Bearer (Muse gọi qua kho bảo mật) — chỉ 1 trong
      // 2 là đủ. Header Bearer ở đây KHÔNG phải JWT user như các action
      // khác, mà chính là mã bí mật chung.
      const headerSecret = (req.headers.get('Authorization') ?? '').replace('Bearer ', '');
      const secret = typeof payload.secret === 'string' && payload.secret
        ? payload.secret
        : headerSecret;
      const expected = Deno.env.get('PRINT_REQUEST_SECRET') || '';
      if (!expected || !timingSafeEqual(secret, expected)) {
        return json({ success: false, message: 'Sai mã bí mật yêu cầu in.' }, 401);
      }
    } else {
      // Quyen theo action (owner luon qua nho hasPermission; manager
      // co gan-full tru 3 quyen owner.*). Tac vu chi doc chi can dang
      // nhap. productDetail tra gia nhap/gia von nen giu owner-only
      // (requireRole 'owner'). syncDeleted ghi bang deleted_orders nen
      // doi sync.trigger. Action khong biet: doi dang nhap roi moi tra
      // 400 o cuoi (fail closed).
      const PERM_BY_ACTION: Record<string, string> = {
        send: 'orders.send',
        cancel: 'orders.cancel',
        edit: 'orders.edit',
        bulkStatus: 'orders.edit',
        create: 'orders.create',
        // Dong goi: tick trang Dong goi la dong duoc (Vinh chot 12/12).
        pack: 'page.packing.dong_goi_don_hang',
        packLock: 'page.packing.dong_goi_don_hang',
        packUnlock: 'page.packing.dong_goi_don_hang',
        packVerify: 'page.packing.dong_goi_don_hang',
        ecomReadyToShip: 'orders.print',
        ecomGetLabel: 'orders.print',
        ecomMergeLabels: 'orders.print',
        printLabel: 'orders.print',
        syncDeleted: 'sync.trigger',
        sendHistory: 'orders.send_history',
        productDetail: 'products.view_cost',
      };
      const READ_ONLY_ACTIONS = ['history', 'shopList', 'tags', 'locations'];
      if (READ_ONLY_ACTIONS.includes(action)) {
        const auth = await requireAuth(req, supabaseAdmin);
        if (auth instanceof Response) return withCors(auth);
        user = auth;
      } else if (Object.prototype.hasOwnProperty.call(PERM_BY_ACTION, action)) {
        const gate = await requirePermission(req, supabaseAdmin, PERM_BY_ACTION[action]);
        if (gate instanceof Response) return withCors(gate);
        user = gate;
      } else {
        const auth = await requireAuth(req, supabaseAdmin);
        if (auth instanceof Response) return withCors(auth);
        user = auth;
      }
    }

    // Ghi log thao tac don cho Owner check lai sau (bang admin_action_logs).
    // Best-effort: ghi loi thi bo qua, khong bao gio lam hong thao tac;
    // bang chua co (chua chay migration) thi lan ghi nay tu bo qua.
    // Batch 2: user co the null o duong bot (ma bi mat, khong co JWT) —
    // khong throw nua: ghi user_id null + source 'telegram-bot' trong
    // details (bang khong co cot source rieng).
    const logOrderActions = async (rows: any[]) => {
      if (rows.length === 0) return;
      try {
        await supabaseAdmin.from('admin_action_logs').insert(rows.map((r) => ({
          user_id: user?.id ?? null,
          user_email: user?.email ?? null,
          ...r,
          details: { ...(r.details || {}), source: user ? 'web' : 'telegram-bot' },
        })));
      } catch { /* Bo qua loi ghi log */ }
    };

    const orderIds: number[] = Array.isArray(payload.orderIds)
      ? payload.orderIds.map((v: unknown) => parseInt(String(v), 10)).filter((n: number) => !Number.isNaN(n))
      : (payload.orderId ? [parseInt(String(payload.orderId), 10)].filter((n: number) => !Number.isNaN(n)) : []);
    // Riêng tags không cần đơn hàng (chỉ lấy danh sách nhãn để lọc),
    // sendHistory cũng vậy (chỉ đọc 5 dòng gần nhất). productDetail
    // chỉ cần productId, syncDeleted không cần tham số nào — cả hai
    // cũng không mang orderIds nên phải miễn kiểm tra này, nếu không
    // sẽ luôn trả 400 'Thiếu ID đơn hàng.'
    if (action !== 'tags' && action !== 'sendHistory' && action !== 'productDetail' && action !== 'syncDeleted' && action !== 'ecomGetLabel' && action !== 'ecomMergeLabels' && action !== 'shopList' && action !== 'create' && action !== 'locations' && action !== 'createPrintRequest' && action !== 'previewPrintRequest' && action !== 'previewSingleOrder' && action !== 'createSinglePrintRequest' && orderIds.length === 0) {
      return json({ success: false, message: 'Thiếu ID đơn hàng.' }, 400);
    }

    if (action === 'previewPrintRequest') {
      // Chỉ đếm đơn in, KHÔNG gửi đơn, KHÔNG lấy nhãn, KHÔNG ghi DB —
      // bot Telegram gọi action này để hiện bản tóm tắt trước khi người
      // dùng bấm Xác nhận. Không cần token Nhanh nên đặt trước bước
      // kiểm tra cấu hình Nhanh bên dưới. counts = số đơn sẽ in (sau
      // khi cắt limit), eligibleCounts = số đơn đủ điều kiện.
      const { channel, limit, carrier, untilDate, error: paramErr } = parseChannelLimit(payload);
      if (paramErr) return json({ success: false, message: paramErr }, 400);
      try {
        const { selected, counts, eligibleCounts, warnings, filteredOutCount, filterOn, availableCarriers } = await selectPrintOrders(supabaseAdmin, { channel, limit, carrier, untilDate });
        // Cảnh báo khách cho đúng tập đơn sẽ in (bot hiện trước xác
        // nhận). Lỗi kiểm tra -> 500 fail-closed, không preview "sạch".
        const alertCtx = await loadAlertContext(supabaseAdmin, selected.map((o: any) => o.id));
        return json({ success: true, counts, eligibleCounts, channel, limit, carrier, untilDate, availableCarriers, warnings, filteredOutCount, filterOn, customerAlerts: summarizeAlertGroups(alertCtx.groups) });
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tính được đơn đủ hàng.' }, 500);
      }
    }

    if (action === 'previewSingleOrder') {
      // Tra 1 đơn theo mã trên Đối soát để bot hiện bản xem trước
      // (đơn sàn: xác nhận gửi + in; đơn admin: hỏi gửi ĐVVC không).
      // Chỉ đọc DB, KHÔNG gửi đơn, KHÔNG ghi DB — đặt trước bước kiểm
      // tra cấu hình Nhanh như previewPrintRequest.
      const orderIdRaw = typeof payload.orderId === 'string' ? payload.orderId.trim() : String(payload.orderId ?? '').trim();
      if (!/^\d+$/.test(orderIdRaw)) {
        return json({ success: false, message: 'Mã đơn không đúng. Ví dụ: /in 898312368' }, 400);
      }
      const wantChannel = typeof payload.channel === 'string' ? payload.channel : 'both';
      let orderRow: any = null;
      try {
        const { data } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel, status, carrier_code, carrier_name, created_by_name, created_at, ecom_order_id')
          .eq('id', orderIdRaw)
          .maybeSingle();
        orderRow = data || null;
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tra được đơn này.' }, 500);
      }
      if (!orderRow) {
        return json({ success: false, message: `Không tìm thấy đơn ${orderIdRaw}.` }, 400);
      }
      const ch = Number(orderRow.sale_channel);
      const kind = ch === 1 ? 'admin' : (ch === 42 || ch === 48 || ch === 41 ? 'platform' : null);
      if (!kind) {
        return json({ success: false, message: `Đơn ${orderIdRaw} thuộc kênh chưa hỗ trợ in qua bot.` }, 400);
      }
      if (wantChannel === 'shopee' && ch !== 42) {
        return json({ success: false, message: `Đơn ${orderIdRaw} không phải đơn Shopee.` }, 400);
      }
      if (wantChannel === 'tiktok' && ch !== 48) {
        return json({ success: false, message: `Đơn ${orderIdRaw} không phải đơn TikTok.` }, 400);
      }
      const singleAlertCtx = await loadAlertContext(supabaseAdmin, [orderIdRaw]);
      return json({
        success: true,
        customerAlerts: summarizeAlertGroups(singleAlertCtx.groups),
        order: {
          id: String(orderRow.id),
          kind,
          channel: ch,
          status: Number(orderRow.status),
          carrierCode: orderRow.carrier_code || null,
          carrierName: orderRow.carrier_name || null,
          createdBy: orderRow.created_by_name || null,
          createdAt: orderRow.created_at || null,
          ecomOrderId: orderRow.ecom_order_id || null,
        },
      });
    }

    const { data: configs } = await supabaseAdmin
      .from('system_configs')
      .select('key, value')
      .in('key', ['nhanh_app_id', 'nhanh_business_id', 'nhanh_access_token']);
    const configMap: Record<string, string> = {};
    configs?.forEach((c) => { configMap[c.key] = c.value; });
    const accessToken = configMap['nhanh_access_token'];
    const appId = configMap['nhanh_app_id'];
    const bizId = configMap['nhanh_business_id'] || '';

    if (!accessToken || !appId) {
      return json({ success: false, message: 'Chưa cấu hình API Nhanh.vn (thiếu App ID hoặc Access Token). Vào Admin cấu hình lại rồi thử lại.' });
    }

    const parseNhanh = async (res: Response) => {
      const text = await res.text();
      try { return JSON.parse(text); } catch {
        return { code: 0, messages: [`Nhanh.vn trả về dữ liệu không đọc được: ${text.substring(0, 200)}`] };
      }
    };
    const nhanhErr = (r: any) =>
      Array.isArray(r.messages) ? r.messages.join(', ') : (r.messages || r.message || r.errorCode || 'Nhanh.vn từ chối yêu cầu.');

    // Gọi API Nhanh có thử lại khi lỗi mạng/DNS (ví dụ lỗi "failed to
    // lookup address information" của Supabase Edge Runtime): những lỗi
    // này xảy ra trước khi request tới được Nhanh nên thử lại là an
    // toàn, và gửi đơn vốn đã xử lý ERR_ORDER_EXISTED nếu trùng. Chỉ
    // thử lại khi fetch ném lỗi, không thử lại khi Nhanh đã trả lỗi.
    const fetchWithRetry = async (url: string, init: RequestInit, attempts = 3) => {
      let lastError: any = null;
      for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
          return await fetch(url, init);
        } catch (e: any) {
          lastError = e;
          if (attempt < attempts) await new Promise(r => setTimeout(r, 1000 * attempt));
        }
      }
      throw lastError;
    };
    // API POS (order/*): Authorization là token thô, theo đúng tài liệu.
    const callPos = async (path: string, body: unknown) => {
      const res = await fetchWithRetry(`https://pos.open.nhanh.vn/v3.0${path}?appId=${appId}&businessId=${bizId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': accessToken },
        body: JSON.stringify(body),
      });
      return parseNhanh(res);
    };


    // API in don moi cua Nhanh (order/printlabel): tao link PDF/HTML
    // toi da 100 don/lan, link han 24h. API tu no khong doi trang thai
    // don/ghi nguoi in; markPrintedOrdersPacking lam viec do ngay sau
    // khi tao link thanh cong.
    // Co canh bao khach thi tai PDF ve, overlay dung trang tung don
    // (docs: moi don 1 trang; lech so trang thi dung, khong in sai).

    // Sau khi Nhanh tao link in thanh cong: don truoc dong goi
    // (54/55/56/57) chuyen sang 42 Dang dong goi tren Nhanh + WMS.
    // Don da dong/gui/huy/hoan khong keo lui. Moi don ghi rieng
    // printed_at + nguoi in tren orders va 1 dong admin_action_logs.
    const markPrintedOrdersPacking = async (
      orderIds: number[],
      printOptions: { type: string; paper: string; format: string },
      actorOverride?: { id?: string | null; email?: string | null; name?: string | null },
    ) => {
      const printedAt = new Date().toISOString();
      const actorEmail = actorOverride?.email ?? user?.email ?? null;
      const actorName = actorOverride?.name
        || user?.user_metadata?.full_name
        || user?.user_metadata?.name
        || (actorEmail ? String(actorEmail).split('@')[0] : 'telegram-bot');
      const wmsStatus = new Map<number, number>();
      try {
        const { data } = await supabaseAdmin.from('orders')
          .select('id, status')
          .in('id', orderIds.map(String));
        (data || []).forEach((row: any) => wmsStatus.set(Number(row.id), Number(row.status)));
      } catch { /* Dung trang thai Nhanh ben duoi */ }

      const nhanhStatus = new Map<number, number>();
      try {
        const r = await callPos('/order/list', {
          filters: { ids: orderIds },
          paginator: { size: orderIds.length },
        });
        if (r.code === 1 && Array.isArray(r.data)) {
          const counts = new Map<number, number>();
          r.data.forEach((row: any) => {
            const id = Number(row?.info?.id ?? row?.id);
            if (orderIds.includes(id)) counts.set(id, (counts.get(id) || 0) + 1);
          });
          r.data.forEach((row: any) => {
            const id = Number(row?.info?.id ?? row?.id);
            const status = Number(row?.info?.status ?? row?.status);
            if (orderIds.includes(id) && counts.get(id) === 1 && Number.isFinite(status)) {
              nhanhStatus.set(id, status);
            }
          });
        }
      } catch { /* Fallback trang thai WMS */ }

      const updates: any[] = orderIds.map((orderId) => {
        const statusBefore = nhanhStatus.get(orderId) ?? wmsStatus.get(orderId) ?? null;
        return {
          orderId,
          statusBefore,
          statusAfter: statusBefore,
          transition: planPrintStatusTransition(statusBefore),
          ok: true,
          error: null as string | null,
        };
      });

      const toTransition = updates.filter((u) => u.transition === 'transition');
      for (let i = 0; i < toTransition.length; i += 5) {
        await Promise.all(toTransition.slice(i, i + 5).map(async (u) => {
          try {
            const r = await callPos('/order/edit', { info: { id: u.orderId, status: PRINT_PACKING_STATUS } });
            if (r.code !== 1) throw new Error(nhanhErr(r));
            u.statusAfter = PRINT_PACKING_STATUS;
          } catch (e: any) {
            u.ok = false;
            u.error = e?.message || 'Không đổi được trạng thái Đang đóng gói trên Nhanh.';
          }
        }));
      }
      updates.forEach((u) => {
        if (u.transition === 'already_packing') u.statusAfter = PRINT_PACKING_STATUS;
      });

      try {
        const { error } = await supabaseAdmin.from('orders').update({
          printed_at: printedAt,
          printed_by_name: actorName,
          printed_by_email: actorEmail,
          updated_at: printedAt,
        }).in('id', orderIds.map(String));
        if (error) throw error;
        const packingIds = updates
          .filter((u) => u.ok && u.statusAfter === PRINT_PACKING_STATUS)
          .map((u) => String(u.orderId));
        if (packingIds.length) {
          const { error: statusErr } = await supabaseAdmin.from('orders')
            .update({ status: PRINT_PACKING_STATUS, updated_at: printedAt })
            .in('id', packingIds);
          if (statusErr) throw statusErr;
        }
      } catch (e: any) {
        updates.forEach((u) => {
          if (u.ok) {
            u.ok = false;
            u.error = `Đã tạo link in nhưng chưa ghi được WMS: ${e?.message || e}`;
          }
        });
      }

      await logOrderActions(updates.map((u) => ({
        user_id: actorOverride?.id ?? user?.id ?? null,
        user_email: actorEmail,
        action: 'print_label',
        target_type: 'order',
        target_id: String(u.orderId),
        details: {
          printed_by_name: actorName,
          printed_by_email: actorEmail,
          printed_at: printedAt,
          type: printOptions.type,
          paper: printOptions.paper,
          format: printOptions.format,
          status_before: u.statusBefore,
          status_after: u.statusAfter,
          transition: u.transition,
          error: u.error,
        },
        result: u.ok ? 'ok' : 'failed',
      })));
      return updates;
    };

    // PDF K80 của Nhanh có thể nằm trên trang cao/rộng hơn khổ 80mm,
    // in "Vừa với giấy" bị thu hẹp ngang. Đo hộp nội dung từng trang,
    // cắt trắng thừa và scale về đúng rộng 80mm trước khi overlay ghi
    // chú. Lỗi đo/cắt từng trang thì giữ nguyên trang đó, không làm
    // hỏng cả lô in.
    const normalizeK80Pdf = (pdf: any) => {
      const pageSizes: Array<Record<string, number | boolean>> = [];
      const decodeStreamText = (stream: any): string => {
        try {
          return new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
        } catch {
          return '';
        }
      };
      const streamText = (contents: any): string => {
        const obj = pdf.context.lookup(contents);
        if (!obj) return '';
        if (obj instanceof PDFArray) {
          const parts: string[] = [];
          for (let i = 0; i < obj.size(); i += 1) parts.push(streamText(obj.get(i)));
          return parts.join('\n');
        }
        return decodeStreamText(obj);
      };
      const contentBoxOf = (page: any, pageBox: any) => {
        const visitForm = (resources: any, name: string, matrix: any, depth: number): any => {
          if (depth > 4 || !resources) return null;
          try {
            const xobjects = pdf.context.lookup(resources.lookup(PDFName.of('XObject')));
            const ref = xobjects?.get?.(PDFName.of(name));
            const stream = ref ? pdf.context.lookup(ref) : null;
            if (!stream?.dict) return null;
            const subtype = stream.dict.lookup(PDFName.of('Subtype'))?.toString?.() || '';
            if (!subtype.includes('Form')) return null;
            const matrixArr = stream.dict.lookup(PDFName.of('Matrix'));
            const formMatrix = matrixArr instanceof PDFArray && matrixArr.size() === 6
              ? Array.from({ length: 6 }, (_, i) => Number(matrixArr.lookup(i)?.asNumber?.() ?? 0))
              : [1, 0, 0, 1, 0, 0];
            const [a, b, c, d, e, f] = matrix;
            const [g, h, i2, j, k, l] = formMatrix;
            const initialMatrix = [
              a * g + c * h, b * g + d * h,
              a * i2 + c * j, b * i2 + d * j,
              a * k + c * l + e, b * k + d * l + f,
            ];
            const formResources = stream.dict.lookup(PDFName.of('Resources')) || resources;
            return estimatePdfContentBox(decodeStreamText(stream), {
              initialMatrix: initialMatrix as any,
              pageBox,
              onXObject: (childName: string, childMatrix: any) =>
                visitForm(formResources, childName, childMatrix, depth + 1),
            });
          } catch {
            return null;
          }
        };
        try {
          const resources = page.node.Resources();
          return estimatePdfContentBox(streamText(page.node.Contents()), {
            pageBox,
            onXObject: (name: string, matrix: any) => visitForm(resources, name, matrix, 0),
          });
        } catch {
          return null;
        }
      };

      for (const page of pdf.getPages()) {
        const cropBox = page.getCropBox();
        const pageBox = {
          minX: cropBox.x,
          minY: cropBox.y,
          maxX: cropBox.x + cropBox.width,
          maxY: cropBox.y + cropBox.height,
        };
        const rotation = page.getRotation?.().angle || 0;
        if (rotation % 360 !== 0) {
          pageSizes.push({ width: cropBox.width, height: cropBox.height, normalized: false });
          continue;
        }
        try {
          const contentBox = contentBoxOf(page, pageBox);
          const plan = planK80PageNormalization(pageBox, contentBox);
          page.translateContent(-plan.cropX, -plan.cropY);
          // Kéo ngang/nén dọc nhẹ: bill K80 gốc cao ~184mm, in vừa tem
          // 4x6 bị ép hẹp/dọc; tràn ngang hơn giống bản HTML Nhanh.
          page.scaleContent(plan.scaleX, plan.scaleY);
          page.setMediaBox(0, 0, plan.outputWidth, plan.outputHeight);
          page.setCropBox(0, 0, plan.outputWidth, plan.outputHeight);
          page.setBleedBox(0, 0, plan.outputWidth, plan.outputHeight);
          page.setTrimBox(0, 0, plan.outputWidth, plan.outputHeight);
          page.setArtBox(0, 0, plan.outputWidth, plan.outputHeight);
          pageSizes.push({
            sourceWidth: Math.round(cropBox.width * 10) / 10,
            sourceHeight: Math.round(cropBox.height * 10) / 10,
            width: Math.round(plan.outputWidth * 10) / 10,
            height: Math.round(plan.outputHeight * 10) / 10,
            scale: Math.round(plan.scale * 1000) / 1000,
            scaleX: Math.round(plan.scaleX * 1000) / 1000,
            scaleY: Math.round(plan.scaleY * 1000) / 1000,
            measured: !!plan.contentBox,
            normalized: true,
          });
        } catch {
          pageSizes.push({ width: cropBox.width, height: cropBox.height, normalized: false });
        }
      }
      return pageSizes;
    };

    const createNhanhPrintLinks = async (rawIds: unknown[], optionsPayload: any, actorOverride?: { id?: string | null; email?: string | null; name?: string | null }) => {
      const ids = normalizePrintOrderIds(rawIds);
      if (!ids.length) throw new Error('Thiếu ID đơn hàng hợp lệ để in qua Nhanh.');
      const options = resolveNhanhPrintOptions(optionsPayload);
      if (options.error) throw new Error(options.error);
      // Preview chèn vị trí: tải PDF bill thật (kèm overlay cảnh báo khách
      // nếu có) nhưng CHƯA chèn vị trí; frontend hiện popup kéo khung rồi
      // mới overlay/in. Dùng chung cho bill Nhanh, tránh hai logic chèn.
      const locationPreview = optionsPayload?.locationPreview === true;
      // Lịch in Admin A6: luôn tải PDF về lưu Storage (link .pdf ký
      // hạn) để hàng đợi máy in gộp chung với các file PDF đang chờ
      // thành 1 file, thay vì link Nhanh không chắc đuôi .pdf.
      const forceStoredPdf = optionsPayload?.forceStoredPdf === true;
      const alertCtx = await loadAlertContext(supabaseAdmin, ids);
      const hasAlertNotes = [...alertCtx.notes.values()].some((notes) => notes.length > 0);
      // K80 dựng lại từ dữ liệu đơn theo bố cục HTML Nhanh (chữ
      // thoáng 80mm, bảng SL/Giá thẳng cột); PDF API k80 của
      // Nhanh bó hẹp dọc, kéo giãn không sửa được chỗ xuống dòng.
      const normalizeK80 = options.type === 'k80';
      const format = hasAlertNotes || locationPreview || normalizeK80 || forceStoredPdf ? 'pdf' : options.format;
      const printUrls: string[] = [];
      const printChunks: Array<{
        url: string;
        orderIds: number[];
        pageCount?: number;
        pages?: Array<{ orderId: string; pageIndex: number; firstPage: boolean }>;
        pageSizes?: Array<Record<string, number | boolean>>;
      }> = [];
      const allPageSizes: Array<Record<string, number | boolean>> = [];
      const printedIds: number[] = [];
      const statusUpdates: any[] = [];
      const failed: Array<{ orderId: number; error: string }> = [];
      let expiresAt: number | null = null;

      const requestPrintLink = async (requestedIds: number[]) => {
        let chunk = [...requestedIds];
        while (chunk.length) {
          const r = await callPos('/order/printlabel', {
            ids: chunk,
            type: options.type,
            paper: options.paper,
            format,
          });
          if (r.code !== 1 || !r.data?.printLink) {
            const invalidIds = invalidPrintOrderIds(r).filter((id) => chunk.includes(id));
            if (invalidIds.length) {
              invalidIds.forEach((orderId) => failed.push({
                orderId,
                error: 'Đơn không tồn tại trên Nhanh hoặc token không được cấp kho của đơn.',
              }));
              chunk = chunk.filter((id) => !invalidIds.includes(id));
              continue;
            }
            const message = nhanhErr(r);
            if (r.errorCode === 'ERR_403') {
              throw new Error('Token Nhanh chưa có quyền In đơn hàng (orderPrintLabel). Vào open.nhanh.vn cấp quyền này cho app rồi cấp lại token trong Admin WMS.');
            }
            if (r.errorCode) throw new Error(`Nhanh printlabel ${r.errorCode}: ${message}`);
            throw new Error(message);
          }
          const chunkExpiresAt = Number(r.data.expiredAt) || null;
          if (chunkExpiresAt) expiresAt = expiresAt === null ? chunkExpiresAt : Math.min(expiresAt, chunkExpiresAt);
          return { ids: chunk, printLink: String(r.data.printLink) };
        }
        return { ids: [] as number[], printLink: '' };
      };

      // Mẫu bill doanh nghiệp có thể tràn trang phụ nên PDF 15 đơn có
      // thể hơn 15 trang. Lệch trang thì chia đôi lô, tải lại từng nửa
      // (tới từng đơn nếu cần) để biết chính xác đơn nào có bao nhiêu
      // trang; không còn đoán trang i là đơn i và không dừng cả lô.
      const fetchPrintPdf = async (requestedIds: number[]): Promise<{
        pdf: any;
        entries: Array<{ orderId: number; pageCount: number }>;
      }> => {
        const { ids: validIds, printLink } = await requestPrintLink(requestedIds);
        if (!validIds.length) {
          return { pdf: await PDFDocument.create(), entries: [] };
        }
        const res = await fetchWithRetry(printLink, { method: 'GET' });
        const contentType = res.headers.get('content-type') || '';
        if (!res.ok || !contentType.toLowerCase().includes('application/pdf')) {
          throw new Error('Nhanh không trả PDF in đơn để gắn ghi chú/xem trước vị trí. Chưa in để tránh sót thông tin.');
        }
        const pdf = await PDFDocument.load(await res.arrayBuffer());
        const pageCount = pdf.getPageCount();
        if (!shouldSplitPrintChunk(pageCount, validIds.length)) {
          return {
            pdf,
            entries: validIds.length === 1
              ? [{ orderId: validIds[0], pageCount }]
              : validIds.map((orderId) => ({ orderId, pageCount: 1 })),
          };
        }
        const [leftIds, rightIds] = splitPrintChunk(validIds);
        const left = await fetchPrintPdf(leftIds);
        const right = await fetchPrintPdf(rightIds);
        const merged = await PDFDocument.create();
        for (const part of [left.pdf, right.pdf]) {
          const pages = await merged.copyPages(part, part.getPageIndices());
          pages.forEach((page: any) => merged.addPage(page));
        }
        return { pdf: merged, entries: [...left.entries, ...right.entries] };
      };

      // Dựng PDF K80 từng đơn 1 trang đúng khổ 80mm từ dữ liệu tươi
      // order/list của Nhanh (fallback raw_data WMS khi lỗi mạng).
      const buildK80Pdf = async (requestedIds: number[]) => {
        const freshById = new Map<number, any>();
        let freshOk = false;
        try {
          const r = await callPos('/order/list', {
            filters: { ids: requestedIds },
            paginator: { size: requestedIds.length },
          });
          if (r.code === 1 && Array.isArray(r.data)) {
            freshOk = true;
            for (const row of r.data) {
              const id = Number(row?.info?.id ?? row?.id);
              if (requestedIds.includes(id) && !freshById.has(id)) freshById.set(id, row);
            }
          }
        } catch { /* fallback DB bên dưới */ }
        const fallbackById = new Map<string, any>();
        try {
          const { data } = await supabaseAdmin.from('orders')
            .select('id, depot_id, customer_name, customer_phone, customer_address, description, cod_amount, raw_data, order_products (product_name, quantity, price)')
            .in('id', requestedIds.map(String));
          for (const row of data || []) fallbackById.set(String(row.id), row);
        } catch { /* chỉ dùng dữ liệu tươi */ }

        const pdf = await PDFDocument.create();
        pdf.registerFontkit(fontkit);
        const boldFont = await pdf.embedFont(await loadOverlayFontBytes(supabaseAdmin));
        const regularBytes = await loadRegularFontBytes();
        const regularFont = regularBytes ? await pdf.embedFont(regularBytes) : boldFont;
        const measure = (text: string, bold: boolean, size: number) =>
          (bold ? boldFont : regularFont).widthOfTextAtSize(text, size);
        const entries: Array<{ orderId: number; pageCount: number }> = [];
        const pageSizes: Array<Record<string, number | boolean>> = [];
        const contentBottomByOrder = new Map<string, number>();
        for (const orderId of requestedIds) {
          const fresh = freshById.get(orderId);
          if (freshOk && !fresh) {
            failed.push({ orderId, error: 'Đơn không tồn tại trên Nhanh hoặc token không được cấp kho của đơn.' });
            continue;
          }
          const fallback = fallbackById.get(String(orderId)) || {};
          const model = buildK80BillModel(fresh || fallback.raw_data || null, fallback);
          if (!model || !model.products.length) {
            failed.push({ orderId, error: 'Không đủ dữ liệu đơn để dựng Bill K80.' });
            continue;
          }
          // Chừa chỗ dưới nội dung cho khung ghi chú chèn (nếu đơn
          // khớp rule) để khung neo dưới bill không tràn khỏi trang.
          const alertNotes = alertCtx.notes.get(String(orderId)) || [];
          let reserveBottom = 0;
          if (alertNotes.length) {
            const item = alertNotes[0];
            const pos = item.position?.k80;
            const frameWidth = Math.min(219, Math.max(90, Number(pos?.width) || 211));
            const iconWidth = Math.min(52, Math.max(30, item.style.iconSize + 12));
            const usable = Math.max(40, frameWidth - 16 - iconWidth);
            let lineCount = 1;
            let cur = '';
            for (const word of item.text.split(/\s+/).filter(Boolean)) {
              const next = cur ? `${cur} ${word}` : word;
              if (measure(next, true, item.style.fontSize) <= usable || !cur) cur = next;
              else { lineCount += 1; cur = word; }
            }
            const boxHeight = Math.ceil(Math.max(
              item.style.iconSize + 16,
              lineCount * item.style.fontSize * 1.3 + 16,
            ));
            const offset = pos?.anchor === 'page' ? 8 : Math.max(0, Number(pos?.yTop ?? 8) || 0);
            reserveBottom = offset + boxHeight + 4;
          }
          const layout = layoutK80Bill(model, measure, { reserveBottom });
          contentBottomByOrder.set(String(orderId), layout.contentBottom);
          const page = pdf.addPage([layout.width, layout.height]);
          // Mã vạch Code128 mã đơn, căn giữa như bill Nhanh.
          const widths = code128BarWidths(model.orderId);
          const totalModules = widths.reduce((a, b) => a + b, 0);
          const moduleWidth = layout.barcode.width / totalModules;
          let barX = layout.barcode.x;
          widths.forEach((w, i) => {
            if (i % 2 === 0) {
              page.drawRectangle({
                x: barX,
                y: layout.height - layout.barcode.yTop - layout.barcode.height,
                width: w * moduleWidth,
                height: layout.barcode.height,
                color: rgb(0, 0, 0),
              });
            }
            barX += w * moduleWidth;
          });
          for (const line of layout.lines) {
            for (const run of line.runs) {
              page.drawText(run.text, {
                x: run.x,
                y: layout.height - line.yTop - run.size,
                size: run.size,
                font: run.bold ? boldFont : regularFont,
                color: rgb(0, 0, 0),
              });
            }
          }
          entries.push({ orderId, pageCount: 1 });
          pageSizes.push({
            width: Math.round(layout.width * 10) / 10,
            height: Math.round(layout.height * 10) / 10,
            rebuilt: true,
            normalized: true,
          });
        }
        return { pdf, entries, pageSizes, contentBottomByOrder };
      };

      for (const initialChunk of chunkPrintOrderIds(ids)) {
        if (!hasAlertNotes && !locationPreview && !normalizeK80 && !forceStoredPdf) {
          const { ids: chunk, printLink } = await requestPrintLink(initialChunk);
          if (!chunk.length) continue;
          printUrls.push(printLink);
          printChunks.push({ url: printLink, orderIds: [...chunk] });
          printedIds.push(...chunk);
          statusUpdates.push(...await markPrintedOrdersPacking(chunk, { ...options, format }, actorOverride));
          continue;
        }
        const built = normalizeK80 ? await buildK80Pdf(initialChunk) : null;
        const { pdf, entries } = built || await fetchPrintPdf(initialChunk);
        if (!entries.length) continue;
        const manifest = buildPrintPageManifest(entries);
        if (manifest.totalPages !== pdf.getPageCount()) {
          throw new Error(`Không map được trang PDF bill Nhanh (${pdf.getPageCount()} trang/${entries.length} đơn) nên dừng để tránh chèn nhầm đơn.`);
        }
        const pageSizes = built ? built.pageSizes : undefined;
        if (pageSizes) allPageSizes.push(...pageSizes);
        await drawAlertOverlay(pdf, manifest, alertCtx, supabaseAdmin, options.type === 'k80' ? 'k80' : 'bill', built?.contentBottomByOrder || null);
        const path = `printlabel/${crypto.randomUUID()}.pdf`;
        const { error: uploadErr } = await supabaseAdmin.storage.from('print-jobs')
          .upload(path, await pdf.save(), { contentType: 'application/pdf', upsert: false });
        if (uploadErr) throw new Error(`Không lưu được PDF in có ghi chú: ${uploadErr.message}`);
        const { data: signed, error: signErr } = await supabaseAdmin.storage.from('print-jobs')
          .createSignedUrl(path, 24 * 3600);
        if (signErr || !signed?.signedUrl) throw new Error('Không tạo được liên kết PDF in có ghi chú.');
        const chunk = entries.map((entry) => entry.orderId);
        printUrls.push(signed.signedUrl);
        printChunks.push({
          url: signed.signedUrl,
          orderIds: chunk,
          pageCount: manifest.totalPages,
          pages: manifest.pages,
          pageSizes,
        });
        printedIds.push(...chunk);
        statusUpdates.push(...await markPrintedOrdersPacking(chunk, { ...options, format }, actorOverride));
      }
      return {
        printUrls,
        printChunks,
        printUrl: printUrls[0] || null,
        orderIds: printedIds,
        failed,
        statusUpdates,
        packingCount: statusUpdates.filter((u) => u.ok && u.statusAfter === PRINT_PACKING_STATUS).length,
        statusUpdateFailed: statusUpdates.filter((u) => !u.ok).length,
        expiresAt,
        customerAlerts: summarizeAlertGroups(alertCtx.groups),
        type: options.type,
        paper: options.paper,
        format,
        locationPreview,
        pageSizes: allPageSizes.length ? allPageSizes : undefined,
      };
    };

    if (action === 'printLabel') {
      if (payload.locationPreview === true && !hasPermission(user, 'orders.print_insert_location')) {
        return json({ success: false, message: 'Bạn không có quyền in chèn vị trí (cần quyền orders.print_insert_location).' }, 403);
      }
      try {
        const result = await createNhanhPrintLinks(orderIds, payload);
        await logOrderActions([{
          action: 'print_label',
          target_type: 'order',
          target_id: null,
          details: {
            total_count: orderIds.length,
            ok_count: result.orderIds.length,
            fail_count: result.failed.length,
            type: result.type,
            paper: result.paper,
            format: result.format,
            packing_count: result.packingCount,
            status_update_failed: result.statusUpdateFailed,
            page_sizes: result.pageSizes || null,
          },
          result: result.failed.length || result.statusUpdateFailed ? (result.orderIds.length ? 'partial' : 'failed') : 'ok',
        }]);
        return json({
          success: result.printUrls.length > 0,
          ...result,
          message: !result.printUrls.length
            ? 'Không tạo được link in cho đơn nào.'
            : result.statusUpdateFailed
              ? `Đã tạo link in nhưng ${result.statusUpdateFailed} đơn chưa đổi/ghi được trạng thái Đang đóng gói.`
              : undefined,
        }, result.printUrls.length ? 200 : 400);
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tạo được link in qua Nhanh.' }, 400);
      }
    }

    if (action === 'history') {
      // Chỉ 1 đơn (popup chi tiết). Lấy cả 2 loại: thao tác trên Nhanh
      // và lịch sử từ hãng vận chuyển.
      const orderId = orderIds[0];
      const [loguser, logcarrier] = await Promise.all([
        callPos('/order/history', { filters: { orderIds: [orderId], type: 'loguser' } }),
        callPos('/order/history', { filters: { orderIds: [orderId], type: 'logcarrier' } }),
      ]);
      if (loguser.code !== 1 && logcarrier.code !== 1) {
        return json({ success: false, message: nhanhErr(loguser.code !== 1 ? loguser : logcarrier) });
      }
      const logs: any[] = [];
      if (loguser.code === 1) (loguser.data || []).forEach((l: any) => logs.push({ ...l, source: 'Nhanh' }));
      if (logcarrier.code === 1) (logcarrier.data || []).forEach((l: any) => logs.push({ ...l, source: 'Hãng vận chuyển' }));
      logs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      return json({ success: true, data: logs });
    }

    if (action === 'tags') {
      // Cache 24h trong bảng nhanh_tags (tài liệu khuyên cache vì nhãn
      // rất ít thay đổi). Bảng chưa có (chưa chạy migration) thì bỏ qua
      // cache, gọi API trực tiếp.
      let cached: any[] = [];
      try {
        const { data } = await supabaseAdmin
          .from('nhanh_tags')
          .select('tag_id, name, bg_color, text_color, status, updated_at')
          .order('name');
        cached = data || [];
      } catch { cached = []; }
      const newest = cached.reduce((m, r) => Math.max(m, new Date(r.updated_at).getTime() || 0), 0);
      if (cached.length > 0 && Date.now() - newest < 24 * 3600 * 1000) {
        return json({ success: true, data: cached.map((r) => ({ id: r.tag_id, name: r.name, bgColor: r.bg_color, textColor: r.text_color, status: r.status })) });
      }
      const r = await callPos('/order/tags', { filters: {}, paginator: { size: 100 } });
      if (r.code !== 1) {
        if (cached.length > 0) {
          return json({ success: true, stale: true, data: cached.map((x) => ({ id: x.tag_id, name: x.name, bgColor: x.bg_color, textColor: x.text_color, status: x.status })) });
        }
        return json({ success: false, message: nhanhErr(r) });
      }
      const rows = (r.data || []).map((t: any) => ({
        tag_id: String(t.id), name: t.name, bg_color: t.bgColor || null,
        text_color: t.textColor || null, status: t.status ?? null,
        updated_at: new Date().toISOString(),
      }));
      if (rows.length > 0) {
        await supabaseAdmin.from('nhanh_tags').upsert(rows, { onConflict: 'tag_id' }).then(() => {});
      }
      return json({ success: true, data: r.data || [] });
    }

    if (action === 'edit') {
      // Chỉ 1 đơn (popup chi tiết). Tài liệu dặn: chỉ truyền trường cần
      // đổi, truyền rỗng là xóa dữ liệu.
      const info: Record<string, unknown> = { id: orderIds[0] };
      if (typeof payload.description === 'string') info.description = payload.description;
      if (typeof payload.privateDescription === 'string') info.privateDescription = payload.privateDescription;
      if (payload.status) info.status = parseInt(String(payload.status), 10);
      if (Array.isArray(payload.tagIds)) {
        info.tagIds = payload.tagIds.map((n: unknown) => parseInt(String(n), 10)).filter((n: number) => !Number.isNaN(n));
      }
      // Ngay giao/hoan: Nhanh yeu cau ngay khi doi sang Thanh cong (60)
      // hoac Da hoan (72); truong ngay duy nhat trong API sua don la
      // carrier.deliveryDate (yyyy-mm-dd).
      const carrier: Record<string, unknown> = {};
      if (typeof payload.deliveryDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.deliveryDate)) carrier.deliveryDate = payload.deliveryDate;
      if (Object.keys(info).length <= 1 && Object.keys(carrier).length === 0) {
        return json({ success: false, message: 'Chưa nhập thông tin nào cần sửa.' });
      }
      const r = await callPos('/order/edit', Object.keys(carrier).length ? { info, carrier } : { info });
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      // Chi ghi ten truong da doi, khong ghi noi dung ghi chu vao log.
      await logOrderActions([{
        action: 'edit',
        target_type: 'order',
        target_id: String(orderIds[0]),
        details: { fields: [...Object.keys(info).filter((k) => k !== 'id'), ...(Object.keys(carrier).length ? ['deliveryDate'] : [])], status: info.status ?? null },
        result: 'ok',
      }]);
      return json({ success: true, data: r.data });
    }

    if (action === 'bulkStatus') {
      const targetStatus = parseInt(String(payload.status ?? ''), 10);
      const allowedStatuses = [54, 55, 57, 56, 42, 40, 43, 59, 60, 61, 71, 74, 72, 68, 73, 58, 63, 64];
      if (!allowedStatuses.includes(targetStatus)) {
        return json({ success: false, message: 'Trạng thái đích không hợp lệ.' }, 400);
      }
      if (orderIds.length > 500) {
        return json({ success: false, message: 'Mỗi lần đổi trạng thái tối đa 500 đơn.' }, 400);
      }
      const deliveryDate = typeof payload.deliveryDate === 'string' ? payload.deliveryDate : '';
      if ((targetStatus === 60 || targetStatus === 72) && !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) {
        return json({ success: false, message: 'Chọn ngày giao/hoàn vì Nhanh yêu cầu khi đổi sang trạng thái này.' }, 400);
      }
      const uniqueIds = [...new Set(orderIds)];
      const before = new Map<number, number | null>();
      try {
        const { data } = await supabaseAdmin.from('orders').select('id, status').in('id', uniqueIds.map(String));
        (data || []).forEach((row: any) => before.set(Number(row.id), Number(row.status)));
      } catch { /* Log van ghi duoc trang thai dich */ }
      const results: any[] = uniqueIds.map((id) => ({
        id,
        ok: false,
        statusBefore: before.get(id) ?? null,
        status: targetStatus,
        message: null as string | null,
      }));
      for (let i = 0; i < results.length; i += 5) {
        await Promise.all(results.slice(i, i + 5).map(async (result) => {
          try {
            const body: any = { info: { id: result.id, status: targetStatus } };
            if (targetStatus === 60 || targetStatus === 72) body.carrier = { deliveryDate };
            const r = await callPos('/order/edit', body);
            if (r.code !== 1) throw new Error(nhanhErr(r));
            result.ok = true;
          } catch (e: any) {
            result.message = e?.message || 'Nhanh từ chối đổi trạng thái.';
          }
        }));
      }
      const okIds = results.filter((r) => r.ok).map((r) => String(r.id));
      if (okIds.length) {
        const { error } = await supabaseAdmin.from('orders')
          .update({ status: targetStatus, updated_at: new Date().toISOString() })
          .in('id', okIds);
        if (error) {
          results.forEach((r) => {
            if (r.ok) {
              r.ok = false;
              r.message = `Nhanh đã đổi nhưng WMS chưa cập nhật: ${error.message}`;
            }
          });
        }
      }
      await logOrderActions(results.map((r) => ({
        action: 'bulk_status',
        target_type: 'order',
        target_id: String(r.id),
        details: {
          status_before: r.statusBefore,
          status_after: targetStatus,
          delivery_date: deliveryDate || null,
          message: r.message,
        },
        result: r.ok ? 'ok' : 'failed',
      })));
      const okCount = results.filter((r) => r.ok).length;
      return json({
        success: okCount > 0,
        results,
        okCount,
        failCount: results.length - okCount,
        targetStatus,
      });
    }

    // --- Khoa don dang dong + kiem tra trang thai that tren Nhanh ---
    // Khoa: bang packing_locks, het han sau 3 phut khong nhip tim.
    // Chua chay migration thi tra success kem warning, khong chan dong
    // goi (khoa chi la lop bao ve them).
    const PACK_LOCK_TTL_MS = 3 * 60 * 1000;
    const packUserEmail = () => user?.email ?? null;
    const packUserName = () => user?.user_metadata?.full_name
      || (packUserEmail() ? String(packUserEmail()).split('@')[0] : null);

    // Lay trang thai that cua don tren Nhanh + cap nhat lai DB minh.
    // Tra ve status (so) hoac null neu khong goi duoc Nhanh.
    // 22/12/2026: order/list khong co filters.id (truong dung la
    // filters.ids dang mang); gui { id } khien Nhanh bo qua loc va tra
    // don moi nhat, ghi de status/carrier_code len don dang dong goi.
    // Chi ghi khi info.id khop dung ma yeu cau; khong khop/rong/loi
    // mang -> null nhu cu (khong chan dong goi vi loi mang).
    const fetchNhanhOrderStatus = async (orderId: string): Promise<number | null> => {
      try {
        const numericId = parseInt(orderId, 10);
        if (!Number.isSafeInteger(numericId) || numericId <= 0) return null;
        const r = await callPos('/order/list', nhanhOrderListByIdBody(numericId));
        if (r.code !== 1) return null;
        const found = pickExactNhanhOrder(r.data, numericId);
        const st = Number(found?.info?.status);
        if (!found || !Number.isFinite(st)) return null;
        const patch: Record<string, unknown> = { status: st };
        if (found.carrier?.carrierCode) patch.carrier_code = found.carrier.carrierCode;
        await supabaseAdmin.from('orders').update(patch).eq('id', orderId);
        return st;
      } catch {
        return null;
      }
    };

    if (action === 'packLock') {
      const orderId = String(payload.orderId || orderIds[0] || '');
      if (!orderId) return json({ success: false, message: 'Thiếu mã đơn.' });
      const email = packUserEmail();
      if (!email) return json({ success: false, message: 'Chưa đăng nhập.' });
      const now = Date.now();
      const { data: existing, error: readErr } = await supabaseAdmin
        .from('packing_locks')
        .select('order_id, locked_by_email, locked_by_name, locked_at, expires_at')
        .eq('order_id', orderId)
        .maybeSingle();
      if (readErr) {
        return json({ success: true, data: { locked: false, warning: 'Chưa chạy migration packing_locks nên chưa khóa được đơn.' } });
      }
      if (existing && existing.locked_by_email !== email
        && new Date(existing.expires_at).getTime() > now) {
        return json({
          success: false, code: 'locked',
          message: `Đơn đang được ${existing.locked_by_name || existing.locked_by_email} đóng gói. Vui lòng kiểm tra lại.`,
          data: { lockedByName: existing.locked_by_name, lockedByEmail: existing.locked_by_email, lockedAt: existing.locked_at },
        });
      }
      const { error: upErr } = await supabaseAdmin.from('packing_locks').upsert({
        order_id: orderId,
        locked_by_email: email,
        locked_by_name: packUserName(),
        locked_at: existing && existing.locked_by_email === email ? existing.locked_at : new Date(now).toISOString(),
        expires_at: new Date(now + PACK_LOCK_TTL_MS).toISOString(),
      }, { onConflict: 'order_id' });
      if (upErr) return json({ success: true, data: { locked: false, warning: upErr.message } });
      return json({ success: true, data: { locked: true } });
    }

    if (action === 'packUnlock') {
      const orderId = String(payload.orderId || orderIds[0] || '');
      const email = packUserEmail();
      if (orderId && email) {
        await supabaseAdmin.from('packing_locks').delete()
          .eq('order_id', orderId).eq('locked_by_email', email);
      }
      return json({ success: true });
    }

    if (action === 'packVerify') {
      // Kiem tra am tham trang thai that tren Nhanh khi bat dau dong.
      const orderId = String(payload.orderId || orderIds[0] || '');
      if (!orderId) return json({ success: false, message: 'Thiếu mã đơn.' });
      const st = await fetchNhanhOrderStatus(orderId);
      return json({ success: true, data: { status: st } });
    }

    if (action === 'pack') {
      // Dong goi don (trang /packing-orders): kiem tra trang thai +
      // san pham da quet, chuyen don sang 40 (Da dong goi) tren Nhanh,
      // ghi log nguoi dong vao packing_logs. Log 1 don 1 dong (unique
      // order_id, insert on-conflict-do-nothing): don reset ve Moi va
      // dong lai thi van giu nguoi dong dau tien, khong ghi de.
      const orderId = String(payload.orderId || orderIds[0] || '');
      const manual = payload.manual === true;
      const items = Array.isArray(payload.items) ? payload.items : [];
      if (!orderId) return json({ success: false, message: 'Thiếu mã đơn.' });

      const { data: ord, error: ordErr } = await supabaseAdmin
        .from('orders')
        .select('id, carrier_code, status, packed_at, packed_by_name, order_products (product_id, quantity)')
        .eq('id', orderId)
        .maybeSingle();
      if (ordErr) return json({ success: false, message: 'Không đọc được đơn: ' + ordErr.message });
      if (!ord) return json({ success: false, code: 'not_found', message: `Không tìm thấy đơn ${orderId} trong hệ thống.` });

      const status = Number(ord.status);
      // Dong duoc: 54 Don moi, 55 Dang xac nhan, 56 Da xac nhan,
      // 57 Cho khach xac nhan, 42 Dang dong goi (dong tiep).
      if (![54, 55, 56, 57, 42].includes(status)) {
        const code = [58, 63, 64].includes(status) ? 'cancelled'
          : [40, 43, 59, 60, 61, 71, 72, 74].includes(status) ? 'packed' : 'error';
        const label = ord.carrier_code || orderId;
        const message = code === 'cancelled' ? `Đơn ${label} đã bị hủy, không đóng gói.`
          : code === 'packed' ? `Đơn ${label} đã đóng gói rồi (trạng thái ${status}).`
          : `Đơn ${label} lỗi trạng thái ${status}, không đóng được.`;
        return json({ success: false, code, status, message });
      }

      // San pham gui len phai khop don: khong la, khong thua; khong
      // phai dong tay thi phai quet du so luong.
      const need = new Map<string, number>();
      for (const p of ord.order_products || []) {
        const pid = String(p.product_id ?? '');
        const qty = Number(p.quantity) || 0;
        if (pid && qty > 0) need.set(pid, (need.get(pid) || 0) + qty);
      }
      if (need.size === 0) return json({ success: false, message: 'Đơn không có sản phẩm trong hệ thống.' });
      const sent = new Map<string, any>();
      for (const it of items) {
        const pid = String(it?.productId ?? '');
        if (!pid || !need.has(pid)) return json({ success: false, message: 'Danh sách sản phẩm không khớp đơn.' });
        sent.set(pid, it);
      }
      for (const [pid, qty] of need) {
        const scannedQty = Number(sent.get(pid)?.scannedQuantity) || 0;
        if (scannedQty > qty) return json({ success: false, message: 'Số lượng quét vượt quá số lượng trong đơn.' });
        if (!manual && scannedQty < qty) return json({ success: false, message: 'Chưa quét đủ sản phẩm.' });
      }

      // Khoa don: nguoi khac dang khoa (chua het han) thi khong chot.
      const { data: lockRow } = await supabaseAdmin
        .from('packing_locks')
        .select('locked_by_email, locked_by_name, expires_at')
        .eq('order_id', orderId)
        .maybeSingle();
      if (lockRow && lockRow.locked_by_email !== packUserEmail()
        && new Date(lockRow.expires_at).getTime() > Date.now()) {
        return json({
          success: false, code: 'locked',
          message: `Đơn đang được ${lockRow.locked_by_name || lockRow.locked_by_email} đóng gói. Vui lòng kiểm tra lại.`,
        });
      }

      // Kiem tra trang thai that tren Nhanh truoc khi chuyen 40:
      // server minh co the cham hon Nhanh (don da huy ma minh chua
      // biet). Khong goi duoc Nhanh thi van thu edit (edit cung la
      // loi goi Nhanh, hong thi bao loi o duoi).
      const nhanhStatus = await fetchNhanhOrderStatus(orderId);
      if (nhanhStatus !== null && ![54, 55, 56, 57, 42].includes(nhanhStatus)) {
        const code = [58, 63, 64].includes(nhanhStatus) ? 'cancelled'
          : [40, 43, 59, 60, 61, 71, 72, 74].includes(nhanhStatus) ? 'packed' : 'error';
        const label = ord.carrier_code || orderId;
        const message = code === 'cancelled' ? `Đơn ${label} đã bị hủy trên Nhanh, không đóng gói.`
          : code === 'packed' ? `Đơn ${label} đã đóng gói rồi trên Nhanh (trạng thái ${nhanhStatus}).`
          : `Đơn ${label} lỗi trạng thái ${nhanhStatus} trên Nhanh, không đóng được.`;
        await supabaseAdmin.from('packing_locks').delete().eq('order_id', orderId);
        return json({ success: false, code, status: nhanhStatus, message });
      }

      const r = await callPos('/order/edit', { info: { id: parseInt(orderId, 10), status: 40 } });
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      await supabaseAdmin.from('packing_locks').delete().eq('order_id', orderId);

      const packedByEmail = user?.email ?? null;
      const packedByName = user?.user_metadata?.full_name
        || (packedByEmail ? packedByEmail.split('@')[0] : null);
      const nowIso = new Date().toISOString();
      const logItems = [...need.entries()].map(([pid, qty]) => {
        const it = sent.get(pid) || {};
        return {
          productId: pid,
          productCode: it.productCode || null,
          productName: it.productName || null,
          quantity: qty,
          scannedQuantity: Number(it.scannedQuantity) || 0,
        };
      });

      let alreadyLogged = false;
      let logWarning: string | null = null;
      const { data: logRows, error: logErr } = await supabaseAdmin
        .from('packing_logs')
        .upsert({
          order_id: orderId,
          carrier_code: ord.carrier_code || null,
          packed_by_email: packedByEmail,
          packed_by_name: packedByName,
          items: logItems,
          manual,
          packed_at: nowIso,
        }, { onConflict: 'order_id', ignoreDuplicates: true })
        .select('id');
      if (logErr) {
        console.error('pack log insert failed:', logErr.message);
        logWarning = 'chưa ghi được log đóng gói, báo quản lý.';
      } else {
        alreadyLogged = !logRows || logRows.length === 0;
      }

      // Cap nhat don trong DB ngay: trang thai 40 (webhook xac nhan
      // sau), packed_at/packed_by_name chi dien khi dang trong de
      // trang Toc do dong goi co ten nguoi dong.
      const patch: Record<string, unknown> = { status: 40 };
      if (!ord.packed_at) patch.packed_at = nowIso;
      if (!ord.packed_by_name && packedByName) patch.packed_by_name = packedByName;
      await supabaseAdmin.from('orders').update(patch).eq('id', orderId);

      await logOrderActions([{
        action: 'pack',
        target_type: 'order',
        target_id: orderId,
        details: { manual, alreadyLogged, itemCount: logItems.length },
        result: 'ok',
      }]);
      return json({ success: true, data: { orderId, alreadyLogged, logWarning } });
    }

    if (action === 'locations') {
      // Danh sach dia chi Nhanh v1 (3 cap): CITY / DISTRICT / WARD.
      // Tai lieu khuyen cache 24h vi du lieu it thay doi; o day goi
      // thang (frontend cache theo phien), khong luu DB.
      const type = ['CITY', 'DISTRICT', 'WARD'].includes(String(payload.type)) ? String(payload.type) : 'CITY';
      const filters: Record<string, unknown> = { locationVersion: 'v1', type };
      const parentId = parseInt(String(payload.parentId || ''), 10);
      if (type !== 'CITY' && !Number.isFinite(parentId)) {
        return json({ success: false, message: 'Thiếu parentId cho ' + type });
      }
      if (Number.isFinite(parentId)) filters.parentId = parentId;
      const r = await callPos('/shipping/location', { filters });
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      return json({ success: true, data: (r.data || []).map((x: any) => ({ id: x.id, name: x.name })) });
    }

    if (action === 'create') {
      // Tao don moi tren Nhanh (POST /order/add). Chi nhan cac truong
      // popup tao don gui len; truong rong thi bo qua (Nhanh hieu gia
      // tri rong la xoa du lieu). Don tao ra chua gan hang van chuyen,
      // gui sang hang sau bang nut "Gui don" nhu don thuong.
      const depotId = parseInt(String(payload.depotId || ''), 10);
      if (![180540, 225005].includes(depotId)) {
        return json({ success: false, message: 'Chưa chọn kho xuất hàng.' });
      }
      const rawProducts = Array.isArray(payload.products) ? payload.products : [];
      const cleanProducts = rawProducts.map((p: any) => ({
        id: parseInt(String(p.id), 10),
        quantity: parseInt(String(p.quantity), 10),
        price: parseInt(String(p.price), 10),
      })).filter((p: any) => Number.isFinite(p.id) && p.id > 0 && Number.isFinite(p.quantity) && p.quantity > 0 && Number.isFinite(p.price) && p.price >= 0);
      if (cleanProducts.length === 0) {
        return json({ success: false, message: 'Chưa có sản phẩm hợp lệ để tạo đơn.' });
      }
      if (cleanProducts.length !== rawProducts.length) {
        return json({ success: false, message: 'Có dòng sản phẩm chưa đủ thông tin (mã Nhanh / số lượng / giá).' });
      }
      const name = String(payload.customerName || '').trim();
      const mobile = String(payload.customerMobile || '').replace(/[^\d]/g, '');
      if (!name || !mobile) {
        return json({ success: false, message: 'Thiếu tên hoặc số điện thoại người nhận.' });
      }
      const address = String(payload.customerAddress || '').trim();
      const shippingAddress: Record<string, unknown> = { name, mobile, address, locationVersion: 'v1' };
      const cityId = parseInt(String(payload.cityId || ''), 10);
      const districtId = parseInt(String(payload.districtId || ''), 10);
      const wardId = parseInt(String(payload.wardId || ''), 10);
      if (Number.isFinite(cityId)) shippingAddress.cityId = cityId;
      if (Number.isFinite(districtId)) shippingAddress.districtId = districtId;
      if (Number.isFinite(wardId)) shippingAddress.wardId = wardId;
      const info: Record<string, unknown> = { type: 1, depotId };
      if (typeof payload.description === 'string' && payload.description.trim()) info.description = payload.description.trim();
      if (Array.isArray(payload.tagIds)) {
        const tags = payload.tagIds.map((n: unknown) => parseInt(String(n), 10)).filter((n: number) => !Number.isNaN(n));
        if (tags.length > 0) info.tagIds = tags;
      }
      const body: Record<string, unknown> = { info, shippingAddress, products: cleanProducts };
      const shipFee = parseInt(String(payload.customerShipFee ?? ''), 10);
      if (Number.isFinite(shipFee)) body.carrier = { customerShipFee: shipFee };
      if (payload.paymentMethod === 'transfer') {
        const payment: Record<string, unknown> = {};
        const t = parseInt(String(payload.transferAmount || ''), 10);
        if (Number.isFinite(t) && t > 0) payment.transferAmount = t;
        const acc = parseInt(String(payload.transferAccountId || ''), 10);
        if (Number.isFinite(acc)) payment.transferAccountId = acc;
        if (Object.keys(payment).length > 0) body.payment = payment;
      }
      const r = await callPos('/order/add', body);
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      const newId = r.data?.id;
      await logOrderActions([{
        action: 'create',
        target_type: 'order',
        target_id: String(newId ?? ''),
        details: {
          depotId,
          productCount: cleanProducts.length,
          total: cleanProducts.reduce((s: number, p: any) => s + p.quantity * p.price, 0) + (Number.isFinite(shipFee) ? shipFee : 0),
          paymentMethod: payload.paymentMethod || 'cod',
        },
        result: 'ok',
      }]);
      return json({ success: true, data: r.data });
    }

    if (action === 'send') {
      // Gửi từng đơn tuần tự sang hãng để lấy mã vận đơn. Lỗi mạng của
      // 1 đơn chỉ ghi vào đơn đó, không làm hỏng cả lô (trước đây fetch
      // ném lỗi là cả lô trả 500).
      const results: any[] = [];
      for (const id of orderIds) {
        try {
          const r = await callPos('/order/sendcarrier', { orderId: id });
          if (r.code === 1) {
            results.push({ id, ok: true, carrierCode: r.data?.carrierCode || null });
          } else if ((r.errorCode === 'ERR_ORDER_ALREADY_SENT_CARRIER' || r.errorCode === 'ERR_ORDER_EXISTED') && r.data?.carrierCode) {
            // Đơn đã gửi rồi: Nhanh trả lại thông tin đơn đã có bên hãng.
            results.push({ id, ok: true, existed: true, carrierCode: r.data.carrierCode });
          } else {
            results.push({ id, ok: false, message: nhanhErr(r) });
          }
        } catch (e: any) {
          results.push({ id, ok: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn.' });
        }
      }
      const okCount = results.filter((x) => x.ok).length;
      // Ghi lịch sử gửi để gửi xong lỡ load lại trang vẫn mở ra check
      // lại được. Ghi lỗi thì không làm hỏng kết quả gửi; bảng chưa có
      // (chưa chạy migration) thì lần ghi này tự bỏ qua.
      const skippedIds = Array.isArray(payload.skippedIds) ? payload.skippedIds : [];
      try {
        await supabaseAdmin.from('send_history').insert({
          created_by: user.email || null,
          source: typeof payload.source === 'string' ? payload.source : null,
          total_count: orderIds.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          skipped_count: skippedIds.length,
          items: results,
          skipped_ids: skippedIds,
        });
      } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      // Ghi 1 dòng log cho cả lô (không ghi lẻ từng đơn): chi tiết giữ đủ
      // danh sách mã đơn + kết quả từng đơn để vẫn tra cứu được.
      const sendBatchResult = okCount === results.length ? 'ok' : (okCount === 0 ? 'failed' : 'partial');
      await logOrderActions([{
        action: 'send',
        target_type: 'order',
        target_id: null,
        details: {
          total_count: results.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          source: typeof payload.source === 'string' ? payload.source : null,
          order_ids: results.map((r) => String(r.id)),
          items: results,
        },
        result: sendBatchResult,
      }]);
      return json({ success: okCount > 0, results, okCount, failCount: results.length - okCount });
    }

    if (action === 'sendHistory') {
      // 5 lần gửi gần nhất cho owner check lại sau khi load lại trang.
      const { data, error } = await supabaseAdmin
        .from('send_history')
        .select('id, created_at, created_by, source, total_count, ok_count, fail_count, skipped_count, items, skipped_ids')
        .order('id', { ascending: false })
        .limit(5);
      if (error) {
        return json({ success: false, message: 'Chưa đọc được lịch sử gửi (có thể chưa chạy migration tạo bảng send_history).' });
      }
      return json({ success: true, data: data || [] });
    }

    if (action === 'cancel') {
      const reason = payload.cancelReason || undefined;
      const results: any[] = [];
      for (const id of orderIds) {
        try {
          // cancelcarrier không có tham số lý do (theo docs); lý do chỉ
          // lưu trong log thao tác của mình (details.reason bên dưới).
          const r = await callPos('/order/cancelcarrier', { orderId: id });
          if (r.code === 1) {
            results.push({ id, ok: true, status: r.data?.status ?? null, statusName: r.data?.statusName || null });
          } else {
            results.push({ id, ok: false, message: nhanhErr(r) });
          }
        } catch (e: any) {
          results.push({ id, ok: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn.' });
        }
      }
      const okCount = results.filter((x) => x.ok).length;
      await logOrderActions(results.map((r) => ({
        action: 'cancel',
        target_type: 'order',
        target_id: String(r.id),
        details: {
          reason: reason || null,
          status: r.status ?? null,
          message: r.ok ? null : (r.message || null),
        },
        result: r.ok ? 'ok' : 'failed',
      })));
      return json({ success: okCount > 0, results, okCount, failCount: results.length - okCount });
    }

    if (action === 'productDetail') {
      // Chi tiết 1 sản phẩm theo ID (product/detail). Chỉ owner được gọi
      // (đã qua owner gate ở trên) vì giá trả về gồm cả giá nhập/giá vốn
      // (prices.import, prices.avgCost) — thông tin nhạy cảm, không mở
      // cho tài khoản thường.
      const productId = payload.productId;
      if (productId === undefined || productId === null || String(productId).trim() === '') {
        return json({ success: false, message: 'Thiếu ID sản phẩm.' }, 400);
      }
      const r = await callPos('/product/detail', { filters: { id: String(productId) } });
      if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
      return json({ success: true, data: r.data });
    }

    if (action === 'syncDeleted') {
      // Đồng bộ đơn đã xóa trên Nhanh (order/deleted) vào bảng
      // deleted_orders để wms-allocation loại khỏi phân bổ tồn kho.
      // Quét từ 2025-01-01 00:00 giờ VN (1735664400) tới hiện tại,
      // phân trang cursor (paginator.next echo nguyên vẹn, giống
      // sync-ecom-returns), chặn 200 trang để khỏi lặp vô hạn.
      const createdAtFrom = 1735664400;
      const createdAtTo = Math.floor(Date.now() / 1000);
      const syncedAt = new Date().toISOString();
      let next: any = null;
      let pages = 0;
      let synced = 0;
      do {
        const sentNext = next;
        const body: any = {
          filters: { createdAtFrom, createdAtTo },
          paginator: { size: 50 },
        };
        if (next) body.paginator.next = next;
        const r = await callPos('/order/deleted', body);
        if (r.code !== 1) return json({ success: false, message: nhanhErr(r) });
        const items: any[] = Array.isArray(r.data) ? r.data : [];
        pages++;
        if (items.length > 0) {
          const rows = items
            .filter((it: any) => it && it.id !== undefined && it.id !== null)
            .map((it: any) => ({
              order_id: String(it.id),
              deleted_at: it.createdAt ? new Date(Number(it.createdAt) * 1000).toISOString() : null,
              deleted_by: it.createdById ?? null,
              synced_at: syncedAt,
            }));
          // Upsert theo từng mẻ 100 để tránh payload quá lớn.
          for (let i = 0; i < rows.length; i += 100) {
            const batch = rows.slice(i, i + 100);
            const { error } = await supabaseAdmin.from('deleted_orders').upsert(batch, { onConflict: 'order_id' });
            if (error) {
              const msg = String(error.message || '');
              if (error.code === '42P01' || /does not exist|PGRST205/i.test(msg)) {
                return json({ success: false, message: 'Chưa có bảng deleted_orders. Hãy chạy migration supabase/20261109_deleted_orders.sql trong Supabase SQL Editor rồi thử lại.' }, 500);
              }
              return json({ success: false, message: `Lỗi ghi bảng deleted_orders: ${msg}` }, 500);
            }
          }
          synced += rows.length;
        }
        let rawNext = r.paginator?.next ?? null;
        // Cursor rỗng (object nhưng id null) coi như hết trang.
        if (rawNext && typeof rawNext === 'object' && !rawNext.id) rawNext = null;
        // Cursor trả về giống hệt cursor vừa gửi = không tiến thêm được, dừng để khỏi lặp vô hạn.
        if (rawNext && JSON.stringify(rawNext) === JSON.stringify(sentNext)) rawNext = null;
        next = rawNext;
        if (pages >= 200) {
          console.log(`[syncDeleted] Dừng sau 200 trang (giới hạn an toàn), đã đồng bộ ${synced} đơn.`);
          break;
        }
      } while (next);
      return json({ success: true, synced, pages });
    }

    if (action === 'ecomReadyToShip') {
      // Gửi đơn sàn sang hãng qua ecom/readytoship rồi lấy URL nhãn PDF
      // qua ecom/getprintlabel (nhãn chỉ lấy được sau khi readytoship
      // thành công). Chạy tuần tự từng đơn như action 'send'.
      const pickupType = payload.orderPickupType === undefined || payload.orderPickupType === null
        ? 1
        : parseInt(String(payload.orderPickupType), 10);
      if (pickupType !== 1 && pickupType !== 2) {
        return json({ success: false, message: 'orderPickupType chỉ nhận 1 (hãng tới lấy) hoặc 2 (gửi tại bưu cục).' }, 400);
      }
      const results: any[] = [];
      const appIdByOrder = new Map<number, number | null>();
      // Gửi tuần tự từng đơn như trước đây (giữ nguyên hành vi của
      // action này; luồng gửi song song theo cụm chỉ dùng trong
      // createPrintRequest).
      for (const id of orderIds) {
        const { result, appId } = await sendEcomOrder(callPos, supabaseAdmin, nhanhErr, id, pickupType);
        appIdByOrder.set(id, appId);
        results.push(result);
      }
      const okCount = results.filter((x) => x.ok).length;
      // Ghi 1 dòng lịch sử gửi (cùng bảng send_history với action 'send',
      // schema vừa đủ: items = kết quả từng đơn, skipped_ids rỗng).
      // Ghi lỗi thì không làm hỏng kết quả gửi.
      try {
        await supabaseAdmin.from('send_history').insert({
          created_by: user.email || null,
          source: typeof payload.source === 'string' ? payload.source : 'ecom',
          total_count: orderIds.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          skipped_count: 0,
          items: results,
          skipped_ids: [],
        });
      } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      // Ghi 1 dòng log cho cả lô (không ghi lẻ từng đơn): chi tiết giữ đủ
      // danh sách mã đơn + kết quả từng đơn để vẫn tra cứu được.
      const ecomBatchResult = okCount === results.length ? 'ok' : (okCount === 0 ? 'failed' : 'partial');
      await logOrderActions([{
        action: 'ecom_send',
        target_type: 'order',
        target_id: null,
        details: {
          total_count: results.length,
          ok_count: okCount,
          fail_count: results.length - okCount,
          pickupType,
          order_ids: results.map((r) => String(r.orderId)),
          items: results.map((r) => ({ ...r, appId: appIdByOrder.get(r.orderId) ?? null })),
        },
        result: ecomBatchResult,
      }]);
      return json({ success: okCount > 0, results, okCount, failCount: results.length - okCount });
    }

    if (action === 'ecomGetLabel') {
      // Kéo lại nhãn PDF sàn cho 1 đơn đã gửi (dùng khi lần lấy nhãn
      // trong ecomReadyToShip bị lỗi RACE). Chỉ 1 đơn: body {orderId}
      // (chấp nhận cả orderIds[0]).
      const orderId = orderIds[0];
      if (!orderId) {
        return json({ success: false, message: 'Thiếu ID đơn hàng.' }, 400);
      }
      let appIdForOrder: number | null = null;
      try {
        const { data: orderRow } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel')
          .eq('id', orderId)
          .maybeSingle();
        if (orderRow) {
          appIdForOrder = ECOM_APP_IDS[Number(orderRow.sale_channel)] ?? null;
        }
      } catch { /* Tra cứu lỗi thì coi như không tìm thấy đơn */ }
      if (!appIdForOrder) {
        const message = 'Không tìm thấy đơn trong hệ thống hoặc kênh bán không phải Shopee/TikTok/Lazada.';
        await logOrderActions([{
          action: 'ecom_get_label',
          target_type: 'order',
          target_id: String(orderId),
          details: { message },
          result: 'failed',
        }]);
        return json({ success: false, message });
      }
      let labelUrl: string | null = null;
      let message: string | null = null;
      try {
        const lr = await callPos('/ecom/getprintlabel', { appId: appIdForOrder, orderId: Number(orderId) });
        if (lr.code === 1) {
          labelUrl = lr.data?.url || null;
          if (!labelUrl) message = 'Nhanh.vn không trả về URL nhãn.';
        } else {
          message = nhanhErr(lr);
        }
      } catch (e: any) {
        message = e?.message || 'Lỗi kết nối tới Nhanh.vn khi lấy nhãn.';
      }
      if (!labelUrl) {
        await logOrderActions([{
          action: 'ecom_get_label',
          target_type: 'order',
          target_id: String(orderId),
          details: { message },
          result: 'failed',
        }]);
        return json({ success: false, message });
      }
      // Vá dòng send_history ecom gần nhất chứa đơn này: cập nhật
      // labelUrl mới, labelError null cho đúng item đó. Không tìm thấy
      // thì bỏ qua lặng lẽ (không lỗi).
      try {
        const { data: historyRows } = await supabaseAdmin
          .from('send_history')
          .select('id, items')
          .order('id', { ascending: false })
          .limit(5);
        for (const row of historyRows || []) {
          const items: any[] = Array.isArray(row.items) ? row.items : [];
          const idx = items.findIndex((it: any) => it && String(it.orderId) === String(orderId));
          if (idx >= 0) {
            items[idx] = { ...items[idx], labelUrl, labelError: null };
            await supabaseAdmin.from('send_history').update({ items }).eq('id', row.id);
            break;
          }
        }
      } catch { /* Bỏ qua lỗi vá lịch sử */ }
      await logOrderActions([{
        action: 'ecom_get_label',
        target_type: 'order',
        target_id: String(orderId),
        details: { labelUrl },
        result: 'ok',
      }]);
      return json({ success: true, labelUrl });
    }

    if (action === 'ecomMergeLabels') {
      // Gộp nhãn PDF sàn thành 1 file để in 1 lần, kèm overlay ghi chú
      // cảnh báo khách. Contract mới: {orderIds: number[]} — Edge tự
      // lấy nhãn tươi từ Nhanh theo đơn (client không đưa URL tùy ý).
      // Chấp nhận kèm {labelUrls} cùng độ dài/orderIds (web đã lấy nhãn
      // sẵn) để khỏi gọi Nhanh lại; manifest vẫn map theo cặp.
      // Đường cũ chỉ {labelUrls} vẫn chạy nhưng không overlay.
      // Nhãn lỗi nằm trong header X-Print-Label-Failures; tất cả lỗi
      // hoặc lỗi kiểm tra cảnh báo (fail-closed) thì trả 400.
      let pdfBytes: Uint8Array;
      let labelManifest: ReturnType<typeof buildEcomLabelManifest>;
      let labelFailures: Array<{ orderId: string; error: string }> = [];
      let alertOrderCount = 0;
      try {
        if (orderIds.length > 0) {
          if (orderIds.length > 200) throw new Error('orderIds tối đa 200 đơn mỗi file.');
          const pairedUrls = Array.isArray(payload.labelUrls)
            && payload.labelUrls.length === orderIds.length
            ? payload.labelUrls as string[]
            : null;
          const alertCtx = await loadAlertContext(supabaseAdmin, orderIds);
          alertOrderCount = alertCtx.notes.size;
          let entries: Array<{ orderId: number; labelUrl: string; error?: string }>;
          if (pairedUrls) {
            entries = orderIds.map((id, i) => ({ orderId: id, labelUrl: pairedUrls[i] }));
          } else {
            // Tự lấy nhãn tươi: tra kênh từng đơn rồi ecom/getprintlabel.
            const { data: rows, error: rowErr } = await supabaseAdmin.from('orders')
              .select('id, sale_channel').in('id', orderIds);
            if (rowErr) throw new Error(`Không tra được kênh đơn để lấy nhãn: ${rowErr.message}`);
            const channelById = new Map((rows || []).map((r: any) => [String(r.id), Number(r.sale_channel)]));
            entries = [];
            for (const id of orderIds) {
              const appIdForOrder = ECOM_APP_IDS[channelById.get(String(id)) ?? -1];
              if (!appIdForOrder) {
                entries.push({ orderId: id, labelUrl: '', error: 'Không tìm thấy đơn hoặc kênh không phải Shopee/TikTok/Lazada.' });
                continue;
              }
              const lr = await callPos('/ecom/getprintlabel', { appId: appIdForOrder, orderId: Number(id) });
              if (lr.code === 1 && lr.data?.url) entries.push({ orderId: id, labelUrl: lr.data.url });
              else entries.push({ orderId: id, labelUrl: '', error: nhanhErr(lr) || 'Nhanh.vn không trả về URL nhãn.' });
            }
          }
          const mergedResult = await mergeLabelEntries(entries, alertCtx, supabaseAdmin);
          pdfBytes = mergedResult.bytes;
          labelManifest = mergedResult.manifest;
          labelFailures = mergedResult.manifest.failures;
        } else {
          const mergedResult = await mergeLabelPdfs(payload.labelUrls);
          pdfBytes = mergedResult.bytes;
          labelManifest = mergedResult.manifest;
          labelFailures = mergedResult.manifest.failures;
        }
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không gộp được nhãn PDF.' }, 400);
      }
      // Giờ VN (UTC+7 cộng tay, KHÔNG dùng Intl timezone).
      const now = new Date(Date.now() + 7 * 3600 * 1000);
      const pad = (n: number) => String(n).padStart(2, '0');
      const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}`;
      return new Response(pdfBytes, {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="phieu-gui-san-${stamp}.pdf"`,
          'X-Print-Label-Failures': String(labelFailures.length),
          'X-Print-Alert-Orders': String(alertOrderCount),
          'X-Print-Page-Manifest': encodeEcomLabelManifestHeader(labelManifest),
          'X-Print-Total-Pages': String(labelManifest.totalPages),
          'Access-Control-Expose-Headers': 'X-Print-Label-Failures, X-Print-Alert-Orders, X-Print-Page-Manifest, X-Print-Total-Pages',
        },
      });
    }

    if (action === 'createPrintRequest') {
      // Tạo yêu cầu in đơn sàn từ xa (Muse hoặc bot Telegram gọi bằng mã
      // bí mật PRINT_REQUEST_SECRET, xem đầu file). Luồng:
      // 1. Chọn đơn đủ hàng theo luật đã chốt (Shopee 42/56, TikTok
      //    48/57, theo kênh + giới hạn yêu cầu; xếp Shopee trước rồi
      //    TikTok sau, trong mỗi sàn đơn cũ nhất trước)
      //    qua selectPrintOrders.
      // 2. Gửi từng đơn sang sàn qua ecom/readytoship + lấy nhãn
      //    (tái dùng sendEcomOrder), song song theo cụm 6 đơn/lượt —
      //    cùng cỡ pool với bulk send ở OrderReport (runPool(ids, 6)),
      //    vì gửi tuần tự cả lô lớn sẽ vượt giới hạn thời gian của edge.
      // 3. Gộp nhãn thành PDF (tối đa 200 URL/file; trên 200 đơn thì
      //    tách nhiều file), upload lên bucket Storage 'print-jobs',
      //    tạo liên kết ký hạn 3 ngày.
      // 4. Ghi 1 dòng vào bảng print_requests (HÀNG ĐỢI: yêu cầu mới
      //    XẾP SAU yêu cầu cũ chưa in, không thay thế; tối đa 20 file
      //    đang chờ cho 1 email). Máy in thấy popup khi đăng nhập
      //    đúng email nhận, in lần lượt từ file cũ nhất.
      // Không ghi admin_action_logs ở đây (không có user JWT); lịch sử
      // gửi vẫn ghi vào send_history như ecomReadyToShip.
      const targetEmail = typeof payload.targetEmail === 'string' ? payload.targetEmail.trim() : '';
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        return json({ success: false, message: 'Thiếu email tài khoản nhận yêu cầu in.' }, 400);
      }
      const { channel, limit, carrier, untilDate, error: paramErr } = parseChannelLimit(payload);
      if (paramErr) return json({ success: false, message: paramErr }, 400);
      const createdBy = typeof payload.createdBy === 'string' && payload.createdBy.trim()
        ? payload.createdBy.trim()
        : `print-request:${targetEmail}`;
      const pickupType = payload.orderPickupType === undefined || payload.orderPickupType === null
        ? 1
        : parseInt(String(payload.orderPickupType), 10);
      if (pickupType !== 1 && pickupType !== 2) {
        return json({ success: false, message: 'orderPickupType chỉ nhận 1 (hãng tới lấy) hoặc 2 (gửi tại bưu cục).' }, 400);
      }

      // 0. Hàng đợi: từ chối khi email này đã có 20 file chờ in.
      try {
        const { count: pendingCount, error: countErr } = await supabaseAdmin
          .from('print_requests')
          .select('id', { count: 'exact', head: true })
          .eq('target_email', targetEmail)
          .eq('status', 'pending');
        if (countErr) throw countErr;
        if ((pendingCount ?? 0) >= PRINT_QUEUE_CAP) {
          return json({ success: false, message: `Đã có ${PRINT_QUEUE_CAP} file chờ in cho email này, in bớt rồi hãy tạo thêm.`, count: 0, orderIds: [], failed: [] }, 400);
        }
      } catch (e: any) {
        return json({ success: false, message: 'Không kiểm tra được hàng đợi in, thử lại sau.', count: 0, orderIds: [], failed: [] }, 500);
      }

      // 1. Chọn đơn.
      let selection: { selected: any[]; counts: { shopee: number; tiktok: number; admin?: number; total: number }; eligibleCounts: { shopee: number; tiktok: number; admin?: number; total: number }; warnings: string[]; filteredOutCount: number; filterOn: boolean; carrier: string | null; untilDate: string | null; availableCarriers: Array<{ name: string; count: number }> };
      try {
        selection = await selectPrintOrders(supabaseAdmin, { channel, limit, carrier, untilDate });
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tính được đơn đủ hàng.' }, 500);
      }
      const { selected, warnings, filteredOutCount, filterOn } = selection;
      if (selected.length === 0) {
        const noOrderMsg = channel === 'admin_spx_no_note'
          ? 'Không có đơn Admin Đơn mới, đủ hàng, ĐVVC SPX, không ghi chú nào để in.'
          : channel === 'shopee'
          ? 'Không có đơn Shopee Đã xác nhận nào đang đủ hàng.'
          : channel === 'tiktok'
          ? 'Không có đơn TikTok Chờ khách xác nhận nào đang đủ hàng.'
          : 'Không có đơn Shopee Đã xác nhận / TikTok Chờ khách xác nhận nào đang đủ hàng.';
        return json({ success: false, message: noOrderMsg, count: 0, orderIds: [], failed: [], warnings });
      }

      // 1b. Cảnh báo khách: kiểm tra TRƯỚC khi gửi sang sàn
      // (fail-closed — lỗi kiểm tra thì chưa gửi đơn nào).
      let alertCtx: AlertContext;
      try {
        alertCtx = await loadAlertContext(supabaseAdmin, selected.map((o: any) => o.id));
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không kiểm tra được cảnh báo khách.', count: 0, orderIds: [], failed: [], warnings }, 500);
      }
      const customerAlerts = summarizeAlertGroups(alertCtx.groups);

      // 1c. Lịch in Admin SPX không ghi chú (bill A6): kiểm tra lại
      // dữ liệu tươi, giữ chỗ chống in trùng, gửi SPX trước, gửi
      // thành công mới tạo bill A6 vào hàng đợi máy in mặc định.
      if (channel === 'admin_spx_no_note') {
        const failed: Array<{ orderId: number; error: string }> = [];
        const selectedIds = selected.map((o: any) => Number(o.id)).filter((id: number) => Number.isFinite(id) && id > 0);
        const { data: freshRows, error: freshErr } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel, status, carrier_name, description, private_description, printed_at')
          .in('id', selectedIds.map(String));
        if (freshErr) {
          return json({ success: false, message: 'Không kiểm tra lại được đơn Admin trước khi in.', count: 0, orderIds: [], failed, warnings, customerAlerts }, 500);
        }
        const freshById = new Map((freshRows || []).map((row: any) => [Number(row.id), row]));
        const candidateIds = selectedIds.filter((id: number) => isAdminSpxNoNoteCandidate(freshById.get(id)));
        selectedIds.filter((id: number) => !candidateIds.includes(id)).forEach((id: number) => {
          failed.push({ orderId: id, error: 'Đơn không còn thỏa điều kiện Admin + Đơn mới + SPX + không ghi chú + chưa in.' });
        });
        if (!candidateIds.length) {
          return json({ success: false, message: 'Không còn đơn Admin SPX không ghi chú nào thỏa điều kiện để in.', count: 0, orderIds: [], failed, warnings, customerAlerts });
        }

        // Giữ chỗ nguyên tử: chỉ đơn còn Đơn mới + chưa in mới claim
        // được. Hai lịch chạy cùng lúc thì một bên claim, bên còn lại
        // thấy đơn đã claim và bỏ qua. Đơn lỗi ở các bước sau được
        // trả lại printed_at trống để lịch sau xử lý tiếp.
        const claimAt = new Date().toISOString();
        const claimName = `Lịch in Admin SPX (${createdBy})`;
        const { data: claimedRows, error: claimErr } = await supabaseAdmin
          .from('orders')
          .update({
            printed_at: claimAt,
            printed_by_name: claimName,
            printed_by_email: targetEmail,
            updated_at: claimAt,
          })
          .in('id', candidateIds.map(String))
          .eq('sale_channel', 1)
          .eq('status', 54)
          .is('printed_at', null)
          .select('id');
        if (claimErr) {
          return json({ success: false, message: 'Không giữ chỗ chống in trùng được, chưa gửi/in đơn nào.', count: 0, orderIds: [], failed, warnings, customerAlerts }, 500);
        }
        const claimedIds = (claimedRows || []).map((row: any) => Number(row.id));
        candidateIds.filter((id: number) => !claimedIds.includes(id)).forEach((id: number) => {
          failed.push({ orderId: id, error: 'Đơn vừa được in/giữ chỗ bởi thao tác khác nên bỏ qua để tránh trùng.' });
        });
        const rollbackClaim = async (ids: number[]) => {
          if (!ids.length) return;
          try {
            await supabaseAdmin.from('orders').update({
              printed_at: null,
              printed_by_name: null,
              printed_by_email: null,
              updated_at: new Date().toISOString(),
            }).in('id', ids.map(String)).eq('printed_at', claimAt);
          } catch { /* Đơn vẫn ở Đơn mới, kiểm tra tay nếu cần */ }
        };
        if (!claimedIds.length) {
          return json({ success: false, message: 'Các đơn Admin SPX vừa được thao tác khác giữ chỗ, không in trùng.', count: 0, orderIds: [], failed, warnings, customerAlerts });
        }

        // Dòng giữ chỗ trong hàng đợi (chưa có link in, popup ẩn):
        // ghi TRƯỚC khi gửi/in để lỡ lỗi giữa chừng vẫn còn dấu vết
        // các đơn đã xử lý, không mất đơn khỏi máy in. Xong xuôi mới
        // cập nhật link PDF vào chính dòng này.
        const requestId = crypto.randomUUID();
        const { error: holdErr } = await supabaseAdmin.from('print_requests').insert({
          id: requestId,
          target_email: targetEmail,
          order_ids: claimedIds,
          print_url: null,
          signed_url: null,
          print_urls: [],
          count: claimedIds.length,
          shopee_count: 0,
          tiktok_count: 0,
          channel: 'admin',
          created_by: createdBy,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
          status: 'pending',
          page_manifest: [],
          customer_alerts: [],
        });
        if (holdErr) {
          await rollbackClaim(claimedIds);
          return json({ success: false, message: 'Không ghi được dòng giữ chỗ hàng đợi in, chưa gửi/in đơn nào.', count: 0, orderIds: [], failed, warnings, customerAlerts }, 500);
        }
        const closeHoldRow = async () => {
          try {
            await supabaseAdmin.from('print_requests')
              .update({ status: 'printed', print_url: null, signed_url: null, print_urls: [] })
              .eq('id', requestId).eq('status', 'pending');
          } catch { /* Dòng giữ chỗ hết hạn sẽ được cron dọn */ }
        };

        // Gửi từng đơn sang SPX qua Nhanh (song song cụm 6). Đơn đã
        // gửi rồi Nhanh trả mã cũ, coi như thành công.
        const sendResults: any[] = [];
        for (let start = 0; start < claimedIds.length; start += 6) {
          const chunk = claimedIds.slice(start, start + 6);
          const sent = await Promise.all(chunk.map(async (id: number) => {
            try {
              const r = await callPos('/order/sendcarrier', { orderId: id });
              if (r.code === 1) return { id, ok: true, carrierCode: r.data?.carrierCode || null };
              if ((r.errorCode === 'ERR_ORDER_ALREADY_SENT_CARRIER' || r.errorCode === 'ERR_ORDER_EXISTED') && r.data?.carrierCode) {
                return { id, ok: true, existed: true, carrierCode: r.data.carrierCode };
              }
              return { id, ok: false, message: nhanhErr(r) };
            } catch (e: any) {
              return { id, ok: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn khi gửi SPX.' };
            }
          }));
          sendResults.push(...sent);
        }
        try {
          await supabaseAdmin.from('send_history').insert({
            created_by: createdBy,
            source: 'print-request-admin-spx',
            total_count: sendResults.length,
            ok_count: sendResults.filter((r) => r.ok).length,
            fail_count: sendResults.filter((r) => !r.ok).length,
            skipped_count: 0,
            items: sendResults,
            skipped_ids: [],
          });
        } catch { /* Bỏ qua lỗi ghi lịch sử */ }
        const sentOkIds = sendResults.filter((r) => r.ok).map((r) => Number(r.id));
        const sendFailed = sendResults.filter((r) => !r.ok);
        sendFailed.forEach((r) => failed.push({ orderId: Number(r.id), error: `Gửi SPX lỗi: ${r.message || 'Nhanh từ chối.'}` }));
        await rollbackClaim(sendFailed.map((r) => Number(r.id)));
        if (!sentOkIds.length) {
          await closeHoldRow();
          return json({ success: false, message: 'Gửi SPX lỗi tất cả các đơn, chưa tạo bill in nào.', count: 0, orderIds: [], failed, warnings, customerAlerts });
        }

        // Bill A6 thường, lưu PDF vào Storage để hàng đợi gộp chung
        // với các file PDF đang chờ thành 1 file khi bấm In ngay.
        // Xử lý từng lô 100: lô lỗi chỉ hỏng lô đó, các lô đã xong
        // vẫn vào hàng đợi, không mất đơn đã chuyển Đang đóng gói.
        const printedIds: number[] = [];
        const printUrls: string[] = [];
        const printChunks: any[] = [];
        for (let start = 0; start < sentOkIds.length; start += 100) {
          const chunkIds = sentOkIds.slice(start, start + 100);
          try {
            const nhanhPrint = await createNhanhPrintLinks(
              chunkIds,
              { printSize: 'A6', format: 'pdf', forceStoredPdf: true },
              { email: targetEmail, name: claimName },
            );
            printedIds.push(...(nhanhPrint.orderIds || []).map(Number));
            printUrls.push(...(nhanhPrint.printUrls || []));
            printChunks.push(...(nhanhPrint.printChunks || []));
            (Array.isArray(nhanhPrint.failed) ? nhanhPrint.failed : [])
              .forEach((f: any) => failed.push({ orderId: Number(f.orderId), error: f.error }));
          } catch (e: any) {
            chunkIds.forEach((id: number) => failed.push({
              orderId: id,
              error: e?.message || 'Không tạo được bill A6 qua Nhanh.',
            }));
          }
        }
        await rollbackClaim(sentOkIds.filter((id: number) => !printedIds.includes(id)));
        if (!printedIds.length || !printUrls.length) {
          await closeHoldRow();
          return json({ success: false, message: 'Đã gửi SPX nhưng không tạo được bill A6 cho đơn nào.', count: 0, orderIds: [], failed, warnings, customerAlerts });
        }

        const now = new Date();
        const pageManifest = printChunks.map((chunk: any, index: number) => ({
          file: index + 1,
          orderIds: chunk.orderIds,
          pages: chunk.pages || [],
          totalPages: chunk.pageCount || (chunk.pages || []).length,
        }));
        const printedSet = new Set(printedIds);
        const { error: updateErr } = await supabaseAdmin.from('print_requests').update({
          order_ids: printedIds,
          print_url: printUrls[0],
          signed_url: printUrls[0],
          print_urls: printUrls,
          count: printedIds.length,
          expires_at: new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
          page_manifest: pageManifest,
          customer_alerts: [...alertCtx.notes.entries()]
            .filter(([id]) => printedSet.has(Number(id)))
            .map(([orderId, notes]) => ({ orderId, notes })),
        }).eq('id', requestId).eq('status', 'pending');
        if (updateErr) {
          return json({
            success: false,
            message: `Đã gửi SPX và tạo bill A6 nhưng không cập nhật được hàng đợi in (mã yêu cầu ${requestId}): ${updateErr.message}`,
            count: printedIds.length,
            orderIds: printedIds,
            failed,
            warnings,
            customerAlerts,
            printUrl: printUrls[0],
            printUrls,
          }, 500);
        }
        return json({
          success: true,
          requestId,
          count: printedIds.length,
          adminCount: printedIds.length,
          shopeeCount: 0,
          tiktokCount: 0,
          channel,
          carrier: 'SPX',
          untilDate,
          orderIds: printedIds,
          failed,
          printUrl: printUrls[0],
          printUrls,
          warnings,
          filteredOutCount,
          filterOn,
          customerAlerts,
          pageManifest,
        });
      }

      // 2. Gửi đơn + lấy nhãn.
      const results: any[] = [];
      for (let start = 0; start < selected.length; start += 6) {
        const chunk = selected.slice(start, start + 6);
        const sent = await Promise.all(chunk.map((o: any) => sendEcomOrder(callPos, supabaseAdmin, nhanhErr, Number(o.id), pickupType)));
        sent.forEach(({ result }) => {
          results.push(result);
        });
      }
      const sentOk = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok).map((r) => ({ orderId: r.orderId, error: r.error || null }));
      // Ghi 1 dòng lịch sử gửi (cùng bảng send_history với ecomReadyToShip).
      try {
        await supabaseAdmin.from('send_history').insert({
          created_by: createdBy,
          source: 'print-request',
          total_count: results.length,
          ok_count: sentOk.length,
          fail_count: failed.length,
          skipped_count: 0,
          items: results,
          skipped_ids: [],
        });
      } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      // Đơn gửi OK nhưng không có nhãn: báo rõ trong failed, không
      // tính vào file in/order_ids của hàng đợi.
      const labelEntries = sentOk
        .filter((r) => typeof r.labelUrl === 'string' && r.labelUrl)
        .map((r) => ({ orderId: r.orderId, labelUrl: r.labelUrl as string }));
      sentOk.filter((r) => !r.labelUrl).forEach((r) => {
        failed.push({ orderId: r.orderId, error: r.labelError || 'Đã gửi đơn nhưng không lấy được nhãn PDF.' });
      });
      if (labelEntries.length === 0) {
        return json({ success: false, message: 'Đã gửi đơn nhưng không lấy được nhãn PDF nào.', count: 0, orderIds: [], failed, warnings, customerAlerts });
      }

      // 3. Gộp nhãn + upload Storage + tạo liên kết ký hạn 3 ngày.
      const requestId = crypto.randomUUID();
      const now = new Date();
      const createdAt = now.toISOString();
      const expiresAt = new Date(now.getTime() + 3 * 24 * 3600 * 1000).toISOString();
      const printUrls: string[] = [];
      const pageManifest: any[] = [];
      const printedOrderIds: number[] = [];
      for (let ci = 0; ci * 200 < labelEntries.length; ci++) {
        const chunkEntries = labelEntries.slice(ci * 200, ci * 200 + 200);
        let pdfBytes: Uint8Array;
        try {
          // Overlay ghi chú cảnh báo ngay lúc tạo file hàng đợi.
          const mergedResult = await mergeLabelEntries(chunkEntries, alertCtx, supabaseAdmin);
          pdfBytes = mergedResult.bytes;
          pageManifest.push({ file: ci + 1, ...mergedResult.manifest });
          printedOrderIds.push(...mergedResult.manifest.orderIds.map(Number));
          mergedResult.manifest.failures.forEach((f) => {
            failed.push({ orderId: Number(f.orderId), error: f.error });
          });
        } catch (e: any) {
          return json({ success: false, message: e?.message || 'Không gộp được nhãn PDF.', count: 0, orderIds: [], failed, warnings, customerAlerts }, 500);
        }
        const path = `print-requests/${requestId}-${ci + 1}.pdf`;
        const { error: uploadErr } = await supabaseAdmin.storage.from('print-jobs').upload(path, pdfBytes, { contentType: 'application/pdf', upsert: false });
        if (uploadErr) {
          return json({ success: false, message: `Không tải được file nhãn lên kho in: ${uploadErr.message}`, count: 0, orderIds: [], failed, warnings }, 500);
        }
        const { data: signed, error: signErr } = await supabaseAdmin.storage.from('print-jobs').createSignedUrl(path, 3 * 24 * 3600);
        if (signErr || !signed?.signedUrl) {
          return json({ success: false, message: 'Không tạo được liên kết in có hạn cho file nhãn.', count: 0, orderIds: [], failed, warnings }, 500);
        }
        printUrls.push(signed.signedUrl);
      }

      // 4. Ghi yêu cầu in vào HÀNG ĐỢI (bảng print_requests, file PDF ở
      // Storage, DB chỉ lưu link + thông tin). Yêu cầu mới xếp sau các
      // yêu cầu cũ chưa in, không thay thế chúng. Batch 3: URL ký hạn
      // lưu tường minh ở cột signed_url (cùng giá trị print_url) thay
      // vì key 'print_request' duy nhất trong system_configs như thiết
      // kế rất cũ — key đó đã không còn được đọc/ghi ở đâu từ 2026-12-05.
      // order_ids = đúng các đơn có trang trong file (theo manifest).
      const orderIds = printedOrderIds;
      const printedSet = new Set(orderIds);
      const printedOrders = selected.filter((o: any) => printedSet.has(Number(o.id)));
      const shopeeCount = printedOrders.filter((o: any) => String(o.sale_channel) === '42').length;
      const tiktokCount = printedOrders.filter((o: any) => String(o.sale_channel) === '48').length;
      const reqRow = {
        id: requestId,
        target_email: targetEmail,
        order_ids: orderIds,
        print_url: printUrls[0],
        signed_url: printUrls[0],
        print_urls: printUrls,
        count: orderIds.length,
        shopee_count: shopeeCount,
        tiktok_count: tiktokCount,
        channel,
        created_by: createdBy,
        created_at: createdAt,
        expires_at: expiresAt,
        status: 'pending',
        page_manifest: pageManifest,
        customer_alerts: [...alertCtx.notes.entries()]
          .filter(([id]) => printedSet.has(Number(id)))
          .map(([orderId, notes]) => ({ orderId, notes })),
      };
      const { error: insertErr } = await supabaseAdmin.from('print_requests').insert(reqRow);
      if (insertErr) {
        return json({ success: false, message: `Không ghi được yêu cầu in vào hàng đợi: ${insertErr.message}`, count: 0, orderIds: [], failed, warnings, customerAlerts }, 500);
      }
      return json({ success: true, requestId, count: orderIds.length, shopeeCount, tiktokCount, channel, carrier, untilDate, orderIds, failed, printUrl: printUrls[0], printUrls, warnings, filteredOutCount, filterOn, customerAlerts, pageManifest });
    }

    if (action === 'createSinglePrintRequest') {
      // In đúng 1 đơn theo mã (bot /in <mã đơn> gọi bằng mã bí mật).
      // - Đơn sàn: gửi sang sàn qua sendEcomOrder (đơn đã gửi rồi thì
      //   Nhanh trả mã cũ + vẫn lấy được nhãn, không gửi trùng), lấy
      //   nhãn PDF, upload lên bucket 'print-jobs', ghi hàng đợi in.
      // - Đơn admin: nếu sendToCarrier=true thì gửi sang ĐVVC qua
      //   /order/sendcarrier (đã gửi rồi thì Nhanh trả lại mã cũ);
      //   sau đó tạo yêu cầu in qua Nhanh.vn khổ K80 (link API printlabel của Nhanh khổ K80
      //   trên web — không phải bill tự vẽ /in-bill).
      const targetEmail = typeof payload.targetEmail === 'string' ? payload.targetEmail.trim() : '';
      if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
        return json({ success: false, message: 'Thiếu email tài khoản nhận yêu cầu in.' }, 400);
      }
      const orderIdRaw = typeof payload.orderId === 'string' ? payload.orderId.trim() : String(payload.orderId ?? '').trim();
      if (!/^\d+$/.test(orderIdRaw)) {
        return json({ success: false, message: 'Mã đơn không đúng. Ví dụ: /in 898312368' }, 400);
      }
      const createdBy = typeof payload.createdBy === 'string' && payload.createdBy.trim()
        ? payload.createdBy.trim()
        : `print-request:${targetEmail}`;
      const pickupType = payload.orderPickupType === undefined || payload.orderPickupType === null
        ? 1
        : parseInt(String(payload.orderPickupType), 10);
      if (pickupType !== 1 && pickupType !== 2) {
        return json({ success: false, message: 'orderPickupType chỉ nhận 1 (hãng tới lấy) hoặc 2 (gửi tại bưu cục).' }, 400);
      }
      const sendToCarrier = payload.sendToCarrier === true ? true : payload.sendToCarrier === false ? false : null;

      // Tra đơn (kiểm tra lại ở đây để lần bấm nút dùng đúng trạng
      // thái mới nhất, không tin hẳn bản xem trước).
      let orderRow: any = null;
      try {
        const { data } = await supabaseAdmin
          .from('orders')
          .select('id, sale_channel, status, carrier_code, carrier_name')
          .eq('id', orderIdRaw)
          .maybeSingle();
        orderRow = data || null;
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tra được đơn này.' }, 500);
      }
      if (!orderRow) {
        return json({ success: false, message: `Không tìm thấy đơn ${orderIdRaw}.` }, 400);
      }
      const ch = Number(orderRow.sale_channel);
      const kind = ch === 1 ? 'admin' : (ch === 42 || ch === 48 || ch === 41 ? 'platform' : null);
      if (!kind) {
        return json({ success: false, message: `Đơn ${orderIdRaw} thuộc kênh chưa hỗ trợ in qua bot.` }, 400);
      }

      // Hàng đợi: từ chối khi email này đã có 20 file chờ in.
      try {
        const { count: pendingCount, error: countErr } = await supabaseAdmin
          .from('print_requests')
          .select('id', { count: 'exact', head: true })
          .eq('target_email', targetEmail)
          .eq('status', 'pending');
        if (countErr) throw countErr;
        if ((pendingCount ?? 0) >= PRINT_QUEUE_CAP) {
          return json({ success: false, message: `Đã có ${PRINT_QUEUE_CAP} file chờ in cho email này, in bớt rồi hãy tạo thêm.`, count: 0, orderIds: [], failed: [] }, 400);
        }
      } catch (e: any) {
        return json({ success: false, message: 'Không kiểm tra được hàng đợi in, thử lại sau.', count: 0, orderIds: [], failed: [] }, 500);
      }

      const requestId = crypto.randomUUID();
      const now = new Date();
      const createdAt = now.toISOString();
      let singleAlertCtx: AlertContext;
      try {
        singleAlertCtx = await loadAlertContext(supabaseAdmin, [orderIdRaw]);
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không kiểm tra được cảnh báo khách.', count: 0, orderIds: [], failed: [] }, 500);
      }
      const singleCustomerAlerts = summarizeAlertGroups(singleAlertCtx.groups);

      if (kind === 'platform') {
        const { result } = await sendEcomOrder(callPos, supabaseAdmin, nhanhErr, Number(orderIdRaw), pickupType);
        if (!result.ok) {
          return json({ success: false, message: result.error || 'Không gửi được đơn sang sàn.', count: 0, orderIds: [], failed: [{ orderId: Number(orderIdRaw), error: result.error || null }] }, 400);
        }
        // Ghi 1 dòng lịch sử gửi (cùng bảng send_history với in loạt).
        try {
          await supabaseAdmin.from('send_history').insert({
            created_by: createdBy,
            source: 'print-request',
            total_count: 1,
            ok_count: 1,
            fail_count: 0,
            skipped_count: 0,
            items: [result],
            skipped_ids: [],
          });
        } catch { /* Bỏ qua lỗi ghi lịch sử */ }
        const labelUrl = typeof result.labelUrl === 'string' && result.labelUrl ? result.labelUrl : null;
        if (!labelUrl) {
          return json({ success: false, message: 'Đã gửi đơn nhưng không lấy được nhãn PDF.', count: 0, orderIds: [], failed: [] }, 400);
        }
        let pdfBytes: Uint8Array;
        let singleManifest: PageManifest;
        try {
          const mergedResult = await mergeLabelEntries(
            [{ orderId: Number(orderIdRaw), labelUrl }], singleAlertCtx, supabaseAdmin,
          );
          pdfBytes = mergedResult.bytes;
          singleManifest = mergedResult.manifest;
        } catch (e: any) {
          return json({ success: false, message: e?.message || 'Không tải được nhãn PDF.', count: 0, orderIds: [], failed: [] }, 500);
        }
        const path = `print-requests/${requestId}-1.pdf`;
        const { error: uploadErr } = await supabaseAdmin.storage.from('print-jobs').upload(path, pdfBytes, { contentType: 'application/pdf', upsert: false });
        if (uploadErr) {
          return json({ success: false, message: `Không tải được file nhãn lên kho in: ${uploadErr.message}`, count: 0, orderIds: [], failed: [] }, 500);
        }
        const expiresAt = new Date(now.getTime() + 3 * 24 * 3600 * 1000).toISOString();
        const { data: signed, error: signErr } = await supabaseAdmin.storage.from('print-jobs').createSignedUrl(path, 3 * 24 * 3600);
        if (signErr || !signed?.signedUrl) {
          return json({ success: false, message: 'Không tạo được liên kết in có hạn cho file nhãn.', count: 0, orderIds: [], failed: [] }, 500);
        }
        const channelName = ch === 42 ? 'shopee' : ch === 48 ? 'tiktok' : 'lazada';
        const reqRow = {
          id: requestId,
          target_email: targetEmail,
          order_ids: [Number(orderIdRaw)],
          print_url: signed.signedUrl,
          signed_url: signed.signedUrl,
          print_urls: [signed.signedUrl],
          count: 1,
          shopee_count: ch === 42 ? 1 : 0,
          tiktok_count: ch === 48 ? 1 : 0,
          channel: channelName,
          created_by: createdBy,
          created_at: createdAt,
          expires_at: expiresAt,
          status: 'pending',
          page_manifest: [{ file: 1, ...singleManifest }],
          customer_alerts: [...singleAlertCtx.notes.entries()]
            .map(([orderId, notes]) => ({ orderId, notes })),
        };
        const { error: insertErr } = await supabaseAdmin.from('print_requests').insert(reqRow);
        if (insertErr) {
          return json({ success: false, message: `Không ghi được yêu cầu in vào hàng đợi: ${insertErr.message}`, count: 0, orderIds: [], failed: [] }, 500);
        }
        return json({ success: true, requestId, orderId: orderIdRaw, kind: 'platform', channel: channelName, count: 1, shopeeCount: ch === 42 ? 1 : 0, tiktokCount: ch === 48 ? 1 : 0, carrierCode: result.trackingNumber || null, orderIds: [Number(orderIdRaw)], failed: [], printUrl: signed.signedUrl, printUrls: [signed.signedUrl], customerAlerts: singleCustomerAlerts });
      }

      // Đơn admin: gửi sang ĐVVC nếu người dùng chọn Có.
      let carrierCode: string | null = orderRow.carrier_code || null;
      if (sendToCarrier === true) {
        let r: any = null;
        try {
          r = await callPos('/order/sendcarrier', { orderId: Number(orderIdRaw) });
        } catch (e: any) {
          return json({ success: false, message: e?.message || 'Lỗi kết nối tới Nhanh.vn khi gửi đơn sang ĐVVC.', count: 0, orderIds: [], failed: [] }, 500);
        }
        if (r.code === 1) {
          carrierCode = r.data?.carrierCode || carrierCode;
        } else if ((r.errorCode === 'ERR_ORDER_ALREADY_SENT_CARRIER' || r.errorCode === 'ERR_ORDER_EXISTED') && r.data?.carrierCode) {
          carrierCode = r.data.carrierCode;
        } else {
          return json({ success: false, message: nhanhErr(r), count: 0, orderIds: [], failed: [{ orderId: Number(orderIdRaw), error: nhanhErr(r) }] }, 400);
        }
        try {
          await supabaseAdmin.from('send_history').insert({
            created_by: createdBy,
            source: 'print-request',
            total_count: 1,
            ok_count: 1,
            fail_count: 0,
            skipped_count: 0,
            items: [{ orderId: Number(orderIdRaw), ok: true, carrierCode }],
            skipped_ids: [],
          });
        } catch { /* Bỏ qua lỗi ghi lịch sử */ }
      }
      // Yêu cầu in qua Nhanh.vn khổ K80 bằng API order/printlabel.
      // Link PDF han 24h, khong can dang nhap Nhanh POS tren may in.
      // Tao link xong Edge chuyen don sang Dang dong goi + ghi nguoi in;
      // hang doi WMS ghi them trang thai printed khi may in bam In.
      let nhanhPrint: any;
      try {
        nhanhPrint = await createNhanhPrintLinks(
          [Number(orderIdRaw)],
          { printSize: 'K80', format: 'pdf' },
          { email: targetEmail, name: createdBy },
        );
      } catch (e: any) {
        return json({ success: false, message: e?.message || 'Không tạo được link in K80 qua Nhanh.', count: 0, orderIds: [], failed: [{ orderId: Number(orderIdRaw), error: e?.message || null }] }, 400);
      }
      if (!nhanhPrint.printUrl) {
        return json({ success: false, message: nhanhPrint.failed?.[0]?.error || 'Không tạo được link in K80 qua Nhanh.', count: 0, orderIds: [], failed: nhanhPrint.failed || [] }, 400);
      }
      const nhanhPrintUrl = nhanhPrint.printUrl;
      const reqRow = {
        id: requestId,
        target_email: targetEmail,
        order_ids: [Number(orderIdRaw)],
        print_url: nhanhPrintUrl,
        print_urls: [nhanhPrintUrl],
        count: 1,
        shopee_count: 0,
        tiktok_count: 0,
        channel: 'admin',
        created_by: createdBy,
        created_at: createdAt,
        expires_at: nhanhPrint.expiresAt ? new Date(nhanhPrint.expiresAt * 1000).toISOString() : new Date(now.getTime() + 24 * 3600 * 1000).toISOString(),
        status: 'pending',
        customer_alerts: [...singleAlertCtx.notes.entries()].map(([orderId, notes]) => ({ orderId, notes })),
      };
      const { error: insertErr } = await supabaseAdmin.from('print_requests').insert(reqRow);
      if (insertErr) {
        return json({ success: false, message: `Không ghi được yêu cầu in vào hàng đợi: ${insertErr.message}`, count: 0, orderIds: [], failed: [] }, 500);
      }
      return json({ success: true, customerAlerts: singleCustomerAlerts, requestId, orderId: orderIdRaw, kind: 'admin', channel: 'admin', count: 1, shopeeCount: 0, tiktokCount: 0, carrierCode, sentToCarrier: sendToCarrier === true, orderIds: [Number(orderIdRaw)], failed: [], printUrl: nhanhPrintUrl, printUrls: [nhanhPrintUrl] });
    }

    if (action === 'shopList') {
      // Danh sách gian hàng sàn TMĐT (docs ecom/shop): Shopee 8195,
      // TikTok 8855, Lazada 8142. Trả về [{ id, name, appId }] để
      // frontend hiện tên shop thay cho ID dài. Lật trang theo
      // paginator.next (size 50/trang, tối đa 10 trang/sàn).
      const ECOM_APP_IDS = [8195, 8855, 8142];
      const shops: any[] = [];
      for (const platformAppId of ECOM_APP_IDS) {
        let next: any = null;
        for (let page = 0; page < 10; page++) {
          const body: any = { filters: { appIds: [platformAppId] }, paginator: { size: 50 } };
          if (next !== null && next !== undefined && next !== '') body.paginator.next = next;
          const r = await callPos('/ecom/shop', body);
          if (r.code !== 1) {
            return json({ success: false, message: nhanhErr(r) });
          }
          (r.data || []).forEach((s: any) => {
            if (s?.shop?.id) shops.push({ id: String(s.shop.id), name: s.shop.name || '', appId: s.appId ?? platformAppId });
          });
          const rawNext = r.paginator?.next ?? null;
          next = rawNext && typeof rawNext === 'object' ? (rawNext.id ?? null) : rawNext;
          if (next === null || next === undefined || next === '') break;
        }
      }
      return json({ success: true, shops });
    }

    return json({ success: false, message: 'Thao tác không hợp lệ.' }, 400);
  } catch (error: any) {
    console.error('Lỗi nhanh-order-actions:', error.message);
    return json({ success: false, message: error.message }, 500);
  }
});
