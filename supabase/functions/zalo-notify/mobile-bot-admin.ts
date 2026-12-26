// Logic thuan cho cac action quan tri bot tren mobile (27/12/2026, Vinh
// duyet ban mobile day du tinh nang bot): danh sach block, hang cho gui
// (queue_list/retry/cancel), nhat ky hoi dap (qa_log_list). Tach khoi
// index.ts de test bang node; index.ts chi lo gate quyen + truy van DB
// dung routing DB-BOT/main hien co.
import { redactQa } from "./qa-log.ts";

export const ADMIN_LIST_MAX_LIMIT = 100;
export const ADMIN_LIST_DEFAULT_LIMIT = 50;

export function clampAdminLimit(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return ADMIN_LIST_DEFAULT_LIMIT;
  return Math.min(n, ADMIN_LIST_MAX_LIMIT);
}

// --- Danh sach block (secret zalo_blocked: JSON mang zaloId) ---
export function parseBlockedList(raw: unknown): string[] {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw || "[]") : raw;
    if (!Array.isArray(parsed)) return [];
    return [...new Set(parsed.map((x) => String(x).trim()).filter(Boolean))];
  } catch {
    return [];
  }
}

export function applySetBlock(list: string[], zaloId: string, blocked: boolean): string[] {
  const id = String(zaloId || "").trim();
  const clean = parseBlockedList(list);
  if (!id) return clean;
  return blocked
    ? (clean.includes(id) ? clean : [...clean, id])
    : clean.filter((x) => x !== id);
}

export function blockedUsersWithNames(
  list: string[],
  users: Record<string, unknown> | null | undefined,
): { id: string; name: string }[] {
  return parseBlockedList(list).map((id) => ({
    id,
    name: String(users?.[id] ?? ""),
  }));
}

// --- Hang cho gui zalo_send_queue ---
// Trang thai DB: pending|sending|sent|failed|expired (khong co cancelled
// trong check constraint, khong sua schema o dot nay).
export const QUEUE_STATUSES = ["pending", "sending", "sent", "failed", "expired"];
// Retry: failed/expired gui lai; pending = gui ngay (bo qua cho backoff /
// cho gan nhom). Khong bao gio dung sent/sending (tranh gui trung).
export const QUEUE_RETRY_FROM = ["failed", "expired", "pending"];
// Cancel: chi pending/failed. Huy = chuyen expired + ghi ly do (giu ban
// ghi de doi soat va retry lai duoc neu huy nham), dispatcher khong nhat
// expired nen tin chac chan khong gui nua.
export const QUEUE_CANCEL_FROM = ["pending", "failed"];

export const canRetryQueue = (status: unknown): boolean =>
  QUEUE_RETRY_FROM.includes(String(status || ""));
export const canCancelQueue = (status: unknown): boolean =>
  QUEUE_CANCEL_FROM.includes(String(status || ""));

export function queueRetryPatch(now: Date): Record<string, unknown> {
  return {
    status: "pending",
    attempts: 0,
    claimed_at: null,
    last_error: null,
    next_attempt_at: now.toISOString(),
    // Tin expired co expires_at trong qua khu: khong gia han thi
    // dispatcher se danh expired lai ngay, retry vo nghia.
    expires_at: new Date(now.getTime() + 72 * 3600 * 1000).toISOString(),
  };
}

export function queueCancelPatch(byEmail: unknown, now: Date): Record<string, unknown> {
  const by = String(byEmail || "").trim();
  return {
    status: "expired",
    claimed_at: null,
    last_error: `Đã hủy thủ công${by ? ` bởi ${by}` : ""} lúc ${now.toISOString()}`,
  };
}

const capText = (v: unknown, max: number): string => String(v ?? "").slice(0, max);

export function sanitizeQueueRow(row: any, dbSource: string): Record<string, unknown> {
  return {
    id: String(row?.id ?? ""),
    dbSource,
    channel: String(row?.channel ?? ""),
    dedupeKey: capText(row?.dedupe_key, 200),
    text: capText(row?.text, 1000),
    targetChatId: row?.target_chat_id ? String(row.target_chat_id) : null,
    source: row?.source ? String(row.source) : null,
    status: String(row?.status ?? ""),
    attempts: Number(row?.attempts) || 0,
    lastError: row?.last_error ? capText(row.last_error, 500) : null,
    nextAttemptAt: row?.next_attempt_at ?? null,
    claimedAt: row?.claimed_at ?? null,
    sentAt: row?.sent_at ?? null,
    expiresAt: row?.expires_at ?? null,
    createdAt: row?.created_at ?? null,
  };
}

// --- Nhat ky hoi dap zalo_qa_log ---
// Che SDT/email lan nua khi tra ve (ban ghi cu co the chua duoc che luc
// ghi), dung chung redactQa voi luc ghi log va ban dong bo Sheet.
export function sanitizeQaRow(row: any, dbSource: string): Record<string, unknown> {
  return {
    id: row?.id ?? null,
    dbSource,
    createdAt: row?.created_at ?? null,
    askerName: capText(row?.asker_name, 80),
    question: redactQa(row?.question ?? ""),
    matchedCases: capText(row?.matched_cases, 200),
    reply: redactQa(row?.reply ?? ""),
    toolUsed: row?.tool_used ? capText(row.tool_used, 120) : null,
    sqlUsed: row?.sql_used ? redactQa(row.sql_used) : null,
    sheetSyncedAt: row?.sheet_synced_at ?? null,
  };
}

const qaDedupeKey = (row: any): string =>
  JSON.stringify([
    row?.created_at || "",
    row?.asker_name || "",
    row?.question || "",
    row?.matched_cases || "",
    row?.reply || "",
    row?.sheet_synced_at || "",
  ]);

// Gop ban ghi tu DB-BOT + DB chinh (giai doan chuyen/rollback co the co
// ban sao o ca hai ben): khu trung theo noi dung nhu qaKey luc migrate,
// uu tien ban ghi den truoc trong danh sach truyen vao, moi nhat truoc.
export function mergeQaRows(
  entries: { row: any; dbSource: string }[],
  limit: number,
): Record<string, unknown>[] {
  const seen = new Set<string>();
  const kept: { row: any; dbSource: string }[] = [];
  for (const entry of entries) {
    const key = qaDedupeKey(entry.row);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(entry);
  }
  kept.sort((a, b) =>
    String(b.row?.created_at || "").localeCompare(String(a.row?.created_at || ""))
  );
  return kept.slice(0, clampAdminLimit(limit)).map((e) => sanitizeQaRow(e.row, e.dbSource));
}
