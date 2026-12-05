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
  error: string | null;
}

// Phân tích tham số sau lệnh /in, /inshopee, /intiktok: tối đa 1 giới
// hạn (số nguyên dương) + tối đa 1 email, theo thứ tự nào cũng được.
// Ví dụ: [50] -> limit 50; [30, a@b.com] -> limit 30 + email;
// [a@b.com, 25] -> email + limit 25. Sai thì trả error để bot nhắn lại.
export function parsePrintArgs(args: string[]): PrintArgs {
  let limit: number | null = null;
  let email: string | null = null;
  for (const raw of args) {
    const arg = (raw || "").trim();
    if (!arg) continue;
    if (isValidEmail(arg.toLowerCase())) {
      if (email) {
        return { limit, email, error: "Chỉ nhập 1 email. Ví dụ: /inshopee 50 abc@gmail.com" };
      }
      email = arg.toLowerCase();
      continue;
    }
    if (/^\d+$/.test(arg)) {
      const n = Number(arg);
      if (n <= 0) {
        return { limit, email, error: "Giới hạn phải là số nguyên dương. Ví dụ: /inshopee 50" };
      }
      if (limit !== null) {
        return { limit, email, error: "Chỉ nhập 1 giới hạn. Ví dụ: /inshopee 50" };
      }
      limit = n;
      continue;
    }
    return {
      limit,
      email,
      error: `Không hiểu "${arg}". Dùng: /inshopee [giới hạn] [email]. Ví dụ: /inshopee 50`,
    };
  }
  return { limit, email, error: null };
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
    "Lệnh dùng được:",
    "/in [giới hạn] [email] — xem số đơn đủ hàng rồi xác nhận gửi + in",
    "/inshopee [giới hạn] [email] — chỉ in đơn Shopee Đã xác nhận",
    "/intiktok [giới hạn] [email] — chỉ in đơn TikTok Chờ khách xác nhận",
    "Ví dụ: /inshopee 50 — chỉ in 50 đơn Shopee cũ nhất. Không ghi giới hạn thì in tất cả.",
  ];
  if (role === "admin") {
    lines.push(
      "",
      "Lệnh admin:",
      "/adduser <id> — thêm người được dùng bot",
      "/removeuser <id> — xóa người dùng",
      "/listusers — xem danh sách người dùng",
      "/lichsu — xem 20 lệnh gần nhất",
      "/setting <email> — đặt email máy in mặc định (không kèm email thì xem email hiện tại)",
      "/setnhom — gửi trong nhóm để cho phép bot hoạt động trong nhóm đó",
    );
  }
  return lines.join("\n");
}

export function buildHelpText(role: Role): string {
  const lines = [
    "Lệnh dùng được:",
    "/in [giới hạn] [email] — xem số đơn đủ hàng rồi xác nhận gửi + in",
    "/inshopee [giới hạn] [email] — chỉ in đơn Shopee Đã xác nhận",
    "/intiktok [giới hạn] [email] — chỉ in đơn TikTok Chờ khách xác nhận",
    "Ví dụ: /inshopee 50 — chỉ in 50 đơn Shopee cũ nhất. Không ghi giới hạn thì in tất cả.",
  ];
  if (role === "admin") {
    lines.push(
      "",
      "Lệnh admin:",
      "/adduser <id> — thêm người được dùng bot",
      "/removeuser <id> — xóa người dùng",
      "/listusers — xem danh sách người dùng",
      "/lichsu — xem 20 lệnh gần nhất",
      "/setting <email> — đặt email máy in mặc định (không kèm email thì xem email hiện tại)",
      "/setnhom — gửi trong nhóm để cho phép bot hoạt động trong nhóm đó",
    );
  }
  return lines.join("\n");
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
  lines.push(`Máy in: ${targetEmail}`);
  for (const w of warnings || []) lines.push(`Lưu ý: ${w}`);
  lines.push("", "Bấm Xác nhận để gửi đơn sang sàn và tạo yêu cầu in.");
  return lines.join("\n");
}

export function buildConfirmKeyboard(logId: string): {
  inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
} {
  return {
    inline_keyboard: [
      [
        { text: "Xác nhận gửi + in", callback_data: `confirm:${logId}` },
        { text: "Hủy", callback_data: `cancel:${logId}` },
      ],
    ],
  };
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
  if (result.channel === "shopee" || result.channel === "tiktok") {
    lines.splice(
      2,
      0,
      `Kênh: ${result.channel === "shopee" ? "Shopee" : "TikTok"}`,
    );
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

export function parseCallbackData(
  data: string,
): { kind: "confirm" | "cancel"; logId: string } | null {
  const m = /^(confirm|cancel):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(
    data || "",
  );
  if (!m) return null;
  return { kind: m[1] as "confirm" | "cancel", logId: m[2] };
}

export function buildCallbackData(
  kind: "confirm" | "cancel",
  logId: string,
): string | null {
  const data = `${kind}:${logId}`;
  if (new TextEncoder().encode(data).length > CALLBACK_DATA_MAX_BYTES) return null;
  return data;
}
