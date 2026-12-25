// Kênh acc phụ thử nghiệm (zca-js listener) dùng chung bộ não zalo-notify.
//
// Listener là tai/miệng: nó gửi tin đã nghe được vào action
// "personal_message", server map danh tính cá nhân -> danh tính
// bot-platform, chạy đúng dispatcher webhook hiện tại, nhưng mọi
// sendZalo/sendZaloFile trong request đó bị thu vào response để
// listener gửi trả lời bằng acc phụ. Bot chính thức không gửi gì
// cho các tin này và vẫn chạy chính như cũ.
//
// Thu câu trả lời dùng AsyncLocalStorage (node:async_hooks, Deno hỗ
// trợ) nên nhiều request đồng thời không lẫn câu trả lời của nhau.

import { AsyncLocalStorage } from "node:async_hooks";

export type CapturedReply =
  | { type: "text"; chatId: string; text: string }
  | { type: "file"; chatId: string; filename: string; caption: string; base64: string };

type CaptureStore = { replies: CapturedReply[]; interject: boolean };

const captureAls = new AsyncLocalStorage<CaptureStore>();

export async function runWithReplyCapture<T>(
  fn: () => Promise<T>,
  opts: { interject?: boolean } = {},
): Promise<{ result: T; replies: CapturedReply[] }> {
  const store: CaptureStore = { replies: [], interject: opts.interject === true };
  const result = await captureAls.run(store, fn);
  return { result, replies: store.replies };
}

// QA log đánh dấu câu bot tự chen vào nhóm (không ai tag).
export function isInterjectCaptureActive(): boolean {
  return captureAls.getStore()?.interject === true;
}

export function isReplyCaptureActive(): boolean {
  return captureAls.getStore() !== undefined;
}

export function captureReplyText(chatId: string, text: string): boolean {
  const store = captureAls.getStore();
  if (!store) return false;
  store.replies.push({ type: "text", chatId: String(chatId), text: String(text) });
  return true;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function captureReplyFile(
  chatId: string,
  filename: string,
  bytes: Uint8Array,
  caption = "",
): boolean {
  const store = captureAls.getStore();
  if (!store) return false;
  store.replies.push({
    type: "file",
    chatId: String(chatId),
    filename: String(filename),
    caption: String(caption || ""),
    base64: bytesToBase64(bytes),
  });
  return true;
}

// So sánh khóa không lộ thời gian theo vị trí ký tự khác nhau.
export function timingSafeEqualStr(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(String(a || ""));
  const eb = new TextEncoder().encode(String(b || ""));
  let diff = ea.length ^ eb.length;
  const len = Math.max(ea.length, eb.length);
  for (let i = 0; i < len; i++) diff |= (ea[i] || 0) ^ (eb[i] || 0);
  return diff === 0 && ea.length > 0;
}

export type PersonalChannelConfig = {
  enabled: boolean;
  userMap: Record<string, string>;
  groupMap: Record<string, string>;
  // Tự chen vào nhóm khi câu hỏi kho hỏi chung/không rõ hỏi ai.
  interjectEnabled: boolean;
  interjectPerHour: number; // tối đa lần chen mỗi nhóm mỗi giờ
};

const cleanMap = (v: any): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, val] of Object.entries(v).slice(0, 200)) {
    const key = String(k).trim().slice(0, 128);
    const value = String(val ?? "").trim().slice(0, 128);
    if (key && value) out[key] = value;
  }
  return out;
};

export function sanitizePersonalChannelConfig(raw: unknown): PersonalChannelConfig {
  let v: any = raw;
  if (typeof v === "string") {
    try { v = JSON.parse(v || "{}"); } catch { v = {}; }
  }
  if (!v || typeof v !== "object") v = {};
  const perHour = Math.floor(Number(v.interjectPerHour));
  return {
    enabled: v.enabled === true,
    userMap: cleanMap(v.userMap),
    groupMap: cleanMap(v.groupMap),
    // Cấu hình cũ chưa có trường này: mặc định bật theo logic Vinh
    // duyệt 25/12, tắt riêng được trong Admin mà không tắt kênh.
    interjectEnabled: v.interjectEnabled !== false,
    interjectPerHour: Number.isFinite(perHour) ? Math.min(20, Math.max(0, perHour)) : 3,
  };
}

export type PersonalMessagePayload = {
  channel?: string; // "dm" | "group"
  personalUid?: string;
  threadId?: string;
  senderName?: string;
  text?: string;
  msgId?: string;
  ts?: number | string;
  selfName?: string;
  confirmCandidate?: boolean;
  interjectCandidate?: boolean;
  quote?: {
    text?: string;
    authorName?: string;
    authorPersonalUid?: string;
    authorIsSelf?: boolean;
    msgId?: string;
  } | null;
};

export type PersonalMapResult =
  | { ok: true; body: Record<string, any> }
  | { ok: false; status: number; error: string };

// Map một tin listener nghe được thành body webhook tổng hợp để
// dispatcher hiện tại xử lý y như tin bot chính thức nhận được.
// Chưa map người/nhóm thì từ chối (fail-closed), không đoán danh tính.
export function buildPersonalWebhookBody(
  cfg: PersonalChannelConfig,
  payload: PersonalMessagePayload,
  officialBotId = "",
): PersonalMapResult {
  if (!cfg.enabled) return { ok: false, status: 403, error: "personal_channel_disabled" };
  const personalUid = String(payload?.personalUid || "").trim();
  const threadId = String(payload?.threadId || "").trim();
  const text0 = String(payload?.text || "").trim().slice(0, 4000);
  if (!personalUid || !threadId || !text0) {
    return { ok: false, status: 400, error: "missing_fields" };
  }
  const fromId = cfg.userMap[personalUid];
  if (!fromId) return { ok: false, status: 403, error: "user_not_mapped" };

  const isGroup = payload?.channel === "group";
  let chatId = "";
  if (isGroup) {
    chatId = cfg.groupMap[threadId] || "";
    if (!chatId) return { ok: false, status: 403, error: "group_not_mapped" };
  } else {
    // DM: khóa hội thoại riêng cho kênh cá nhân, không đụng chat DM
    // của bot chính thức; pending xác nhận trong cùng DM vẫn khớp nhau.
    chatId = `personal-dm:${fromId}`;
  }

  // Bỏ tag acc phụ ở đầu câu, gắn tag bot chính thức để parser lệnh
  // cứng/mention hiện tại hiểu đúng như tin đã tag bot.
  let text = text0;
  const selfName = String(payload?.selfName || "").trim();
  if (selfName) {
    const esc = selfName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    text = text.replace(new RegExp(`^@${esc}\\s*`, "iu"), "").trim();
  }
  if (!/@Bot WMS Announcement/i.test(text)) text = `@Bot WMS Announcement ${text}`.trim();

  const q = payload?.quote;
  const quotedText = String(q?.text || "").trim().slice(0, 2000);
  const quoteAuthorId = q?.authorIsSelf
    ? String(officialBotId || "personal-self")
    : (q?.authorPersonalUid ? (cfg.userMap[String(q.authorPersonalUid)] || "") : "");

  const tsNum = Number(payload?.ts || 0);
  const dateSec = tsNum > 1e12 ? Math.floor(tsNum / 1000)
    : tsNum > 0 ? Math.floor(tsNum)
    : Math.floor(Date.now() / 1000);

  return {
    ok: true,
    body: {
      action: "webhook",
      source: "personal_listener",
      personal_confirm_candidate: payload?.confirmCandidate === true,
      message: {
        message_id: `personal:${threadId}:${String(payload?.msgId || "")}`,
        date: dateSec,
        message_type: "text",
        text,
        from: { id: String(fromId), display_name: String(payload?.senderName || "").trim().slice(0, 128) },
        chat: { id: chatId, chat_type: isGroup ? "GROUP" : "PRIVATE", title: "" },
        ...(quotedText || q?.msgId
          ? {
            quoted_message: {
              text: quotedText,
              ...(q?.msgId ? { message_id: `personal:${threadId}:${String(q.msgId)}` } : {}),
              from: {
                id: quoteAuthorId,
                display_name: String(q?.authorName || "").trim().slice(0, 128),
              },
            },
          }
          : {}),
      },
    },
  };
}

// ---- Tự chen vào nhóm -------------------------------------------------
// Listener lọc sơ bộ rồi gửi cờ interjectCandidate; server phân loại
// chặt lại tại đây. Chỉ chen khi đủ 3 điều kiện: câu hỏi thật + hỏi
// về kho/đơn/hàng bot tra được + không rõ đang hỏi ai/hỏi chung.
// Hỏi đích danh người khác, chat thường, đùa, mơ hồ: im. Thà sót
// hơn spam nên mọi dấu hiệu đều phải rõ.

const stripMarks = (s: string) =>
  String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

const QUESTION_RE =
  /\?|\b(khong|chua|dau|nao|bao nhieu|sao|the nao|ai biet|co ai|moi nguoi|duoc khong|con khong|het chua|xong chua|di chua|ve chua)\b/;
const WAREHOUSE_RE =
  /\b(ma|mau|don|hang|ton|size|dong goi|dong chua|van don|bbbg|hoan|tra hang|xuong|shopee|tiktok|nhanh|netpost|spx|ghn|ghtk|in don|gui don|thieu hang|du hang|con hang|het hang|gay size|kiem tra|check)\b|\b\d{3,}\b.*\b(size|con|het|ton)\b|\b(size|con|het|ton)\b.*\b\d{3,}\b/;
// Doanh số/tiền/lương: nhạy cảm, chỉ hỏi trực tiếp bot, không tự chen.
const SENSITIVE_RE = /\b(doanh so|doanh thu|tien|luong|gia von|loi nhuan)\b/;
// Gọi đích danh ở đầu câu: "chị Thủy ơi...", "anh Long, ..." (bản có
// dấu và không dấu). Tag/reply người khác listener đã chặn trước.
const DIRECTED_RE =
  /^\s*(anh|chi|chị|em|ban|bạn|co|cô|chu|chú)\s+[\p{L}]{2,}(?:\s+[\p{L}]{2,})?\s*(oi|ơi|,|:)/iu;
const GREETING_RE =
  /^\s*(hi|hello|chao|alo|cam on|thanks|ok|oke|haha|hi hi|vang|da)\b/;

export type InterjectVerdict = { interject: boolean; reason: string };

export function classifyInterject(
  cfg: PersonalChannelConfig,
  payload: PersonalMessagePayload,
): InterjectVerdict {
  if (!cfg.interjectEnabled) return { interject: false, reason: "interject_disabled" };
  if (payload?.channel !== "group") return { interject: false, reason: "not_group" };
  const raw = String(payload?.text || "").trim();
  if (raw.length < 8 || raw.length > 500) return { interject: false, reason: "length" };
  // Tag người khác trong câu (tag bot/acc phụ đã đi đường thường).
  if (/@(?!Bot WMS Announcement)/i.test(raw)) return { interject: false, reason: "directed_mention" };
  // Reply tin người khác: đang nói chuyện với người đó, nhường hẳn.
  const q = payload?.quote;
  if (q && !q.authorIsSelf && (q.text || q.msgId)) {
    return { interject: false, reason: "directed_reply" };
  }
  if (DIRECTED_RE.test(raw)) return { interject: false, reason: "directed_name" };
  const t = stripMarks(raw);
  if (GREETING_RE.test(t)) return { interject: false, reason: "greeting" };
  if (SENSITIVE_RE.test(t)) return { interject: false, reason: "sensitive" };
  if (!QUESTION_RE.test(t)) return { interject: false, reason: "not_question" };
  if (!WAREHOUSE_RE.test(t)) return { interject: false, reason: "not_warehouse" };
  return { interject: true, reason: "warehouse_question_general" };
}

// Sổ lần chen theo nhóm (lưu bot_kv phía server): { chatId: [ts...] }.
export type InterjectLedger = Record<string, number[]>;

export function sanitizeInterjectLedger(raw: unknown): InterjectLedger {
  let v: any = raw;
  if (typeof v === "string") { try { v = JSON.parse(v || "{}"); } catch { v = {}; } }
  const out: InterjectLedger = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, arr] of Object.entries(v).slice(0, 100)) {
    if (!Array.isArray(arr)) continue;
    out[String(k).slice(0, 128)] = arr.map(Number).filter((n) => Number.isFinite(n) && n > 0).slice(-50);
  }
  return out;
}

// Kiểm tra + ghi một lần chen. Vượt giới hạn giờ thì không ghi.
export function claimInterjectSlot(
  ledger: InterjectLedger,
  chatId: string,
  perHour: number,
  now = Date.now(),
): { allowed: boolean; ledger: InterjectLedger } {
  const cutoff = now - 60 * 60 * 1000;
  const next: InterjectLedger = {};
  for (const [k, arr] of Object.entries(ledger)) {
    const kept = arr.filter((t) => t > cutoff);
    if (kept.length) next[k] = kept;
  }
  const mine = next[chatId] || [];
  if (perHour <= 0 || mine.length >= perHour) return { allowed: false, ledger: next };
  next[chatId] = [...mine, now];
  return { allowed: true, ledger: next };
}
