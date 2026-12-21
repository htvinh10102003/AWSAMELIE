import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import * as XLSX from "https://esm.sh/xlsx@0.18.5";
import {
  BOT_USERNAME,
  NO_PRINTER_EMAIL_TEXT,
  ADMIN_COMMANDS,
  DISMISS_KEYBOARD,
  USER_COMMANDS,
  buildCarrierKeyboard,
  buildCodesKeyboard,
  buildCodesListKeyboard,
  buildConfirmKeyboard,
  buildDetailedHelpText,
  buildTrackingCodesText,
  buildTrackingSheetRows,
  buildSettingPickerKeyboard,
  splitMessageText,
  buildCreatedText,
  buildResendKeyboard,
  buildResendListText,
  buildHelpText,
  buildPreviewText,
  buildSingleCreatedText,
  buildSinglePreviewText,
  buildStartText,
  formatIsoDateVn,
  isExpired,
  isValidEmail,
  isValidTelegramId,
  parseCallbackData,
  parseCommand,
  parsePrintArgs,
  parseSettingArgs,
  verifyWebhookSecret,
  formatVnTime,
} from "./logic.ts";

// Bot Telegram nhận lệnh in đơn sàn từ xa (Vinh duyệt 2026-12-05).
// Webhook: Telegram POST update tới edge này. Edge xác thực bằng
// header X-Telegram-Bot-Api-Secret-Token (env TELEGRAM_WEBHOOK_SECRET),
// rồi gọi 2 action của edge nhanh-order-actions:
// - previewPrintRequest: chỉ đếm đơn đủ hàng, không gửi gì.
// - createPrintRequest: gửi đơn sang sàn, gộp nhãn, tạo yêu cầu in.
// Token bot Telegram (env TELEGRAM_BOT_TOKEN) là secret riêng của edge
// này — edge KHÔNG đọc được kho bảo mật của Muse, Vinh tự đặt secret
// này trong Dashboard/CLI bằng đúng token của bot wms_indon_bot.
// Admin cao nhất là Vinh, ID lấy từ env TELEGRAM_ADMIN_ID.
// Lệnh /setting (admin) đặt email máy in mặc định; Vinh tự cài sau.
// /setting loc on|off bật/tắt lọc chỉ in đơn chưa có mã vận đơn.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-telegram-bot-api-secret-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const FALLBACK_PROJECT_URL = "https://infljrayvhidhfimksfp.supabase.co";
const DEFAULT_PRINTER_EMAIL_KEY = "telegram_bot_default_printer_email";
const ONLY_NO_TRACKING_KEY = "telegram_bot_only_no_tracking_code";
const DENIED_TEXT =
  "Bạn chưa được phép dùng bot này. Nhờ admin thêm ID của bạn.";
const NO_ADMIN_TEXT = "Bạn không có quyền dùng lệnh này.";

interface Env {
  supabaseUrl: string;
  serviceRoleKey: string;
  anonKey: string;
  botToken: string;
  printSecret: string;
  adminId: number;
}

function readEnv(): Env {
  const adminRaw = Deno.env.get("TELEGRAM_ADMIN_ID") || "";
  const adminId = parseInt(adminRaw, 10);
  return {
    supabaseUrl: Deno.env.get("SUPABASE_URL") || FALLBACK_PROJECT_URL,
    serviceRoleKey: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "",
    anonKey: Deno.env.get("SUPABASE_ANON_KEY") || "",
    botToken: Deno.env.get("TELEGRAM_BOT_TOKEN") || "",
    printSecret: Deno.env.get("PRINT_REQUEST_SECRET") || "",
    adminId: Number.isNaN(adminId) ? -1 : adminId,
  };
}

// Gọi 1 method Bot API. Không bao giờ ném lỗi — trả null khi lỗi mạng.
async function tg(env: Env, method: string, payload: Record<string, unknown>) {
  if (!env.botToken) return null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${env.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

// Hiện "đang nhập..." cho người dùng trong lúc xử lý việc chậm
// (xem trước đơn in, tạo yêu cầu in). Telegram chỉ giữ trạng thái
// này ~5 giây nên gửi lại mỗi 4 giây cho đến khi xong.
// Trả về hàm dừng: gọi ngay khi có kết quả để trạng thái biến mất.
// Không bao giờ ném lỗi (tg đã tự nuốt lỗi).
function startTyping(env: Env, chatId: number): () => void {
  let stopped = false;
  const tick = () => {
    if (!stopped) void tg(env, "sendChatAction", { chat_id: chatId, action: "typing" });
  };
  tick();
  const timer = setInterval(tick, 4000);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

async function sendMessage(
  env: Env,
  chatId: number,
  text: string,
  replyMarkup?: unknown,
  parseMode?: string,
): Promise<number | null> {
  const payload: Record<string, unknown> = { chat_id: chatId, text };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  if (parseMode) payload.parse_mode = parseMode;
  const r = await tg(env, "sendMessage", payload);
  return r?.ok ? Number(r.result?.message_id) || null : null;
}

// Gửi 1 file cho người dùng (Bot API sendDocument, multipart).
// Không bao giờ ném lỗi — trả false khi thiếu token/lỗi mạng/API.
async function sendDocument(
  env: Env,
  chatId: number,
  bytes: Uint8Array,
  filename: string,
  caption?: string,
): Promise<boolean> {
  if (!env.botToken) return false;
  try {
    const form = new FormData();
    form.append("chat_id", String(chatId));
    form.append(
      "document",
      new Blob([bytes as unknown as BlobPart], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      filename,
    );
    if (caption) form.append("caption", caption);
    const res = await fetch(
      `https://api.telegram.org/bot${env.botToken}/sendDocument`,
      { method: "POST", body: form },
    );
    const r = await res.json().catch(() => null);
    return !!r?.ok;
  } catch {
    return false;
  }
}

// Đặt bảng lệnh "/" riêng cho 1 chat (Telegram setMyCommands scope
// chat): admin thấy đủ lệnh, người thường chỉ thấy lệnh thường.
// Chat riêng thì chat_id = ID người dùng nên đặt được cho từng người;
// nhóm thì chỉ đặt lệnh thường. Lỗi thì bỏ qua — bảng mặc định của
// bot vẫn là lệnh thường.
async function setChatCommands(
  env: Env,
  chatId: number,
  commands: Array<{ command: string; description: string }>,
): Promise<void> {
  await tg(env, "setMyCommands", {
    commands,
    scope: { type: "chat", chat_id: chatId },
  });
}

// Sửa text của 1 tin nhắn; sửa lỗi thì gửi tin mới, trả message_id
// đang giữ nội dung (hoặc null nếu cả hai đều lỗi).
async function replaceMessageText(
  env: Env,
  chatId: number,
  messageId: number | null,
  text: string,
  replyMarkup?: unknown,
): Promise<number | null> {
  if (messageId) {
    const r = await tg(env, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: replyMarkup ?? { inline_keyboard: [] },
    });
    if (r?.ok) return messageId;
  }
  return await sendMessage(env, chatId, text, replyMarkup);
}

// Gọi action in đơn của edge nhanh-order-actions (đúng shape đã chốt:
// secret trong body, apikey + Bearer anon key ở header).
async function callPrintAction(
  env: Env,
  action: string,
  body: Record<string, unknown>,
): Promise<any> {
  try {
    const res = await fetch(
      `${env.supabaseUrl}/functions/v1/nhanh-order-actions`,
      {
        method: "POST",
        headers: {
          apikey: env.anonKey,
          Authorization: `Bearer ${env.anonKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ action, secret: env.printSecret, ...body }),
      },
    );
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

// Gọi 1 edge function khác bằng anon key (Verify JWT OFF).
async function callEdgeFunction(
  env: Env,
  slug: string,
  body: Record<string, unknown>,
): Promise<any> {
  try {
    const res = await fetch(
      `${env.supabaseUrl}/functions/v1/${slug}`,
      {
        method: "POST",
        headers: {
          apikey: env.anonKey,
          Authorization: `Bearer ${env.anonKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

async function getDefaultPrinterEmail(sb: any): Promise<string | null> {
  try {
    const { data } = await sb
      .from("system_configs")
      .select("value")
      .eq("key", DEFAULT_PRINTER_EMAIL_KEY)
      .maybeSingle();
    const v = typeof data?.value === "string" ? data.value.trim() : "";
    return v || null;
  } catch {
    return null;
  }
}

async function setDefaultPrinterEmail(sb: any, email: string): Promise<boolean> {
  try {
    const { error } = await sb.from("system_configs").upsert(
      {
        key: DEFAULT_PRINTER_EMAIL_KEY,
        value: email,
        description: "Email máy in mặc định cho bot Telegram in đơn",
      },
      { onConflict: "key" },
    );
    return !error;
  } catch {
    return false;
  }
}

// Danh sách tài khoản kho để chọn email máy in (/setting không kèm
// email): ưu tiên liệt kê user Auth qua Admin API (client service
// role); nếu không lấy được thì dùng các email đã từng nhận file in
// (mới nhất trước). source cho biết danh sách lấy từ đâu.
async function listPrinterUsers(
  sb: any,
): Promise<{
  entries: Array<{ key: string; email: string; role: string | null }>;
  source: "auth" | "print_requests" | "none";
}> {
  try {
    const { data, error } = await sb.auth.admin.listUsers({ perPage: 50 });
    if (!error && Array.isArray(data?.users)) {
      const entries = data.users
        .map((u: any) => ({
          key: String(u?.id || ""),
          email: typeof u?.email === "string" ? u.email.trim().toLowerCase() : "",
          role: typeof u?.app_metadata?.role === "string" ? u.app_metadata.role : null,
        }))
        .filter((e: { key: string; email: string }) => e.key && isValidEmail(e.email))
        .sort((a: { email: string }, b: { email: string }) => a.email.localeCompare(b.email));
      if (entries.length > 0) return { entries, source: "auth" };
    }
  } catch {
    /* Rớt xuống danh sách dự phòng bên dưới */
  }
  try {
    const { data } = await sb
      .from("print_requests")
      .select("target_email, created_at")
      .order("created_at", { ascending: false })
      .limit(50);
    const seen = new Set<string>();
    const entries: Array<{ key: string; email: string; role: string | null }> = [];
    for (const r of Array.isArray(data) ? data : []) {
      const email = String(r?.target_email || "").trim().toLowerCase();
      if (!isValidEmail(email) || seen.has(email)) continue;
      seen.add(email);
      entries.push({ key: email, email, role: null });
    }
    return { entries, source: entries.length > 0 ? "print_requests" : "none" };
  } catch {
    return { entries: [], source: "none" };
  }
}

// Lọc chỉ in đơn chưa có mã vận đơn: bật qua /setting loc on.
// Lưu 'true'/'false' trong system_configs; chưa có key thì coi như tắt.
async function getOnlyNoTracking(sb: any): Promise<boolean> {
  try {
    const { data } = await sb
      .from("system_configs")
      .select("value")
      .eq("key", ONLY_NO_TRACKING_KEY)
      .maybeSingle();
    return String(data?.value || "").trim().toLowerCase() === "true";
  } catch {
    return false;
  }
}

async function setOnlyNoTracking(sb: any, on: boolean): Promise<boolean> {
  try {
    const { error } = await sb.from("system_configs").upsert(
      {
        key: ONLY_NO_TRACKING_KEY,
        value: on ? "true" : "false",
        description: "Bot Telegram chỉ in đơn chưa có mã vận đơn (bật/tắt qua /setting loc on|off)",
      },
      { onConflict: "key" },
    );
    return !error;
  } catch {
    return false;
  }
}

async function getUserRole(
  sb: any,
  userId: number,
  adminId: number,
): Promise<"admin" | "user" | "none"> {
  if (userId === adminId) return "admin";
  try {
    const { data } = await sb
      .from("bot_users")
      .select("role")
      .eq("telegram_id", userId)
      .maybeSingle();
    if (data?.role === "admin" || data?.role === "user") return data.role;
  } catch {
    /* Lỗi đọc thì coi như chưa được phép */
  }
  return "none";
}

async function isGroupAllowed(sb: any, chatId: number): Promise<boolean> {
  try {
    const { data } = await sb
      .from("bot_groups")
      .select("chat_id")
      .eq("chat_id", chatId)
      .maybeSingle();
    return !!data;
  } catch {
    return false;
  }
}

// Ghi log lệnh, best-effort (không bao giờ làm hỏng luồng chính).
// Trả id dòng vừa ghi, hoặc null khi ghi lỗi.
async function insertLog(
  sb: any,
  row: Record<string, unknown>,
): Promise<string | null> {
  try {
    const { data } = await sb
      .from("bot_command_log")
      .insert(row)
      .select("id")
      .single();
    return typeof data?.id === "string" ? data.id : null;
  } catch {
    return null;
  }
}

async function updateLog(sb: any, id: string, patch: Record<string, unknown>) {
  try {
    await sb.from("bot_command_log").update(patch).eq("id", id);
  } catch {
    /* Bỏ qua lỗi ghi log */
  }
}

// --- In đúng 1 đơn theo mã (/in <mã đơn>): tra đơn rồi hiện bản xem
// trước. Đơn sàn: nút Xác nhận như in loạt. Đơn admin: hỏi có gửi
// sang ĐVVC không (nút Có/Không ở buildCarrierKeyboard).
async function handleSingleOrder(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
  parsedArgs: { orderId: string | null; email: string | null },
  channel: string,
  targetEmail: string,
) {
  const chatId = Number(msg.chat.id);
  const from = msg.from;
  const username =
    typeof from?.username === "string" ? from.username : null;
  const orderId = String(parsedArgs.orderId);
  const stopTyping = startTyping(env, chatId);
  let preview: any = null;
  try {
    preview = await callPrintAction(env, "previewSingleOrder", {
      orderId,
      channel,
    });
  } finally {
    stopTyping();
  }
  if (!preview?.success || !preview.order) {
    await insertLog(sb, {
      telegram_id: from.id,
      username,
      chat_id: chatId,
      command: cmd.name,
      channel,
      order_id: orderId,
      target_email: targetEmail,
      result: "preview-failed",
    });
    await sendMessage(env, chatId, preview?.message || "Không tra được đơn này.");
    return;
  }
  const order = preview.order;
  const logId = await insertLog(sb, {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
    channel,
    order_id: orderId,
    target_email: targetEmail,
    result: "preview",
  });
  const text = buildSinglePreviewText(
    {
      id: String(order.id),
      kind: order.kind,
      channel: Number(order.channel),
      status: Number(order.status),
      carrierCode: order.carrierCode || null,
      carrierName: order.carrierName || null,
      createdBy: order.createdBy || null,
      createdAt: order.createdAt || null,
    },
    targetEmail,
  );
  if (!logId) {
    await sendMessage(env, chatId, `${text}\n\nKhông ghi được bản xem trước, thử lại sau.`);
    return;
  }
  const keyboard =
    order.kind === "admin"
      ? buildCarrierKeyboard(logId)
      : buildConfirmKeyboard(logId);
  await sendMessage(env, chatId, text, keyboard);
}

// --- Luồng /in, /inshopee, /intiktok: xem trước rồi chờ bấm Xác nhận ---
// Tham số sau lệnh: [giới hạn] [email] theo thứ tự nào cũng được.
// /inshopee 50 = chỉ in 50 đơn Shopee cũ nhất; /in 30 = 30 đơn tổng
// cả 2 kênh; không ghi giới hạn thì in tất cả đơn đủ điều kiện.
// /in <mã đơn> (số từ 6 chữ số trở lên) thì in đúng 1 đơn đó.
async function handleIn(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
) {
  const chatId = Number(msg.chat.id);
  const from = msg.from;
  const username =
    typeof from?.username === "string" ? from.username : null;
  const channel =
    cmd.name === "inshopee"
      ? "shopee"
      : cmd.name === "intiktok"
      ? "tiktok"
      : "both";

  const parsedArgs = parsePrintArgs(cmd.args);
  if (parsedArgs.error) {
    await sendMessage(env, chatId, parsedArgs.error);
    return;
  }

  let targetEmail = "";
  if (parsedArgs.email) {
    targetEmail = parsedArgs.email;
  } else {
    targetEmail = (await getDefaultPrinterEmail(sb)) || "";
    if (!targetEmail) {
      await insertLog(sb, {
        telegram_id: from.id,
        username,
        chat_id: chatId,
        command: cmd.name,
        channel,
        limit_count: parsedArgs.limit,
        target_email: null,
        result: "no-email",
      });
      await sendMessage(env, chatId, NO_PRINTER_EMAIL_TEXT);
      return;
    }
  }

  // In đúng 1 đơn theo mã (vd /in 898312368) thì rẽ sang luồng riêng.
  if (parsedArgs.orderId) {
    await handleSingleOrder(env, sb, msg, cmd, parsedArgs, channel, targetEmail);
    return;
  }

  // Xem trước đơn đủ hàng — bước chậm nhất (~30s do tính đơn đủ
  // hàng), hiện "đang nhập..." cho người dùng biết bot đang xử lý.
  const stopTyping = startTyping(env, chatId);
  let preview;
  try {
    preview = await callPrintAction(env, "previewPrintRequest", {
      channel,
      limit: parsedArgs.limit,
      carrier: parsedArgs.carrier,
      untilDate: parsedArgs.untilDate,
    });
  } finally {
    stopTyping();
  }
  if (!preview?.success) {
    await insertLog(sb, {
      telegram_id: from.id,
      username,
      chat_id: chatId,
      command: cmd.name,
      channel,
      limit_count: parsedArgs.limit,
      target_email: targetEmail,
      result: "preview-failed",
    });
    await sendMessage(
      env,
      chatId,
      `Không xem được đơn đủ hàng: ${preview?.message || "lỗi không rõ"}`,
    );
    return;
  }
  const counts = {
    shopee: Number(preview.counts?.shopee) || 0,
    tiktok: Number(preview.counts?.tiktok) || 0,
    total: Number(preview.counts?.total) || 0,
  };
  const eligibleCounts = {
    shopee: Number(preview.eligibleCounts?.shopee ?? preview.counts?.shopee) || 0,
    tiktok: Number(preview.eligibleCounts?.tiktok ?? preview.counts?.tiktok) || 0,
    total: Number(preview.eligibleCounts?.total ?? preview.counts?.total) || 0,
  };
  const warnings: string[] = Array.isArray(preview.warnings)
    ? preview.warnings.filter((w: unknown) => typeof w === "string")
    : [];
  const filteredOutCount = Number(preview.filteredOutCount) || 0;
  const filterOn = preview.filterOn === true;
  const availableCarriers: Array<{ name: string; count: number }> = Array.isArray(preview.availableCarriers)
    ? preview.availableCarriers.filter((c: any) => c && typeof c.name === "string")
    : [];
  const filterLines: string[] = [];
  if (parsedArgs.carrier) filterLines.push(`ĐVVC: ${parsedArgs.carrier}`);
  if (parsedArgs.untilDate) filterLines.push(`Đến hết ngày ${formatIsoDateVn(parsedArgs.untilDate)}`);
  if (counts.total === 0) {
    const lines = ["Không có đơn đủ hàng để in lúc này."];
    if (parsedArgs.carrier && availableCarriers.length > 0) {
      lines.push(`Không có đơn ${parsedArgs.carrier} nào. Các ĐVVC đang có: ${availableCarriers.map((c) => `${c.name} (${c.count})`).join(", ")}.`);
    }
    if (filterOn && filteredOutCount > 0) {
      lines.push(`Đã lọc bỏ ${filteredOutCount} đơn đã có mã vận đơn.`);
    }
    for (const w of warnings) lines.push(`Lưu ý: ${w}`);
    await insertLog(sb, {
      telegram_id: from.id,
      username,
      chat_id: chatId,
      command: cmd.name,
      channel,
      limit_count: parsedArgs.limit,
      carrier: parsedArgs.carrier,
      until_date: parsedArgs.untilDate,
      shopee_count: 0,
      tiktok_count: 0,
      target_email: targetEmail,
      result: "preview-empty",
    });
    await sendMessage(env, chatId, lines.join("\n"), DISMISS_KEYBOARD);
    return;
  }

  const logId = await insertLog(sb, {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
    channel,
    limit_count: parsedArgs.limit,
    carrier: parsedArgs.carrier,
    until_date: parsedArgs.untilDate,
    shopee_count: counts.shopee,
    tiktok_count: counts.tiktok,
    target_email: targetEmail,
    result: "preview",
  });
  const text = buildPreviewText(counts, targetEmail, warnings, eligibleCounts, channel, filteredOutCount, filterOn, filterLines);
  if (!logId) {
    await sendMessage(env, chatId, `${text}\n\nKhông ghi được bản xem trước, thử lại sau.`);
    return;
  }
  await sendMessage(env, chatId, text, buildConfirmKeyboard(logId));
}

// --- Lệnh /kiemtra: chỉ đếm số đơn đủ hàng, không tạo gì ---
// Nhận lọc hãng + ngày như /in, nhưng không nhận giới hạn/email/mã đơn.
async function handleKiemtra(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
) {
  const chatId = Number(msg.chat.id);
  const from = msg.from;
  const username =
    typeof from?.username === "string" ? from.username : null;
  const parsedArgs = parsePrintArgs(cmd.args);
  if (parsedArgs.error) {
    await sendMessage(env, chatId, parsedArgs.error);
    return;
  }
  if (parsedArgs.orderId || parsedArgs.limit !== null || parsedArgs.email) {
    await sendMessage(
      env,
      chatId,
      "Dùng: /kiemtra [ĐVVC] [ngày dd/mm/yyyy] — chỉ nhận lọc hãng và ngày.",
    );
    return;
  }
  // Đếm lại từ dữ liệu live nên vẫn mất ~30 giây như lúc xem trước.
  const stopTyping = startTyping(env, chatId);
  let preview;
  try {
    preview = await callPrintAction(env, "previewPrintRequest", {
      channel: "both",
      limit: null,
      carrier: parsedArgs.carrier,
      untilDate: parsedArgs.untilDate,
    });
  } finally {
    stopTyping();
  }
  const counts = {
    shopee: Number(preview?.counts?.shopee) || 0,
    tiktok: Number(preview?.counts?.tiktok) || 0,
    total: Number(preview?.counts?.total) || 0,
  };
  const eligibleCounts = {
    shopee: Number(preview?.eligibleCounts?.shopee ?? preview?.counts?.shopee) || 0,
    tiktok: Number(preview?.eligibleCounts?.tiktok ?? preview?.counts?.tiktok) || 0,
    total: Number(preview?.eligibleCounts?.total ?? preview?.counts?.total) || 0,
  };
  const warnings: string[] = Array.isArray(preview?.warnings)
    ? preview.warnings.filter((w: unknown) => typeof w === "string")
    : [];
  const filteredOutCount = Number(preview?.filteredOutCount) || 0;
  const filterOn = preview?.filterOn === true;
  const availableCarriers: Array<{ name: string; count: number }> = Array.isArray(preview?.availableCarriers)
    ? preview.availableCarriers.filter((c: any) => c && typeof c.name === "string")
    : [];
  const filterLines: string[] = [];
  if (parsedArgs.carrier) filterLines.push(`ĐVVC: ${parsedArgs.carrier}`);
  if (parsedArgs.untilDate) filterLines.push(`Đến hết ngày ${formatIsoDateVn(parsedArgs.untilDate)}`);
  const logBase = {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
    channel: "both",
    carrier: parsedArgs.carrier,
    until_date: parsedArgs.untilDate,
  };
  if (!preview?.success) {
    await insertLog(sb, { ...logBase, result: "preview-failed" });
    await sendMessage(
      env,
      chatId,
      `Không đếm được đơn đủ hàng: ${preview?.message || "lỗi không rõ"}`,
    );
    return;
  }
  if (counts.total === 0) {
    const lines = ["Không có đơn đủ hàng để in lúc này."];
    if (parsedArgs.carrier && availableCarriers.length > 0) {
      lines.push(`Không có đơn ${parsedArgs.carrier} nào. Các ĐVVC đang có: ${availableCarriers.map((c) => `${c.name} (${c.count})`).join(", ")}.`);
    }
    if (filterOn && filteredOutCount > 0) {
      lines.push(`Đã lọc bỏ ${filteredOutCount} đơn đã có mã vận đơn.`);
    }
    for (const w of warnings) lines.push(`Lưu ý: ${w}`);
    await insertLog(sb, { ...logBase, shopee_count: 0, tiktok_count: 0, result: "preview-empty" });
    await sendMessage(env, chatId, lines.join("\n"), DISMISS_KEYBOARD);
    return;
  }
  await insertLog(sb, {
    ...logBase,
    shopee_count: counts.shopee,
    tiktok_count: counts.tiktok,
    result: "ok",
  });
  const printerEmail = (await getDefaultPrinterEmail(sb)) || "chưa đặt";
  const text = buildPreviewText(
    counts,
    printerEmail,
    warnings,
    eligibleCounts,
    "both",
    filteredOutCount,
    filterOn,
    filterLines,
    "Muốn in thì gõ lệnh in kèm tham số rồi bấm gửi.",
  );
  await sendMessage(env, chatId, text, DISMISS_KEYBOARD);
}

// Lấy email máy in: tham số lệnh, hoặc mặc định từ /setting.
// Sai định dạng / chưa đặt thì báo luôn, trả null.
async function resolveTargetEmail(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
  usage: string,
): Promise<string | null> {
  const chatId = Number(msg.chat.id);
  if (cmd.args.length > 0) {
    const raw = String(cmd.args[0] || "").trim().toLowerCase();
    if (!isValidEmail(raw)) {
      await sendMessage(env, chatId, `Email không đúng định dạng. Dùng: ${usage}`);
      return null;
    }
    return raw;
  }
  const targetEmail = (await getDefaultPrinterEmail(sb)) || "";
  if (!targetEmail) {
    await sendMessage(env, chatId, NO_PRINTER_EMAIL_TEXT);
    return null;
  }
  return targetEmail.toLowerCase();
}

// 5 yêu cầu in gần nhất của 1 email (lọc không phân biệt hoa/thường
// vì email lúc tạo có thể khác hoa/thường với lúc tra cứu).
async function fetchRecentPrintRequests(sb: any, targetEmail: string) {
  const { data } = await sb
    .from("print_requests")
    .select("id, target_email, channel, count, shopee_count, tiktok_count, status, created_at, expires_at")
    .order("created_at", { ascending: false })
    .limit(50);
  return (Array.isArray(data) ? data : [])
    .filter((r: any) => String(r.target_email || "").trim().toLowerCase() === targetEmail)
    .slice(0, 5)
    .map((r: any) => ({
      id: String(r.id),
      channel: r.channel ?? null,
      count: r.count ?? null,
      shopeeCount: r.shopee_count ?? null,
      tiktokCount: r.tiktok_count ?? null,
      status: r.status ?? null,
      createdAt: r.created_at ?? null,
      expiresAt: r.expires_at ?? null,
    }));
}

// --- Lệnh /inlai: liệt kê file in gần nhất để gửi lại popup ---
// Email mặc định lấy từ /setting, hoặc ghi rõ sau lệnh.
async function handleInlai(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
) {
  const chatId = Number(msg.chat.id);
  const from = msg.from;
  const username =
    typeof from?.username === "string" ? from.username : null;
  const targetEmail = await resolveTargetEmail(env, sb, msg, cmd, "/inlai [email]");
  if (!targetEmail) return;
  const rows = await fetchRecentPrintRequests(sb, targetEmail);
  if (rows.length === 0) {
    await sendMessage(env, chatId, `Chưa có file in nào cho ${targetEmail}.`, DISMISS_KEYBOARD);
    return;
  }
  await insertLog(sb, {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
    target_email: targetEmail,
    result: "ok",
  });
  await sendMessage(env, chatId, buildResendListText(rows, targetEmail), buildResendKeyboard(rows));
}

// --- Lệnh /mavandon: chọn file in rồi xem mã vận đơn ---
async function handleMaVanDon(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
) {
  const chatId = Number(msg.chat.id);
  const from = msg.from;
  const username =
    typeof from?.username === "string" ? from.username : null;
  const targetEmail = await resolveTargetEmail(env, sb, msg, cmd, "/mavandon [email]");
  if (!targetEmail) return;
  const rows = await fetchRecentPrintRequests(sb, targetEmail);
  if (rows.length === 0) {
    await sendMessage(env, chatId, `Chưa có file in nào cho ${targetEmail}.`, DISMISS_KEYBOARD);
    return;
  }
  await insertLog(sb, {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
    target_email: targetEmail,
    result: "ok",
  });
  await sendMessage(
    env,
    chatId,
    buildResendListText(rows, targetEmail, "Bấm Mã vận đơn ở file muốn xem."),
    buildCodesListKeyboard(rows),
  );
}

// Đọc mã vận đơn của các đơn trong 1 yêu cầu in (theo đúng thứ tự
// đơn lúc tạo). Trả null khi không tìm thấy file.
async function fetchTrackingItems(
  sb: any,
  requestId: string,
): Promise<{ label: string; items: Array<{ orderId: string; carrierName: string | null; carrierCode: string | null }> } | null> {
  const { data: row } = await sb
    .from("print_requests")
    .select("id, order_ids, channel, created_at")
    .eq("id", requestId)
    .maybeSingle();
  if (!row || !Array.isArray(row.order_ids) || row.order_ids.length === 0) return null;
  const orderIds = row.order_ids.map((x: any) => String(x));
  const { data: orders } = await sb
    .from("orders")
    .select("id, carrier_code, carrier_name")
    .in("id", orderIds);
  const byId = new Map(
    (Array.isArray(orders) ? orders : []).map((o: any) => [String(o.id), o]),
  );
  const items = orderIds.map((id: string) => {
    const o = byId.get(id);
    return {
      orderId: id,
      carrierName: o?.carrier_name ?? null,
      carrierCode: o?.carrier_code ?? null,
    };
  });
  const channelName =
    row.channel === "shopee" ? "Shopee" : row.channel === "tiktok" ? "TikTok" : row.channel === "admin" ? "Admin" : "Shopee + TikTok";
  const label = `${channelName} — ${row.created_at ? formatVnTime(row.created_at) : "không rõ ngày"}`;
  return { label, items };
}

// Gửi danh sách mã vận đơn (chia nhiều tin nếu dài); tin cuối kèm
// nút Cập nhật webhook + Hủy.
async function sendTrackingChunks(
  env: Env,
  sb: any,
  chatId: number,
  requestId: string,
): Promise<boolean> {
  const found = await fetchTrackingItems(sb, requestId);
  if (!found) return false;
  const chunks = splitMessageText(buildTrackingCodesText(found.label, found.items));
  for (let i = 0; i < chunks.length; i++) {
    const last = i === chunks.length - 1;
    await sendMessage(env, chatId, chunks[i], last ? buildCodesKeyboard(requestId) : undefined, "HTML");
  }
  return true;
}

// Đổi mảng dòng (logic.ts buildTrackingSheetRows) thành bytes file
// .xlsx thật qua SheetJS; null khi tạo file lỗi.
function buildTrackingExcelBytes(rows: Array<Array<string | number>>): Uint8Array | null {
  try {
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Mã vận đơn");
    const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
    return new Uint8Array(out as ArrayLike<number>);
  } catch {
    return null;
  }
}

// Nút Xuất Excel trong /mavandon: lấy lại mã vận đơn của file rồi
// gửi file .xlsx (4 cột STT | Mã đơn | Hãng vận chuyển | Mã vận
// đơn) về chat. Tin nhắn chữ vẫn giữ nguyên như cũ.
async function sendTrackingExcel(
  env: Env,
  sb: any,
  chatId: number,
  requestId: string,
  answer: (text?: string, showAlert?: boolean) => Promise<void>,
): Promise<void> {
  const found = await fetchTrackingItems(sb, requestId);
  if (!found) {
    await answer("Không tìm thấy file in này.", true);
    return;
  }
  const { filename, rows } = buildTrackingSheetRows(found.label, found.items);
  const bytes = buildTrackingExcelBytes(rows);
  if (!bytes) {
    await answer("Không tạo được file Excel, thử lại sau.", true);
    return;
  }
  await answer("Đang tạo file Excel...");
  const ok = await sendDocument(env, chatId, bytes, filename, `Mã vận đơn — ${found.label}`);
  await answer(ok ? "Đã gửi file Excel." : "Không gửi được file Excel, thử lại sau.", !ok);
}

// Nút Cập nhật webhook trong /mavandon: kéo lại dữ liệu mới nhất từ
// Nhanh cho các đơn trong file (edge sync-orders-by-ids, tối đa
// 500 mã/lần), rồi liệt kê lại mã vận đơn.
async function refreshPrintRequestOrders(
  env: Env,
  sb: any,
  chatId: number,
  requestId: string,
  answer: (text?: string, showAlert?: boolean) => Promise<void>,
) {
  const { data: row } = await sb
    .from("print_requests")
    .select("id, order_ids")
    .eq("id", requestId)
    .maybeSingle();
  if (!row || !Array.isArray(row.order_ids) || row.order_ids.length === 0) {
    await answer("Không tìm thấy file in này.", true);
    return;
  }
  const orderIds = row.order_ids.map((x: any) => String(x));
  await answer("Đang cập nhật từ Nhanh...");
  const stopTyping = startTyping(env, chatId);
  let updated = 0;
  let notFound = 0;
  let errors = 0;
  try {
    for (let i = 0; i < orderIds.length; i += 500) {
      const r = await callEdgeFunction(env, "sync-orders-by-ids", {
        orderIds: orderIds.slice(i, i + 500),
        // Ma bi mat in chung — edge sync-orders-by-ids chap nhan thay cho
        // JWT user (bot khong co JWT). Khong co ma nay thi nut Cap nhat
        // webhook se 401 sau khi khoa edge (Batch 2, 2026-12-07).
        secret: env.printSecret,
      });
      updated += Number(r?.updated) || 0;
      notFound += Number(r?.notFound) || 0;
      errors += Array.isArray(r?.errors) ? r.errors.length : 0;
    }
  } finally {
    stopTyping();
  }
  const summary =
    `Đã cập nhật ${updated}/${orderIds.length} đơn từ Nhanh.` +
    (notFound ? ` Không tìm thấy: ${notFound}.` : "") +
    (errors ? ` Lỗi: ${errors}.` : "");
  await sendMessage(env, chatId, summary, DISMISS_KEYBOARD);
  await sendTrackingChunks(env, sb, chatId, requestId);
}

// --- Lệnh admin ---
async function handleAdmin(
  env: Env,
  sb: any,
  msg: any,
  cmd: { name: string; args: string[]; mentionedBot: string | null },
) {
  const chatId = Number(msg.chat.id);
  const from = msg.from;
  const username =
    typeof from?.username === "string" ? from.username : null;
  const logBase = {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
  };
  // Chỉ admin chính (env TELEGRAM_ADMIN_ID) mới thêm/bớt admin.
  const isPrimaryAdmin = Number(from.id) === env.adminId;

  if (cmd.name === "adduser") {
    const raw = (cmd.args[0] || "").trim();
    if (!isValidTelegramId(raw)) {
      await sendMessage(env, chatId, "ID không đúng. Dùng: /adduser 123456789");
      return;
    }
    const id = Number(raw);
    if (id === env.adminId) {
      await sendMessage(env, chatId, "ID này là admin rồi, không cần thêm.");
      return;
    }
    try {
      const { error } = await sb.from("bot_users").upsert(
        {
          telegram_id: id,
          role: "user",
          added_by: from.id,
          added_at: new Date().toISOString(),
        },
        { onConflict: "telegram_id" },
      );
      if (error) throw error;
      await insertLog(sb, { ...logBase, result: "ok" });
      await sendMessage(env, chatId, `Đã thêm ID ${id} vào danh sách được phép.`, DISMISS_KEYBOARD);
      await setChatCommands(env, id, USER_COMMANDS);
    } catch {
      await sendMessage(env, chatId, "Không thêm được người dùng, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "removeuser") {
    const raw = (cmd.args[0] || "").trim();
    if (!isValidTelegramId(raw)) {
      await sendMessage(env, chatId, "ID không đúng. Dùng: /removeuser 123456789");
      return;
    }
    const id = Number(raw);
    if (id === env.adminId) {
      await sendMessage(env, chatId, "Không thể xóa admin.");
      return;
    }
    const { data: target } = await sb
      .from("bot_users")
      .select("role")
      .eq("telegram_id", id)
      .maybeSingle();
    if (target?.role === "admin") {
      await sendMessage(env, chatId, "ID này là admin, dùng /removeadmin để hạ quyền trước.");
      return;
    }
    try {
      const { data } = await sb
        .from("bot_users")
        .delete()
        .eq("telegram_id", id)
        .select("telegram_id");
      await insertLog(sb, { ...logBase, result: "ok" });
      await sendMessage(
        env,
        chatId,
        data && data.length > 0
          ? `Đã xóa ID ${id} khỏi danh sách.`
          : `ID ${id} không có trong danh sách.`,
        DISMISS_KEYBOARD,
      );
      if (data && data.length > 0) await setChatCommands(env, id, []);
    } catch {
      await sendMessage(env, chatId, "Không xóa được người dùng, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "addadmin") {
    if (!isPrimaryAdmin) {
      await sendMessage(env, chatId, "Chỉ admin chính mới thêm được admin.");
      return;
    }
    const raw = (cmd.args[0] || "").trim();
    if (!isValidTelegramId(raw)) {
      await sendMessage(env, chatId, "ID không đúng. Dùng: /addadmin 123456789");
      return;
    }
    const id = Number(raw);
    if (id === env.adminId) {
      await sendMessage(env, chatId, "ID này là admin rồi, không cần thêm.");
      return;
    }
    try {
      const { error } = await sb.from("bot_users").upsert(
        {
          telegram_id: id,
          role: "admin",
          added_by: from.id,
          added_at: new Date().toISOString(),
        },
        { onConflict: "telegram_id" },
      );
      if (error) throw error;
      await insertLog(sb, { ...logBase, result: "ok" });
      await sendMessage(env, chatId, `Đã thêm ID ${id} làm admin.`, DISMISS_KEYBOARD);
      await setChatCommands(env, id, ADMIN_COMMANDS);
    } catch {
      await sendMessage(env, chatId, "Không thêm được admin, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "removeadmin") {
    if (!isPrimaryAdmin) {
      await sendMessage(env, chatId, "Chỉ admin chính mới hạ quyền admin được.");
      return;
    }
    const raw = (cmd.args[0] || "").trim();
    if (!isValidTelegramId(raw)) {
      await sendMessage(env, chatId, "ID không đúng. Dùng: /removeadmin 123456789");
      return;
    }
    const id = Number(raw);
    if (id === env.adminId) {
      await sendMessage(env, chatId, "Không thể hạ quyền admin chính.");
      return;
    }
    try {
      const { data } = await sb
        .from("bot_users")
        .update({ role: "user" })
        .eq("telegram_id", id)
        .eq("role", "admin")
        .select("telegram_id");
      await insertLog(sb, { ...logBase, result: "ok" });
      await sendMessage(
        env,
        chatId,
        data && data.length > 0
          ? `Đã hạ ID ${id} về người dùng thường.`
          : `ID ${id} không phải admin.`,
        DISMISS_KEYBOARD,
      );
      if (data && data.length > 0) await setChatCommands(env, id, USER_COMMANDS);
    } catch {
      await sendMessage(env, chatId, "Không hạ quyền được, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "listusers") {
    try {
      const { data } = await sb
        .from("bot_users")
        .select("telegram_id, role, added_at")
        .order("added_at", { ascending: true })
        .limit(50);
      const rows = Array.isArray(data) ? data : [];
      const lines = [`Người dùng được phép (${rows.length}):`];
      for (const r of rows) {
        lines.push(`${r.telegram_id} — ${r.role === "admin" ? "admin" : "người dùng"}`);
      }
      if (rows.length === 0) lines.push("Chưa có người dùng nào được thêm.");
      lines.push(`Admin: ${env.adminId}`);
      await sendMessage(env, chatId, lines.join("\n"), DISMISS_KEYBOARD);
    } catch {
      await sendMessage(env, chatId, "Không đọc được danh sách người dùng, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "lichsu") {
    try {
      const { data } = await sb
        .from("bot_command_log")
        .select("telegram_id, username, command, shopee_count, tiktok_count, target_email, result, created_at")
        .order("created_at", { ascending: false })
        .limit(20);
      const rows = Array.isArray(data) ? data : [];
      if (rows.length === 0) {
        await sendMessage(env, chatId, "Chưa có lệnh nào được ghi.");
        return;
      }
      const lines = ["20 lệnh gần nhất:"];
      for (const r of rows) {
        const who = r.username ? `@${r.username}` : String(r.telegram_id);
        const counts =
          r.shopee_count !== null || r.tiktok_count !== null
            ? ` — Shopee ${r.shopee_count ?? 0}, TikTok ${r.tiktok_count ?? 0}`
            : "";
        lines.push(
          `${formatVnTime(r.created_at)} | ${who} | <code>/${r.command}</code>${counts} | ${r.result}`,
        );
      }
      await sendMessage(env, chatId, lines.join("\n"), DISMISS_KEYBOARD, "HTML");
    } catch {
      await sendMessage(env, chatId, "Không đọc được lịch sử, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "setting") {
    const parsed = parseSettingArgs(cmd.args);
    if (parsed.kind === "error") {
      await sendMessage(env, chatId, parsed.message);
      return;
    }
    if (parsed.kind === "show") {
      const current = await getDefaultPrinterEmail(sb);
      const filterOn = await getOnlyNoTracking(sb);
      const { entries } = await listPrinterUsers(sb);
      const lines = [
        current
          ? `Email máy in mặc định: ${current}`
          : "Chưa cài email máy in mặc định. Dùng /setting <email> để đặt.",
        `Lọc chỉ in đơn chưa có mã vận đơn: ${filterOn ? "đang bật" : "đang tắt"} (đổi bằng /setting loc on|off)`,
      ];
      if (entries.length > 0) {
        lines.push("", "Bấm vào 1 tài khoản bên dưới để đặt làm email máy in mặc định.");
        await sendMessage(env, chatId, lines.join("\n"), buildSettingPickerKeyboard(entries, current));
      } else {
        await sendMessage(env, chatId, lines.join("\n"), DISMISS_KEYBOARD);
      }
      return;
    }
    if (parsed.kind === "filter") {
      const ok = await setOnlyNoTracking(sb, parsed.on);
      await insertLog(sb, {
        ...logBase,
        result: ok ? "ok" : "failed",
      });
      await sendMessage(
        env,
        chatId,
        ok
          ? parsed.on
            ? "Đã bật lọc: chỉ in đơn chưa có mã vận đơn."
            : "Đã tắt lọc: in tất cả đơn đủ hàng như trước."
          : "Không lưu được cài đặt, thử lại sau.",
        DISMISS_KEYBOARD,
      );
      return;
    }
    const email = parsed.email;
    if (!isValidEmail(email)) {
      await sendMessage(env, chatId, "Email không đúng định dạng. Dùng: /setting abc@gmail.com");
      return;
    }
    const ok = await setDefaultPrinterEmail(sb, email);
    await insertLog(sb, {
      ...logBase,
      target_email: email,
      result: ok ? "ok" : "failed",
    });
    await sendMessage(
      env,
      chatId,
      ok
        ? `Đã đặt email máy in mặc định: ${email}`
        : "Không lưu được email, thử lại sau.",
      DISMISS_KEYBOARD,
    );
    return;
  }
}

// --- Xử lý nút bấm Xác nhận / Hủy ---
async function handleCallback(env: Env, sb: any, query: any) {
  const queryId = query.id;
  const answer = async (text?: string, showAlert = false) => {
    const payload: Record<string, unknown> = { callback_query_id: queryId };
    if (text) payload.text = text;
    if (showAlert) payload.show_alert = true;
    await tg(env, "answerCallbackQuery", payload);
  };

  const parsed = parseCallbackData(typeof query.data === "string" ? query.data : "");
  const presser = query.from;
  const msg = query.message;
  // Nút Hủy ở các tin trả kết quả/thông tin: xóa tin nhắn của bot.
  // Không kèm id nên xử lý riêng, trước khi tra bảng log.
  if (typeof query.data === "string" && query.data === "dismiss") {
    if (!presser || !msg?.chat) {
      await answer("Yêu cầu không hợp lệ.", true);
      return;
    }
    const dismissRole = await getUserRole(sb, Number(presser.id), env.adminId);
    if (dismissRole === "none") {
      await answer(DENIED_TEXT, true);
      return;
    }
    await tg(env, "deleteMessage", {
      chat_id: Number(msg.chat.id),
      message_id: msg.message_id,
    });
    await answer();
    return;
  }
  if (!parsed || !presser || !msg?.chat) {
    await answer("Yêu cầu không hợp lệ.", true);
    return;
  }
  const chatId = Number(msg.chat.id);
  const chatType = String(msg.chat.type || "");

  // Nút In lại (/inlai): logId mang id dòng print_requests, không
  // phải id log lệnh — rẽ nhánh riêng trước khi tra bảng log.
  if (parsed.kind === "resend") {
    if (chatType !== "private") {
      const groupOk = await isGroupAllowed(sb, chatId);
      if (!groupOk) {
        await answer("Nhóm này chưa được phép dùng bot.", true);
        return;
      }
    }
    const resendRole = await getUserRole(sb, Number(presser.id), env.adminId);
    if (resendRole === "none") {
      await answer(DENIED_TEXT, true);
      return;
    }
    const { data: req } = await sb
      .from("print_requests")
      .select("id, status, expires_at")
      .eq("id", parsed.logId)
      .maybeSingle();
    if (!req) {
      await answer("File in này không còn nữa.", true);
      return;
    }
    if (req.status === "pending") {
      await answer("File này đang chờ in rồi.");
      return;
    }
    if (req.expires_at && Date.now() > new Date(req.expires_at).getTime()) {
      await answer("Link file này đã hết hạn, tạo yêu cầu in mới.", true);
      return;
    }
    const { error } = await sb
      .from("print_requests")
      .update({ status: "pending" })
      .eq("id", parsed.logId);
    if (error) {
      await answer("Không gửi lại được, thử lại sau.", true);
      return;
    }
    await answer("Đã gửi lại popup in.");
    return;
  }

  // Nút Mã vận đơn / Cập nhật webhook / Xuất Excel (/mavandon):
  // logId mang id dòng print_requests — rẽ nhánh riêng trước khi
  // tra bảng log.
  if (parsed.kind === "codes" || parsed.kind === "refresh" || parsed.kind === "excel") {
    if (chatType !== "private") {
      const groupOk = await isGroupAllowed(sb, chatId);
      if (!groupOk) {
        await answer("Nhóm này chưa được phép dùng bot.", true);
        return;
      }
    }
    const codesRole = await getUserRole(sb, Number(presser.id), env.adminId);
    if (codesRole === "none") {
      await answer(DENIED_TEXT, true);
      return;
    }
    if (parsed.kind === "codes") {
      const ok = await sendTrackingChunks(env, sb, chatId, parsed.logId);
      if (ok) await answer();
      else await answer("Không tìm thấy file in này.", true);
      return;
    }
    if (parsed.kind === "excel") {
      await sendTrackingExcel(env, sb, chatId, parsed.logId, answer);
      return;
    }
    await refreshPrintRequestOrders(env, sb, chatId, parsed.logId, answer);
    return;
  }

  // Nút chọn tài khoản máy in (/setting): logId mang id user Auth
  // hoặc trực tiếp email — rẽ nhánh riêng trước khi tra bảng log,
  // chỉ admin mới được đổi email máy in mặc định.
  if (parsed.kind === "setprinter") {
    const printerRole = await getUserRole(sb, Number(presser.id), env.adminId);
    if (printerRole !== "admin") {
      await answer(NO_ADMIN_TEXT, true);
      return;
    }
    const key = String(parsed.logId || "").trim();
    let email = "";
    if (key.includes("@")) {
      email = key.toLowerCase();
    } else {
      try {
        const { data } = await sb.auth.admin.getUserById(key);
        email = typeof data?.user?.email === "string" ? data.user.email.trim().toLowerCase() : "";
      } catch {
        email = "";
      }
    }
    if (!isValidEmail(email)) {
      await answer("Không tìm thấy tài khoản này, chọn lại.", true);
      return;
    }
    const ok = await setDefaultPrinterEmail(sb, email);
    try {
      await insertLog(sb, {
        telegram_id: Number(presser.id),
        username: typeof presser.username === "string" ? presser.username : null,
        chat_id: chatId,
        command: "setting",
        target_email: email,
        result: ok ? "ok" : "failed",
      });
    } catch {
      /* Bỏ qua lỗi ghi log */
    }
    await answer(ok ? `Đã đặt email máy in mặc định: ${email}` : "Không lưu được email, thử lại sau.", !ok);
    if (ok) {
      await sendMessage(env, chatId, `Đã đặt email máy in mặc định: ${email}`, DISMISS_KEYBOARD);
    }
    return;
  }

  const { data: row } = await sb
    .from("bot_command_log")
    .select("*")
    .eq("id", parsed.logId)
    .maybeSingle();
  if (!row) {
    await answer("Yêu cầu này không còn hiệu lực, gửi lệnh in lại.", true);
    return;
  }
  if (Number(row.chat_id) !== chatId) {
    await answer("Yêu cầu này không thuộc đoạn chat này.", true);
    return;
  }
  if (chatType !== "private") {
    const groupOk = await isGroupAllowed(sb, chatId);
    if (!groupOk) {
      await answer("Nhóm này chưa được phép dùng bot.", true);
      return;
    }
  }
  const role = await getUserRole(sb, Number(presser.id), env.adminId);
  if (role === "none") {
    await answer(DENIED_TEXT, true);
    return;
  }
  if (row.result === "created") {
    await answer("Đã tạo yêu cầu in rồi.");
    return;
  }
  if (row.result === "confirming") {
    await answer("Đang xử lý, chờ một chút.");
    return;
  }
  if (row.result === "cancelled") {
    await answer("Yêu cầu này đã bị hủy.");
    return;
  }
  if (row.result !== "preview") {
    await answer("Yêu cầu này không còn hiệu lực, gửi lệnh in lại.", true);
    return;
  }
  if (isExpired(row.created_at, Date.now())) {
    await updateLog(sb, parsed.logId, { result: "expired" });
    await replaceMessageText(
      env,
      chatId,
      Number(msg.message_id),
      "Bản xem trước đã hết hạn, gửi lệnh in lại.",
    );
    await answer("Bản xem trước đã hết hạn.");
    return;
  }

  if (parsed.kind === "cancel") {
    await updateLog(sb, parsed.logId, { result: "cancelled" });
    await replaceMessageText(env, chatId, Number(msg.message_id), "Đã hủy.");
    await answer();
    return;
  }

  // Xác nhận: khóa chống chạy trùng (chỉ đổi preview -> confirming
  // khi dòng vẫn đang ở trạng thái preview). Telegram gửi lại update
  // khi webhook trả chậm nên khóa này tránh tạo trùng yêu cầu in.
  const { data: claimed } = await sb
    .from("bot_command_log")
    .update({ result: "confirming" })
    .eq("id", parsed.logId)
    .eq("result", "preview")
    .select("id");
  if (!claimed || claimed.length === 0) {
    const { data: fresh } = await sb
      .from("bot_command_log")
      .select("result")
      .eq("id", parsed.logId)
      .maybeSingle();
    await answer(
      fresh?.result === "created" ? "Đã tạo yêu cầu in rồi." : "Yêu cầu đang được xử lý.",
    );
    return;
  }

  await answer("Đang xử lý...");
  const targetEmail = String(row.target_email || "");
  const createdBy = `telegram:${presser.username || presser.id}`;
  // Kiểu gửi đơn sàn do người bấm chọn ở nút Xác nhận (:1 hãng tới
  // lấy, :2 gửi tại bưu cục); nút cũ không có hậu tố thì mặc định 1.
  const pickupType = parsed.kind === "confirm" ? (parsed.pickupType ?? 1) : 1;
  // Đơn lẻ (log có order_id): nút Xác nhận (đơn sàn) hoặc Có/Không
  // gửi ĐVVC (đơn admin) đều đi qua createSinglePrintRequest.
  const isSingle = !!row.order_id;
  const mid = await replaceMessageText(
    env,
    chatId,
    Number(msg.message_id),
    isSingle
      ? "Đang tạo yêu cầu in, chờ một chút..."
      : "Đang gửi đơn sang sàn và tạo yêu cầu in, chờ một chút...",
  );
  // Gửi đơn + lấy nhãn mất một lúc nên giữ "đang nhập..." trong lúc chờ.
  const stopTyping = startTyping(env, chatId);
  let result: any = null;
  let text: string;
  try {
    if (isSingle) {
      const sendToCarrier =
        parsed.kind === "carrier_yes"
          ? true
          : parsed.kind === "carrier_no"
          ? false
          : null;
      result = await callPrintAction(env, "createSinglePrintRequest", {
        targetEmail,
        createdBy,
        orderPickupType: pickupType,
        orderId: String(row.order_id),
        sendToCarrier,
      });
      text = buildSingleCreatedText(
        result
          ? { ...result, orderId: result.orderId || row.order_id, pickupType }
          : { success: false, message: "Không gọi được dịch vụ in." },
        targetEmail,
      );
    } else {
      // Gọi create với đúng kênh + giới hạn + ĐVVC + ngày đã xem trước (lưu trong log).
      result = await callPrintAction(env, "createPrintRequest", {
        targetEmail,
        createdBy,
        orderPickupType: pickupType,
        channel: row.channel || "both",
        limit: row.limit_count ?? null,
        carrier: row.carrier || null,
        untilDate: row.until_date || null,
      });
      text = buildCreatedText(
        result
          ? { ...result, channel: result.channel || row.channel || "both", pickupType }
          : { success: false, message: "Không gọi được dịch vụ in." },
        targetEmail,
      );
    }
  } finally {
    stopTyping();
  }
  await updateLog(sb, parsed.logId, {
    result: result?.success ? "created" : "failed",
    request_id: result?.requestId || null,
    shopee_count: result?.shopeeCount ?? row.shopee_count,
    tiktok_count: result?.tiktokCount ?? row.tiktok_count,
  });
  await replaceMessageText(env, chatId, mid, text, DISMISS_KEYBOARD);
}

// --- Xử lý tin nhắn ---
async function handleMessage(env: Env, sb: any, msg: any) {
  const from = msg.from;
  const chat = msg.chat;
  if (!from || !chat) return;
  const text = typeof msg.text === "string" ? msg.text : "";
  const parsed = parseCommand(text);
  if (!parsed) return; // Bỏ qua tin nhắn không phải lệnh.
  if (parsed.mentionedBot && parsed.mentionedBot !== BOT_USERNAME) return;
  const isGroup = chat.type === "group" || chat.type === "supergroup";
  const chatId = Number(chat.id);
  const role = await getUserRole(sb, Number(from.id), env.adminId);
  const isAdmin = role === "admin";
  const username = typeof from.username === "string" ? from.username : null;

  if (isGroup) {
    const registered = await isGroupAllowed(sb, chatId);
    if (!registered) {
      // Nhóm chưa đăng ký: chỉ /setnhom từ admin được xử lý, còn lại
      // im lặng (không lộ bot, không spam nhóm lạ).
      if (parsed.name === "setnhom" && isAdmin) {
        try {
          await sb.from("bot_groups").upsert(
            {
              chat_id: chatId,
              title: typeof chat.title === "string" ? chat.title : null,
              added_by: from.id,
              added_at: new Date().toISOString(),
            },
            { onConflict: "chat_id" },
          );
          await insertLog(sb, {
            telegram_id: from.id,
            username,
            chat_id: chatId,
            command: "setnhom",
            result: "ok",
          });
          await sendMessage(env, chatId, "Đã cho phép bot hoạt động trong nhóm này.", DISMISS_KEYBOARD);
          await setChatCommands(env, chatId, USER_COMMANDS);
        } catch {
          await sendMessage(env, chatId, "Không đăng ký được nhóm, thử lại sau.");
        }
      }
      return;
    }
    // Nhóm đã đăng ký.
    if (parsed.name === "setnhom") {
      if (isAdmin) await sendMessage(env, chatId, "Nhóm này đã được phép dùng bot rồi.", DISMISS_KEYBOARD);
      return;
    }
    if (parsed.name === "start") {
      if (role === "none") await sendMessage(env, chatId, DENIED_TEXT);
      else {
        await sendMessage(env, chatId, buildHelpText(role), DISMISS_KEYBOARD, "HTML");
        await setChatCommands(env, chatId, USER_COMMANDS);
      }
      return;
    }
    if (parsed.name === "help") {
      if (role === "none") await sendMessage(env, chatId, DENIED_TEXT);
      else await sendMessage(env, chatId, buildDetailedHelpText(role), DISMISS_KEYBOARD, "HTML");
      return;
    }
    if (parsed.name === "in" || parsed.name === "inshopee" || parsed.name === "intiktok") {
      if (role === "none") {
        await insertLog(sb, {
          telegram_id: from.id,
          username,
          chat_id: chatId,
          command: parsed.name,
          result: "denied",
        });
        await sendMessage(env, chatId, DENIED_TEXT);
        return;
      }
      await handleIn(env, sb, msg, parsed);
      return;
    }
    if (parsed.name === "kiemtra" || parsed.name === "inlai" || parsed.name === "mavandon") {
      if (role === "none") {
        await insertLog(sb, {
          telegram_id: from.id,
          username,
          chat_id: chatId,
          command: parsed.name,
          result: "denied",
        });
        await sendMessage(env, chatId, DENIED_TEXT);
        return;
      }
      if (parsed.name === "kiemtra") await handleKiemtra(env, sb, msg, parsed);
      else if (parsed.name === "inlai") await handleInlai(env, sb, msg, parsed);
      else await handleMaVanDon(env, sb, msg, parsed);
      return;
    }
    return; // Lệnh khác trong nhóm thì bỏ qua cho đỡ ồn.
  }

  // Chat riêng.
  if (parsed.name === "start") {
    await sendMessage(env, chatId, buildStartText(Number(from.id), role), DISMISS_KEYBOARD, "HTML");
    await setChatCommands(env, chatId, isAdmin ? ADMIN_COMMANDS : USER_COMMANDS);
    return;
  }
  if (parsed.name === "help") {
    await sendMessage(env, chatId, buildDetailedHelpText(role), DISMISS_KEYBOARD, "HTML");
    return;
  }
  if (role === "none") {
    await insertLog(sb, {
      telegram_id: from.id,
      username,
      chat_id: chatId,
      command: parsed.name,
      result: "denied",
    });
    await sendMessage(env, chatId, DENIED_TEXT);
    return;
  }
  if (parsed.name === "in" || parsed.name === "inshopee" || parsed.name === "intiktok") {
    await handleIn(env, sb, msg, parsed);
    return;
  }
  if (parsed.name === "kiemtra") {
    await handleKiemtra(env, sb, msg, parsed);
    return;
  }
  if (parsed.name === "inlai") {
    await handleInlai(env, sb, msg, parsed);
    return;
  }
  if (parsed.name === "mavandon") {
    await handleMaVanDon(env, sb, msg, parsed);
    return;
  }
  if (
    parsed.name === "adduser" ||
    parsed.name === "removeuser" ||
    parsed.name === "addadmin" ||
    parsed.name === "removeadmin" ||
    parsed.name === "listusers" ||
    parsed.name === "lichsu" ||
    parsed.name === "setting"
  ) {
    if (!isAdmin) {
      await insertLog(sb, {
        telegram_id: from.id,
        username,
        chat_id: chatId,
        command: parsed.name,
        result: "denied",
      });
      await sendMessage(env, chatId, NO_ADMIN_TEXT);
      return;
    }
    await handleAdmin(env, sb, msg, parsed);
    return;
  }
  await sendMessage(env, chatId, buildHelpText(role), DISMISS_KEYBOARD, "HTML");
}

async function handleUpdate(env: Env, sb: any, update: any) {
  if (update.callback_query) {
    await handleCallback(env, sb, update.callback_query);
    return;
  }
  if (update.message) {
    await handleMessage(env, sb, update.message);
    return;
  }
  // my_chat_member, chat_member...: không cần xử lý.
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  // Webhook Telegram không gửi JWT Supabase — xác thực bằng secret
  // token ở header. Sai/thiếu thì trả 200 im lặng (không lộ lý do).
  const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "";
  if (
    !verifyWebhookSecret(
      req.headers.get("X-Telegram-Bot-Api-Secret-Token"),
      webhookSecret,
    )
  ) {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  const update = await req.json().catch(() => null);
  if (!update || typeof update !== "object") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  const env = readEnv();
  let sb:any = createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false },
  });
  try {
    let tgValue = "";
    const { data: bootRows } = await sb.from("system_secrets").select("key,value").in("key", ["bot_db_split_flags", "bot_db_url", "image_db_key", "telegram_bot_enabled"]);
    const boot = Object.fromEntries((bootRows || []).map((r: any) => [r.key, r.value]));
    let flags: any = {}; try { flags = JSON.parse(boot.bot_db_split_flags || "{}"); } catch {}
    if (boot.bot_db_url && boot.image_db_key && (flags.config === "bot" || flags.telegram === "bot")) {
      const botDb = createClient(String(boot.bot_db_url).replace(/\/$/, ""), boot.image_db_key, { auth: { persistSession: false } });
      if (flags.config === "bot") {
        const { data } = await botDb.from("bot_kv").select("value").eq("key", "telegram_bot_enabled").maybeSingle();
        tgValue = data?.value || "";
      } else tgValue = boot.telegram_bot_enabled || "";
      if (flags.telegram === "bot") {
        const main = sb;
        sb = { auth: main.auth, rpc: (...a:any[]) => main.rpc(...a),
          from: (table:string) => ["bot_users","bot_groups","bot_command_log"].includes(table) ? botDb.from(table) : main.from(table) };
      }
    } else tgValue = boot.telegram_bot_enabled || "";
    if (tgValue === "off") return new Response("ok", { status: 200, headers: corsHeaders });
  } catch {}
  const work = handleUpdate(env, sb, update).catch((e) =>
    console.error("Lỗi xử lý update Telegram:", e),
  );
  // Trả 200 ngay để Telegram không gửi lại update; việc còn lại
  // (gọi preview/create, nhắn kết quả) chạy nền qua waitUntil.
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime && typeof runtime.waitUntil === "function") {
    runtime.waitUntil(work);
  } else {
    await work;
  }
  return new Response("ok", { status: 200, headers: corsHeaders });
});
