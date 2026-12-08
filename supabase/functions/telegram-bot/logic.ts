// Logic thuần của edge function telegram-bot — KHÔNG import gì, KHÔNG
// dùng biến toàn cục Deno, để có thể kiểm thử offline bằng node.
// index.ts chỉ lo phần gọi Supabase / Telegram / edge in đơn.

export const BOT_USERNAME = "wms_indon_bot";

// Thông báo khi chưa cài email máy in mặc định mà có người gửi /in
// không kèm email — đúng câu chữ Vinh chốt, không tự đoán email.
export const NO_PRINTER_EMAIL_TEXT =
  "Chưa thêm email máy in. Dùng /setting <email> để thêm email trước.";

// Bản xem trước chỉ có hiệu lực 15 phút kể từ lúc gửi /in.
export const CONFIRM_TTL_MS = 15 * 60 * 1000;

// callback_data của Telegram tối đa 64 byte.
export const CALLBACK_DATA_MAX_BYTES = 64;

export interface ParsedCommand {
  name: string;
  args: string[];
  // Tên bot sau dấu @ nếu có, ví dụ /in@wms_indon_bot.
  mentionedBot: string | null;
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = (text || "").trim();
  if (!trimmed.startsWith("/")) return null;
  const first = trimmed.split(/\s+/)[0];
  const rest = trimmed.slice(first.length).trim();
  const body = first.slice(1);
  if (!body) return null;
  const at = body.indexOf("@");
  const name = (at >= 0 ? body.slice(0, at) : body).toLowerCase();
  const mentionedBot = at >= 0 ? body.slice(at + 1).toLowerCase() : null;
  if (!/^[a-z0-9_]+$/.test(name)) return null;
  const args = rest ? rest.split(/\s+/) : [];
  return { name, args, mentionedBot };
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export interface PrintArgs {
  limit: number | null;
  email: string | null;
  // Mã ĐVVC người dùng gõ (SPX, GHN, JT...), đã viết hoa; null = không lọc.
  carrier: string | null;
  // Ngày tạo giới hạn, dạng ISO yyyy-mm-dd (ngày VN người dùng gõ);
  // null = không lọc. Edge đổi thành mốc 23:59:59 giờ VN để so created_at.
  untilDate: string | null;
  // Mã đơn lẻ trên trang Đối soát (vd 898312368) — số từ 6 chữ số
  // trở lên thì coi là mã đơn, không phải giới hạn; null = in loạt.
  orderId: string | null;
  error: string | null;
}

const PRINT_ARGS_USAGE =
  "Dùng: /inshopee [giới hạn] [ĐVVC] [ngày dd/mm/yyyy] [email]. Ví dụ: /inshopee 50 GHN 05/12/2026";

// Ngày dd/mm/yyyy -> ISO yyyy-mm-dd, kiểm tra ngày thật trên lịch.
// Trả null khi sai định dạng hoặc không có ngày đó (31/02, 32/13...).
export function parseVnDate(raw: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec((raw || "").trim());
  if (!m) return null;
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${y}-${pad(mo)}-${pad(d)}`;
}

// ISO yyyy-mm-dd -> dd/mm/yyyy để hiện cho người dùng.
export function formatIsoDateVn(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso || "").trim());
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

// Phân tích tham số sau lệnh /in, /inshopee, /intiktok. In loạt: tối
// đa 1 giới hạn (số nguyên dương) + tối đa 1 email + tối đa 1 ĐVVC +
// tối đa 1 ngày dd/mm/yyyy, theo thứ tự nào cũng được. In 1 đơn: chỉ
// nhập mã đơn (số từ 6 chữ số trở lên, vd /in 898312368) + email nếu
// cần, không kèm giới hạn/ĐVVC/ngày. Ví dụ: [50] -> limit 50;
// [GHN, 05/12/2026] -> ĐVVC GHN + tạo đến hết 05/12; [30, a@b.com]
// -> limit 30 + email. Sai thì trả error để bot nhắn lại.
export function parsePrintArgs(args: string[]): PrintArgs {
  let limit: number | null = null;
  let email: string | null = null;
  let carrier: string | null = null;
  let untilDate: string | null = null;
  let orderId: string | null = null;
  const err = (error: string): PrintArgs =>
    ({ limit, email, carrier, untilDate, orderId, error });
  for (const raw of args) {
    const arg = (raw || "").trim();
    if (!arg) continue;
    if (isValidEmail(arg.toLowerCase())) {
      if (email) {
        return err("Chỉ nhập 1 email. Ví dụ: /inshopee 50 abc@gmail.com");
      }
      email = arg.toLowerCase();
      continue;
    }
    const isoDate = parseVnDate(arg);
    if (isoDate) {
      if (untilDate) {
        return err("Chỉ nhập 1 ngày. Ví dụ: /inshopee 05/12/2026");
      }
      untilDate = isoDate;
      continue;
    }
    if (/^\d+$/.test(arg)) {
      // Số từ 6 chữ số trở lên là mã đơn lẻ (mã đơn toàn 9 số);
      // số nhỏ hơn là giới hạn in loạt.
      if (arg.length >= 6) {
        if (orderId) {
          return err("Chỉ nhập 1 mã đơn. Ví dụ: /in 898312368");
        }
        orderId = arg;
        continue;
      }
      const n = Number(arg);
      if (n <= 0) {
        return err("Giới hạn phải là số nguyên dương. Ví dụ: /inshopee 50");
      }
      if (limit !== null) {
        return err("Chỉ nhập 1 giới hạn. Ví dụ: /inshopee 50");
      }
      limit = n;
      continue;
    }
    // Mã ĐVVC: chữ/số/& + . -, bắt buộc có ít nhất 1 chữ cái để "-5"
    // hay "10.5" không bị nhận nhầm thành ĐVVC mà vẫn báo lỗi.
    if (/^[A-Za-z0-9&+.\-]{1,30}$/.test(arg) && /[A-Za-z]/.test(arg)) {
      if (carrier) {
        return err("Chỉ nhập 1 ĐVVC. Ví dụ: /inshopee GHN");
      }
      carrier = arg.toUpperCase();
      continue;
    }
    return err(`Không hiểu "${arg}". ${PRINT_ARGS_USAGE}`);
  }
  // In 1 đơn thì không kèm giới hạn/ĐVVC/ngày (chỉ mã đơn + email).
  if (orderId && (limit !== null || carrier || untilDate)) {
    return err("In 1 đơn thì chỉ nhập mã đơn (+ email nếu cần). Ví dụ: /in 898312368");
  }
  return { limit, email, carrier, untilDate, orderId, error: null };
}

export function isValidTelegramId(raw: string): boolean {
  return /^\d{1,20}$/.test(raw);
}

// So sánh chuỗi không rò rỉ thời gian (dùng cho mã bí mật webhook).
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function verifyWebhookSecret(
  headerValue: string | null,
  expected: string,
): boolean {
  if (!expected) return false;
  if (!headerValue) return false;
  return timingSafeEqual(headerValue, expected);
}

export function isExpired(createdAtIso: string, nowMs: number): boolean {
  const created = new Date(createdAtIso).getTime();
  if (Number.isNaN(created)) return true;
  return nowMs - created > CONFIRM_TTL_MS;
}

// "2026-12-05T07:30:00.000Z" -> "14:30 05/12" (giờ VN, UTC+7).
export function formatVnTime(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} ${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}`;
}

export type Role = "admin" | "user" | "none";

// Bảng lệnh "/" theo quyền: người thường chỉ thấy lệnh thường
// (lệnh in /in, /inshopee, /intiktok không có trong bảng để phải gõ
// tay rồi mới bấm gửi); admin thấy thêm lệnh quản lý. Bot đặt bảng
// riêng cho từng chat qua setMyCommands scope chat.
export interface BotCommand {
  command: string;
  description: string;
}

export const USER_COMMANDS: BotCommand[] = [
  { command: "start", description: "Bắt đầu / xem trạng thái và lệnh dùng được" },
  { command: "help", description: "Xem hướng dẫn chi tiết các lệnh" },
  { command: "kiemtra", description: "Đếm số đơn đủ hàng để in (không tạo gì)" },
  { command: "inlai", description: "Gửi lại popup in cho file đã in" },
  { command: "mavandon", description: "Xem mã vận đơn của 1 file in" },
];

export const ADMIN_COMMANDS: BotCommand[] = [
  ...USER_COMMANDS,
  { command: "setting", description: "Đặt email máy in / bật tắt lọc đơn chưa có mã" },
  { command: "lichsu", description: "Xem 20 lệnh gần nhất" },
  { command: "listusers", description: "Xem danh sách người dùng" },
  { command: "adduser", description: "Thêm người được dùng bot" },
  { command: "removeuser", description: "Xóa người dùng" },
  { command: "addadmin", description: "Thêm admin" },
  { command: "removeadmin", description: "Hạ quyền admin" },
  { command: "setnhom", description: "Cho phép bot trong nhóm này" },
];

export function buildStartText(userId: number, role: Role): string {
  const status =
    role === "admin"
      ? "Admin (quyền cao nhất)"
      : role === "user"
      ? "Được phép dùng bot"
      : "Chưa được phép — nhờ admin thêm ID của bạn";
  const lines = [
    `ID Telegram của bạn: ${userId}`,
    `Trạng thái: ${status}`,
    "",
    "Lệnh dùng được (gõ bằng tay rồi bấm gửi — bấm vào lệnh trong bảng sẽ gửi luôn, không sửa được tham số):",
    "<code>/kiemtra</code> [ĐVVC] [ngày dd/mm/yyyy] — đếm số đơn đủ hàng để in, không tạo gì",
    "<code>/inlai</code> [email] — gửi lại popup in cho file đã in",
    "<code>/in</code> [giới hạn] [ĐVVC] [ngày dd/mm/yyyy] [email] — xem số đơn đủ hàng rồi xác nhận gửi + in",
    "<code>/inshopee</code> [giới hạn] [ĐVVC] [ngày] [email] — chỉ in đơn Shopee Đã xác nhận",
    "<code>/intiktok</code> [giới hạn] [ĐVVC] [ngày] [email] — chỉ in đơn TikTok Chờ khách xác nhận",
    "<code>/in</code> &lt;mã đơn&gt; — in đúng 1 đơn theo mã trên trang Đối soát (vd: <code>/in 898312368</code>). Đơn sàn thì gửi sang sàn lấy nhãn; đơn admin thì hỏi có gửi sang ĐVVC không rồi in qua Nhanh.vn khổ K80.",
    "Ví dụ: <code>/inshopee 50</code> — chỉ in 50 đơn Shopee cũ nhất. <code>/inshopee GHN 05/12/2026</code> — chỉ in đơn GHN tạo đến hết 05/12. Không ghi giới hạn thì in tất cả.",
  ];
  // Hiện đủ lệnh admin cho mọi người, nhưng người không phải admin
  // thì thấy rõ là khóa (chỉ admin): gõ vào vẫn báo không có quyền.
  lines.push(
    "",
    role === "admin" ? "Lệnh admin:" : "Lệnh admin (chỉ admin):",
    "<code>/adduser</code> &lt;id&gt; — thêm người được dùng bot",
    "<code>/removeuser</code> &lt;id&gt; — xóa người dùng",
    "<code>/addadmin</code> &lt;id&gt; — thêm admin (chỉ admin chính)",
    "<code>/removeadmin</code> &lt;id&gt; — hạ quyền admin về người dùng",
    "<code>/listusers</code> — xem danh sách người dùng",
    "<code>/lichsu</code> — xem 20 lệnh gần nhất",
    "<code>/setting</code> &lt;email&gt; — đặt email máy in mặc định (không kèm email thì xem và chọn từ danh sách tài khoản)",
    "<code>/setting loc on|off</code> — chỉ in đơn chưa có mã vận đơn (bật/tắt lọc)",
    "<code>/setnhom</code> — gửi trong nhóm để cho phép bot hoạt động trong nhóm đó",
  );
  return lines.join("\n");
}

export function buildHelpText(role: Role): string {
  const lines = [
    "Lệnh dùng được (gõ bằng tay rồi bấm gửi — bấm vào lệnh trong bảng sẽ gửi luôn, không sửa được tham số):",
    "<code>/kiemtra</code> [ĐVVC] [ngày dd/mm/yyyy] — đếm số đơn đủ hàng để in, không tạo gì",
    "<code>/inlai</code> [email] — gửi lại popup in cho file đã in",
    "<code>/in</code> [giới hạn] [ĐVVC] [ngày dd/mm/yyyy] [email] — xem số đơn đủ hàng rồi xác nhận gửi + in",
    "<code>/inshopee</code> [giới hạn] [ĐVVC] [ngày] [email] — chỉ in đơn Shopee Đã xác nhận",
    "<code>/intiktok</code> [giới hạn] [ĐVVC] [ngày] [email] — chỉ in đơn TikTok Chờ khách xác nhận",
    "<code>/in</code> &lt;mã đơn&gt; — in đúng 1 đơn theo mã trên trang Đối soát (vd: <code>/in 898312368</code>). Đơn sàn thì gửi sang sàn lấy nhãn; đơn admin thì hỏi có gửi sang ĐVVC không rồi in qua Nhanh.vn khổ K80.",
    "Ví dụ: <code>/inshopee 50</code> — chỉ in 50 đơn Shopee cũ nhất. <code>/inshopee GHN 05/12/2026</code> — chỉ in đơn GHN tạo đến hết 05/12. Không ghi giới hạn thì in tất cả.",
  ];
  // Hiện đủ lệnh admin cho mọi người, nhưng người không phải admin
  // thì thấy rõ là khóa (chỉ admin): gõ vào vẫn báo không có quyền.
  lines.push(
    "",
    role === "admin" ? "Lệnh admin:" : "Lệnh admin (chỉ admin):",
    "<code>/adduser</code> &lt;id&gt; — thêm người được dùng bot",
    "<code>/removeuser</code> &lt;id&gt; — xóa người dùng",
    "<code>/addadmin</code> &lt;id&gt; — thêm admin (chỉ admin chính)",
    "<code>/removeadmin</code> &lt;id&gt; — hạ quyền admin về người dùng",
    "<code>/listusers</code> — xem danh sách người dùng",
    "<code>/lichsu</code> — xem 20 lệnh gần nhất",
    "<code>/setting</code> &lt;email&gt; — đặt email máy in mặc định (không kèm email thì xem và chọn từ danh sách tài khoản)",
    "<code>/setting loc on|off</code> — chỉ in đơn chưa có mã vận đơn (bật/tắt lọc)",
    "<code>/setnhom</code> — gửi trong nhóm để cho phép bot hoạt động trong nhóm đó",
  );
  return lines.join("\n");
}

// Hướng dẫn chi tiết (/help): ghi rõ lệnh nào cho ai (người dùng /
// admin) và dùng được ở đâu (chat riêng / nhóm). Lệnh bọc <code> để
// bấm vào không gửi luôn; gửi kèm parse_mode HTML.
export function buildDetailedHelpText(role: Role): string {
  const lines = [
    "HƯỚNG DẪN DÙNG BOT",
    "Gõ lệnh bằng tay rồi bấm gửi — bấm vào lệnh trong bảng sẽ gửi luôn, không sửa được tham số.",
    "",
    "LỆNH IN ĐƠN — mọi người được phép, dùng được cả chat riêng và nhóm đã đăng ký:",
    "<code>/in</code> [giới hạn] [ĐVVC] [ngày dd/mm/yyyy] [email] — xem trước rồi xác nhận gửi + in cả 2 sàn",
    "<code>/inshopee</code> [giới hạn] [ĐVVC] [ngày] [email] — chỉ in đơn Shopee Đã xác nhận",
    "<code>/intiktok</code> [giới hạn] [ĐVVC] [ngày] [email] — chỉ in đơn TikTok Chờ khách xác nhận",
    "<code>/in</code> &lt;mã đơn&gt; — in đúng 1 đơn theo mã trên trang Đối soát (vd: <code>/in 898312368</code>). Đơn sàn thì gửi sang sàn lấy nhãn; đơn admin thì hỏi có gửi sang ĐVVC không rồi in qua Nhanh.vn khổ K80.",
    "<code>/kiemtra</code> [ĐVVC] [ngày dd/mm/yyyy] — chỉ đếm số đơn đủ hàng, không tạo gì",
    "<code>/inlai</code> [email] — gửi lại popup in cho file đã in",
    "<code>/mavandon</code> [email] — chọn file in rồi xem mã vận đơn của các đơn đã gửi (kèm nút Cập nhật webhook để kéo lại mã mới nhất từ Nhanh)",
    "Ví dụ: <code>/inshopee 50</code> — chỉ in 50 đơn Shopee cũ nhất. <code>/inshopee GHN 05/12/2026</code> — chỉ in đơn GHN tạo đến hết 05/12. Không ghi giới hạn thì in tất cả.",
    "",
    role === "admin"
      ? "LỆNH QUẢN LÝ — chỉ admin, chỉ dùng trong chat riêng (không dùng trong nhóm):"
      : "LỆNH QUẢN LÝ — chỉ admin (bạn không phải admin nên không dùng được các lệnh này), chỉ dùng trong chat riêng (không dùng trong nhóm):",
    "<code>/adduser</code> &lt;id&gt; — thêm người được dùng bot",
    "<code>/removeuser</code> &lt;id&gt; — xóa người dùng",
    "<code>/addadmin</code> &lt;id&gt; — thêm admin (chỉ admin chính)",
    "<code>/removeadmin</code> &lt;id&gt; — hạ quyền admin về người dùng",
    "<code>/listusers</code> — xem danh sách người dùng",
    "<code>/lichsu</code> — xem 20 lệnh gần nhất",
    "<code>/setting</code> &lt;email&gt; — đặt email máy in mặc định (không kèm email thì xem và chọn từ danh sách tài khoản)",
    "<code>/setting loc on|off</code> — chỉ in đơn chưa có mã vận đơn (bật/tắt lọc)",
    "",
    "RIÊNG CHO NHÓM — chỉ admin, gửi trong nhóm cần đăng ký:",
    "<code>/setnhom</code> — cho phép bot hoạt động trong nhóm đó (gửi lệnh này trong nhóm, không gửi trong chat riêng).",
  ];
  return lines.join("\n");
}

// Phân tích tham số sau /setting:
// - không có: xem cài đặt hiện tại
// - <email>: đặt email máy in mặc định
// - loc on | loc off: bật/tắt lọc chỉ in đơn chưa có mã vận đơn
export type SettingArgs =
  | { kind: "show" }
  | { kind: "email"; email: string }
  | { kind: "filter"; on: boolean }
  | { kind: "error"; message: string };

export function parseSettingArgs(args: string[]): SettingArgs {
  if (args.length === 0) return { kind: "show" };
  const first = String(args[0] || "").trim().toLowerCase();
  if (first === "loc") {
    if (args.length !== 2) {
      return { kind: "error", message: "Dùng: /setting loc on hoặc /setting loc off" };
    }
    const v = String(args[1] || "").trim().toLowerCase();
    if (v === "on") return { kind: "filter", on: true };
    if (v === "off") return { kind: "filter", on: false };
    return { kind: "error", message: "Dùng: /setting loc on hoặc /setting loc off" };
  }
  if (args.length !== 1) {
    return { kind: "error", message: "Dùng: /setting <email> hoặc /setting loc on|off" };
  }
  return { kind: "email", email: String(args[0] || "").trim().toLowerCase() };
}

export interface PrintCounts {
  shopee: number;
  tiktok: number;
  total: number;
}

export type PrintChannel = "shopee" | "tiktok" | "both";

// counts = số đơn ĐƯỢC CHỌN (sau khi cắt giới hạn), eligibleCounts =
// số đơn đủ điều kiện (trước khi cắt). Khi có giới hạn thì hiện dạng
// "50/100", không thì hiện số thường. channel 'shopee'/'tiktok' chỉ
// hiện dòng của kênh đó.
export function buildPreviewText(
  counts: PrintCounts,
  targetEmail: string,
  warnings: string[],
  eligibleCounts: PrintCounts = counts,
  channel: PrintChannel = "both",
  filteredOutCount = 0,
  filterOn = false,
  filterLines: string[] = [],
  actionLine = "Chọn kiểu gửi ở nút bên dưới để gửi đơn sang sàn và tạo yêu cầu in.",
): string {
  const line = (label: string, selected: number, eligible: number) =>
    selected < eligible
      ? `${label}: ${selected}/${eligible} đơn`
      : `${label}: ${selected} đơn`;
  const lines = ["Đơn đủ hàng để in:"];
  if (channel === "both" || channel === "shopee") {
    lines.push(
      `${line("Shopee", counts.shopee, eligibleCounts.shopee)} Đã xác nhận`,
    );
  }
  if (channel === "both" || channel === "tiktok") {
    lines.push(
      `${line("TikTok", counts.tiktok, eligibleCounts.tiktok)} Chờ khách xác nhận`,
    );
  }
  lines.push(line("Tổng", counts.total, eligibleCounts.total));
  for (const f of filterLines || []) lines.push(f);
  if (filterOn && filteredOutCount > 0) {
    lines.push(`Đã lọc bỏ ${filteredOutCount} đơn đã có mã vận đơn.`);
  }
  if (channel === "both") {
    lines.push("Thứ tự in: Shopee trước, TikTok sau.");
  }
  lines.push(`Máy in: ${targetEmail}`);
  for (const w of warnings || []) lines.push(`Lưu ý: ${w}`);
  lines.push("", actionLine);
  return lines.join("\n");
}

export function buildConfirmKeyboard(logId: string): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      [
        { text: "Đến lấy + in", callback_data: `confirm:${logId}:1` },
        { text: "Bưu cục + in", callback_data: `confirm:${logId}:2` },
      ],
      [{ text: "Hủy", callback_data: `cancel:${logId}` }],
    ],
  };
}

// Nhãn kiểu gửi đơn sàn: 1 = hãng tới lấy, 2 = gửi tại bưu cục.
export function pickupTypeLabel(pickupType?: number | null): string {
  return pickupType === 2 ? "Gửi tại bưu cục" : "Hãng đến lấy";
}

// --- In đúng 1 đơn theo mã (/in <mã đơn>) ---

// Tên kênh theo sale_channel trong bảng orders: 42 Shopee, 48 TikTok,
// 41 Lazada, 1 đơn admin (tự tạo).
export function channelLabel(channel: number | string): string {
  const c = Number(channel);
  if (c === 42) return "Shopee";
  if (c === 48) return "TikTok";
  if (c === 41) return "Lazada";
  if (c === 1) return "Admin";
  return `Kênh ${channel}`;
}

// Tên trạng thái đơn: 54 Đơn mới, 55 Đang xác nhận, 56 Đã xác nhận,
// 57 Chờ khách xác nhận; trạng thái khác hiện số gốc.
export function statusLabel(status: number | string): string {
  const s = Number(status);
  if (s === 54) return "Đơn mới";
  if (s === 55) return "Đang xác nhận";
  if (s === 56) return "Đã xác nhận";
  if (s === 57) return "Chờ khách xác nhận";
  return `Trạng thái ${status}`;
}

export interface SingleOrderInfo {
  id: string;
  kind: "platform" | "admin";
  channel: number;
  status: number;
  carrierCode: string | null;
  carrierName: string | null;
  createdBy: string | null;
  createdAt: string | null;
}

// Bản xem trước 1 đơn: đơn sàn thì chờ bấm Xác nhận; đơn admin thì
// hỏi có gửi sang ĐVVC không (nút bấm ở buildCarrierKeyboard).
export function buildSinglePreviewText(
  order: SingleOrderInfo,
  targetEmail: string,
): string {
  const lines = [
    `Đơn ${order.id} — ${channelLabel(order.channel)}`,
    `Trạng thái: ${statusLabel(order.status)}`,
    `ĐVVC: ${order.carrierName || "chưa có"}${order.carrierCode ? ` (${order.carrierCode})` : ""}`,
  ];
  if (order.createdBy) lines.push(`Người tạo: ${order.createdBy}`);
  lines.push(`Máy in: ${targetEmail}`);
  if (order.kind === "platform") {
    lines.push("", "Chọn kiểu gửi ở nút bên dưới để gửi đơn sang sàn và tạo yêu cầu in.");
  } else {
    lines.push("", "Đơn admin: gửi đơn sang ĐVVC không?");
  }
  return lines.join("\n");
}

// Nút hỏi gửi ĐVVC cho đơn admin: Có -> gửi sang hãng rồi in qua
// Nhanh.vn khổ K80; Không -> in qua Nhanh.vn khổ K80 luôn; Hủy -> thôi.
export function buildCarrierKeyboard(logId: string): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      [
        { text: "Có, gửi sang ĐVVC", callback_data: `carrier_yes:${logId}` },
        { text: "Không, in luôn", callback_data: `carrier_no:${logId}` },
      ],
      [{ text: "Hủy", callback_data: `cancel:${logId}` }],
    ],
  };
}

export interface SingleCreatedResult {
  success: boolean;
  message?: string;
  requestId?: string;
  orderId?: string | number;
  kind?: "platform" | "admin";
  channel?: string;
  carrierCode?: string | null;
  sentToCarrier?: boolean;
  pickupType?: number;
}

// Kết quả tạo yêu cầu in 1 đơn: đơn sàn in nhãn (link hạn 3 ngày),
// đơn admin in qua Nhanh.vn khổ K80 (link trang in pickup của Nhanh,
// không hết hạn).
export function buildSingleCreatedText(
  result: SingleCreatedResult,
  targetEmail: string,
): string {
  if (!result.success) {
    return `Không tạo được yêu cầu in: ${result.message || "lỗi không rõ"}`;
  }
  const lines = ["Đã tạo yêu cầu in.", `Đơn: ${result.orderId ?? "không rõ"}`];
  if (result.kind === "admin") {
    lines.push(
      `In qua Nhanh.vn khổ K80.${result.sentToCarrier ? ` Đã gửi sang ĐVVC${result.carrierCode ? `, mã vận đơn ${result.carrierCode}` : ""}.` : " Không gửi sang ĐVVC."}`,
    );
  } else {
    lines.push(
      `Nhãn sàn${result.carrierCode ? `, mã vận đơn ${result.carrierCode}` : ""}.`,
      `Kiểu gửi: ${pickupTypeLabel(result.pickupType ?? 1)}.`,
    );
  }
  if (result.requestId) lines.push(`Mã yêu cầu: ${result.requestId}`);
  lines.push(`Máy in: ${targetEmail}`);
  lines.push(
    result.kind === "admin"
      ? "Mở web kho bằng tài khoản này để thấy popup rồi bấm In."
      : "Mở web kho bằng tài khoản này để thấy popup rồi bấm In. Link in có hạn 3 ngày.",
  );
  return lines.join("\n");
}

export interface CreatedResult {
  success: boolean;
  message?: string;
  requestId?: string;
  count?: number;
  shopeeCount?: number;
  tiktokCount?: number;
  channel?: string;
  failed?: Array<{ orderId: number | string; error?: string | null }>;
  warnings?: string[];
  filteredOutCount?: number;
  filterOn?: boolean;
  carrier?: string | null;
  untilDate?: string | null;
  pickupType?: number;
}

export function buildCreatedText(
  result: CreatedResult,
  targetEmail: string,
): string {
  if (!result.success) {
    return `Không tạo được yêu cầu in: ${result.message || "lỗi không rõ"}`;
  }
  const lines = [
    "Đã tạo yêu cầu in.",
    `Shopee: ${result.shopeeCount ?? 0} đơn, TikTok: ${result.tiktokCount ?? 0} đơn, tổng ${result.count ?? 0} đơn.`,
    `Mã yêu cầu: ${result.requestId || "không rõ"}`,
    `Máy in: ${targetEmail}`,
    "Mở web kho bằng tài khoản này để thấy popup rồi bấm In. Link in có hạn 3 ngày.",
  ];
  if (result.filterOn && (result.filteredOutCount ?? 0) > 0) {
    lines.splice(2, 0, `Đã lọc bỏ ${result.filteredOutCount} đơn đã có mã vận đơn.`);
  }
  if (result.carrier) {
    lines.splice(2, 0, `ĐVVC: ${result.carrier}`);
  }
  if (result.untilDate) {
    lines.splice(2, 0, `Đến hết ngày ${formatIsoDateVn(result.untilDate)}`);
  }
  if (result.channel === "shopee" || result.channel === "tiktok") {
    lines.splice(
      2,
      0,
      `Kênh: ${result.channel === "shopee" ? "Shopee" : "TikTok"}`,
    );
  }
  lines.splice(2, 0, `Kiểu gửi: ${pickupTypeLabel(result.pickupType ?? 1)}.`);
  if (result.channel === "both") {
    lines.splice(2, 0, "Thứ tự in: Shopee trước, TikTok sau.");
  }
  const failed = result.failed || [];
  if (failed.length > 0) {
    const shown = failed.slice(0, 10).map((f) => String(f.orderId)).join(", ");
    lines.push(
      `Đơn gửi lỗi (${failed.length} đơn): ${shown}${failed.length > 10 ? ` và ${failed.length - 10} đơn khác` : ""}`,
    );
  }
  for (const w of result.warnings || []) lines.push(`Lưu ý: ${w}`);
  return lines.join("\n");
}

export type CallbackKind = "confirm" | "cancel" | "carrier_yes" | "carrier_no" | "resend" | "codes" | "refresh" | "excel" | "setprinter";

export function parseCallbackData(
  data: string,
): { kind: CallbackKind; logId: string; pickupType: 1 | 2 | null } | null {
  const m = /^(confirm|cancel|carrier_yes|carrier_no|resend|codes|refresh|excel|setprinter):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[^:\s@]+@[^:\s@]+\.[^:\s@]+)(?::([12]))?$/.exec(
    data || "",
  );
  if (!m) return null;
  return {
    kind: m[1] as CallbackKind,
    // Với kind 'resend'/'codes'/'refresh'/'excel', logId mang id của
    // dòng print_requests (không phải id log lệnh) — bên gọi rẽ nhánh
    // trước khi tra bảng log. Với kind 'setprinter', logId mang id
    // user Auth (UUID) hoặc trực tiếp email (khi lấy từ danh sách
    // email đã từng nhận file in) — bên gọi tự phân biệt bằng "@".
    logId: m[2],
    // Chỉ nút Xác nhận mới mang kiểu gửi (:1 hãng tới lấy, :2 gửi
    // tại bưu cục); nút cũ chưa có hậu tố -> null, bên gọi mặc định 1.
    pickupType: m[1] === "confirm" && m[3] ? Number(m[3]) as 1 | 2 : null,
  };
}

export function buildCallbackData(
  kind: CallbackKind,
  logId: string,
  pickupType?: 1 | 2,
): string | null {
  const data = kind === "confirm" && pickupType ? `${kind}:${logId}:${pickupType}` : `${kind}:${logId}`;
  if (new TextEncoder().encode(data).length > CALLBACK_DATA_MAX_BYTES) return null;
  return data;
}

// --- Danh sách file in để gửi lại popup (/inlai) ---

export interface PrintRequestRow {
  id: string;
  channel: string | null;
  count: number | null;
  shopeeCount: number | null;
  tiktokCount: number | null;
  status: string | null;
  createdAt: string | null;
  expiresAt: string | null;
}

export function resendRowLabel(row: PrintRequestRow, index: number): string {
  const when = row.createdAt ? formatVnTime(row.createdAt) : "không rõ ngày";
  const ch =
    row.channel === "admin"
      ? "Admin"
      : row.channel === "shopee"
      ? "Shopee"
      : row.channel === "tiktok"
      ? "TikTok"
      : row.channel === "lazada"
      ? "Lazada"
      : "Cả 2 kênh";
  const n = row.count ?? (row.shopeeCount ?? 0) + (row.tiktokCount ?? 0);
  const st =
    row.status === "pending" ? "đang chờ" : row.status === "printed" ? "đã in" : row.status || "";
  const expired =
    row.expiresAt && Date.now() > new Date(row.expiresAt).getTime() ? " (hết hạn link)" : "";
  return `${index + 1}. ${when} — ${ch} ${n} đơn (${st})${expired}`;
}

// Nút Hủy chung cho các tin trả kết quả/thông tin: bấm thì xóa tin
// nhắn của bot. Callback "dismiss" (không kèm id) được xử lý riêng
// trong handleCallback, trước khi tra bảng log.
export const DISMISS_KEYBOARD: {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} = {
  inline_keyboard: [[{ text: "Hủy", callback_data: "dismiss" }]],
};

export function buildResendListText(
  rows: PrintRequestRow[],
  targetEmail: string,
  actionHint = "Bấm In lại ở file muốn gửi lại popup.",
): string {
  const lines = [`5 file in gần nhất cho ${targetEmail}:`];
  rows.forEach((r, i) => lines.push(resendRowLabel(r, i)));
  lines.push("", actionHint);
  return lines.join("\n");
}

export function buildResendKeyboard(rows: PrintRequestRow[]): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      ...rows.map((r, i) => [
        { text: `In lại #${i + 1}`, callback_data: `resend:${r.id}` },
      ]),
      [{ text: "Hủy", callback_data: "dismiss" }],
    ],
  };
}

// --- Mã vận đơn của 1 file in (/mavandon) ---
export function buildCodesListKeyboard(rows: PrintRequestRow[]): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      ...rows.map((r, i) => [
        { text: `Mã vận đơn #${i + 1}`, callback_data: `codes:${r.id}` },
      ]),
      [{ text: "Hủy", callback_data: "dismiss" }],
    ],
  };
}

// Bàn phím dưới tin liệt kê mã vận đơn: cập nhật lại từ Nhanh
// (cho các đơn trong file) rồi liệt kê lại; xuất file Excel mã vận
// đơn; Hủy thì xóa tin.
export function buildCodesKeyboard(requestId: string): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      [{ text: "Cập nhật webhook", callback_data: `refresh:${requestId}` }],
      [{ text: "Xuất Excel", callback_data: `excel:${requestId}` }],
      [{ text: "Hủy", callback_data: "dismiss" }],
    ],
  };
}

export interface TrackingItem {
  orderId: string;
  carrierName: string | null;
  carrierCode: string | null;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Liệt kê mã vận đơn: mã đơn + hãng + mã vận đơn (bọc <code> để
// bấm giữ là copy được); đơn chưa có mã thì ghi rõ "chưa có mã".
export function buildTrackingCodesText(label: string, items: TrackingItem[]): string {
  const lines = [`Mã vận đơn — ${label}:`];
  items.forEach((it, i) => {
    const carrier = it.carrierName ? escapeHtml(it.carrierName) : "—";
    const code = it.carrierCode
      ? `<code>${escapeHtml(it.carrierCode)}</code>`
      : "chưa có mã";
    lines.push(`${i + 1}. <code>${escapeHtml(it.orderId)}</code> — ${carrier} — ${code}`);
  });
  return lines.join("\n");
}

// Chia tin dài thành nhiều tin (giới hạn Telegram 4096 ký tự),
// cắt theo dòng; các tin sau mở đầu bằng "(tiếp theo)".
export function splitMessageText(text: string, maxChars = 3800): string[] {
  const lines = text.split("\n");
  const chunks: string[] = [];
  let cur = "";
  for (const line of lines) {
    const add = cur ? `\n${line}` : line;
    if (cur && cur.length + add.length > maxChars) {
      chunks.push(cur);
      cur = `(tiếp theo)\n${line}`;
    } else {
      cur += add;
    }
  }
  if (cur) chunks.push(cur);
  return chunks.length > 0 ? chunks : [text];
}

// Tên file Excel mã vận đơn từ nhãn (kênh + ngày, vd "Shopee —
// 14:30 05/12"): chỉ giữ chữ/số, còn lại thành "-", gọn lại.
export function buildTrackingExcelFilename(label: string): string {
  const slug = String(label || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `ma-van-don${slug ? `-${slug}` : ""}.xlsx`;
}

// Dữ liệu sheet Excel mã vận đơn (mảng các dòng, dòng đầu là tiêu
// đề): cùng thứ tự đơn như tin nhắn chữ; đơn chưa có mã ghi
// "chưa có mã". index.ts chỉ việc đưa mảng này vào SheetJS để ra
// file .xlsx — logic.ts giữ nguyên tắc không import gì để test
// offline được.
export function buildTrackingSheetRows(
  label: string,
  items: TrackingItem[],
): { filename: string; rows: Array<Array<string | number>> } {
  const rows: Array<Array<string | number>> = [
    ["STT", "Mã đơn", "Hãng vận chuyển", "Mã vận đơn"],
  ];
  (items || []).forEach((it, i) => {
    rows.push([
      i + 1,
      String(it.orderId || ""),
      it.carrierName ? String(it.carrierName) : "—",
      it.carrierCode ? String(it.carrierCode) : "chưa có mã",
    ]);
  });
  return { filename: buildTrackingExcelFilename(label), rows };
}

// Nhãn vai trò (tiếng Anh, đồng bộ roleLabel bên web) cho danh sách chọn tài khoản (/setting).
export function warehouseRoleLabel(role: string | null | undefined): string {
  switch (String(role || "").trim().toLowerCase()) {
    case "owner":
      return "Owner";
    case "manager":
      return "Manager";
    case "super_admin":
      return "Super Admin";
    case "admin":
      return "Admin";
    case "user":
      return "Staff";
    default:
      return String(role || "").trim() || "User";
  }
}

export interface PrinterUserEntry {
  // key: id user Auth (UUID) để tra email phía server, hoặc trực
  // tiếp email khi danh sách lấy từ email đã từng nhận file in.
  key: string;
  email: string;
  role: string | null;
}

// callback_data cho nút chọn tài khoản máy in; null khi vượt quá
// giới hạn 64 byte của Telegram (email quá dài) — bên gọi bỏ nút đó.
export function buildSettingPickerCallbackData(key: string): string | null {
  const data = `setprinter:${key}`;
  if (new TextEncoder().encode(data).length > CALLBACK_DATA_MAX_BYTES) return null;
  return data;
}

// Bàn phím chọn tài khoản nhận file in (/setting không kèm email):
// 1 nút / tài khoản, bấm là đặt làm email máy in mặc định.
// currentEmail (nếu có) được đánh dấu ✓ ở nút tương ứng.
export function buildSettingPickerKeyboard(
  entries: PrinterUserEntry[],
  currentEmail?: string | null,
): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  const rows: Array<Array<{ text: string; callback_data: string }>> = [];
  const current = String(currentEmail || "").trim().toLowerCase();
  for (const e of entries || []) {
    const email = String(e.email || "").trim();
    if (!email || !isValidEmail(email.toLowerCase())) continue;
    const cb = buildSettingPickerCallbackData(String(e.key || "").trim());
    if (!cb) continue;
    rows.push([
      {
        text: `${email} (${warehouseRoleLabel(e.role)})${email.toLowerCase() === current ? " ✓" : ""}`,
        callback_data: cb,
      },
    ]);
  }
  rows.push([{ text: "Hủy", callback_data: "dismiss" }]);
  return { inline_keyboard: rows };
}
