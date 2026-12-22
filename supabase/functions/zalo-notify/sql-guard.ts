// Chuan hoa SQL do AI sinh truoc khi chay ai_readonly_sql.
// Loi that 21/12/2026 14:07: AI viet "o.sale_channel ILIKE '%Shopee%'"
// trong khi sale_channel la integer -> Postgres bao
// "operator does not exist: integer ~~* unknown" va bot tra loi loi tho.
// Lop nay sua cac mau sai kieu pho bien mot cach xac dinh, khong can AI:
// - sale_channel ILIKE ten kenh -> so sanh bang ma so kenh.
// - cot so (integer/numeric) dung LIKE/ILIKE/~~/~~* -> ep ::text.
// Loi that 21/12/2026 14:13: AI viet "o.id = 900000183" trong khi
// orders.id la TEXT -> "operator does not exist: text = integer".
// - cot ma dang text so sanh voi so nguyen tran -> boc nhay don.
// Ban sao o wms-mcp/sql-guard.ts phai giong het byte (test kiem tra).

const CHANNEL_CODES: Record<string, number> = {
  admin: 1,
  lazada: 41,
  shopee: 42,
  tiktok: 48,
  "tik tok": 48,
};

// Cot so trong cac bang AI duoc tra (orders/order_products/
// product_inventories/order_histories/packing_logs/ecom_return_orders).
const NUMERIC_COLUMNS = [
  "sale_channel",
  "depot_id",
  "status",
  "is_declared_fee",
  "status_old",
  "status_new",
  "step",
  "platform_id",
  "business_id",
  "return_type",
  "nhanh_status_id",
  "quantity",
  "price",
  "order_value",
  "cod_amount",
  "order_total",
  "remain",
  "shipping",
  "available",
  "on_hand",
  "amount",
];

// Cot ma dang text: AI hay viet so tran (id Nhanh toan chu so).
const TEXT_CODE_COLUMNS = [
  "id",
  "order_id",
  "product_id",
  "ecom_order_id",
  "carrier_code",
  "product_code",
  "return_id",
  "original_ecom_order_id",
  "customer_phone",
  "location_code",
];

export function sanitizeAiSql(sql: string): string {
  let out = String(sql || "");

  // sale_channel ILIKE '%Shopee%' -> sale_channel = 42 (NOT ILIKE -> <>).
  out = out.replace(
    /((?:[A-Za-z_][\w]*\.)?sale_channel)\s+(not\s+)?i?like\s+'([^']*)'/gi,
    (whole, col: string, not: string | undefined, pattern: string) => {
      const name = pattern.replace(/[%_]/g, "").trim().toLowerCase();
      const code = CHANNEL_CODES[name];
      if (code === undefined) return whole;
      return not ? `${col} <> ${code}` : `${col} = ${code}`;
    },
  );

  // Che chuoi literal de cac phep sua duoi khong cham vao noi dung chuoi.
  const literals: string[] = [];
  out = out.replace(/'(?:[^']|'')*'/g, (lit) => {
    literals.push(lit);
    return `'\u0001${literals.length - 1}\u0001'`;
  });

  // Cot ma text = so tran -> boc nhay: o.id = 900000183 -> o.id = '900000183'.
  // Bo ca ep kieu so di kem (900000183::int) vi ep xong lai thanh integer.
  const textCols = TEXT_CODE_COLUMNS.join("|");
  const colRef = `(?<![\\w])((?:[A-Za-z_][\\w]*\\.)?(?:${textCols})(?:\\s*::\\s*text)?)`;
  out = out.replace(
    new RegExp(`${colRef}(\\s*(?:=|<>|!=|>=|<=|>|<)\\s*)(-?\\d+)(?:\\s*::\\s*(?:int|integer|bigint|numeric))?(?![\\w.])`, "gi"),
    "$1$2'$3'",
  );
  // Dang dao nguoc: 900000183 = o.id
  out = out.replace(
    new RegExp(`(?<![\\w.'])(-?\\d+)(?:\\s*::\\s*(?:int|integer|bigint|numeric))?(\\s*(?:=|<>|!=|>=|<=|>|<)\\s*)${colRef}(?![\\w])`, "gi"),
    "'$1'$2$3",
  );
  // IN (so, so, ...) tren cot ma text -> boc nhay tung so.
  out = out.replace(
    new RegExp(`${colRef}(\\s+(?:not\\s+)?in\\s*\\()([\\d\\s,\\-]+)(\\))`, "gi"),
    (_w, col: string, head: string, list: string, tail: string) =>
      col + head + list.replace(/-?\d+/g, (n) => `'${n}'`) + tail,
  );

  // Cot so con lai dung LIKE/ILIKE/~~/~~* -> ep ::text truoc toan tu.
  const cols = NUMERIC_COLUMNS.join("|");
  const re = new RegExp(
    `((?:[A-Za-z_][\\w]*\\.)?(?:${cols}))(\\s+(?:not\\s+)?(?:i?like|~~\\*|~~)\\s+)`,
    "gi",
  );
  out = out.replace(re, "$1::text$2");

  out = out.replace(/'\u0001(\d+)\u0001'/g, (_w, i: string) => literals[Number(i)]);
  return out;
}

// ---------------------------------------------------------------------------
// validateAiSqlPeriod: kiem tra ky (khoang ngay) cua SQL do AI sinh so voi
// cau hoi, truoc khi chay. Quy tac Vinh 22/12/2026: cau hoi du lieu khong
// neu ky thi mac dinh toi da 30 ngay gan nhat; neu ro ky thi lay dung ky do.
// Khong chac thi bao khong chac, khong biet thi bao khong biet, khong doan
// mo: ham nay chi phat hien SQL thieu/sai ky va tra issue de ben goi retry
// planner dung 1 lan; retry van sai thi CHAN truy van va tra loi khong
// chac/khong biet, tuyet doi khong chay SQL doan ky.
// Ban sao o wms-mcp/sql-guard.ts phai giong het byte (test kiem tra).

export type AiSqlPeriodIssueCode =
  | "missing_date_filter"
  | "wrong_period_year"
  | "wrong_period_month"
  | "wrong_period_range"
  | "incomplete_period_filter";

export interface AiSqlPeriodIssue {
  code: AiSqlPeriodIssueCode;
  message: string;
}

export interface AiSqlPeriodValidation {
  ok: boolean;
  issues: AiSqlPeriodIssue[];
  // "allow": duoc chay SQL. "retry_once_then_block": dua message cho planner
  // viet lai dung 1 lan, van con issue thi chan va tra loi khong chac/khong
  // biet thay vi chay SQL doan ky.
  action: "allow" | "retry_once_then_block";
  // Nhan ky suy ra tu cau hoi (neu co), de ben goi ghi log/bao nguoi hoi.
  periodLabel?: string;
}

const NO_GUESS_NOTE =
  "Không đoán kỳ: nếu không xác định chắc kỳ đúng từ câu hỏi thì chặn truy vấn và trả lời không chắc/không biết, không chạy SQL đoán kỳ.";

const DAY_MS = 86400000;

interface Ymd {
  y: number;
  m: number;
  d: number;
}

function serialOf(y: number, m: number, d: number): number {
  return Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);
}

function ymdOf(serial: number): Ymd {
  const t = new Date(serial * DAY_MS);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function validYmd(y: number, m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function isoOf(serial: number): string {
  const { y, m, d } = ymdOf(serial);
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function vnOf(serial: number): string {
  const { y, m, d } = ymdOf(serial);
  return `${pad2(d)}/${pad2(m)}/${y}`;
}

function shiftSerialMonths(serial: number, months: number): number {
  const { y, m, d } = ymdOf(serial);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return serialOf(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

// Ngay hom nay theo gio Viet Nam (UTC+7, khong DST).
function vnToday(now: Date): Ymd {
  const t = new Date(now.getTime() + 7 * 3600 * 1000);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function normalizeQuestion(q: string): string {
  return String(q || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

// --- Ky suy ra tu cau hoi ---------------------------------------------------

interface ExpectedPeriod {
  label: string;
  start: number; // serial ngay dau ky (bao gom)
  end: number; // serial ngay sau ky (khong bao gom)
  granularity: "day" | "month" | "year" | "quarter" | "range" | "relative";
  relativeKind?: string;
  relativeCount?: number;
  vague?: boolean;
  allTime?: boolean;
  // Dich chuyen (thang) ap len moc ngay trong SQL de thu khop khi cau hoi
  // mo ho nam/thang (vd hoi "thang 12" vao thang 1: chap nhan ca nam truoc
  // lan nam nay, chi chan nam sai han nhu 2024/2025 khi dang 2026).
  altShiftMonths?: number[];
}

function monthPeriod(y: number, m: number, label?: string): ExpectedPeriod {
  return {
    label: label || `tháng ${m}/${y}`,
    start: serialOf(y, m, 1),
    end: serialOf(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1),
    granularity: "month",
  };
}

function yearPeriod(y: number, label?: string): ExpectedPeriod {
  return {
    label: label || `năm ${y}`,
    start: serialOf(y, 1, 1),
    end: serialOf(y + 1, 1, 1),
    granularity: "year",
  };
}

interface DateToken extends Ymd {
  serial: number;
  hasYear: boolean;
  index: number;
}

function questionDateTokens(q: string, today: Ymd): DateToken[] {
  const tokens: DateToken[] = [];
  const re =
    /(\d{4})-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})\/(\d{4})|(\d{1,2})-(\d{1,2})-(\d{4})|(\d{1,2})\/(\d{1,2})(?![\d/])/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(q)) !== null) {
    let y = 0;
    let m = 0;
    let d = 0;
    let hasYear = true;
    if (match[1]) {
      y = +match[1]; m = +match[2]; d = +match[3];
    } else if (match[4]) {
      d = +match[4]; m = +match[5]; y = +match[6];
    } else if (match[7]) {
      d = +match[7]; m = +match[8]; y = +match[9];
    } else {
      d = +match[10]; m = +match[11]; y = today.y; hasYear = false;
    }
    if (!validYmd(y, m, d)) continue;
    tokens.push({ y, m, d, hasYear, index: match.index, serial: serialOf(y, m, d) });
  }
  return tokens;
}

function parseQuestionPeriod(qRaw: string, today: Ymd): ExpectedPeriod | null {
  const q = normalizeQuestion(qRaw);
  const todaySerial = serialOf(today.y, today.m, today.d);

  if (/(tu truoc den nay|tu truoc toi gio|toan bo thoi gian|tu ngay dau tien|lich su toan bo)/.test(q)) {
    return {
      label: "toàn bộ thời gian (từ trước đến nay)",
      start: serialOf(2000, 1, 1),
      end: todaySerial + 1,
      granularity: "range",
      allTime: true,
    };
  }

  // "thang 12 nam nay/truoc", "nam 2026 thang 12", "thang 12/2026",
  // "thang 12 nam 2026", "12/2026".
  let mm = q.match(/thang\s*(1[0-2]|0?[1-9])\s*(?:\/|nam\s*)(20\d{2})\b/);
  if (mm) return monthPeriod(+mm[2], +mm[1]);
  mm = q.match(/nam\s*(20\d{2})\b[^\d]{0,12}thang\s*(1[0-2]|0?[1-9])\b/);
  if (mm) return monthPeriod(+mm[1], +mm[2]);
  mm = q.match(/thang\s*(1[0-2]|0?[1-9])\s+nam\s+(nay|truoc|qua)\b/);
  if (mm) return monthPeriod(today.y + (mm[2] === "nay" ? 0 : -1), +mm[1]);
  mm = q.match(/(?<![\d/])(1[0-2]|0?[1-9])\/(20\d{2})\b/);
  if (mm) return monthPeriod(+mm[2], +mm[1]);

  // "quy 4/2026", "quy 4 nam 2026", "quy 4 nam nay".
  mm = q.match(/quy\s*([1-4])\s*(?:\/|nam\s*)(20\d{2})\b/);
  if (mm) {
    const y = +mm[2];
    const startM = (+mm[1] - 1) * 3 + 1;
    return {
      label: `quý ${mm[1]}/${y}`,
      start: serialOf(y, startM, 1),
      end: serialOf(startM + 3 > 12 ? y + 1 : y, startM + 3 > 12 ? 1 : startM + 3, 1),
      granularity: "quarter",
    };
  }
  mm = q.match(/quy\s*([1-4])\s+nam\s+(nay|truoc|qua)\b/);
  if (mm) {
    const y = today.y + (mm[2] === "nay" ? 0 : -1);
    const startM = (+mm[1] - 1) * 3 + 1;
    return {
      label: `quý ${mm[1]}/${y}`,
      start: serialOf(y, startM, 1),
      end: serialOf(startM + 3 > 12 ? y + 1 : y, startM + 3 > 12 ? 1 : startM + 3, 1),
      granularity: "quarter",
    };
  }

  // Ngay / khoang ngay ro rang: 01/12/2026-22/12/2026, tu 1/12 den 22/12...
  const tokens = questionDateTokens(q, today);
  if (tokens.length >= 2) {
    const [a, b] = [tokens[0], tokens[tokens.length - 1]];
    let start = a.serial;
    let end = b.serial;
    if (!a.hasYear && b.hasYear) {
      // 28/12-05/01/2027: moc dau thuoc nam truoc moc cuoi.
      start = serialOf(b.y, a.m, a.d);
      if (start > end) start = serialOf(b.y - 1, a.m, a.d);
    } else if (!a.hasYear && !b.hasYear) {
      // Khong nam: lay lan xuat hien gan nhat cua thang bat dau.
      const y = a.m <= today.m ? today.y : today.y - 1;
      start = serialOf(y, a.m, a.d);
      end = serialOf(a.m > b.m ? y + 1 : y, b.m, b.d);
    } else if (a.hasYear && !b.hasYear) {
      end = serialOf(a.y, b.m, b.d);
      if (end < start) end = serialOf(a.y + 1, b.m, b.d);
    }
    if (end < start) [start, end] = [end, start];
    return {
      label: `${vnOf(start)}–${vnOf(end)}`,
      start,
      end: end + 1,
      granularity: "range",
    };
  }
  if (tokens.length === 1) {
    const t = tokens[0];
    // dd/mm don le chi tinh la ngay khi ngay > 12 hoac co tu chi ngay o
    // truoc (tranh nham ma san pham dang 12/12).
    const before = q.slice(Math.max(0, t.index - 14), t.index);
    if (t.hasYear || t.d > 12 || /(ngay|hom|vao|tu|den|trong)\s*$/.test(before)) {
      if (t.hasYear) {
        return {
          label: `ngày ${vnOf(t.serial)}`,
          start: t.serial,
          end: t.serial + 1,
          granularity: "day",
        };
      }
      const y = t.m <= today.m ? today.y : today.y - 1;
      const serial = serialOf(y, t.m, t.d);
      return {
        label: `ngày ${vnOf(serial)}`,
        start: serial,
        end: serial + 1,
        granularity: "day",
        altShiftMonths: y === today.y ? undefined : [-12],
      };
    }
  }

  // Ky tuong doi ro rang.
  const rel = (
    label: string,
    start: number,
    end: number,
    relativeKind: string,
    relativeCount?: number,
  ): ExpectedPeriod => ({
    label,
    start,
    end,
    granularity: "relative",
    relativeKind,
    relativeCount,
  });
  if (/\bhom nay\b/.test(q)) return rel("hôm nay", todaySerial, todaySerial + 1, "today");
  if (/\bhom qua\b/.test(q)) return rel("hôm qua", todaySerial - 1, todaySerial, "yesterday");
  if (/\bhom kia\b/.test(q)) return rel("hôm kia", todaySerial - 2, todaySerial - 1, "day_before_yesterday");
  if (/\bthang (nay|hien tai)\b/.test(q) || /\btu dau thang\b/.test(q) || /\bdau thang den nay\b/.test(q)) {
    const p = monthPeriod(today.y, today.m, `tháng này (${today.m}/${today.y})`);
    return { ...p, granularity: "relative", relativeKind: "this_month" };
  }
  if (/\bthang (truoc|qua)\b/.test(q)) {
    const prev = ymdOf(serialOf(today.y, today.m, 1) - 1);
    const p = monthPeriod(prev.y, prev.m, `tháng trước (${prev.m}/${prev.y})`);
    return { ...p, granularity: "relative", relativeKind: "last_month" };
  }
  if (/\bnam nay\b/.test(q) || /\btu dau nam\b/.test(q)) {
    const p = yearPeriod(today.y, `năm nay (${today.y})`);
    return { ...p, granularity: "relative", relativeKind: "this_year" };
  }
  if (/\bnam (truoc|qua)\b/.test(q)) {
    const p = yearPeriod(today.y - 1, `năm trước (${today.y - 1})`);
    return { ...p, granularity: "relative", relativeKind: "last_year" };
  }
  if (/\btuan nay\b/.test(q) || /\btuan (truoc|qua)\b/.test(q)) {
    const dow = new Date(todaySerial * DAY_MS).getUTCDay(); // 0=CN
    const monday = todaySerial - ((dow + 6) % 7);
    const isThis = /\btuan nay\b/.test(q);
    const start = isThis ? monday : monday - 7;
    return rel(isThis ? "tuần này" : "tuần trước", start, start + 7, isThis ? "this_week" : "last_week");
  }
  if (/\bquy (nay|truoc|qua)\b/.test(q)) {
    const curQ = Math.floor((today.m - 1) / 3);
    const isThis = /\bquy nay\b/.test(q);
    const startM = (isThis ? curQ : curQ - 1) * 3 + 1;
    const y = startM < 1 ? today.y - 1 : today.y;
    const sm = startM < 1 ? startM + 12 : startM;
    return rel(
      isThis ? "quý này" : "quý trước",
      serialOf(y, sm, 1),
      shiftSerialMonths(serialOf(y, sm, 1), 3),
      isThis ? "this_quarter" : "last_quarter",
    );
  }
  mm = q.match(/\b(\d{1,3})\s*ngay\s+(qua|gan nhat|tro lai|vua qua)\b/);
  if (mm) {
    const n = +mm[1];
    return rel(`${n} ngày gần nhất`, todaySerial - n, todaySerial + 1, "last_n_days", n);
  }
  mm = q.match(/\b(\d{1,2})\s*tuan\s+(qua|gan nhat|tro lai)\b/);
  if (mm) {
    const n = +mm[1] * 7;
    return rel(`${mm[1]} tuần gần nhất`, todaySerial - n, todaySerial + 1, "last_n_days", n);
  }
  mm = q.match(/\b(\d{1,2})\s*thang\s+(qua|gan nhat|tro lai)\b/);
  if (mm) {
    const n = +mm[1];
    return rel(
      `${n} tháng gần nhất`,
      shiftSerialMonths(todaySerial, -n),
      todaySerial + 1,
      "last_n_months",
      n,
    );
  }
  if (/\bgan day\b/.test(q)) {
    return {
      label: "gần đây",
      start: todaySerial - 30,
      end: todaySerial + 1,
      granularity: "relative",
      vague: true,
    };
  }

  // "thang 12" (khong nam), "T12", "quy 4", "nam 2025", "ngay 22".
  mm = q.match(/thang\s*(1[0-2]|0?[1-9])\b/) || q.match(/\bt(1[0-2]|0[1-9])\b/);
  if (mm) {
    const m = +mm[1];
    const y = m <= today.m ? today.y : today.y - 1;
    const p = monthPeriod(y, m);
    if (y !== today.y) p.altShiftMonths = [-12];
    return p;
  }
  mm = q.match(/quy\s*([1-4])\b/);
  if (mm) {
    const curQ = Math.floor((today.m - 1) / 3) + 1;
    const y = +mm[1] <= curQ ? today.y : today.y - 1;
    const startM = (+mm[1] - 1) * 3 + 1;
    return {
      label: `quý ${mm[1]}/${y}`,
      start: serialOf(y, startM, 1),
      end: shiftSerialMonths(serialOf(y, startM, 1), 3),
      granularity: "quarter",
      altShiftMonths: y === today.y ? undefined : [-12],
    };
  }
  mm = q.match(/\bnam\s*(20\d{2})\b/);
  if (mm) return yearPeriod(+mm[1]);
  mm = q.match(/\bngay\s*([1-9]|[12]\d|3[01])\b(?!\s*\/)/);
  if (mm && +mm[1] <= daysInMonth(today.y, today.m)) {
    const d = +mm[1];
    const inThisMonth = d <= today.d;
    const base = inThisMonth
      ? serialOf(today.y, today.m, d)
      : shiftSerialMonths(serialOf(today.y, today.m, Math.min(d, daysInMonth(today.y, today.m))), -1);
    // shiftSerialMonths kep ngay cuoi thang; tinh lai dung ngay neu thang
    // truoc du ngay.
    const prev = ymdOf(serialOf(today.y, today.m, 1) - 1);
    const serial = inThisMonth
      ? base
      : serialOf(prev.y, prev.m, Math.min(d, daysInMonth(prev.y, prev.m)));
    return {
      label: `ngày ${vnOf(serial)}`,
      start: serial,
      end: serial + 1,
      granularity: "day",
      altShiftMonths: inThisMonth ? undefined : [-1],
    };
  }
  return null;
}

// --- Phan tich SQL ----------------------------------------------------------

const TIME_VARYING_TABLES = [
  "orders",
  "order_products",
  "order_histories",
  "packing_logs",
  "ecom_return_orders",
  "orders_printabledate",
];

interface BoundLiteral {
  serial: number;
  op: string; // >=, >, <=, <, =, between_start, between_end
  column: string;
  truncEq: boolean; // date_trunc(...)= '...' hoac to_char(...,'YYYY-MM')='...'
  raw: string;
}

interface ColumnGroup {
  column: string;
  bounds: BoundLiteral[];
  extractYear?: number;
  extractMonth?: number;
}

function lastDateColumn(before: string): string {
  const re = /(?:[A-Za-z_][\w]*\.)?(\w+_at|printable_date)\b/gi;
  let col = "unknown";
  let match: RegExpExecArray | null;
  while ((match = re.exec(before)) !== null) col = match[1].toLowerCase();
  return col;
}

function sqlBoundLiterals(sql: string): BoundLiteral[] {
  const out: BoundLiteral[] = [];
  const re =
    /'(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?'|'(\d{1,2})\/(\d{1,2})\/(\d{4})'|'(\d{4})-(\d{2})'/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(sql)) !== null) {
    const before = sql.slice(Math.max(0, match.index - 110), match.index);
    const after = sql.slice(match.index + match[0].length, match.index + match[0].length + 60);
    const isYearMonth = !!match[11];
    const hasDateContext =
      /(\w+_at\b|printable_date|date_trunc|extract|date_part|to_char|between|>=|<=|<>|!=|>|<|=)/i.test(before) ||
      /^\s*::\s*(date|timestamp)/i.test(after);
    if (!hasDateContext) continue;
    if (isYearMonth && !/(to_char|date_trunc)/i.test(before)) continue;

    let serial: number;
    if (match[1]) {
      const y = +match[1];
      const m = +match[2];
      const d = +match[3];
      if (!validYmd(y, m, d)) continue;
      if (match[4] && match[7]) {
        // Timestamp co mui gio: doi ve ngay gio Viet Nam.
        const instant = Date.parse(match[0].slice(1, -1).replace(" ", "T"));
        if (Number.isNaN(instant)) continue;
        const vn = vnToday(new Date(instant));
        serial = serialOf(vn.y, vn.m, vn.d);
      } else {
        serial = serialOf(y, m, d);
      }
    } else if (match[8]) {
      const d = +match[8];
      const m = +match[9];
      const y = +match[10];
      if (!validYmd(y, m, d)) continue;
      serial = serialOf(y, m, d);
    } else {
      const y = +match[11];
      const m = +match[12];
      if (m < 1 || m > 12) continue;
      serial = serialOf(y, m, 1);
    }

    // Toan tu ngay truoc literal (cho phep date/timestamp prefix).
    const beforeTrim = before.replace(/\s*(?:date|timestamp)\s*$/i, "").trimEnd();
    let op = "";
    const opMatch = beforeTrim.match(/(>=|<=|<>|!=|>|<|=|\bbetween|\band)$/i);
    if (opMatch) {
      const rawOp = opMatch[1].toLowerCase();
      if (rawOp === "between") op = "between_start";
      else if (rawOp === "and" && /\bbetween\b/i.test(before)) op = "between_end";
      else op = rawOp;
    } else {
      // Dang dao nguoc: '2026-12-01' <= o.created_at
      const rev = after.match(/^\s*(?:::[\w ]+?)?(>=|<=|>|<|=)\s*(?:[A-Za-z_][\w]*\.)?(\w+_at|printable_date)\b/i);
      if (rev) {
        op = { ">=": "<=", "<=": ">=", ">": "<", "<": ">", "=": "=" }[rev[1]] || rev[1];
      }
    }
    if (!op || op === "<>" || op === "!=") continue;

    const truncEq =
      op === "=" &&
      (/(date_trunc|to_char)\s*\([^)]*\)\s*=$/i.test(beforeTrim) || isYearMonth);
    out.push({
      serial,
      op,
      column: lastDateColumn(before),
      truncEq,
      raw: match[0],
    });
  }

  // make_date(2026, 12, 1)
  const makeRe = /make_date\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\)/gi;
  while ((match = makeRe.exec(sql)) !== null) {
    const y = +match[1];
    const m = +match[2];
    const d = +match[3];
    if (!validYmd(y, m, d)) continue;
    const before = sql.slice(Math.max(0, match.index - 110), match.index).trimEnd();
    const opMatch = before.match(/(>=|<=|>|<|=|\bbetween|\band)$/i);
    if (!opMatch) continue;
    const rawOp = opMatch[1].toLowerCase();
    const op =
      rawOp === "between" ? "between_start" : rawOp === "and" ? "between_end" : rawOp;
    out.push({
      serial: serialOf(y, m, d),
      op,
      column: lastDateColumn(before),
      truncEq: false,
      raw: match[0],
    });
  }
  return out;
}

function sqlColumnGroups(sql: string, bounds: BoundLiteral[]): ColumnGroup[] {
  const groups = new Map<string, ColumnGroup>();
  const groupOf = (column: string): ColumnGroup => {
    let g = groups.get(column);
    if (!g) {
      g = { column, bounds: [] };
      groups.set(column, g);
    }
    return g;
  };
  for (const b of bounds) groupOf(b.column).bounds.push(b);

  const extractRe =
    /(?:extract\(\s*(year|month)\s+from\s+(?:[A-Za-z_][\w]*\.)?(\w+_at|printable_date)\b[^)]*\)|date_part\(\s*'(year|month)'\s*,\s*(?:[A-Za-z_][\w]*\.)?(\w+_at|printable_date)\b[^)]*\))\s*(?:=|in\s*\()\s*'?(\d{2,4})'?/gi;
  let match: RegExpExecArray | null;
  while ((match = extractRe.exec(sql)) !== null) {
    const part = (match[1] || match[3]).toLowerCase();
    const column = (match[2] || match[4]).toLowerCase();
    const value = +match[5];
    const g = groupOf(column);
    if (part === "year") g.extractYear = value;
    else g.extractMonth = value;
  }
  const toCharYearRe =
    /to_char\(\s*(?:[A-Za-z_][\w]*\.)?(\w+_at|printable_date)\b[^)]*,\s*'YYYY'\s*\)\s*=\s*'(\d{4})'/gi;
  while ((match = toCharYearRe.exec(sql)) !== null) {
    groupOf(match[1].toLowerCase()).extractYear = +match[2];
  }
  return [...groups.values()];
}

interface RelativeKind {
  kind: string;
  count?: number;
}

function sqlRelativeKinds(sqlLower: string): RelativeKind[] {
  const kinds: RelativeKind[] = [];
  const has = (kind: string) => kinds.some((k) => k.kind === kind);
  const trunc = (unit: string) =>
    new RegExp(`date_trunc\\(\\s*'${unit}'[^)]*(current_date|now\\(\\))[^)]*\\)`).test(sqlLower);
  const truncMinus = (unit: string, interval: string) =>
    new RegExp(
      `date_trunc\\(\\s*'${unit}'[^)]*(current_date|now\\(\\))[^)]*\\)\\s*-\\s*interval\\s*'${interval}'`,
    ).test(sqlLower);

  if (truncMinus("month", "1\\s*months?")) kinds.push({ kind: "last_month" });
  else if (trunc("month")) kinds.push({ kind: "this_month" });
  if (truncMinus("year", "1\\s*years?")) kinds.push({ kind: "last_year" });
  else if (trunc("year")) kinds.push({ kind: "this_year" });
  if (truncMinus("week", "1\\s*weeks?")) kinds.push({ kind: "last_week" });
  else if (trunc("week")) kinds.push({ kind: "this_week" });
  if (trunc("day")) kinds.push({ kind: "today" });

  const intervalRe =
    /(?:current_date|now\(\)|current_timestamp)[^;]{0,30}?-\s*interval\s*'(\d+)\s*(days?|months?|years?)'|interval\s*'(\d+)\s*(days?|months?|years?)'[^;]{0,30}?(?:current_date|now\(\))/g;
  let match: RegExpExecArray | null;
  while ((match = intervalRe.exec(sqlLower)) !== null) {
    const n = +(match[1] || match[3]);
    const unit = match[2] || match[4];
    if (unit.startsWith("day")) kinds.push({ kind: "last_n_days", count: n });
    else if (unit.startsWith("month")) kinds.push({ kind: "last_n_months", count: n });
    else kinds.push({ kind: "last_n_days", count: n * 365 });
  }
  const minusDays = sqlLower.match(/(?:current_date|now\(\))\s*-\s*(\d+)\b/);
  if (minusDays) kinds.push({ kind: "last_n_days", count: +minusDays[1] });

  if (
    /(?:\w+_at|printable_date)\b\s*(?:::date)?\s*=\s*current_date\b/.test(sqlLower) ||
    /date\(\s*(?:[A-Za-z_][\w]*\.)?(?:\w+_at|printable_date)\s*\)\s*=\s*current_date\b/.test(sqlLower) ||
    /(?:\w+_at|printable_date)\b\s*>=\s*current_date\b(?!\s*-)/.test(sqlLower)
  ) {
    if (!has("today")) kinds.push({ kind: "today" });
  }
  return kinds;
}

// Cua so ngay ma mot dang SQL tuong doi tuong ung, de so voi ky cau hoi.
function relativeWindow(
  kind: RelativeKind,
  today: Ymd,
): { start: number; end: number } | null {
  const todaySerial = serialOf(today.y, today.m, today.d);
  switch (kind.kind) {
    case "today":
      return { start: todaySerial, end: todaySerial + 1 };
    case "this_month": {
      const p = monthPeriod(today.y, today.m);
      return { start: p.start, end: p.end };
    }
    case "last_month": {
      const prev = ymdOf(serialOf(today.y, today.m, 1) - 1);
      const p = monthPeriod(prev.y, prev.m);
      return { start: p.start, end: p.end };
    }
    case "this_year":
      return { start: serialOf(today.y, 1, 1), end: serialOf(today.y + 1, 1, 1) };
    case "last_year":
      return { start: serialOf(today.y - 1, 1, 1), end: serialOf(today.y, 1, 1) };
    case "this_week":
    case "last_week": {
      const dow = new Date(todaySerial * DAY_MS).getUTCDay();
      const monday = todaySerial - ((dow + 6) % 7) - (kind.kind === "last_week" ? 7 : 0);
      return { start: monday, end: monday + 7 };
    }
    case "last_n_days":
      return { start: todaySerial - (kind.count || 0), end: todaySerial + 1 };
    case "last_n_months":
      return { start: shiftSerialMonths(todaySerial, -(kind.count || 0)), end: todaySerial + 1 };
    default:
      return null;
  }
}

function relativeMatchesPeriod(
  kinds: RelativeKind[],
  period: ExpectedPeriod,
  today: Ymd,
): boolean {
  const todaySerial = serialOf(today.y, today.m, today.d);
  for (const kind of kinds) {
    const win = relativeWindow(kind, today);
    if (!win) continue;
    const startOk = Math.abs(win.start - period.start) <= 1;
    // Ca hai cua so deu keo dai qua hom nay thi du lieu thuc te nhu nhau
    // (khong co don tuong lai), vd date_trunc thang nay cho ky 01/12-22/12.
    const endOk =
      Math.abs(win.end - period.end) <= 1 ||
      (win.end > todaySerial && period.end > todaySerial);
    if (startOk && endOk) return true;
    // Hom qua viet dang current_date - interval '1 day'.
    if (period.relativeKind === "yesterday" && kind.kind === "last_n_days" && kind.count === 1) {
      return true;
    }
  }
  return false;
}

function sqlHasDateCondition(
  sqlLower: string,
  bounds: BoundLiteral[],
  groups: ColumnGroup[],
  kinds: RelativeKind[],
): boolean {
  if (bounds.length > 0 || kinds.length > 0) return true;
  if (groups.some((g) => g.extractYear !== undefined || g.extractMonth !== undefined)) return true;
  return (
    /(?:\w+_at|printable_date)\b\s*(?:::date|::timestamp)?\s*(?:>=|<=|>|<|=|\bbetween\b)\s*(?:\(|current|now|date_trunc|extract|date_part|to_char|make_date|interval|')/.test(sqlLower) ||
    /(?:date_trunc|extract|date_part|to_char|date)\s*\([^)]*(?:\w+_at|printable_date)[^)]*\)\s*(?:>=|<=|>|<|=|\bbetween\b)/.test(sqlLower) ||
    /age\(\s*(?:[A-Za-z_][\w]*\.)?(?:\w+_at|printable_date)\s*\)\s*(?:<|<=)/.test(sqlLower)
  );
}

const CODE_COLUMNS =
  "id|order_id|ecom_order_id|carrier_code|return_id|original_ecom_order_id|return_tracking_number|tracking_number";

// Tra 1 don theo ID/ma van don/ma san: moi nhanh OR deu phai chua dieu kien
// ma cu the (AND them trang thai... van la 1 don). Nhanh OR rong nhu
// "id='x' OR status=54" khong duoc mien.
function isSingleCodeLookup(sqlNoStringsLower: string): boolean {
  const whereMatch = sqlNoStringsLower.match(
    /\bwhere\b([\s\S]*?)(?:\bgroup\s+by\b|\border\s+by\b|\bhaving\b|\blimit\b|\bunion\b|;|$)/,
  );
  if (!whereMatch) return false;
  const codeEq = new RegExp(
    `\\b(?:[a-z_][\\w]*\\.)?(?:${CODE_COLUMNS})\\s*(?:=\\s*(?:''|\\d+)|in\\s*\\([^)]*\\))`,
  );
  const branches = whereMatch[1].split(/\bor\b/);
  return branches.every((branch) => codeEq.test(branch));
}

// --- Danh gia mot nhom cot ngay so voi ky -----------------------------------

interface Offense {
  code: AiSqlPeriodIssueCode;
  detail: string;
}

function classifyOffense(serial: number, period: ExpectedPeriod, raw: string): Offense {
  const { y, m } = ymdOf(serial);
  const startYmd = ymdOf(period.start);
  const endYmd = ymdOf(period.end);
  if (y < startYmd.y || y > endYmd.y) {
    return {
      code: "wrong_period_year",
      detail: `mốc ${raw} thuộc năm ${y}, không phải kỳ ${period.label}`,
    };
  }
  if (
    (period.granularity === "month" || period.granularity === "day") &&
    m !== startYmd.m &&
    serial < period.start
  ) {
    return {
      code: "wrong_period_month",
      detail: `mốc ${raw} thuộc tháng ${m}/${y}, không phải kỳ ${period.label}`,
    };
  }
  return {
    code: "wrong_period_range",
    detail: `mốc ${raw} nằm ngoài kỳ ${period.label} (${vnOf(period.start)}–${vnOf(period.end - 1)})`,
  };
}

function evalGroupShifted(
  group: ColumnGroup,
  period: ExpectedPeriod,
  todaySerial: number,
  shiftMonths: number,
): { ok: boolean; offenses: Offense[] } {
  const offenses: Offense[] = [];
  const bounds = group.bounds.map((b) => ({
    ...b,
    serial: shiftMonths ? shiftSerialMonths(b.serial, shiftMonths) : b.serial,
  }));

  // extract(year/month) / to_char YYYY.
  let extractOk = false;
  if (group.extractYear !== undefined || group.extractMonth !== undefined) {
    const startYmd = ymdOf(period.start);
    const altYears = (period.altShiftMonths || []).map(
      (s) => ymdOf(shiftSerialMonths(period.start, -s)).y,
    );
    let bad = false;
    if (
      group.extractYear !== undefined &&
      group.extractYear !== startYmd.y &&
      !altYears.includes(group.extractYear)
    ) {
      offenses.push({
        code: "wrong_period_year",
        detail: `SQL lọc năm ${group.extractYear}, không phải kỳ ${period.label}`,
      });
      bad = true;
    }
    if (
      group.extractMonth !== undefined &&
      (period.granularity === "month" || period.granularity === "day") &&
      group.extractMonth !== startYmd.m
    ) {
      offenses.push({
        code: "wrong_period_month",
        detail: `SQL lọc tháng ${group.extractMonth}, không phải kỳ ${period.label}`,
      });
      bad = true;
    }
    if (!bad) {
      if (
        period.granularity === "year" &&
        group.extractYear !== undefined &&
        group.extractMonth === undefined
      ) {
        extractOk = true;
      } else if (
        period.granularity === "month" &&
        group.extractYear !== undefined &&
        group.extractMonth !== undefined
      ) {
        extractOk = true;
      } else if (bounds.length === 0) {
        offenses.push({
          code: "incomplete_period_filter",
          detail: `SQL chỉ lọc một phần kỳ ${period.label} (thiếu ${
            group.extractYear === undefined ? "năm" : "tháng/ngày"
          }), có thể lẫn dữ liệu kỳ khác`,
        });
      }
    }
  }
  if (extractOk) return { ok: true, offenses: [] };

  // date_trunc/to_char bang moc dau ky.
  const truncEqs = bounds.filter((b) => b.truncEq);
  for (const b of truncEqs) {
    if (b.serial === period.start) return { ok: true, offenses: [] };
    offenses.push(classifyOffense(b.serial, period, b.raw));
  }
  if (truncEqs.length > 0 && bounds.length === truncEqs.length) {
    return { ok: false, offenses };
  }

  const plainEqs = bounds.filter((b) => b.op === "=" && !b.truncEq);
  for (const b of plainEqs) {
    if (period.granularity === "day" && b.serial === period.start) {
      return { ok: true, offenses: [] };
    }
    if (b.serial >= period.start && b.serial < period.end) {
      offenses.push({
        code: "incomplete_period_filter",
        detail: `SQL chỉ lấy đúng ngày ${b.raw} trong khi kỳ hỏi là ${period.label}`,
      });
    } else {
      offenses.push(classifyOffense(b.serial, period, b.raw));
    }
  }

  let lower: number | null = null;
  let lowerRaw = "";
  let upper: number | null = null; // moc tren khong bao gom
  let upperRaw = "";
  for (const b of bounds) {
    if (b.op === ">=" || b.op === "between_start") {
      if (lower === null || b.serial > lower) {
        lower = b.serial;
        lowerRaw = b.raw;
      }
    } else if (b.op === ">") {
      if (lower === null || b.serial + 1 > lower) {
        lower = b.serial + 1;
        lowerRaw = b.raw;
      }
    } else if (b.op === "<") {
      if (upper === null || b.serial < upper) {
        upper = b.serial;
        upperRaw = b.raw;
      }
    } else if (b.op === "<=" || b.op === "between_end") {
      if (upper === null || b.serial + 1 < upper) {
        upper = b.serial + 1;
        upperRaw = b.raw;
      }
    }
  }

  if (lower === null && upper === null) {
    return { ok: false, offenses };
  }
  if (lower !== null) {
    if (lower < period.start - 1) offenses.push(classifyOffense(lower, period, lowerRaw));
    else if (lower > period.start + 1) {
      offenses.push({
        code: "incomplete_period_filter",
        detail: `cận dưới ${lowerRaw} muộn hơn đầu kỳ ${period.label} (${vnOf(period.start)}), thiếu dữ liệu đầu kỳ`,
      });
    }
  }
  if (upper !== null) {
    if (upper > period.end + 1) offenses.push(classifyOffense(upper - 1, period, upperRaw));
    else if (upper < period.end - 1) {
      offenses.push({
        code: "incomplete_period_filter",
        detail: `cận trên ${upperRaw} sớm hơn cuối kỳ ${period.label} (${vnOf(period.end - 1)}), thiếu dữ liệu cuối kỳ`,
      });
    }
  }
  if (offenses.length > 0) {
    // Sai han ky la nguyen nhan goc; bo offense "thieu mot phan" di kem cho
    // planner khoi roi (vd SQL nam 2025 cho ky thang 12/2026).
    const wrong = offenses.filter((o) => o.code !== "incomplete_period_filter");
    return { ok: false, offenses: wrong.length > 0 ? wrong : offenses };
  }

  if (lower !== null && upper === null && period.end - 1 < todaySerial) {
    // Ky da qua ma chi co can duoi: lan sang ky sau.
    return {
      ok: false,
      offenses: [
        {
          code: "incomplete_period_filter",
          detail: `SQL chỉ có cận dưới ${lowerRaw}, thiếu cận trên của kỳ ${period.label} nên lẫn dữ liệu sau kỳ`,
        },
      ],
    };
  }
  if (lower === null && upper !== null) {
    return {
      ok: false,
      offenses: [
        {
          code: "incomplete_period_filter",
          detail: `SQL chỉ có cận trên ${upperRaw}, thiếu cận dưới của kỳ ${period.label} nên lẫn dữ liệu trước kỳ`,
        },
      ],
    };
  }
  return { ok: true, offenses: [] };
}

function evalGroup(
  group: ColumnGroup,
  period: ExpectedPeriod,
  todaySerial: number,
): { ok: boolean; offenses: Offense[] } {
  const shifts = [0, ...(period.altShiftMonths || [])];
  let firstOffenses: Offense[] = [];
  for (const shift of shifts) {
    const result = evalGroupShifted(group, period, todaySerial, shift);
    if (result.ok) return result;
    if (shift === 0) firstOffenses = result.offenses;
  }
  return { ok: false, offenses: firstOffenses };
}

// --- Ham chinh --------------------------------------------------------------

export function validateAiSqlPeriod(
  question: string,
  sql: string,
  now: Date = new Date(),
): AiSqlPeriodValidation {
  const today = vnToday(now);
  const todaySerial = serialOf(today.y, today.m, today.d);
  const sqlText = String(sql || "");
  const sqlLower = sqlText.toLowerCase();
  const sqlNoStrings = sqlLower.replace(/'(?:[^']|'')*'/g, "''");
  const period = parseQuestionPeriod(question, today);
  const periodLabel = period?.label;

  const allow = (): AiSqlPeriodValidation => ({
    ok: true,
    issues: [],
    action: "allow",
    periodLabel,
  });
  const block = (issues: AiSqlPeriodIssue[]): AiSqlPeriodValidation => ({
    ok: false,
    issues,
    action: "retry_once_then_block",
    periodLabel,
  });
  const issue = (code: AiSqlPeriodIssueCode, message: string): AiSqlPeriodIssue => ({
    code,
    message: `${message} ${NO_GUESS_NOTE}`,
  });

  const tables = TIME_VARYING_TABLES.filter((t) =>
    new RegExp(`\\b${t}\\b`).test(sqlNoStrings),
  );
  const stockOnly =
    tables.length === 0 && /\bproduct_inventories\b/.test(sqlNoStrings);
  if (tables.length === 0 && !stockOnly) return allow();

  // Tra 1 don theo ma: khong can ky, ke ca khi cau hoi co nhac ky (doc
  // created_at cua chinh don do de tra loi).
  if (isSingleCodeLookup(sqlNoStrings)) return allow();

  const bounds = sqlBoundLiterals(sqlText);
  const groups = sqlColumnGroups(sqlText, bounds);
  const kinds = sqlRelativeKinds(sqlLower);
  const hasDate = sqlHasDateCondition(sqlLower, bounds, groups, kinds);

  // Ton kho hien tai (bang snapshot): khong can ky, tru khi hoi ky da qua
  // ma snapshot khong co lich su.
  if (stockOnly) {
    if (!period || period.allTime || period.vague || period.end - 1 >= todaySerial) {
      return allow();
    }
    return block([
      issue(
        "wrong_period_range",
        `Câu hỏi hỏi kỳ ${period.label} nhưng product_inventories chỉ là tồn hiện tại, không có lịch sử kỳ đó.`,
      ),
    ]);
  }

  if (period?.allTime) {
    if (!hasDate) return allow();
    return block([
      issue(
        "wrong_period_range",
        `Câu hỏi hỏi ${period.label} nhưng SQL lại lọc theo ngày, làm thiếu dữ liệu. Bỏ điều kiện ngày hoặc xác nhận lại kỳ.`,
      ),
    ]);
  }

  if (!period) {
    const q = normalizeQuestion(question);
    // Trang thai hien tai cua hang doi (vd dang cho thu gom): snapshot,
    // loc 30 ngay se lam mat don ket cu.
    if (
      /(hien tai|hien co|bay gio|dang co|dang ton|ton kho)/.test(q) &&
      /\bstatus\b\s*(=|in\s*\()/.test(sqlNoStrings)
    ) {
      return allow();
    }
    // Don moi nhat/cu nhat: order by ngay + limit la du.
    if (
      /(moi nhat|gan nhat|cu nhat|som nhat|dau tien)/.test(q) &&
      ((/order\s+by[^;]*(\w+_at|printable_date)/.test(sqlNoStrings) &&
        /\blimit\s+\d+/.test(sqlNoStrings)) ||
        /\b(min|max)\s*\(\s*(?:[a-z_][\w]*\.)?(?:\w+_at|printable_date)\s*\)/.test(sqlNoStrings))
    ) {
      return allow();
    }
    if (hasDate) return allow();
    return block([
      issue(
        "missing_date_filter",
        "SQL tổng hợp/liệt kê/xếp hạng dữ liệu đơn hàng nhưng thiếu điều kiện lọc ngày, trong khi câu hỏi không nêu kỳ. Theo quy tắc mặc định phải lọc tối đa 30 ngày gần nhất, ví dụ created_at >= current_date - interval '30 days' (dùng cột ngày đúng của bảng: created_at/return_created_at/packed_at/printed_at).",
      ),
    ]);
  }

  // Cau hoi co ky ro rang.
  if (!hasDate) {
    return block([
      issue(
        "missing_date_filter",
        `SQL thiếu điều kiện lọc ngày cho kỳ ${period.label}. Phải lọc đúng kỳ, ví dụ created_at >= '${isoOf(period.start)}' AND created_at < '${isoOf(period.end)}' (dùng cột ngày đúng của bảng, múi giờ +07).`,
      ),
    ]);
  }
  if (period.vague) return allow();
  if (relativeMatchesPeriod(kinds, period, today)) return allow();

  // Danh gia tung nhom cot ngay; mot nhom dung ky la du (cot ngay phu nhu
  // printed_at loc them khong lam sai ky chinh).
  const sortedGroups = [...groups].sort((a, b) => {
    const rank = (g: ColumnGroup) => (g.column === "created_at" ? 0 : 1);
    return rank(a) - rank(b) || b.bounds.length - a.bounds.length;
  });
  let firstOffenses: Offense[] = [];
  for (const group of sortedGroups) {
    const result = evalGroup(group, period, todaySerial);
    if (result.ok) return allow();
    if (firstOffenses.length === 0 && result.offenses.length > 0) {
      firstOffenses = result.offenses;
    }
  }

  if (firstOffenses.length > 0) {
    const byCode = new Map<AiSqlPeriodIssueCode, string[]>();
    for (const offense of firstOffenses) {
      const details = byCode.get(offense.code) || [];
      if (!details.includes(offense.detail)) details.push(offense.detail);
      byCode.set(offense.code, details);
    }
    return block(
      [...byCode.entries()].map(([code, details]) =>
        issue(
          code,
          `SQL sai kỳ so với câu hỏi (${period.label}): ${details.join("; ")}. Phải lọc đúng kỳ, ví dụ created_at >= '${isoOf(period.start)}' AND created_at < '${isoOf(period.end)}' (múi giờ +07).`,
        ),
      ),
    );
  }

  if (kinds.length > 0) {
    return block([
      issue(
        "wrong_period_range",
        `SQL lọc theo thời gian tương đối (current_date/interval/date_trunc) không khớp kỳ ${period.label} trong câu hỏi. Phải lọc đúng kỳ, ví dụ created_at >= '${isoOf(period.start)}' AND created_at < '${isoOf(period.end)}' (múi giờ +07).`,
      ),
    ]);
  }

  return block([
    issue(
      "incomplete_period_filter",
      `Không kiểm chứng được SQL có lọc đúng kỳ ${period.label} hay không. Phải lọc rõ ràng, ví dụ created_at >= '${isoOf(period.start)}' AND created_at < '${isoOf(period.end)}' (múi giờ +07).`,
    ),
  ]);
}

// ---------------------------------------------------------------------------
// validateAiAnswerPeriod: kiem tra ky ghi trong CAU TRA LOI AI cuoi co khop
// ky cau hoi / ngu canh "Hoi:" / SQL da chay khong. Loi that 22/12/2026
// 14:49-14:51: SQL loc thang 12/2026 dung nhung model tra loi cuoi tu ghi
// "01/12/2024 den 31/12/2024" / "19/11/2024 den 19/12/2024". Validator SQL
// khong bat duoc vi SQL dung; lop nay chan cau tra loi lech ky de ben goi
// viet lai 1 lan, van lech thi noi khong chac/khong biet, khong gui so sai.
// Ban sao o wms-mcp/sql-guard.ts phai giong het byte (test kiem tra).
// ---------------------------------------------------------------------------

export interface AiAnswerPeriodValidation {
  ok: boolean;
  issues: AiSqlPeriodIssue[];
  action: "allow" | "block_uncertain";
  // Ky dung suy ra tu cau hoi/ngu canh/SQL (neu xac dinh duoc).
  expectedLabel?: string;
  // Ky model ghi trong cau tra loi (neu co).
  claimedLabel?: string;
}

interface ClaimedRange {
  start: number; // serial, bao gom
  end: number; // serial, bao gom
  label: string;
}

function claimedRanges(answer: string): ClaimedRange[] {
  const text = String(answer || "");
  const out: ClaimedRange[] = [];
  const push = (y1: number, m1: number, d1: number, y2: number, m2: number, d2: number) => {
    if (!validYmd(y1, m1, d1) || !validYmd(y2, m2, d2)) return;
    const start = serialOf(y1, m1, d1);
    const end = serialOf(y2, m2, d2);
    out.push({ start, end, label: `${vnOf(start)}–${vnOf(end)}` });
  };
  // "tu 01/12/2024 den 31/12/2024", "01/12/2024 - 31/12/2024",
  // "du lieu 01/12/2024 den 31/12/2024" (co/khong dau, / hoac -).
  const vnRe =
    /(\d{1,2})[/-](\d{1,2})[/-](\d{4})\s*(?:đến|den|tới|toi|[-–—])\s*(\d{1,2})[/-](\d{1,2})[/-](\d{4})/gi;
  for (const m of text.matchAll(vnRe)) {
    push(+m[3], +m[2], +m[1], +m[6], +m[5], +m[4]);
  }
  // ISO: "2024-12-01 den 2024-12-31".
  const isoRe =
    /(\d{4})-(\d{1,2})-(\d{1,2})\s*(?:đến|den|tới|toi|[-–—])\s*(\d{4})-(\d{1,2})-(\d{1,2})/gi;
  for (const m of text.matchAll(isoRe)) {
    push(+m[1], +m[2], +m[3], +m[4], +m[5], +m[6]);
  }
  if (out.length) return out;
  // Khong co khoang ngay: "thang 12/2024", "thang 12 nam 2024".
  const q = normalizeQuestion(text);
  const mm =
    q.match(/\bthang\s*(1[0-2]|0?[1-9])\s*(?:\/|nam\s*)(20\d{2})\b/) ||
    q.match(/\bnam\s*(20\d{2})\b[^0-9]{0,12}\bthang\s*(1[0-2]|0?[1-9])\b/);
  if (mm) {
    const swapped = /^nam/.test(mm[0]);
    const month = swapped ? +mm[2] : +mm[1];
    const year = swapped ? +mm[1] : +mm[2];
    const p = monthPeriod(year, month);
    out.push({ start: p.start, end: p.end - 1, label: p.label });
  }
  return out;
}

function contextPeriod(context: string, today: Ymd): ExpectedPeriod | null {
  // Chi ke thua ky tu "Hoi:" gan nhat co ky; "Dap:" cu (co the sai) khong
  // bao gio la nguon ky, giong creator-stock.
  const parts = String(context || "").split(/(?:^|\n)\s*(?:Hỏi|Câu hỏi)\s*:\s*/);
  if (parts.length < 2) return null;
  for (let i = parts.length - 1; i >= 1; i--) {
    const question = parts[i].split(/\n\s*(?:Đáp|Trả lời)\s*:/)[0];
    const period = parseQuestionPeriod(question, today);
    if (period && !period.vague) return period;
  }
  return null;
}

function sqlWindow(sql: string, today: Ymd): ExpectedPeriod | null {
  const text = String(sql || "");
  if (!text.trim()) return null;
  const bounds = sqlBoundLiterals(text);
  const groups = sqlColumnGroups(text, bounds);
  for (const group of groups) {
    if (group.extractYear !== undefined && group.extractMonth !== undefined) {
      return monthPeriod(group.extractYear, group.extractMonth);
    }
  }
  let lower: number | null = null;
  let upper: number | null = null; // khong bao gom
  for (const b of bounds) {
    if (b.op === ">=" || b.op === "between_start") {
      lower = lower === null ? b.serial : Math.max(lower, b.serial);
    } else if (b.op === ">") {
      lower = lower === null ? b.serial + 1 : Math.max(lower, b.serial + 1);
    } else if (b.op === "<") {
      upper = upper === null ? b.serial : Math.min(upper, b.serial);
    } else if (b.op === "<=" || b.op === "between_end") {
      upper = upper === null ? b.serial + 1 : Math.min(upper, b.serial + 1);
    } else if (b.op === "=" && b.truncEq) {
      const { y, m } = ymdOf(b.serial);
      return monthPeriod(y, m);
    }
  }
  if (lower !== null || upper !== null) {
    const todaySerial = serialOf(today.y, today.m, today.d);
    const start = lower ?? upper! - 30;
    const end = upper ?? todaySerial + 1;
    if (end > start) {
      return {
        label: `${vnOf(start)}–${vnOf(end - 1)}`,
        start,
        end,
        granularity: "range",
      };
    }
  }
  for (const kind of sqlRelativeKinds(text.toLowerCase())) {
    const window = relativeWindow(kind, today);
    if (window) {
      return {
        label: `${vnOf(window.start)}–${vnOf(window.end - 1)}`,
        start: window.start,
        end: window.end,
        granularity: "relative",
        relativeKind: kind.kind,
        relativeCount: kind.count,
      };
    }
  }
  return null;
}

function claimedMatchesPeriod(
  claimed: ClaimedRange,
  period: ExpectedPeriod,
  todaySerial: number,
): boolean {
  if (claimed.start > claimed.end) return false;
  // Ky tuong doi 30 ngay: hai cach dem (23/11-22/12 va 22/11-22/12) deu
  // chap nhan, lech toi da 1 ngay o moc dau, moc cuoi phai la hom nay.
  if (period.relativeKind === "last_n_days" || period.relativeKind === "last_n_months") {
    return (
      Math.abs(claimed.start - period.start) <= 1 &&
      Math.abs(claimed.end - (period.end - 1)) <= 1
    );
  }
  if (period.granularity === "range" || period.granularity === "day") {
    // Khoang ro rang: phai dung hai moc (moc cuoi duoc kep o hom nay neu
    // ky hoi chay qua hom nay).
    const expectedEnd = Math.min(period.end - 1, todaySerial);
    return claimed.start === period.start &&
      (claimed.end === period.end - 1 || claimed.end === expectedEnd);
  }
  // Thang/nam/quy/ky tuong doi theo lich: khoang ghi trong cau tra loi phai
  // nam trong ky va bat dau dung dau ky (vd thang 12/2026: 01/12-22/12
  // kep hom nay hay 01/12-31/12 deu dung; 01/12/2024 thi sai han).
  return claimed.start === period.start && claimed.end >= claimed.start &&
    claimed.end <= period.end - 1;
}

export function validateAiAnswerPeriod(
  question: string,
  answer: string,
  options: { sql?: string; context?: string; now?: Date } = {},
): AiAnswerPeriodValidation {
  const today = vnToday(options.now || new Date());
  const todaySerial = serialOf(today.y, today.m, today.d);
  const claimed = claimedRanges(answer);
  if (!claimed.length) return { ok: true, issues: [], action: "allow" };

  // Uu tien: ky cau hoi hien tai > ky "Hoi:" trong ngu canh > cua so SQL.
  // Co ky cau hoi/ngu canh thi khong cho khop rieng SQL (SQL sai ky da bi
  // validator SQL chan truoc khi chay).
  const fromQuestion = parseQuestionPeriod(question, today);
  const expected =
    (fromQuestion && !fromQuestion.vague ? fromQuestion : null) ||
    contextPeriod(options.context || "", today) ||
    sqlWindow(options.sql || "", today);
  if (!expected || expected.allTime) {
    // Khong xac dinh duoc ky dung (vd du lieu MCP/sheet tu ghi ky): khong
    // chan oan, nhung ky tuong lai han thi chac chan sai.
    const future = claimed.find((c) => c.start > todaySerial);
    if (!future) return { ok: true, issues: [], action: "allow", claimedLabel: claimed[0].label };
    return {
      ok: false,
      action: "block_uncertain",
      claimedLabel: future.label,
      issues: [{
        code: "wrong_period_range",
        message: `Câu trả lời ghi kỳ ${future.label} nằm ở tương lai. ${NO_GUESS_NOTE}`,
      }],
    };
  }

  const bad = claimed.find((c) => !claimedMatchesPeriod(c, expected, todaySerial));
  if (!bad) {
    return {
      ok: true,
      issues: [],
      action: "allow",
      expectedLabel: expected.label,
      claimedLabel: claimed[0].label,
    };
  }
  const yearOff = ymdOf(bad.start).y !== ymdOf(expected.start).y;
  return {
    ok: false,
    action: "block_uncertain",
    expectedLabel: expected.label,
    claimedLabel: bad.label,
    issues: [{
      code: yearOff ? "wrong_period_year" : "wrong_period_range",
      message: `Câu trả lời ghi kỳ ${bad.label} nhưng kỳ đúng là ${expected.label} (${vnOf(expected.start)}–${vnOf(Math.min(expected.end - 1, todaySerial))}). Phải ghi đúng kỳ đó hoặc nói em không chắc/em không biết. ${NO_GUESS_NOTE}`,
    }],
  };
}
