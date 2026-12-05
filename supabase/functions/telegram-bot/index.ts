import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  BOT_USERNAME,
  NO_PRINTER_EMAIL_TEXT,
  buildConfirmKeyboard,
  buildCreatedText,
  buildHelpText,
  buildPreviewText,
  buildStartText,
  isExpired,
  isValidEmail,
  isValidTelegramId,
  parseCallbackData,
  parseCommand,
  parsePrintArgs,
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

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-telegram-bot-api-secret-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const FALLBACK_PROJECT_URL = "https://infljrayvhidhfimksfp.supabase.co";
const DEFAULT_PRINTER_EMAIL_KEY = "telegram_bot_default_printer_email";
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

async function sendMessage(
  env: Env,
  chatId: number,
  text: string,
  replyMarkup?: unknown,
): Promise<number | null> {
  const payload: Record<string, unknown> = { chat_id: chatId, text };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  const r = await tg(env, "sendMessage", payload);
  return r?.ok ? Number(r.result?.message_id) || null : null;
}

// Sửa text của 1 tin nhắn; sửa lỗi thì gửi tin mới, trả message_id
// đang giữ nội dung (hoặc null nếu cả hai đều lỗi).
async function replaceMessageText(
  env: Env,
  chatId: number,
  messageId: number | null,
  text: string,
): Promise<number | null> {
  if (messageId) {
    const r = await tg(env, "editMessageText", {
      chat_id: chatId,
      message_id: messageId,
      text,
      reply_markup: { inline_keyboard: [] },
    });
    if (r?.ok) return messageId;
  }
  return await sendMessage(env, chatId, text);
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

// --- Luồng /in, /inshopee, /intiktok: xem trước rồi chờ bấm Xác nhận ---
// Tham số sau lệnh: [giới hạn] [email] theo thứ tự nào cũng được.
// /inshopee 50 = chỉ in 50 đơn Shopee cũ nhất; /in 30 = 30 đơn tổng
// cả 2 kênh; không ghi giới hạn thì in tất cả đơn đủ điều kiện.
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

  const preview = await callPrintAction(env, "previewPrintRequest", {
    channel,
    limit: parsedArgs.limit,
  });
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
  if (counts.total === 0) {
    const lines = ["Không có đơn đủ hàng để in lúc này."];
    for (const w of warnings) lines.push(`Lưu ý: ${w}`);
    await insertLog(sb, {
      telegram_id: from.id,
      username,
      chat_id: chatId,
      command: cmd.name,
      channel,
      limit_count: parsedArgs.limit,
      shopee_count: 0,
      tiktok_count: 0,
      target_email: targetEmail,
      result: "preview-empty",
    });
    await sendMessage(env, chatId, lines.join("\n"));
    return;
  }

  const logId = await insertLog(sb, {
    telegram_id: from.id,
    username,
    chat_id: chatId,
    command: cmd.name,
    channel,
    limit_count: parsedArgs.limit,
    shopee_count: counts.shopee,
    tiktok_count: counts.tiktok,
    target_email: targetEmail,
    result: "preview",
  });
  const text = buildPreviewText(counts, targetEmail, warnings, eligibleCounts, channel);
  if (!logId) {
    await sendMessage(env, chatId, `${text}\n\nKhông ghi được bản xem trước, thử lại sau.`);
    return;
  }
  await sendMessage(env, chatId, text, buildConfirmKeyboard(logId));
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
      await sendMessage(env, chatId, `Đã thêm ID ${id} vào danh sách được phép.`);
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
      );
    } catch {
      await sendMessage(env, chatId, "Không xóa được người dùng, thử lại sau.");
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
      await sendMessage(env, chatId, lines.join("\n"));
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
          `${formatVnTime(r.created_at)} | ${who} | /${r.command}${counts} | ${r.result}`,
        );
      }
      await sendMessage(env, chatId, lines.join("\n"));
    } catch {
      await sendMessage(env, chatId, "Không đọc được lịch sử, thử lại sau.");
    }
    return;
  }

  if (cmd.name === "setting") {
    if (cmd.args.length === 0) {
      const current = await getDefaultPrinterEmail(sb);
      await sendMessage(
        env,
        chatId,
        current
          ? `Email máy in mặc định hiện tại: ${current}`
          : "Chưa cài email máy in mặc định. Dùng /setting <email> để đặt.",
      );
      return;
    }
    const email = cmd.args[0].trim().toLowerCase();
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
  if (!parsed || !presser || !msg?.chat) {
    await answer("Yêu cầu không hợp lệ.", true);
    return;
  }
  const chatId = Number(msg.chat.id);
  const chatType = String(msg.chat.type || "");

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
  const mid = await replaceMessageText(
    env,
    chatId,
    Number(msg.message_id),
    "Đang gửi đơn sang sàn và tạo yêu cầu in, chờ một chút...",
  );
  const targetEmail = String(row.target_email || "");
  const createdBy = `telegram:${presser.username || presser.id}`;
  // Gọi create với đúng kênh + giới hạn đã xem trước (lưu trong log).
  const result = await callPrintAction(env, "createPrintRequest", {
    targetEmail,
    createdBy,
    orderPickupType: 1,
    channel: row.channel || "both",
    limit: row.limit_count ?? null,
  });
  const text = buildCreatedText(
    result
      ? { ...result, channel: result.channel || row.channel || "both" }
      : { success: false, message: "Không gọi được dịch vụ in." },
    targetEmail,
  );
  await updateLog(sb, parsed.logId, {
    result: result?.success ? "created" : "failed",
    request_id: result?.requestId || null,
    shopee_count: result?.shopeeCount ?? row.shopee_count,
    tiktok_count: result?.tiktokCount ?? row.tiktok_count,
  });
  await replaceMessageText(env, chatId, mid, text);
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
          await sendMessage(env, chatId, "Đã cho phép bot hoạt động trong nhóm này.");
        } catch {
          await sendMessage(env, chatId, "Không đăng ký được nhóm, thử lại sau.");
        }
      }
      return;
    }
    // Nhóm đã đăng ký.
    if (parsed.name === "setnhom") {
      if (isAdmin) await sendMessage(env, chatId, "Nhóm này đã được phép dùng bot rồi.");
      return;
    }
    if (parsed.name === "start") {
      if (role === "none") await sendMessage(env, chatId, DENIED_TEXT);
      else await sendMessage(env, chatId, buildHelpText(role));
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
    return; // Lệnh khác trong nhóm thì bỏ qua cho đỡ ồn.
  }

  // Chat riêng.
  if (parsed.name === "start") {
    await sendMessage(env, chatId, buildStartText(Number(from.id), role));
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
  if (
    parsed.name === "adduser" ||
    parsed.name === "removeuser" ||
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
  await sendMessage(env, chatId, buildHelpText(role));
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
  const sb = createClient(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false },
  });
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
