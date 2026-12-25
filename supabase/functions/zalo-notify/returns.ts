// Deterministic return/refund reporting for the Zalo bot.
//
// Return questions must not go through planner-written SQL: counts are by
// return_created_at, cancelled requests are excluded, a missing period means
// the latest 30 calendar days, and every answer states its date range.

export const RETURN_ALERT_REASONS = [
  "Thiếu hàng",
  "Hàng trầy/xước/nứt",
  "Hàng giả, hàng nhái",
  "Hàng bể vỡ",
  "Người bán gửi sai hàng",
] as const;

export type ReturnPeriod = {
  from: string; // yyyy-mm-dd, Vietnam calendar date
  to: string; // yyyy-mm-dd, Vietnam calendar date
  explicit: boolean;
  label: string;
};

export type ReturnQuestion = {
  kind: "count" | "money" | "reasons" | "detail_excel" | "list" | "report_list";
  productCode: string;
  period: ReturnPeriod;
  wantsReasons: boolean;
  wantsMoney: boolean;
};

export type ReturnRow = {
  return_id?: string;
  platform_name?: string | null;
  return_type?: number | null;
  original_ecom_order_id?: string | null;
  return_tracking_number?: string | null;
  reason_name?: string | null;
  amount?: number | string | null;
  ecom_status_name?: string | null;
  nhanh_status_id?: number | string | null;
  nhanh_status_name?: string | null;
  return_created_at?: string | null;
  products?: any;
  raw_data?: any;
};

const DAY_MS = 86400000;

export function normalizeReturnText(text: unknown): string {
  return ` ${String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

function vnParts(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 3600000);
  return { y: vn.getUTCFullYear(), m: vn.getUTCMonth() + 1, d: vn.getUTCDate(), dow: vn.getUTCDay() };
}

function isoDate(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * DAY_MS);
  return isoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function monthRange(y: number, m: number): [string, string] {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return [isoDate(y, m, 1), isoDate(y, m, last)];
}

export function formatVnDate(iso: string): string {
  const [y, m, d] = String(iso).split("-");
  return `${d}/${m}/${y}`;
}

export function periodText(period: ReturnPeriod): string {
  return `Dữ liệu từ ${formatVnDate(period.from)} đến ${formatVnDate(period.to)}`;
}

function validDate(y: number, m: number, d: number): boolean {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function parseReturnPeriod(text: string, now = new Date()): ReturnPeriod {
  const raw = String(text || "");
  const t = normalizeReturnText(raw);
  const { y, m, d, dow } = vnParts(now);
  const today = isoDate(y, m, d);
  const make = (from: string, to: string, label: string): ReturnPeriod => ({
    from: from <= to ? from : to,
    to: from <= to ? to : from,
    explicit: true,
    label,
  });

  // Explicit dd/mm/yyyy ranges, including ranges longer than 30 days.
  const dates = [...raw.matchAll(/\b(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\b/g)]
    .map((x) => {
      let yy = x[3] ? Number(x[3]) : y;
      if (yy < 100) yy += 2000;
      const mm = Number(x[2]);
      const dd = Number(x[1]);
      return validDate(yy, mm, dd) ? isoDate(yy, mm, dd) : "";
    })
    .filter(Boolean);
  if (dates.length >= 2) return make(dates[0], dates[1], "khoảng ngày đã nêu");
  if (dates.length === 1) {
    if (/\b(tu|from)\b/.test(t) && /\b(den nay|toi nay|hien tai)\b/.test(t)) {
      return make(dates[0], today, "từ ngày đã nêu đến nay");
    }
    return make(dates[0], dates[0], "ngày đã nêu");
  }

  const monthYear = t.match(/\bthang\s+(\d{1,2})(?:\s+nam\s+(\d{4})|\s+(\d{4}))?\b/);
  if (monthYear && !/\bthang (nay|truoc)\b/.test(t)) {
    const mm = Number(monthYear[1]);
    const yy = Number(monthYear[2] || monthYear[3] || y);
    if (mm >= 1 && mm <= 12) {
      const [from, to] = monthRange(yy, mm);
      return make(from, to, `tháng ${mm}/${yy}`);
    }
  }

  const lastDays = t.match(/\b(\d{1,4})\s+ngay\s+(qua|gan nhat|gan day|tro lai|vua qua)\b/);
  if (lastDays) {
    const n = Math.max(1, Number(lastDays[1]));
    return make(addDays(today, -(n - 1)), today, `${n} ngày gần nhất`);
  }
  if (/\bhom nay\b/.test(t)) return make(today, today, "hôm nay");
  if (/\bhom qua\b/.test(t)) {
    const yesterday = addDays(today, -1);
    return make(yesterday, yesterday, "hôm qua");
  }
  if (/\bthang nay\b/.test(t)) {
    const [from, to] = monthRange(y, m);
    return make(from, today, "tháng này");
  }
  if (/\bthang truoc\b/.test(t)) {
    const prev = new Date(Date.UTC(y, m - 2, 1));
    const [from, to] = monthRange(prev.getUTCFullYear(), prev.getUTCMonth() + 1);
    return make(from, to, "tháng trước");
  }
  if (/\btuan (nay|truoc)\b/.test(t)) {
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const monday = addDays(today, mondayOffset + (/\btuan truoc\b/.test(t) ? -7 : 0));
    return /\btuan truoc\b/.test(t) ? make(monday, addDays(monday, 6), "tuần trước") : make(monday, today, "tuần này");
  }
  if (/\bnam nay\b/.test(t)) return make(isoDate(y, 1, 1), today, "năm nay");
  if (/\bnam truoc\b/.test(t)) return make(isoDate(y - 1, 1, 1), isoDate(y - 1, 12, 31), "năm trước");

  // No clear period: latest 30 calendar days including today.
  return { from: addDays(today, -29), to: today, explicit: false, label: "30 ngày gần nhất" };
}

export function extractProductCode(text: string): string {
  const raw = String(text || "").replace(/@Bot WMS Announcement/gi, " ");
  const explicit = raw.match(/\bm[aã]\s*(?:sản phẩm\s*)?[:#]?\s*([A-Za-z]{0,8}\d{2,8}[A-Za-z]{0,4})\b/i);
  if (explicit) return explicit[1].toUpperCase();
  const t = normalizeReturnText(raw);
  const returnish = /\b(tra hang|hoan tien|don hoan|hang hoan|yeu cau hoan|don tra|tra ve|return|(?:ly|li) do)\b/.test(t)
    || (/\bhoan\b/.test(t) && !/\bhoan (thanh|tat|kho)\b/.test(t) && !/\bchuyen hoan\b/.test(t));
  // "sản phẩm 590 hoàn..." / "mẫu 590 trả hàng..." — only in a return
  // context so stock questions ("sản phẩm 590 còn tồn bao nhiêu") keep
  // their own route and never yield a code here.
  const named = t.match(/\b(?:san pham|mau)\s+([a-z]{0,8}\d{2,8}[a-z]{0,4})\b/);
  if (named && returnish) return named[1].toUpperCase();
  // "590 hoàn bao nhiêu con" — number directly before standalone hoàn,
  // excluding hoàn thành/tất/kho and month numbers ("tháng 12 hoàn...").
  const beforeHoan = t.match(/(?<!\bthang )(?<!\bnam )(?<!\bngay )\b(\d{2,8})\s+hoan\b(?!\s+(?:thanh|tat|kho)\b)/);
  if (beforeHoan) return beforeHoan[1];
  // "590 tháng này có bao nhiêu đơn trả..." without the word mã.
  const bare = t.match(/^\s*(\d{2,8})\b/);
  if (bare && returnish) return bare[1];
  return "";
}

export function parseReturnQuestion(
  text: string,
  context = "",
  now = new Date(),
  hasReportContext = false,
): ReturnQuestion | null {
  const t = normalizeReturnText(text);
  const ctx = normalizeReturnText(context);
  const returnTopic = /\b(tra hang|hoan tien|tien hoan|don hoan|hang hoan|yeu cau hoan|don tra|tra ve|return)\b/.test(t);
  const contextReturn = /\b(tra hang|hoan tien|tien hoan|don hoan|(?:ly|li) do tra|bao cao tra)\b/.test(ctx);
  const listAsk = /\b(liet ke|danh sach|gui danh sach|don nao|cac don nao|cho xem don|xem don)\b/.test(t);
  const detailAsk = /\b((?:ly|li) do cu the|nhan xet|khach noi|khach phan hoi|chi tiet|excel|xuat file|gui file)\b/.test(t);
  const reasonAsk = /\b((?:ly|li) do|van de|cac van de|nguyen nhan)\b/.test(t);
  const countAsk = /\b(bao nhieu|so luong|may don|may con|may cai|may chiec|tong so|co may)\b/.test(t);
  // Money vs quantity: "bao nhiêu tiền/tổng tiền hoàn/hoàn hết bao nhiêu"
  // asks money; "bao nhiêu con/đơn/cái" asks quantity; bare
  // "hoàn tiền bao nhiêu" is ambiguous and answers both (wantsMoney).
  const moneyAsk = /\b(bao nhieu tien|tong tien|so tien|tien hoan|hoan het bao nhieu)\b/.test(t)
    || (/\bhoan tien bao nhieu\b/.test(t) && !/\bbao nhieu (con|don|cai|chiec)\b/.test(t));
  const productCode = extractProductCode(text);
  // Revenue is not refund money; a single named order keeps the order
  // lookup route instead of being summed.
  if (/\b(doanh so|doanh thu)\b/.test(t) && !/\b(hoan|tra hang)\b/.test(t)) return null;
  const singleOrder = /\b(don nay|don do|ma don|ma van don|van don)\b/.test(t)
    || /\b(?:SPXVN|VNGH|GHN|GHTK)[A-Z0-9]{6,}\b/i.test(String(text || ""));
  if (singleOrder && !listAsk && !reasonAsk && !detailAsk) return null;
  // Warehouse/carrier senses of hoàn are not return/refund counts:
  // "hoàn thành/tất" (completed), "hoàn kho" (back to warehouse),
  // "chuyển hoàn" (carrier return leg). Without an explicit return
  // phrase they keep their existing route instead of being counted.
  const explicitReturn = /\b(tra hang|hoan tien|don hoan|hang hoan|yeu cau hoan|don tra|tra ve|return)\b/.test(t);
  if (!explicitReturn && /\b(hoan thanh|hoan tat|hoan kho|chuyen hoan)\b/.test(t)) return null;
  // Single-order status ("đơn này hoàn chưa", "mã 590 đã hoàn chưa")
  // is not a count unless a count is actually asked.
  if (!countAsk && /\b(hoan chua|chua hoan)\b/.test(t)) return null;
  // Standalone "hoàn" ("tháng 12 sản phẩm 590 hoàn bao nhiêu con") means
  // return/refund when paired with a count, a product code, or a
  // reason/list/detail ask. Stock wording without an explicit return
  // phrase stays with the stock route.
  const standaloneHoan = /\bhoan\b/.test(t)
    && (countAsk || moneyAsk || !!productCode || reasonAsk || listAsk || detailAsk)
    && (explicitReturn || !/\b(ton kho|con ton|het hang|con hang)\b/.test(t));

  // A bare follow-up list request belongs to the latest return report only
  // when the conversation context is about returns; the caller also checks
  // the stored per-chat report context before treating it as report_list.
  if (listAsk && !returnTopic && !standaloneHoan && !productCode && !reasonAsk && !detailAsk) {
    if (!hasReportContext && !contextReturn && !/\b(bao cao|vua bao|o tren|tren kia)\b/.test(t)) return null;
    return { kind: "report_list", productCode: "", period: parseReturnPeriod(text, now), wantsReasons: false, wantsMoney: moneyAsk };
  }

  if (!returnTopic && !standaloneHoan && !(contextReturn && (reasonAsk || detailAsk || listAsk || countAsk || moneyAsk)) && !(productCode && detailAsk)) return null;
  if (!countAsk && !moneyAsk && !reasonAsk && !detailAsk && !listAsk && !productCode) return null;

  const kind = detailAsk ? "detail_excel" : listAsk ? "list" : reasonAsk ? "reasons" : moneyAsk ? "money" : "count";
  return { kind, productCode, period: parseReturnPeriod(text, now), wantsReasons: reasonAsk, wantsMoney: moneyAsk };
}

export function isCancelledReturn(row: ReturnRow): boolean {
  if (Number(row.nhanh_status_id) === 3) return true;
  return /\bhuy\b/.test(normalizeReturnText(row.nhanh_status_name || ""));
}

export function canonicalAlertReason(reason: unknown): string {
  const n = normalizeReturnText(reason).trim();
  for (const canonical of RETURN_ALERT_REASONS) {
    if (normalizeReturnText(canonical).trim() === n) return canonical;
  }
  return "";
}

export function returnProducts(row: ReturnRow): any[] {
  return Array.isArray(row.products) ? row.products : [];
}

export function productMatchesCode(product: any, code: string): boolean {
  const wanted = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!wanted) return true;
  const name = String(product?.name || product?.product_name || "").toUpperCase();
  const sku = String(product?.sku || product?.product_code || "").toUpperCase();
  if (/^\d+$/.test(wanted)) {
    // Exact digit run: Ame590 / NO590P match 590; 5900 and 1590 do not.
    const runs = `${name} ${sku}`.match(/\d+/g) || [];
    return runs.includes(wanted);
  }
  const compactName = name.replace(/[^A-Z0-9]/g, "");
  const compactSku = sku.replace(/[^A-Z0-9]/g, "");
  const tokens = `${name} ${sku}`.split(/[^A-Z0-9]+/).filter(Boolean);
  return tokens.includes(wanted) || compactSku.includes(wanted) || compactName.includes(wanted);
}

export type MatchedReturn = {
  row: ReturnRow;
  products: any[];
};

export function matchReturns(rows: ReturnRow[], productCode = ""): MatchedReturn[] {
  const out: MatchedReturn[] = [];
  const seen = new Set<string>();
  for (const row of rows || []) {
    if (isCancelledReturn(row)) continue;
    const id = String(row.return_id || "");
    if (id && seen.has(id)) continue;
    const products = returnProducts(row);
    const matched = productCode ? products.filter((p) => productMatchesCode(p, productCode)) : products;
    if (productCode && !matched.length) continue;
    if (id) seen.add(id);
    out.push({ row, products: matched });
  }
  return out.sort((a, b) =>
    String(b.row.return_created_at || "").localeCompare(String(a.row.return_created_at || "")));
}

export function reasonBreakdown(matched: MatchedReturn[]): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const item of matched) {
    const reason = String(item.row.reason_name || "").trim() || "Chưa ghi lý do";
    counts.set(reason, (counts.get(reason) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason, "vi"));
}

export function alertReasonBreakdown(rows: ReturnRow[]): {
  matched: MatchedReturn[];
  breakdown: { reason: string; count: number }[];
} {
  const matched = matchReturns(rows).filter((item) => canonicalAlertReason(item.row.reason_name));
  const counts = new Map<string, number>(RETURN_ALERT_REASONS.map((r) => [r, 0]));
  for (const item of matched) {
    const reason = canonicalAlertReason(item.row.reason_name);
    counts.set(reason, (counts.get(reason) || 0) + 1);
  }
  return {
    matched,
    breakdown: RETURN_ALERT_REASONS
      .map((reason) => ({ reason, count: counts.get(reason) || 0 }))
      .filter((x) => x.count > 0),
  };
}

export function returnDescription(row: ReturnRow): string {
  return String(
    row.raw_data?.reasonInfor?.reasonDescription ||
    row.raw_data?.reasonDescription ||
    "",
  ).trim();
}

export function formatReturnDateTime(value: unknown): string {
  const dt = new Date(String(value || ""));
  if (Number.isNaN(dt.getTime())) return "";
  const vn = new Date(dt.getTime() + 7 * 3600000);
  return `${String(vn.getUTCDate()).padStart(2, "0")}/${String(vn.getUTCMonth() + 1).padStart(2, "0")}/${vn.getUTCFullYear()} ${String(vn.getUTCHours()).padStart(2, "0")}:${String(vn.getUTCMinutes()).padStart(2, "0")}`;
}

export function formatMoney(value: unknown): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "";
  return `${Math.round(n).toLocaleString("vi-VN")}đ`;
}

export function summarizeReturnMoney(matched: MatchedReturn[], productCode = ""): {
  total: number;
  missingAmount: number;
  mixedProduct: number;
} {
  let total = 0;
  let missingAmount = 0;
  let mixedProduct = 0;
  for (const item of matched) {
    const raw = item.row.amount;
    const amount = typeof raw === "string" && /\d/.test(raw)
      ? Number(raw.replace(/[^0-9-]/g, ""))
      : Number(raw);
    if (raw === null || raw === undefined || raw === "" || !Number.isFinite(amount)) missingAmount++;
    else total += amount;
    // amount is the whole request's refund; never split it by product.
    if (productCode && returnProducts(item.row).some((p) => !productMatchesCode(p, productCode))) mixedProduct++;
  }
  return { total, missingAmount, mixedProduct };
}

export function returnMoneyNote(matched: MatchedReturn[], productCode = ""): string {
  const { total, missingAmount, mixedProduct } = summarizeReturnMoney(matched, productCode);
  const scope = productCode ? ` của các yêu cầu có chứa mã ${productCode}` : "";
  const notes: string[] = [];
  if (missingAmount) notes.push(`${missingAmount} yêu cầu chưa có số tiền hoàn nên chưa tính vào tổng`);
  if (mixedProduct) notes.push(`trong đó ${mixedProduct} yêu cầu có thêm sản phẩm khác, tiền tính theo cả yêu cầu`);
  return ` Tổng tiền hoàn${scope}: ${formatMoney(total)}${notes.length ? ` (${notes.join("; ")})` : ""}.`;
}

export function returnListLines(matched: MatchedReturn[]): string[] {
  return matched.map((item, i) => {
    const r = item.row;
    const products = item.products.length
      ? item.products.map((p) => `${String(p?.name || p?.sku || "Sản phẩm chưa rõ").trim()} x${Number(p?.quantity) || 1}`).join("; ")
      : "Chưa rõ sản phẩm";
    const parts = [
      `${i + 1}. ${r.original_ecom_order_id || r.return_id || "Chưa rõ mã đơn"}`,
      r.return_tracking_number ? `mã trả ${r.return_tracking_number}` : "",
      r.platform_name || "",
      String(r.reason_name || "Chưa ghi lý do"),
      products,
      formatMoney(r.amount),
      formatReturnDateTime(r.return_created_at),
    ].filter(Boolean);
    return parts.join(" | ");
  });
}

export function shouldSendExcel(count: number): boolean {
  return count > 20;
}

// --- Minimal XLSX writer (stored ZIP, inline strings) ---------------------
// Edge functions have no spreadsheet dependency; this writes a valid .xlsx
// with one sheet, frozen header and auto-filter.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStored(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const u16 = (n: number) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff]);
  const u32 = (n: number) => new Uint8Array([n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]);
  const push = (part: Uint8Array) => { chunks.push(part); offset += part.length; };

  for (const file of files) {
    const name = encoder.encode(file.name);
    const crc = crc32(file.data);
    const localOffset = offset;
    push(u32(0x04034b50)); push(u16(20)); push(u16(0x0800)); push(u16(0));
    push(u16(0)); push(u16(0x21)); push(u32(crc));
    push(u32(file.data.length)); push(u32(file.data.length));
    push(u16(name.length)); push(u16(0)); push(name); push(file.data);

    const cen: Uint8Array[] = [];
    const cpush = (part: Uint8Array) => cen.push(part);
    cpush(u32(0x02014b50)); cpush(u16(20)); cpush(u16(20)); cpush(u16(0x0800));
    cpush(u16(0)); cpush(u16(0)); cpush(u16(0x21)); cpush(u32(crc));
    cpush(u32(file.data.length)); cpush(u32(file.data.length));
    cpush(u16(name.length)); cpush(u16(0)); cpush(u16(0)); cpush(u16(0));
    cpush(u16(0)); cpush(u32(0)); cpush(u32(localOffset)); cpush(name);
    central.push(...cen);
  }
  const centralStart = offset;
  for (const part of central) push(part);
  const centralSize = offset - centralStart;
  push(u32(0x06054b50)); push(u16(0)); push(u16(0));
  push(u16(files.length)); push(u16(files.length));
  push(u32(centralSize)); push(u32(centralStart)); push(u16(0));

  const out = new Uint8Array(offset);
  let pos = 0;
  for (const chunk of chunks) { out.set(chunk, pos); pos += chunk.length; }
  return out;
}

function xmlEscape(value: unknown): string {
  const raw = String(value ?? "");
  return (raw.length > 32700 ? `${raw.slice(0, 32700)}… [đã cắt]` : raw)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function columnName(index: number): string {
  let n = index + 1;
  let name = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

export type XlsxSheet = {
  name: string;
  headers: string[];
  rows: (string | number | null | undefined)[][];
  widths?: number[];
};

export function buildXlsxSheets(sheets: XlsxSheet[]): Uint8Array {
  const encoder = new TextEncoder();
  const safeSheets = (sheets.length ? sheets : [{ name: "Chi tiet", headers: ["Chi tiết"], rows: [] }]).map((sheet, idx) => ({
    ...sheet,
    name: String(sheet.name || `Sheet ${idx + 1}`).replace(/[\[\]:*?/\\]/g, " ").slice(0, 31).trim() || `Sheet ${idx + 1}`,
    headers: sheet.headers.length ? sheet.headers : ["Chi tiết"],
  }));
  const cell = (value: string | number | null | undefined, row: number, col: number, header = false) => {
    const ref = `${columnName(col)}${row}`;
    const style = header ? ` s="1"` : "";
    if (typeof value === "number" && Number.isFinite(value)) {
      return `<c r="${ref}"${style}><v>${value}</v></c>`;
    }
    const text = String(value ?? "");
    if (!text) return `<c r="${ref}"${style}/>`;
    // inlineStr luon la text: o bat dau =,+,-,@ khong thanh cong thuc,
    // ID dai/mã sàn giu nguyen dang chuoi.
    return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
  };
  const sheetXml = safeSheets.map((sheet) => {
    const sheetRows = [
      `<row r="1">${sheet.headers.map((h, i) => cell(h, 1, i, true)).join("")}</row>`,
      ...sheet.rows.map((row, r) => `<row r="${r + 2}">${sheet.headers.map((_, c) => cell(row[c], r + 2, c)).join("")}</row>`),
    ].join("");
    const cols = sheet.headers.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${sheet.widths?.[i] || 18}" customWidth="1"/>`).join("");
    const lastRef = `${columnName(sheet.headers.length - 1)}${sheet.rows.length + 1}`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${sheetRows}</sheetData><autoFilter ref="A1:${lastRef}"/></worksheet>`;
  });
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${safeSheets.map((sheet, i) => `<sheet name="${xmlEscape(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${safeSheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${safeSheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  return zipStored([
    { name: "[Content_Types].xml", data: encoder.encode(contentTypes) },
    { name: "_rels/.rels", data: encoder.encode(rels) },
    { name: "xl/workbook.xml", data: encoder.encode(workbook) },
    { name: "xl/_rels/workbook.xml.rels", data: encoder.encode(workbookRels) },
    { name: "xl/styles.xml", data: encoder.encode(styles) },
    ...sheetXml.map((xml, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: encoder.encode(xml) })),
  ]);
}

export function buildXlsx(
  headers: string[],
  rows: (string | number | null | undefined)[][],
  widths?: number[],
): Uint8Array {
  return buildXlsxSheets([{ name: "Tra hang hoan tien", headers, rows, widths }]);
}

export const RETURN_EXCEL_HEADERS = [
  "Thời gian tạo yêu cầu",
  "Sàn",
  "Mã yêu cầu",
  "Mã đơn gốc",
  "Mã vận đơn trả",
  "Sản phẩm",
  "SKU",
  "Số lượng",
  "Giá",
  "Tiền hoàn",
  "Lý do chung",
  "Nhận xét/lý do cụ thể của khách",
  "Trạng thái Nhanh",
  "Trạng thái sàn",
];

export function returnExcelRows(matched: MatchedReturn[]): (string | number)[][] {
  const rows: (string | number)[][] = [];
  for (const item of matched) {
    const r = item.row;
    const products = item.products.length ? item.products : [null];
    for (const p of products) {
      rows.push([
        formatReturnDateTime(r.return_created_at),
        String(r.platform_name || ""),
        String(r.return_id || ""),
        String(r.original_ecom_order_id || ""),
        String(r.return_tracking_number || ""),
        String(p?.name || p?.product_name || ""),
        String(p?.sku || p?.product_code || "").trim(),
        Number(p?.quantity) || (p ? 1 : ""),
        Number.isFinite(Number(p?.price)) && p?.price !== null && p?.price !== undefined ? Number(p.price) : "",
        Number.isFinite(Number(r.amount)) && r.amount !== null && r.amount !== undefined ? Number(r.amount) : "",
        String(r.reason_name || "Chưa ghi lý do"),
        returnDescription(r),
        String(r.nhanh_status_name || ""),
        String(r.ecom_status_name || ""),
      ]);
    }
  }
  return rows;
}

export const RETURN_EXCEL_WIDTHS = [20, 12, 18, 22, 24, 52, 24, 10, 14, 14, 34, 60, 20, 20];

export function buildReturnExcel(matched: MatchedReturn[]): Uint8Array {
  return buildXlsx(RETURN_EXCEL_HEADERS, returnExcelRows(matched), RETURN_EXCEL_WIDTHS);
}
