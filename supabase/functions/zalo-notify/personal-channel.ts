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

type CaptureStore = { replies: CapturedReply[] };

const captureAls = new AsyncLocalStorage<CaptureStore>();

export async function runWithReplyCapture<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; replies: CapturedReply[] }> {
  const store: CaptureStore = { replies: [] };
  const result = await captureAls.run(store, fn);
  return { result, replies: store.replies };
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
  return {
    enabled: v.enabled === true,
    userMap: cleanMap(v.userMap),
    groupMap: cleanMap(v.groupMap),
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
