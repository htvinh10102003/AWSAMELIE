// Excel chi tiet cho moi bao cao bot (Vinh duyet 25/12/2026).
// Snapshot chi luu ID/khoa + tham so, khong luu customer data/file.
// Chi Owner bot xuat Excel; parser/chon snapshot xac dinh, khong AI SQL.

export const REPORT_EXCEL_MAX_ROWS = 10000;
export const REPORT_EXCEL_MAX_BYTES = 45 * 1024 * 1024;
export const REPORT_DETAIL_TTL_MS = 7 * 86400000;
export const REPORT_DETAIL_MAX_PER_CHAT = 10;
export const REPORT_DETAIL_HINT = "Chủ bot cần file chi tiết thì nhắn bot: gửi Excel danh sách này.";
export const REPORT_DETAIL_MAX_BYTES = 4 * 1024 * 1024;

export type ReportDetail = {
  metricKey: string;
  title: string;
  entity: "order" | "product" | "return" | "summary";
  ids: string[];
  rows?: (string | number | null)[][];
  headers?: string[];
  widths?: number[];
  params?: Record<string, unknown>;
  count: number;
  generatedAt: string;
  unavailable?: string;
};

export type ReportDetailContext = {
  contextId: string;
  reportId: string;
  reportName: string;
  sentAt: number;
  test?: boolean;
  details: ReportDetail[];
};

export function normalizeReportText(text: unknown): string {
  return ` ${String(text || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim()} `;
}

const METRIC_ALIASES: Record<string, string[]> = {
  packed_today: ["da dong goi hom nay", "dong goi hom nay", "don da dong goi", "don dong goi", "da dong goi", "dong goi"],
  not_packed: ["chua dong goi", "don chua dong", "chua dong", "can tra ve", "ly do chua dong"],
  cancelled_today: ["bi huy hom nay", "huy hom nay", "don bi huy", "don da huy", "don huy", "bi huy", "da huy"],
  printed_today: ["da in hom nay", "in hom nay", "don da in", "don in", "da in"],
  revenue_today: ["doanh so hom nay", "doanh so"],
  printable: ["du hang de in", "don du hang de in", "don du hang", "kiem tra du hang", "du hang in"],
  overdue: ["don qua han", "qua han"],
  stale: ["du hang qua 1 ngay", "du hang qua han", "bao cao du hang", "du hang lau", "du hang qua ngay"],
  tonthang: ["du hang qua 1 thang", "ton qua 1 thang", "qua 1 thang", "ton thang"],
  thieu_hang: ["san pham thieu hang", "thieu hang"],
  packed_waiting_pickup: ["da dong goi cho ship", "dong goi cho ship lay", "cho ship lay", "cho lay hang", "cho thu gom"],
  size_break: ["gay size", "sap het hang", "ban chay ton thap", "ban chay"],
  slow_sellers: ["ban cham", "xa kho", "ban it nhat", "cham ban"],
  db_size: ["dung luong database", "dung luong db", "dung luong du lieu"],
  packing_progress: ["tien do dong goi", "tien do dong hang"],
  return_reason_alert: ["tra hang hoan tien", "don tra hang", "tra hang", "hoan tien"],
  bbbg_missing: ["truot bbbg", "thieu bbbg", "chua co bbbg", "bbbg"],
  packed_not_shipped_morning: ["dong chua di sang", "dong goi chua di sang", "moc trua hom truoc", "8 35", "0835"],
  packed_not_shipped_afternoon: ["dong chua di chieu", "dong goi chua di chieu", "moc nua dem", "13 35", "1335"],
};

function hasPhrase(text: string, phrase: string): boolean {
  return text.includes(` ${phrase} `);
}

function detectMetricKeys(t: string): string[] {
  const keys = new Set<string>();
  for (const [key, aliases] of Object.entries(METRIC_ALIASES)) {
    if (aliases.some((a) => hasPhrase(t, a))) keys.add(key);
  }
  // "dong chua di" khong ghi sang/chieu: ca hai metric cung ung vien,
  // buoc chon snapshot se hoi lai neu co nhieu luot.
  if (/\b(dong|dong goi) chua di\b/.test(t)
    && !keys.has("packed_not_shipped_morning") && !keys.has("packed_not_shipped_afternoon")) {
    keys.add("packed_not_shipped_morning");
    keys.add("packed_not_shipped_afternoon");
  }
  // Cum dai/cu the thang cum ngan nam trong no, tranh xuat nham sheet:
  // "chua dong goi" khong phai da dong, "du hang qua han" khong phai
  // qua han thuong, "tien do dong goi" khong phai rieng don da dong.
  if (keys.has("not_packed") || keys.has("packing_progress")
    || keys.has("packed_waiting_pickup") || keys.has("packed_not_shipped_morning")) {
    keys.delete("packed_today");
  }
  if (keys.has("stale") || keys.has("tonthang")) {
    keys.delete("overdue");
    keys.delete("printable");
  }
  if (keys.has("tonthang")) keys.delete("stale");
  if (keys.has("printable")) keys.delete("printed_today");
  return [...keys];
}

export type ReportExcelRequest = {
  explicitExcel: boolean;
  metricKeys: string[];
  time: string;
  contextId: string;
};

export function parseReportExcelRequest(text: unknown): ReportExcelRequest | null {
  const raw = String(text || "").replace(/@Bot WMS Announcement/gi, " ");
  const t = normalizeReportText(raw);
  const explicitExcel = /\b(excel|xlsx|xuat file|gui file|tai file)\b/.test(t);
  const metricKeys = detectMetricKeys(t);
  const detailAsk = /\b(danh sach chi tiet|chi tiet danh sach|liet ke don|liet ke danh sach|cho xem danh sach|xem danh sach|danh sach nay|danh sach cua bao cao|bao cao chi tiet)\b/.test(t);
  // Noi ngan van dung muc: "gui danh sach don huy", "danh sach don in",
  // "liet ke chua dong goi". Bat buoc co tu danh sach/liet ke/xem file de
  // khong cuop lenh hanh dong ("huy don 123", "in don nay") hay cau hoi
  // thuong ("don huy hom nay bao nhieu", "tai sao don bi huy").
  const shortListAsk = metricKeys.length > 0 && (
    /\b(gui|cho|xem|liet ke|xuat|tai|lay|can)\b[^]{0,32}\bdanh sach\b/.test(t)
    || /\bdanh sach\b/.test(t)
    || /\b(liet ke|cho xem|xem)\b/.test(t)
  );
  const ordinaryQuestion = /\b(bao nhieu|may don|tai sao|vi sao|khi nao|the nao|la gi|co khong)\b/.test(t);
  if (!explicitExcel && !detailAsk && !(shortListAsk && !ordinaryQuestion)) return null;
  if (/\b(khong|dung|khoan|thoi)\b[^]{0,24}\b(excel|xlsx|gui file|xuat file|danh sach)\b/.test(t)) return null;
  if (/\b(huong dan|cach|cai dat|file excel hom qua sai|excel bi loi)\b/.test(t) && !/\b(gui|xuat|tai|liet ke)\b/.test(t)) return null;
  // Cau hoi tra hang theo ma/ly do cu the giu route returns rieng; chi
  // "gui Excel danh sach nay/bao cao" moi la snapshot bao cao.
  const returnSpecific = /\b(ma|san pham|mau)\s+[a-z]{0,8}\d{2,8}\b/.test(t)
    || /\b(ly do cu the|li do cu the|nhan xet|khach noi)\b/.test(t);
  if (returnSpecific && !/\b(bao cao|danh sach nay)\b/.test(t)) return null;
  const timeMatch = raw.match(/\b([01]?\d|2[0-3])[:h]([0-5]\d)\b/);
  const time = timeMatch ? `${timeMatch[1].padStart(2, "0")}:${timeMatch[2]}` : "";
  const contextId = (raw.match(/\bBC-[A-Z0-9]{6,12}\b/i)?.[0] || "").toUpperCase();
  return { explicitExcel, metricKeys, time, contextId };
}

export function sanitizeReportDetail(detail: any): ReportDetail | null {
  if (!detail || typeof detail !== "object") return null;
  const metricKey = String(detail.metricKey || "").trim();
  if (!metricKey) return null;
  const ids = [...new Set((Array.isArray(detail.ids) ? detail.ids : []).map(String).filter(Boolean))];
  const rows = Array.isArray(detail.rows) ? detail.rows.slice(0, REPORT_EXCEL_MAX_ROWS + 1) : undefined;
  const count = Number.isFinite(Number(detail.count)) ? Number(detail.count) : (rows ? rows.length : ids.length);
  return {
    metricKey,
    title: String(detail.title || metricKey).slice(0, 160),
    entity: ["order", "product", "return", "summary"].includes(detail.entity) ? detail.entity : "order",
    ids: ids.slice(0, REPORT_EXCEL_MAX_ROWS + 1),
    ...(rows ? { rows } : {}),
    ...(Array.isArray(detail.headers) ? { headers: detail.headers.map(String).slice(0, 40) } : {}),
    ...(Array.isArray(detail.widths) ? { widths: detail.widths.map(Number).slice(0, 40) } : {}),
    ...(detail.params && typeof detail.params === "object" ? { params: detail.params } : {}),
    count,
    generatedAt: String(detail.generatedAt || new Date().toISOString()),
    ...(detail.unavailable ? { unavailable: String(detail.unavailable).slice(0, 300) } : {}),
  };
}

export function sanitizeReportContexts(raw: unknown, now = Date.now()): Record<string, ReportDetailContext[]> {
  let parsed: any = raw;
  if (typeof raw === "string") { try { parsed = JSON.parse(raw || "{}"); } catch { parsed = {}; } }
  const out: Record<string, ReportDetailContext[]> = {};
  if (!parsed || typeof parsed !== "object") return out;
  for (const [chatId, list] of Object.entries(parsed)) {
    if (!Array.isArray(list)) continue;
    const clean = list.map((item: any) => {
      const details = (Array.isArray(item?.details) ? item.details : [])
        .map(sanitizeReportDetail).filter(Boolean) as ReportDetail[];
      if (!details.length || !Number.isFinite(Number(item?.sentAt))) return null;
      if (now - Number(item.sentAt) > REPORT_DETAIL_TTL_MS) return null;
      return {
        contextId: String(item.contextId || ""),
        reportId: String(item.reportId || ""),
        reportName: String(item.reportName || "Báo cáo").slice(0, 200),
        sentAt: Number(item.sentAt),
        ...(item.test ? { test: true } : {}),
        details,
      } as ReportDetailContext;
    }).filter(Boolean) as ReportDetailContext[];
    clean.sort((a, b) => b.sentAt - a.sentAt);
    if (clean.length) out[String(chatId)] = clean.slice(0, REPORT_DETAIL_MAX_PER_CHAT);
  }
  return out;
}

export function addReportContext(
  all: Record<string, ReportDetailContext[]>,
  chatId: string,
  context: ReportDetailContext,
  now = Date.now(),
): Record<string, ReportDetailContext[]> {
  const clean = sanitizeReportContexts(all, now);
  const list = clean[String(chatId)] || [];
  clean[String(chatId)] = [context, ...list.filter((x) => x.contextId !== context.contextId)]
    .sort((a, b) => b.sentAt - a.sentAt)
    .slice(0, REPORT_DETAIL_MAX_PER_CHAT);
  // Giu toi da 50 nhom gan nhat de bot_kv khong phinh.
  let chats = Object.entries(clean)
    .sort((a, b) => (b[1][0]?.sentAt || 0) - (a[1][0]?.sentAt || 0))
    .slice(0, 50);
  // Gioi han byte toan khoa: bo context cu nhat truoc, khong cat ID.
  const size = () => new TextEncoder().encode(JSON.stringify(Object.fromEntries(chats))).length;
  while (size() > REPORT_DETAIL_MAX_BYTES) {
    let oldestChat = ""; let oldestAt = Infinity;
    for (const [chat, list] of chats) {
      const last = list[list.length - 1];
      if (last && last.sentAt < oldestAt && !(chat === String(chatId) && list.length === 1 && last.contextId === context.contextId)) {
        oldestAt = last.sentAt; oldestChat = chat;
      }
    }
    if (!oldestChat) break;
    chats = chats.map(([chat, list]) => chat === oldestChat ? [chat, list.slice(0, -1)] as [string, ReportDetailContext[]] : [chat, list] as [string, ReportDetailContext[]])
      .filter(([, list]) => list.length);
  }
  return Object.fromEntries(chats);
}

function contextMatches(ctx: ReportDetailContext, req: ReportExcelRequest, question: string, quoted = ""): number {
  let score = 0;
  const q = normalizeReportText(question);
  const quote = normalizeReportText(quoted);
  if (req.contextId && ctx.contextId.toUpperCase() === req.contextId) score += 100;
  if (req.metricKeys.length && ctx.details.some((d) => req.metricKeys.includes(d.metricKey))) score += 40;
  const name = normalizeReportText(ctx.reportName).trim();
  if (name && q.includes(` ${name} `)) score += 50;
  if (name && quote.includes(` ${name} `)) score += 60;
  if (req.time) {
    const vn = new Date(ctx.sentAt + 7 * 3600000);
    const hhmm = `${String(vn.getUTCHours()).padStart(2, "0")}:${String(vn.getUTCMinutes()).padStart(2, "0")}`;
    if (hhmm === req.time) score += 45;
  }
  if (quote && ctx.details.some((d) => {
    const aliases = METRIC_ALIASES[d.metricKey] || [];
    return aliases.some((a) => hasPhrase(quote, a));
  })) score += 35;
  return score;
}

export type ReportContextChoice =
  | { kind: "one"; context: ReportDetailContext }
  | { kind: "ambiguous"; contexts: ReportDetailContext[] }
  | { kind: "none"; contexts: ReportDetailContext[] };

export function chooseReportContext(
  contexts: ReportDetailContext[],
  req: ReportExcelRequest,
  question: string,
  quoted = "",
  now = Date.now(),
): ReportContextChoice {
  const alive = [...(contexts || [])]
    .filter((c) => now - c.sentAt <= REPORT_DETAIL_TTL_MS)
    .sort((a, b) => b.sentAt - a.sentAt);
  if (!alive.length) return { kind: "none", contexts: [] };
  const candidates = req.metricKeys.length
    ? alive.filter((c) => c.details.some((d) => req.metricKeys.includes(d.metricKey)))
    : alive;
  if (!candidates.length) return { kind: "none", contexts: alive.slice(0, 5) };
  const scored = candidates.map((context) => ({ context, score: contextMatches(context, req, question, quoted) }))
    .sort((a, b) => b.score - a.score || b.context.sentAt - a.context.sentAt);
  if (scored[0].score > 0) {
    const top = scored.filter((x) => x.score === scored[0].score);
    // Cung diem nhung khac luot: chi lay luot moi nhat khi cau hoi neu
    // ro metric/ten/gio va cac luot con lai cu hon han 2 gio; neu nhieu
    // luot gan nhau cung khop thi hoi chon, khong doan.
    const near = top.filter((x) => now - x.context.sentAt <= 2 * 3600000);
    if (near.length > 1 && !req.contextId) return { kind: "ambiguous", contexts: near.map((x) => x.context).slice(0, 5) };
    return { kind: "one", context: scored[0].context };
  }
  const recent = candidates.filter((c) => now - c.sentAt <= 2 * 3600000);
  if (recent.length === 1) return { kind: "one", context: recent[0] };
  return { kind: "ambiguous", contexts: (recent.length ? recent : candidates).slice(0, 5) };
}

export function reportContextLabel(ctx: ReportDetailContext): string {
  const vn = new Date(ctx.sentAt + 7 * 3600000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${ctx.reportName} lúc ${p(vn.getUTCHours())}:${p(vn.getUTCMinutes())} ${p(vn.getUTCDate())}/${p(vn.getUTCMonth() + 1)}${ctx.contextId ? ` [${ctx.contextId}]` : ""}${ctx.test ? " [Tin thử]" : ""}`;
}

export function sheetName(raw: string, used = new Set<string>()): string {
  let base = String(raw || "Chi tiet")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D")
    .replace(/[\[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim() || "Chi tiet";
  base = base.replace(/^'+|'+$/g, "").slice(0, 31).trim() || "Chi tiet";
  if (/^history$/i.test(base)) base = "History chi tiet";
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` ${i++}`;
    name = `${base.slice(0, 31 - suffix.length).trim()}${suffix}`;
  }
  used.add(name.toLowerCase());
  return name;
}

export function detailRowCount(details: ReportDetail[]): number {
  return details.reduce((sum, d) => sum + Math.max(0, Number(d.count) || 0), 0);
}
