// Pending order-action confirmations for the Zalo bot.
//
// Anyone may request an action. The request only becomes an execution when
// the bot owner / an allowed user gives a clear affirmation in the same chat
// before the five-minute expiry. Silence never executes anything.
//
// The store intentionally remains the existing bot KV value
// (zalo_pending_action), but its shape is now a list so one request cannot
// overwrite another. The parser also accepts the old single-object shape so
// a request created just before deploy still expires/confirm correctly.

export const PENDING_ACTION_TTL_MS = 5 * 60 * 1000;

export type PendingActionItem = {
  id: string;
  code: string;
  chatId: string;
  fromId: string;
  actorName?: string;
  requesterId: string;
  requesterName?: string;
  action: Record<string, any>;
  aliases: string[];
  label: string;
  promptMessageId?: string;
  promptText?: string;
  promptSentAt?: number;
  at: number;
  expiresAt: number;
};

export type PendingReplyDecision = {
  kind: "confirm" | "reject" | "reject_all" | "ambiguous" | "none";
  item?: PendingActionItem;
  candidates: PendingActionItem[];
  reason?: string;
};

const stripBotMention = (text: string) =>
  String(text || "").replace(/@Bot WMS Announcement/gi, " ").trim();

export function normalizePendingText(text: string): string {
  return ` ${stripBotMention(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

const asItem = (raw: any): PendingActionItem | null => {
  if (!raw || typeof raw !== "object" || !raw.action || typeof raw.action !== "object") return null;
  const at = Number(raw.at || 0);
  if (!at) return null;
  const requesterId = String(raw.requesterId || raw.fromId || "");
  const action = raw.action;
  const aliases = [
    ...(Array.isArray(raw.aliases) ? raw.aliases : []),
    action.orderId,
    action.ecomOrderId,
    action.carrierCode,
    raw.code,
  ].map((x) => String(x || "").trim()).filter(Boolean);
  return {
    id: String(raw.id || raw.code || `${at}-${requesterId}-${action.type || "action"}-${action.orderId || action.channel || ""}`),
    code: String(raw.code || ""),
    chatId: String(raw.chatId || ""),
    fromId: requesterId,
    actorName: String(raw.actorName || raw.requesterName || ""),
    requesterId,
    requesterName: String(raw.requesterName || raw.actorName || ""),
    action,
    aliases: [...new Set(aliases)],
    label: String(raw.label || describePendingAction({ action } as PendingActionItem)),
    promptMessageId: String(raw.promptMessageId || ""),
    promptText: String(raw.promptText || ""),
    promptSentAt: Number(raw.promptSentAt || 0),
    at,
    expiresAt: Number(raw.expiresAt || at + PENDING_ACTION_TTL_MS),
  };
};

export function parsePendingActions(raw: unknown): PendingActionItem[] {
  let value: any = raw;
  if (typeof raw === "string") {
    if (!raw.trim() || raw.trim() === "null") return [];
    try { value = JSON.parse(raw); } catch { return []; }
  }
  const list = Array.isArray(value) ? value : Array.isArray(value?.items) ? value.items : value ? [value] : [];
  return list.map(asItem).filter(Boolean) as PendingActionItem[];
}

export function splitPendingActions(raw: unknown, now = Date.now()) {
  const all = parsePendingActions(raw);
  return {
    alive: all.filter((x) => now <= x.expiresAt),
    expired: all.filter((x) => now > x.expiresAt),
  };
}

export function serializePendingActions(items: PendingActionItem[], now = Date.now()): string {
  const alive = items.filter((x) => now <= x.expiresAt);
  return JSON.stringify(alive);
}

export function pendingActionKey(item: Pick<PendingActionItem, "chatId" | "action">): string {
  const a = item.action || {};
  // logId is bookkeeping for one preview, not part of the requested effect.
  const { logId: _logId, ...effect } = a;
  return `${item.chatId}|${JSON.stringify(effect, Object.keys(effect).sort())}`;
}

export function addPendingAction(
  items: PendingActionItem[],
  item: PendingActionItem,
  now = Date.now(),
): { items: PendingActionItem[]; item: PendingActionItem; duplicate: boolean } {
  const alive = items.filter((x) => now <= x.expiresAt);
  const duplicate = alive.find((x) => pendingActionKey(x) === pendingActionKey(item));
  if (duplicate) return { items: alive, item: duplicate, duplicate: true };
  return { items: [...alive, item].slice(-50), item, duplicate: false };
}

export function removePendingAction(items: PendingActionItem[], id: string, now = Date.now()) {
  return items.filter((x) => x.id !== id && now <= x.expiresAt);
}

export function describePendingAction(item: Pick<PendingActionItem, "action" | "label" | "code">): string {
  if (item.label) return item.code ? `${item.label} (${item.code})` : item.label;
  const a = item.action || {};
  const order = a.orderId ? ` đơn ${a.orderId}` : "";
  const channel = a.channel === "shopee" ? " Shopee" : a.channel === "tiktok" ? " TikTok" : "";
  const base =
    a.type === "cancel_order" ? `hủy${order}` :
    a.type === "print_request" ? `in${channel}${order}` :
    a.type === "send_order" ? `gửi${order} sang hãng` :
    a.type === "edit_note" ? `sửa ghi chú nội bộ${order}` :
    a.type === "edit_description" ? `sửa mô tả${order}` :
    a.type === "edit_status" ? `đổi trạng thái${order}` :
    a.type === "edit_money" ? `sửa tiền/COD${order}` :
    `thao tác${order}`;
  return item.code ? `${base} (${item.code})` : base;
}


export type ReplyContext = {
  isReply: boolean;
  messageId: string;
  quotedText: string;
  authorId: string;
  authorName: string;
};

const firstString = (...values: any[]) => {
  for (const value of values) {
    if (value !== undefined && value !== null && String(value).trim()) return String(value).trim();
  }
  return "";
};

export function extractSentMessageId(result: any): string {
  return firstString(
    result?.result?.message_id,
    result?.result?.messageId,
    result?.result?.id,
    result?.message_id,
    result?.messageId,
    result?.data?.message_id,
    result?.data?.messageId,
    result?.data?.id,
    result?.id,
  );
}

// Zalo Bot Platform does not document reply/quote fields in the webhook.
// Parse every plausible variant defensively; callers fall back to the
// pending prompt in the same chat when Zalo strips all of them.
export function extractReplyContext(msg: any, body: any): ReplyContext {
  const fields = ["reply_to_message","quoted_message","quote","reference","reply","quoted","reply_to","parent_message","referenced_message","reply_message"];
  let quoted: any = null;
  for (const src of [msg, body]) {
    for (const field of fields) {
      const value = src?.[field];
      if (value && typeof value === "object" && Object.keys(value).length) { quoted = value?.message && typeof value.message === "object" ? value.message : value; break; }
      if (typeof value === "string" && value.trim()) { quoted = { text: value }; break; }
    }
    if (quoted) break;
  }
  const messageId = firstString(
    msg?.reply_to_message_id, msg?.quoted_message_id, msg?.parent_message_id,
    msg?.reply_message_id, msg?.reference_message_id, msg?.quoted_id, msg?.reply_id,
    body?.reply_to_message_id, body?.quoted_message_id, body?.parent_message_id,
    body?.reply_message_id, body?.reference_message_id, body?.quoted_id, body?.reply_id,
    quoted?.message_id, quoted?.messageId, quoted?.msg_id, quoted?.id,
  );
  const quotedText = firstString(
    quoted?.text, quoted?.caption, quoted?.content, quoted?.body,
    quoted?.message?.text, quoted?.message?.caption,
    msg?.quoted_text, msg?.quote_text, body?.quoted_text, body?.quote_text,
  );
  const author = quoted?.from || quoted?.author || quoted?.sender || quoted?.user || {};
  const authorId = firstString(author?.id, quoted?.from_id, quoted?.author_id, quoted?.sender_id);
  const authorName = firstString(author?.display_name, author?.name, quoted?.from_name, quoted?.author_name);
  return { isReply: !!(quoted || messageId || quotedText), messageId, quotedText, authorId, authorName };
}

export function formatPendingConfirmPrompt(item: Pick<PendingActionItem, "label" | "code" | "requesterName" | "actorName">): string {
  const requester = String(item.requesterName || item.actorName || "").trim();
  const ofRequester = requester ? ` của ${requester}` : "";
  return `Em xác nhận ${item.label || "thao tác này"}${ofRequester} nhé ạ? Chờ chủ bot/người được cấp quyền trả lời xác nhận tự nhiên trong 5 phút (ví dụ “oke làm đi em nhé”); không xác nhận thì không thực hiện, hết hạn tự hủy yêu cầu. Mã yêu cầu ${item.code}.`;
}

const ACTION_KEYWORDS: Record<string, RegExp> = {
  cancel_order: /\b(huy|cancel)\b/,
  print_request: /\b(in|print)\b/,
  send_order: /\b(gui hang|gui sang hang|gui dvvc|send)\b/,
  edit_note: /\b(ghi chu|note)\b/,
  edit_description: /\b(mo ta|description)\b/,
  edit_status: /\b(trang thai|status)\b/,
  edit_money: /\b(cod|tien|thu ho)\b/,
};

function explicitSelectors(text: string, items: PendingActionItem[], selectorText = text) {
  const t = normalizePendingText(selectorText);
  const rawTokens = new Set(stripBotMention(selectorText).toUpperCase().split(/[^A-Z0-9._-]+/).filter(Boolean));
  let candidates = [...items];
  let usedSelector = false;

  const codeMatches = candidates.filter((x) => x.code && rawTokens.has(x.code.toUpperCase()));
  if (codeMatches.length) { candidates = codeMatches; usedSelector = true; }

  const aliasMatches = candidates.filter((x) =>
    x.aliases.some((alias) => alias && alias.toUpperCase() !== x.code.toUpperCase() && rawTokens.has(alias.toUpperCase())),
  );
  if (aliasMatches.length) { candidates = aliasMatches; usedSelector = true; }

  const types = Object.entries(ACTION_KEYWORDS)
    .filter(([, re]) => re.test(t))
    .map(([type]) => type);
  // "gửi tại bưu cục" is part of a print request, not send-to-carrier.
  const filteredTypes = types.filter((type) => !(type === "send_order" && /\bgui tai buu cuc\b/.test(t)));
  if (filteredTypes.length) {
    const byType = candidates.filter((x) => filteredTypes.includes(String(x.action?.type || "")));
    if (byType.length) { candidates = byType; usedSelector = true; }
    else if (usedSelector) candidates = [];
  }

  const channel = /\bshopee\b/.test(t) ? "shopee" : /\btiktok\b/.test(t) ? "tiktok" : "";
  if (channel) {
    const byChannel = candidates.filter((x) => String(x.action?.channel || "") === channel);
    if (byChannel.length) { candidates = byChannel; usedSelector = true; }
    else if (usedSelector) candidates = [];
  }
  return { candidates, usedSelector };
}

function isQuestion(text: string, t: string): boolean {
  if (/^(khong|chua)$/.test(t.trim())) return false;
  if (/\?/.test(text)) return true;
  if (/\b(xac nhan|xacnhan|dong y|duyet|chot)\b/.test(t)) return false;
  return /\b(chua|khong|duoc khong|phai khong|sao|the nao|bao gio)\s*$/.test(t.trim()) ||
    /\b(co|duoc|oke|ok|huy|in|gui|sua)\b[^.]{0,20}\b(chua|khong)\s*$/.test(t.trim());
}

function isRejectText(t: string, candidates: PendingActionItem[]): boolean {
  const s = t.trim();
  if (/^(huy|bo|thoi|khoan|dung|khong|chua|no|stop|cancel)$/.test(s)) return true;
  if (/\b(huy|bo) (thao tac|yeu cau|lenh)( nay| do)?\b/.test(s)) return true;
  if (/\b(thoi|khoan|dung lai|de sau|chua lam|dung lam|khong lam|khong thuc hien|khong dong y|khong duyet|khong chot)\b/.test(s)) return true;
  if (/\bkhong (huy|in|gui|sua|doi|cap nhat)\b/.test(s)) return true;
  if (/\b(dung|khoan) (huy|in|gui|sua|doi|cap nhat)\b/.test(s)) return true;
  // Bare "hủy" is the legacy withdraw command. "hủy đi/nhé/luôn" is only an
  // affirmation when the selected pending action itself is a cancellation;
  // for print/edit/send it means withdraw that pending request.
  if (/^huy( di| nhe| luon| em| a)?$/.test(s) && !candidates.some((x) => x.action?.type === "cancel_order")) return true;
  return false;
}

function isAffirmationText(t: string): boolean {
  const s = t.trim();
  if (!s) return false;
  // A fresh request ("hủy đơn X giúp em") is not confirmation of an older
  // pending request unless it also carries an explicit approval word.
  const explicitApproval = /\b(xac nhan|xacnhan|dong y|duyet|chot|oke|ok|oki|yes|vang|da)\b/.test(s);
  if (/\bgiup\b/.test(s) && !explicitApproval) return false;
  if (/\b(nhung|neu|hay la|hoac)\b/.test(s) && !/\b(xac nhan|xacnhan|dong y|duyet|chot)\b/.test(s)) return false;
  if (/^(oke|ok|oki|u|uh|ua|vang|da|yes|yep|roi|duoc)( em| a| nhe| roi| luon)?$/.test(s)) return true;
  if (/\b(xac nhan|xacnhan|dong y|duyet|chot)\b/.test(s)) return true;
  if (/^(oke|ok|oki|u|uh|ua|vang|da|yes|yep)\b/.test(s) && s.split(/\s+/).length <= 8) return true;
  if (/\b(lam di|lam luon|cu lam|tien hanh|thuc hien|trien khai)\b/.test(s)) return true;
  if (/^(huy|in|gui|sua|doi|cap nhat)( di| nhe| luon| em| a| hang| sang hang| dvvc| ghi chu| trang thai| cod| tien)*( di| nhe| luon| em| a)?$/.test(s)) return true;
  if (/\b(huy|in|gui|sua|doi|cap nhat)\b.*\b(di|nhe|luon)\b/.test(s) && s.split(/\s+/).length <= 8) return true;
  if (/^duoc( em| a| nhe| roi| luon)?$/.test(s)) return true;
  return false;
}

export function classifyPendingReply(
  text: string,
  items: PendingActionItem[],
  replyContext?: Partial<ReplyContext>,
): PendingReplyDecision {
  if (!items.length) return { kind: "none", candidates: [] };
  const t = normalizePendingText(text);
  const s = t.trim();
  if (!s || isQuestion(text, t)) return { kind: "none", candidates: items };

  const selectorText = [text, replyContext?.quotedText || ""].filter(Boolean).join(" ");
  let { candidates, usedSelector } = explicitSelectors(text, items, selectorText);
  // A reply to the exact bot prompt wins over every textual selector.
  if (replyContext?.messageId) {
    const byPrompt = items.filter((x) => x.promptMessageId && String(x.promptMessageId) === String(replyContext.messageId));
    if (byPrompt.length) { candidates = byPrompt; usedSelector = true; }
  }
  const rejectAll = /\b(huy|bo) (het|tat ca)\b/.test(s) || /\bkhong lam (het|tat ca)\b/.test(s);
  if (rejectAll) return { kind: "reject_all", candidates: items };

  const reject = isRejectText(t, candidates.length ? candidates : items);
  const affirm = !reject && isAffirmationText(t);
  if (!reject && !affirm) return { kind: "none", candidates: items };

  // Long conversational messages are not treated as approval merely because
  // they contain "ok". An explicit approval/selector can still be clear.
  const explicit = /\b(xac nhan|xacnhan|dong y|duyet|chot)\b/.test(s) || usedSelector;
  if (affirm && s.split(/\s+/).length > 12 && !explicit) return { kind: "none", candidates: items };

  if (!candidates.length) return { kind: "ambiguous", candidates: items, reason: "no_match" };
  if (candidates.length > 1 && replyContext?.isReply && !usedSelector) {
    // Zalo may deliver a reply to the bot without quote id/text. In that
    // case the newest confirmation prompt in this chat is the only usable
    // anchor; a plain tagged affirmation without reply signal stays
    // ambiguous below.
    candidates = [[...candidates].sort((a, b) => Number(b.promptSentAt || b.at) - Number(a.promptSentAt || a.at))[0]];
  }
  if (candidates.length > 1) return { kind: "ambiguous", candidates, reason: "multiple" };
  return { kind: reject ? "reject" : "confirm", item: candidates[0], candidates };
}
