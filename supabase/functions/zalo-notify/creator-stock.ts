// Deterministic "creator + status + enough stock" order questions.
//
// Example (Thảo, 22/12/2026): "kiểm tra những đơn hàng đã có hàng trạng
// thái chờ xác nhận của Phạm Thị Thảo" -> status 57, latest 30 days.
// "Đủ hàng" is NEVER inferred from inventory columns here: the caller must
// pass the printable order IDs from the real wms-allocation result and this
// module only intersects rows with that set.
//
// No guessing (Vinh's rule): a question that clearly belongs to this topic
// but has an ambiguous/missing/conflicting creator, status, stock wording
// or period returns kind:"uncertain" with a ready-to-send "Em không chắc…"
// message instead of invented dates/statuses/counts. A question that is
// simply not this topic returns null so other routes keep it.

import {
  formatVnDate,
  normalizeReturnText,
  parseReturnPeriod,
  periodText,
  type ReturnPeriod,
} from "./returns.ts";

export const CREATOR_STOCK_STATUS_LABELS: Record<number, string> = {
  40: "Đã đóng gói",
  42: "Đang đóng gói",
  54: "Đơn mới",
  55: "Đang xác nhận",
  56: "Đã xác nhận",
  57: "Chờ khách xác nhận",
};

export const CREATOR_STOCK_LIST_LIMIT = 20;

export type CreatorStockQuestion = {
  kind: "creator_stock";
  /** Creator name as typed (original diacritics/casing kept). */
  creator: string;
  /** Diacritic-free lowercase creator, for matching / ILIKE building. */
  creatorNormalized: string;
  status: number;
  statusLabel: string;
  /** Only full-stock ("đủ hàng") questions are answered deterministically. */
  stock: "full";
  period: ReturnPeriod;
  /** True when creator/status/stock/period was inherited from context. */
  followUp: boolean;
};

export type CreatorStockUncertainReason =
  | "missing_creator"
  | "ambiguous_creator"
  | "missing_status"
  | "ambiguous_status"
  | "unsupported_status"
  | "missing_stock"
  | "ambiguous_stock"
  | "ambiguous_period"
  | "invalid_period"
  | "future_period"
  | "conflicting_period"
  | "incomplete_context";

export type CreatorStockUncertain = {
  kind: "uncertain";
  reason: CreatorStockUncertainReason;
  /** Which pieces are missing/ambiguous: creator/status/stock/period. */
  missing: string[];
  /** Ready to send; states the uncertainty and asks again, invents nothing. */
  message: string;
};

export type CreatorStockParseResult =
  | CreatorStockQuestion
  | CreatorStockUncertain
  | null;

export function isCreatorStockQuestion(
  parsed: CreatorStockParseResult,
): parsed is CreatorStockQuestion {
  return !!parsed && parsed.kind === "creator_stock";
}

export type CreatorStockRow = {
  id: string | number;
  created_at?: string | null;
  createdAt?: string | null;
  order_date?: string | null;
  created_by_name?: string | null;
  creator_name?: string | null;
  createdByName?: string | null;
  status?: number | string | null;
  status_id?: number | string | null;
  sale_channel?: number | string | null;
  ecom_order_id?: string | null;
  carrier_code?: string | null;
  carrier_name?: string | null;
};

/** Printable IDs from wms-allocation: ids, or the printable order objects. */
export type PrintableIds = Iterable<
  string | number | { id: string | number }
>;

const norm = (text: unknown): string => normalizeReturnText(text).trim();

export function normalizeCreatorName(text: unknown): string {
  return norm(text);
}

// ---------------------------------------------------------------------------
// Field extraction from one question text (no context).
// ---------------------------------------------------------------------------

type Fields = {
  creator: string; // as typed
  creatorAmbiguous: boolean;
  status: number | null;
  statusAmbiguous: boolean;
  statusUnsupported: boolean;
  stockFull: boolean;
  stockAmbiguous: boolean;
};

// Words that can never be part of a creator name in these questions.
// Note: thi/the/nam/thang/tu/trong/tra/hang are NOT stopwords: they are
// name tokens too (Thị, Thế, Nam, Thắng, Tú, Trọng, Trà, Hằng). collectName
// disambiguates them by the following token instead.
const NAME_STOP = new Set([
  "trang", "thai", "cho", "doi", "dang", "da", "xac", "nhan", "du",
  "co", "den", "ngay", "hom", "nay", "qua", "tuan",
  "don", "kiem", "liet", "ke", "danh", "sach", "bao", "nhieu",
  "may", "tong", "so", "luong", "em", "oi", "nhe", "a", "giup", "xem",
  "biet", "con", "vay", "sao", "roi", "chua", "khong",
  "moi", "dong", "goi", "tao", "nguoi", "nhan", "vien", "kenh", "shopee", "check", "lai", "nhung", "cac", "tat",
  "tiktok", "lazada", "admin", "in", "duoc", "can", "phai", "la", "cua",
  "voi", "va", "hay", "hoac", "neu", "khi", "luc", "gio", "phut",
]);
const HONORIFICS = new Set(["chi", "anh", "em", "ban", "co", "chu", "bac", "cau", "di"]);
// Pronouns / vague references: a creator marker followed only by these is
// ambiguous, never a name to guess from.
const VAGUE_CREATOR = new Set([
  "chi", "anh", "em", "ban", "minh", "toi", "ai", "ay", "do", "nay", "kia",
  "nguoi", "nhan", "vien", "nguoi do", "chi ay", "anh ay", "ban ay",
  "nguoi nay", "nhan vien do", "nhan vien nay",
]);
// Single tokens too generic to identify a creator on their own.
const GENERIC_NAME_TOKEN = new Set(["thi", "van", "ngoc", "minh", "anh", "em", "hang"]);

function tokenize(text: string): { raw: string[]; n: string[] } {
  const raw = String(text || "")
    .replace(/@Bot WMS Announcement/gi, " ")
    .split(/[^0-9A-Za-zÀ-ỹ]+/)
    .filter(Boolean);
  return { raw, n: raw.map((w) => norm(w)) };
}

/** Collect a name starting at token index `start`; returns raw name + length. */
function collectName(
  raw: string[],
  n: string[],
  start: number,
): { name: string; tokens: string[] } {
  let i = start;
  // Strip one leading honorific when a real name follows ("của chị Thảo").
  if (HONORIFICS.has(n[i]) && n[i + 1] && !NAME_STOP.has(n[i + 1]) && !/^\d+$/.test(n[i + 1])) i++;
  const tokens: string[] = [];
  while (i < n.length && tokens.length < 5) {
    const w = n[i];
    const next = n[i + 1] || "";
    if (!w || /^\d+$/.test(w) || NAME_STOP.has(w)) break;
    // Period/function words that double as name tokens: only stop when the
    // following token shows the period/function reading.
    if ((w === "thi" || w === "the") && (next === "sao" || next === "nao" || !next)) break;
    if (w === "thang" && (/^\d+$/.test(next) || next === "nay" || next === "truoc")) break;
    if (w === "nam" && (/^\d{4}$/.test(next) || next === "nay" || next === "truoc")) break;
    if (w === "tu" && (/^\d+$/.test(next) || next === "thang" || next === "ngay" || next === "hom")) break;
    if (w === "trong" && (next === "thang" || next === "tuan" || next === "nam" || next === "ngay")) break;
    tokens.push(w);
    i++;
  }
  const rawName = raw.slice(i - tokens.length, i).join(" ");
  return { name: rawName, tokens };
}

function extractCreator(
  text: string,
  allowSubject = false,
): { creator: string; ambiguous: boolean } {
  const { raw, n } = tokenize(text);

  // Two creators joined by và/hay after a marker: ambiguous, do not pick one.
  // (Checked after a first name is found, below.)

  const markers: number[] = []; // token index where the name starts
  for (let i = 0; i < n.length; i++) {
    if (n[i] === "cua") {
      // "của nhân viên X" / "của người tạo X"
      if (n[i + 1] === "nhan" && n[i + 2] === "vien") markers.push(i + 3);
      else if (n[i + 1] === "nguoi" && n[i + 2] === "tao") markers.push(i + 3);
      else markers.push(i + 1);
    }
    if (n[i] === "nguoi" && n[i + 1] === "tao" && n[i - 1] !== "cua") markers.push(i + 2);
    if (n[i] === "nhan" && n[i + 1] === "vien" && n[i + 2] === "tao") markers.push(i + 3);
    if (n[i] === "tao" && n[i + 1] === "boi") markers.push(i + 2);
    if (n[i] === "creator") markers.push(i + 1);
  }
  // "do X tạo"
  for (let i = 0; i < n.length; i++) {
    if (n[i] === "do" && n[i - 1] !== "trang") {
      const { tokens } = collectName(raw, n, i + 1);
      if (tokens.length && n[i + 1 + tokens.length] === "tao") markers.push(i + 1);
    }
  }

  let found = "";
  for (const start of markers) {
    if (start >= n.length) return { creator: "", ambiguous: true };
    const { name, tokens } = collectName(raw, n, start);
    if (!tokens.length) {
      // Marker present but only a pronoun/stopword follows ("của chị ấy").
      const tail = n.slice(start, start + 2).join(" ");
      if (VAGUE_CREATOR.has(n[start]) || VAGUE_CREATOR.has(tail)) {
        return { creator: "", ambiguous: true };
      }
      continue;
    }
    if (tokens.length === 1 && (VAGUE_CREATOR.has(tokens[0]) || GENERIC_NAME_TOKEN.has(tokens[0]))) {
      return { creator: "", ambiguous: true };
    }
    // "của X và Y" / "của X hay Y": second name follows -> ambiguous.
    const nameEnd = start + tokens.length + (HONORIFICS.has(n[start]) && tokens[0] !== n[start] ? 1 : 0);
    if ((n[nameEnd] === "va" || n[nameEnd] === "hay") && n[nameEnd + 1] && !NAME_STOP.has(n[nameEnd + 1])) {
      return { creator: "", ambiguous: true };
    }
    if (found && norm(found) !== norm(name)) return { creator: "", ambiguous: true };
    found = name;
  }

  if (found) return { creator: found, ambiguous: false };

  // Subject form, only trusted when the caller already sees status + stock
  // + "đơn" (live 22/12/2026): "chị Phạm Thị Thảo có bao nhiêu đơn Chờ
  // khách xác nhận mà đủ hàng rồi?", "chị Thảo trong tháng 12 còn bao
  // nhiêu đơn đủ hàng…", "check/xem Thảo có…". Without this the question
  // fell through to AI SQL, which invented a 2024 period.
  if (allowSubject) {
    const suffixOk = (end: number): boolean => {
      let i = end;
      // Optional period phrase between name and verb:
      // "trong tháng 12", "tháng 12 năm 2026", "tháng này", "hôm nay".
      if (n[i] === "trong") i++;
      if (n[i] === "thang") {
        i++;
        if (/^\d{1,2}$/.test(n[i] || "")) i++;
        else if (n[i] === "nay" || n[i] === "truoc") i++;
        if (n[i] === "nam") {
          i++;
          if (/^\d{4}$/.test(n[i] || "") || n[i] === "nay" || n[i] === "truoc") i++;
        }
      } else if (n[i] === "hom" && (n[i + 1] === "nay" || n[i + 1] === "qua")) {
        i += 2;
      } else if (n[i] === "tuan" && (n[i + 1] === "nay" || n[i + 1] === "truoc")) {
        i += 2;
      }
      // Verb: có/còn (+ bao nhiêu/mấy/tổng số) + đơn, or bare "đơn".
      if (n[i] === "co" || n[i] === "con") {
        i++;
        if (n[i] === "bao" && n[i + 1] === "nhieu") i += 2;
        else if (n[i] === "may") i++;
        else if (n[i] === "tong" && n[i + 1] === "so") i += 2;
        else if (n[i] === "tong") i++;
        return n[i] === "don";
      }
      return n[i] === "don";
    };
    const starts: number[] = [];
    for (let i = 0; i < n.length; i++) {
      if (HONORIFICS.has(n[i])) starts.push(i);
      if (n[i] === "check" || n[i] === "xem" || n[i] === "kiem") {
        let j = i + 1;
        if (n[j] === "tra") j++;
        if (n[j] === "lai") j++;
        if (n[j] === "cho" || n[j] === "giup") j++;
        if (HONORIFICS.has(n[j]) && n[j] !== "em") j++;
        // "check cho em xem chị Thảo…": skip filler up to the name.
        while (["em", "a", "xem", "lai", "cho", "giup"].includes(n[j] || "")) j++;
        starts.push(j);
      }
    }
    starts.push(0); // bare subject at sentence start: "Thảo trong tháng 12 còn…"
    const subjects: string[] = [];
    for (const start of starts) {
      if (start >= n.length) continue;
      const { name, tokens } = collectName(raw, n, start);
      if (!tokens.length) continue;
      if (tokens.length === 1 && (VAGUE_CREATOR.has(tokens[0]) || GENERIC_NAME_TOKEN.has(tokens[0]))) continue;
      const nameEnd = start + tokens.length +
        (HONORIFICS.has(n[start]) && tokens[0] !== n[start] ? 1 : 0);
      if (!suffixOk(nameEnd)) continue;
      if (!subjects.some((x) => norm(x) === norm(name))) subjects.push(name);
    }
    if (subjects.length > 1) return { creator: "", ambiguous: true };
    if (subjects.length === 1) return { creator: subjects[0], ambiguous: false };
  }

  // Bare "X tạo đơn ..." (name immediately before "tạo"), only trusted when
  // the rest of the question is already on-topic; caller checks status/stock.
  const taoIdx = n.indexOf("tao");
  if (taoIdx > 0 && (n[taoIdx + 1] === "don" || n[taoIdx + 1] === undefined)) {
    const before: string[] = [];
    for (let i = taoIdx - 1; i >= 0 && before.length < 4; i--) {
      if (NAME_STOP.has(n[i]) || /^\d+$/.test(n[i])) break;
      before.unshift(n[i]);
    }
    if (before.length >= 2 && !/^\d+$/.test(before[0])) {
      return { creator: raw.slice(taoIdx - before.length, taoIdx).join(" "), ambiguous: false };
    }
  }
  return { creator: "", ambiguous: false };
}

const STATUS_PHRASES: [RegExp, number][] = [
  [/\b(cho|doi) khach xac nhan\b/, 57],
  [/\b(cho|doi) xac nhan\b/, 57],
  [/\bdang xac nhan\b/, 55],
  [/\bda xac nhan\b/, 56],
  [/\bxac nhan roi\b/, 56],
  [/\bdon moi\b/, 54],
  [/\bdang dong goi\b/, 42],
  [/\bda dong goi\b/, 40],
  [/\bdong goi xong\b/, 40],
];

function extractStatus(text: string): {
  status: number | null;
  ambiguous: boolean;
  unsupported: boolean;
} {
  const t = ` ${norm(text)} `;
  const found = new Set<number>();
  let rest = t;
  for (const [re, code] of STATUS_PHRASES) {
    if (re.test(rest)) {
      found.add(code);
      rest = rest.replace(new RegExp(re.source, "g"), " ");
    }
  }
  // Explicit "trạng thái 57" / "status 57".
  let unsupported = false;
  for (const m of t.matchAll(/\b(?:trang thai|status)\s*(\d{2})\b/g)) {
    const code = Number(m[1]);
    if (CREATOR_STOCK_STATUS_LABELS[code]) found.add(code);
    else unsupported = true;
  }
  if (found.size > 1) return { status: null, ambiguous: true, unsupported };
  if (found.size === 1) {
    // A leftover bare/negated "xác nhận" beside a clear status is a second,
    // conflicting signal ("chờ xác nhận hay chưa xác nhận?") -> ambiguous.
    if (/\b(chua|can|khong) xac nhan\b/.test(rest) || /\bxac nhan\b/.test(rest)) {
      return { status: null, ambiguous: true, unsupported };
    }
    return { status: [...found][0], ambiguous: false, unsupported };
  }
  const ambiguous =
    /\bxac nhan\b/.test(t) || /\bcho dong goi\b/.test(t) || /\bdong goi\b/.test(t);
  return { status: null, ambiguous, unsupported };
}

function extractStock(text: string): { full: boolean; ambiguous: boolean } {
  const t = ` ${norm(text)} `;
  // Negated / questioning / either-or stock wording is not a full-stock
  // filter. This module must not turn it into one.
  const ambiguous =
    /\b(chua|khong) (co )?du hang\b/.test(t) ||
    /\bchua co hang\b/.test(t) ||
    /\bthieu hang\b/.test(t) ||
    /\b(du|co) hang chua\b(?!\s+xac nhan)/.test(t) ||
    /\bco hang khong\b/.test(t) ||
    /\bdu hay thieu\b/.test(t) ||
    /\bthieu hay du\b/.test(t) ||
    /\bhang (du|thieu) chua\b/.test(t);
  if (ambiguous) return { full: false, ambiguous: true };
  const full =
    /\bdu hang\b/.test(t) ||
    /\bhang da du\b/.test(t) ||
    /\bda co hang\b/.test(t) ||
    /\bco hang\b/.test(t) ||
    /\bdu de in\b/.test(t) ||
    /\bprintable\b/.test(t);
  return { full, ambiguous: false };
}

function extractFields(text: string): Fields {
  const status = extractStatus(text);
  const stock = extractStock(text);
  const allowSubject =
    (status.status !== null || status.ambiguous || status.unsupported) &&
    (stock.full || stock.ambiguous) &&
    /\bdon\b/.test(` ${norm(text)} `);
  const creator = extractCreator(text, allowSubject);
  return {
    creator: creator.creator,
    creatorAmbiguous: creator.ambiguous,
    status: status.status,
    statusAmbiguous: status.ambiguous,
    statusUnsupported: status.unsupported,
    stockFull: stock.full,
    stockAmbiguous: stock.ambiguous,
  };
}

// ---------------------------------------------------------------------------
// Period: parseReturnPeriod + conflict validation + cap at today (VN).
// ---------------------------------------------------------------------------

function vnToday(now: Date): string {
  const vn = new Date(now.getTime() + 7 * 3600000);
  return `${vn.getUTCFullYear()}-${String(vn.getUTCMonth() + 1).padStart(2, "0")}-${String(vn.getUTCDate()).padStart(2, "0")}`;
}

type PeriodResult =
  | { ok: true; period: ReturnPeriod }
  | { ok: false; reason: CreatorStockUncertainReason };

function resolvePeriod(text: string, now: Date): PeriodResult {
  const raw = String(text || "");
  const t = ` ${norm(raw)} `;
  const today = vnToday(now);
  const ty = Number(today.split("-")[0]);

  // Explicit dates: validate every token; parseReturnPeriod silently drops
  // invalid ones, which would be guessing a different period.
  const dateTokens = [...raw.matchAll(/\b(\d{1,2})[/.\-](\d{1,2})(?:[/.\-](\d{2,4}))?\b/g)];
  const dates: string[] = [];
  for (const x of dateTokens) {
    let yy = x[3] ? Number(x[3]) : ty;
    if (yy < 100) yy += 2000;
    const mm = Number(x[2]);
    const dd = Number(x[1]);
    const dt = new Date(Date.UTC(yy, mm - 1, dd));
    const valid =
      yy >= 2000 && yy <= 2100 && mm >= 1 && mm <= 12 &&
      dt.getUTCFullYear() === yy && dt.getUTCMonth() === mm - 1 && dt.getUTCDate() === dd;
    if (!valid) return { ok: false, reason: "invalid_period" };
    dates.push(`${yy}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`);
  }
  if (dates.length > 2) return { ok: false, reason: "conflicting_period" };
  if (dates.length === 2 && dates[0] > dates[1]) {
    // Reversed range: do not silently swap it into a guessed period.
    return { ok: false, reason: "conflicting_period" };
  }

  // Month mentions: invalid month, or two different months, is ambiguous.
  const months = [...t.matchAll(/\bthang\s+(\d{1,2})(?:\s+nam\s+(\d{4})|\s+(\d{4}))?\b/g)]
    .map((m) => ({ m: Number(m[1]), y: Number(m[2] || m[3] || ty) }));
  for (const x of months) {
    if (x.m < 1 || x.m > 12) return { ok: false, reason: "invalid_period" };
  }
  const distinctMonths = new Set(months.map((x) => `${x.y}-${x.m}`));
  if (distinctMonths.size > 1) return { ok: false, reason: "conflicting_period" };

  const relative =
    /\b(hom nay|hom qua|thang nay|thang truoc|tuan nay|tuan truoc|nam nay|nam truoc|\d+\s+ngay\s+(qua|gan nhat|gan day|tro lai|vua qua))\b/.test(t);
  if (dates.length && months.length) {
    // Dates + a month phrase must agree, otherwise which one was meant?
    const { m, y } = months[0];
    const inMonth = dates.every((d) => {
      const [dy, dm] = d.split("-").map(Number);
      return dy === y && dm === m;
    });
    if (!inMonth) return { ok: false, reason: "conflicting_period" };
  }
  if (dates.length && relative) return { ok: false, reason: "conflicting_period" };
  if (months.length && relative && !/\bthang (nay|truoc)\b/.test(t)) {
    return { ok: false, reason: "conflicting_period" };
  }
  // Bare "năm 2026": parseReturnPeriod has no year-only form and would
  // silently fall back to 30 days, which is guessing a different period.
  const yearOnly = t.match(/\bnam\s+(\d{4})\b/);
  if (yearOnly && !dates.length && !months.length && !relative) {
    const yy = Number(yearOnly[1]);
    const period: ReturnPeriod = {
      from: `${yy}-01-01`,
      to: `${yy}-12-31`,
      explicit: true,
      label: `năm ${yy}`,
    };
    if (period.from > today) return { ok: false, reason: "future_period" };
    if (period.to > today) period.to = today;
    return { ok: true, period };
  }
  if (yearOnly && dates.length && dates.some((d) => Number(d.slice(0, 4)) !== Number(yearOnly[1]))) {
    return { ok: false, reason: "conflicting_period" };
  }

  const period = parseReturnPeriod(raw, now);
  if (period.from > today) {
    // Entirely in the future (e.g. "tháng 12" asked in January, or a future
    // explicit range): the intended year/period is not certain.
    return { ok: false, reason: "future_period" };
  }
  // Cap the current month / any range running past today at today: orders
  // after today cannot exist yet, and the answer must state the real range.
  if (period.to > today) period.to = today;
  return { ok: true, period };
}

function hasExplicitPeriod(text: string, now: Date): boolean {
  return parseReturnPeriod(text, now).explicit;
}

// ---------------------------------------------------------------------------
// Context: only "Hỏi:" segments are inherited from. "Đáp:" (the bot's own
// previous answer, quoted text included) is never a source of facts, so a
// wrong date/status in a previous answer cannot leak into the next query.
// ---------------------------------------------------------------------------

function contextQuestions(context: string): string[] {
  const text = String(context || "");
  const parts = text.split(/(?:^|\n)\s*(?:Hỏi|Câu hỏi)\s*:\s*/);
  if (parts.length < 2) return [];
  return parts
    .slice(1)
    .map((part) => part.split(/\n\s*(?:Đáp|Trả lời)\s*:/)[0].trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// Uncertain answers.
// ---------------------------------------------------------------------------

const UNCERTAIN_TEXT: Record<
  CreatorStockUncertainReason,
  { missing: string[]; detail: string; ask: string }
> = {
  missing_creator: {
    missing: ["creator"],
    detail: "đơn của người tạo nào",
    ask: "Cho em biết tên người tạo đơn nhé?",
  },
  ambiguous_creator: {
    missing: ["creator"],
    detail: "người tạo đơn là ai",
    ask: "Cho em biết rõ tên người tạo đơn nhé?",
  },
  missing_status: {
    missing: ["status"],
    detail: "trạng thái đơn cần kiểm tra",
    ask: "Cho em biết trạng thái đơn cần kiểm tra nhé (ví dụ: đang xác nhận, chờ khách xác nhận)?",
  },
  ambiguous_status: {
    missing: ["status"],
    detail: "trạng thái đơn cần kiểm tra, vì \"đang xác nhận\" và \"chờ khách xác nhận\" là hai trạng thái khác nhau",
    ask: "Cho em biết rõ trạng thái cần kiểm tra nhé?",
  },
  unsupported_status: {
    missing: ["status"],
    detail: "trạng thái đó có tra theo đủ hàng được không",
    ask: "Cho em biết trạng thái cần kiểm tra bằng tên trạng thái nhé?",
  },
  missing_stock: {
    missing: ["stock"],
    detail: "có phải chỉ lấy đơn đã đủ hàng không",
    ask: "Cho em biết có phải chỉ kiểm tra đơn đã đủ hàng không nhé?",
  },
  ambiguous_stock: {
    missing: ["stock"],
    detail: "cần lấy đơn đủ hàng hay đơn chưa đủ hàng",
    ask: "Cho em biết rõ cần kiểm tra đơn đủ hàng hay chưa đủ hàng nhé?",
  },
  ambiguous_period: {
    missing: ["period"],
    detail: "khoảng thời gian cần kiểm tra",
    ask: "Cho em biết rõ khoảng thời gian cần kiểm tra nhé?",
  },
  invalid_period: {
    missing: ["period"],
    detail: "ngày/tháng đã nêu có đúng không",
    ask: "Cho em biết lại ngày/tháng cần kiểm tra nhé?",
  },
  future_period: {
    missing: ["period"],
    detail: "khoảng thời gian đã nêu, vì khoảng đó nằm ở tương lai",
    ask: "Cho em biết rõ khoảng thời gian cần kiểm tra nhé?",
  },
  conflicting_period: {
    missing: ["period"],
    detail: "khoảng thời gian cần kiểm tra, vì câu hỏi đang có hai khoảng thời gian khác nhau",
    ask: "Cho em biết rõ một khoảng thời gian cần kiểm tra nhé?",
  },
  incomplete_context: {
    missing: ["creator", "status", "stock"],
    detail: "câu hỏi trước đang nói tới người tạo, trạng thái và điều kiện đủ hàng nào",
    ask: "Cho em biết rõ người tạo, trạng thái và có phải chỉ lấy đơn đủ hàng không nhé?",
  },
};

export function formatCreatorStockUncertain(
  uncertain: CreatorStockUncertain | CreatorStockUncertainReason,
): string {
  const reason = typeof uncertain === "string" ? uncertain : uncertain.reason;
  const info = UNCERTAIN_TEXT[reason];
  return `Em không chắc ${info.detail} nên em chưa tra để tránh trả lời sai. ${info.ask}`;
}

function uncertain(reason: CreatorStockUncertainReason): CreatorStockUncertain {
  return {
    kind: "uncertain",
    reason,
    missing: [...UNCERTAIN_TEXT[reason].missing],
    message: formatCreatorStockUncertain(reason),
  };
}

// ---------------------------------------------------------------------------
// Main parse.
// ---------------------------------------------------------------------------

const ACTION_RE =
  /\b(huy don|in don|in hang loat|gui don|sua ghi chu|sua mo ta|doi trang thai|chuyen trang thai|xoa don|inshopee|intiktok)\b/;
const RETURN_RE = /\b(tra hang|hoan tien|don hoan|hang hoan|don tra|tra ve)\b/;
const REFERENTIAL_RE =
  /\b(con|vay|the|thi sao|sao roi|nhe|nha|em oi|trong|o tren|tren kia|nhu tren)\b/;

export function parseCreatorStockQuestion(
  question: string,
  context = "",
  now = new Date(),
): CreatorStockParseResult {
  const q = String(question || "").trim();
  if (!q) return null;
  const t = ` ${norm(q)} `;

  // Other routes keep their questions: returns, order actions, one order ID.
  if (RETURN_RE.test(t) || ACTION_RE.test(t)) return null;
  if (/\b\d{6,}\b/.test(t.replace(/\b\d{1,2}[/.\-]\d{1,2}([/.\-]\d{2,4})?\b/g, " "))) return null;
  if (/^\s*(in|huy|gui|xoa)\b/.test(t) && !/\b(kiem tra|liet ke|bao nhieu|xem)\b/.test(t)) return null;

  const fields = extractFields(q);
  const periodExplicit = hasExplicitPeriod(q, now);
  const tokenCount = norm(q).split(" ").filter(Boolean).length;
  const referential = REFERENTIAL_RE.test(t) || tokenCount <= 8;

  const complete = (f: Fields) => !!f.creator && f.status !== null && f.stockFull;
  const anyField = (f: Fields) =>
    !!f.creator || f.status !== null || f.stockFull ||
    f.creatorAmbiguous || f.statusAmbiguous || f.stockAmbiguous;

  // Ambiguity inside the current question is reported, not guessed away,
  // when the question is otherwise clearly on this topic.
  const onTopic =
    [!!fields.creator, fields.status !== null, fields.stockFull].filter(Boolean).length >= 2 ||
    (anyField(fields) && periodExplicit && referential && !!contextQuestions(context).length);

  if (fields.creatorAmbiguous && (fields.status !== null || fields.stockFull)) {
    return uncertain("ambiguous_creator");
  }
  if (fields.statusAmbiguous && fields.creator && fields.stockFull) {
    return uncertain("ambiguous_status");
  }
  if (fields.statusUnsupported && fields.creator && fields.stockFull) {
    return uncertain("unsupported_status");
  }
  if (fields.stockAmbiguous && fields.creator && fields.status !== null) {
    return uncertain("ambiguous_stock");
  }

  let merged: Fields = { ...fields };
  let followUp = false;
  let inheritedPeriodText = "";

  if (!complete(merged)) {
    // Follow-up inheritance is narrow: a period-only / referential fragment,
    // or one overridden field with a referential marker. A fresh full
    // question missing a piece must not silently inherit someone else's
    // creator/status from the group context.
    const looksLikeFollowUp =
      referential &&
      (periodExplicit || anyField(fields)) &&
      tokenCount <= 12;
    const prevQuestions = contextQuestions(context);
    if (!looksLikeFollowUp || !prevQuestions.length) {
      // Status + đủ hàng + đơn but no creator: this is clearly the topic,
      // so say "em không chắc" instead of falling through to AI guessing
      // (live 22/12/2026: AI invented a 2024 period). Follow-ups that can
      // inherit a creator from "Hỏi:" context still merge below.
      if (!fields.creator && fields.status !== null && fields.stockFull && /\bdon\b/.test(t)) {
        return uncertain("missing_creator");
      }
      // Clearly on-topic but a piece is referenced vaguely ("của chị ấy",
      // "trạng thái đó") -> uncertain. Plainly missing a piece with no
      // reference -> not this module's question (null, no hijack).
      if (fields.creatorAmbiguous && onTopic) return uncertain("ambiguous_creator");
      if (fields.statusAmbiguous && onTopic) return uncertain("ambiguous_status");
      if (fields.stockAmbiguous && onTopic) return uncertain("ambiguous_stock");
      if (/\b(trang thai do|trang thai nay|nhu vay|nhu the)\b/.test(t) && fields.creator && fields.stockFull) {
        return uncertain("missing_status");
      }
      return null;
    }
    // Merge newest "Hỏi:" first; stop at a question on another topic.
    let mergedAny = false;
    for (let i = prevQuestions.length - 1; i >= 0 && i >= prevQuestions.length - 3; i--) {
      const prev = extractFields(prevQuestions[i]);
      const prevPeriodExplicit = hasExplicitPeriod(prevQuestions[i], now);
      if (!anyField(prev) && !prevPeriodExplicit) break; // topic change
      if (!merged.creator && prev.creator) { merged.creator = prev.creator; mergedAny = true; }
      if (merged.status === null && prev.status !== null) { merged.status = prev.status; mergedAny = true; }
      if (!merged.stockFull && prev.stockFull) { merged.stockFull = true; mergedAny = true; }
      if (!periodExplicit && !inheritedPeriodText && prevPeriodExplicit) {
        inheritedPeriodText = prevQuestions[i];
      }
      if (complete(merged)) break;
    }
    followUp = mergedAny || !!inheritedPeriodText;
    if (!complete(merged)) {
      // It clearly refers back, but the previous "Hỏi:" does not pin down
      // creator/status/stock. Say so instead of guessing.
      if (!merged.creator) return uncertain("missing_creator");
      if (merged.status === null) return uncertain("missing_status");
      return uncertain("missing_stock");
    }
  }

  const periodSource = periodExplicit ? q : inheritedPeriodText || q;
  const resolved = resolvePeriod(periodSource, now);
  if (!resolved.ok) return uncertain(resolved.reason);

  return {
    kind: "creator_stock",
    creator: merged.creator,
    creatorNormalized: norm(merged.creator),
    status: merged.status as number,
    statusLabel: CREATOR_STOCK_STATUS_LABELS[merged.status as number],
    stock: "full",
    period: resolved.period,
    followUp,
  };
}

// ---------------------------------------------------------------------------
// Selection: rows ∩ printable IDs, exact status, creator, VN date in period.
// ---------------------------------------------------------------------------

function rowCreator(row: CreatorStockRow): string {
  return String(row.created_by_name || row.creator_name || row.createdByName || "").trim();
}

function creatorMatches(rowName: string, creatorNormalized: string): boolean {
  const rowTokens = norm(rowName).split(" ").filter(Boolean);
  const wantTokens = creatorNormalized.split(" ").filter(Boolean);
  if (!rowTokens.length || !wantTokens.length) return false;
  const contains = (hay: string[], needle: string[]) =>
    needle.length <= hay.length &&
    hay.some((_, i) => needle.every((w, j) => hay[i + j] === w));
  // "Thảo" matches "Phạm Thị Thảo"; a full name also matches a short row name.
  return contains(rowTokens, wantTokens) || contains(wantTokens, rowTokens);
}

/** Vietnam calendar date (yyyy-mm-dd) of a row timestamp, or "". */
export function creatorStockRowDate(row: CreatorStockRow): string {
  const value = String(row.created_at || row.createdAt || row.order_date || "").trim();
  if (!value) return "";
  const dateOnly = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) return value;
  const vn = value.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})/);
  if (vn) {
    return `${vn[3]}-${vn[2].padStart(2, "0")}-${vn[1].padStart(2, "0")}`;
  }
  const dt = new Date(value);
  if (Number.isNaN(dt.getTime())) return "";
  return vnToday(dt);
}

export function selectCreatorStockOrders(
  rows: CreatorStockRow[],
  printableIds: PrintableIds,
  parsed: CreatorStockQuestion,
): CreatorStockRow[] {
  const printable = new Set<string>();
  for (const item of printableIds || []) {
    const id = item !== null && typeof item === "object" ? item.id : item;
    if (id !== null && id !== undefined && String(id) !== "") printable.add(String(id));
  }
  const seen = new Set<string>();
  const out: CreatorStockRow[] = [];
  for (const row of rows || []) {
    const id = String(row?.id ?? "");
    if (!id || seen.has(id)) continue;
    if (!printable.has(id)) continue; // đủ hàng only via real allocation
    if (Number(row.status ?? row.status_id) !== parsed.status) continue;
    if (!creatorMatches(rowCreator(row), parsed.creatorNormalized)) continue;
    const date = creatorStockRowDate(row);
    if (!date || date < parsed.period.from || date > parsed.period.to) continue;
    seen.add(id);
    out.push(row);
  }
  return out.sort((a, b) => {
    const byDate = creatorStockRowDate(a).localeCompare(creatorStockRowDate(b));
    return byDate || String(a.id).localeCompare(String(b.id));
  });
}

// ---------------------------------------------------------------------------
// Formatting: built here, never by an AI paraphrase, so the stated period,
// total, creator and status always match the selection above.
// ---------------------------------------------------------------------------

const CHANNEL_NAMES: Record<string, string> = {
  "1": "Admin",
  "41": "Lazada",
  "42": "Shopee",
  "48": "TikTok",
};

function channelLabel(row: CreatorStockRow): string {
  const ch = row.sale_channel;
  if (ch === null || ch === undefined || ch === "") return "";
  return CHANNEL_NAMES[String(ch)] || (Number.isNaN(Number(ch)) ? String(ch) : `Kênh ${ch}`);
}

export function formatCreatorStockAnswer(
  parsed: CreatorStockQuestion,
  orders: CreatorStockRow[],
): string {
  const lines = [
    periodText(parsed.period),
    `Tổng: ${orders.length} đơn đủ hàng, trạng thái ${parsed.statusLabel} (${parsed.status}), người tạo ${parsed.creator}.`,
  ];
  if (!orders.length) {
    lines.push("Không có đơn nào khớp các điều kiện trên trong khoảng thời gian này.");
    return lines.join("\n");
  }
  // A short name ("Thảo") can match several creators; say so, don't merge
  // them silently into one person's total.
  const distinctCreators = [...new Set(orders.map(rowCreator).filter(Boolean))];
  if (distinctCreators.length > 1) {
    lines.push(
      `Lưu ý: tên "${parsed.creator}" khớp ${distinctCreators.length} người tạo (${distinctCreators.join(", ")}), em chưa chắc cần riêng người nào.`,
    );
  }
  lines.push("Danh sách:");
  orders.slice(0, CREATOR_STOCK_LIST_LIMIT).forEach((row, i) => {
    const parts = [`${i + 1}. ${row.id}`];
    const date = creatorStockRowDate(row);
    if (date) parts.push(formatVnDate(date));
    const channel = channelLabel(row);
    if (channel) parts.push(channel);
    if (row.ecom_order_id && String(row.ecom_order_id) !== String(row.id)) {
      parts.push(`mã sàn ${row.ecom_order_id}`);
    }
    if (row.carrier_code) parts.push(`mã vận đơn ${row.carrier_code}`);
    lines.push(parts.join(" — "));
  });
  const remaining = orders.length - CREATOR_STOCK_LIST_LIMIT;
  if (remaining > 0) {
    lines.push(`… và còn ${remaining} đơn nữa (tổng ${orders.length} đơn).`);
  }
  return lines.join("\n");
}
