import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPersonalWebhookBody,
  classifyInterject,
  claimInterjectSlot,
  captureReplyFile,
  captureReplyText,
  runWithReplyCapture,
  sanitizePersonalChannelConfig,
  timingSafeEqualStr,
} from "./personal-channel.ts";

const cfg = sanitizePersonalChannelConfig({
  enabled: true,
  userMap: { "uid-vinh": "from-vinh", "uid-thao": "from-thao" },
  groupMap: { "thread-test": "chat-test" },
});

test("DM đã map thành webhook PRIVATE, gắn tag bot, giữ quote", () => {
  const r = buildPersonalWebhookBody(cfg, {
    channel: "dm", personalUid: "uid-vinh", threadId: "uid-vinh",
    senderName: "Tá Vinh", text: "checkhang 358", msgId: "m1", ts: 1766630400000,
    quote: { text: "đơn này sao rồi", authorName: "Bot Kho Amelie", authorIsSelf: true, msgId: "m0" },
  }, "bot-123");
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.body.source, "personal_listener");
  assert.equal(r.body.message.from.id, "from-vinh");
  assert.equal(r.body.message.chat.chat_type, "PRIVATE");
  assert.equal(r.body.message.text, "@Bot WMS Announcement checkhang 358");
  assert.equal(r.body.message.quoted_message.text, "đơn này sao rồi");
  assert.equal(r.body.message.quoted_message.from.id, "bot-123");
});

test("nhóm đã map, bỏ tag acc phụ ở đầu câu", () => {
  const r = buildPersonalWebhookBody(cfg, {
    channel: "group", personalUid: "uid-thao", threadId: "thread-test",
    senderName: "Thảo", text: "@Bot Kho Amelie doanh số tháng này", msgId: "m2",
    selfName: "Bot Kho Amelie",
  });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.body.message.chat.id, "chat-test");
  assert.equal(r.body.message.chat.chat_type, "GROUP");
  assert.equal(r.body.message.text, "@Bot WMS Announcement doanh số tháng này");
});

test("chưa map người/nhóm hoặc kênh tắt thì fail-closed", () => {
  const a = buildPersonalWebhookBody(cfg, { channel: "dm", personalUid: "uid-la", threadId: "x", text: "hi" });
  assert.deepEqual([a.ok, !a.ok && a.error], [false, "user_not_mapped"]);
  const b = buildPersonalWebhookBody(cfg, { channel: "group", personalUid: "uid-vinh", threadId: "thread-la", text: "hi" });
  assert.deepEqual([b.ok, !b.ok && b.error], [false, "group_not_mapped"]);
  const c = buildPersonalWebhookBody({ ...cfg, enabled: false }, { channel: "dm", personalUid: "uid-vinh", threadId: "x", text: "hi" });
  assert.deepEqual([c.ok, !c.ok && c.error], [false, "personal_channel_disabled"]);
});

test("sanitize config bỏ mục rỗng/không phải object", () => {
  const c = sanitizePersonalChannelConfig('{"enabled":true,"userMap":{" a ":"1","b":""},"groupMap":[1]}');
  assert.deepEqual(c, { enabled: true, userMap: { a: "1" }, groupMap: {}, interjectEnabled: true, interjectPerHour: 3 });
  assert.equal(sanitizePersonalChannelConfig("khong-phai-json").enabled, false);
});

test("timingSafeEqualStr đúng/sai/rỗng", () => {
  assert.equal(timingSafeEqualStr("khoa-bi-mat", "khoa-bi-mat"), true);
  assert.equal(timingSafeEqualStr("khoa-bi-mat", "khoa-bi-maX"), false);
  assert.equal(timingSafeEqualStr("", ""), false);
  assert.equal(timingSafeEqualStr("abc", "abcd"), false);
});

test("thu câu trả lời đồng thời không lẫn giữa các request", async () => {
  const job = (name: string, delay: number) => runWithReplyCapture(async () => {
    captureReplyText("chat", `${name}-1`);
    await new Promise((r) => setTimeout(r, delay));
    captureReplyText("chat", `${name}-2`);
    captureReplyFile("chat", `${name}.xlsx`, new Uint8Array([1, 2, 3]), "cap");
    return name;
  });
  const [a, b] = await Promise.all([job("A", 30), job("B", 5)]);
  assert.deepEqual(a.replies.map((r) => r.type === "text" ? r.text : r.filename), ["A-1", "A-2", "A.xlsx"]);
  assert.deepEqual(b.replies.map((r) => r.type === "text" ? r.text : r.filename), ["B-1", "B-2", "B.xlsx"]);
  const file = a.replies[2];
  assert.equal(file.type, "file");
  if (file.type === "file") assert.equal(file.base64, "AQID");
});

test("ngoài capture thì captureReply trả false (gửi thật như cũ)", () => {
  assert.equal(captureReplyText("chat", "hi"), false);
});

const interjectPayload = (text: string, extra: any = {}) => ({
  channel: "group", personalUid: "uid-thao", threadId: "thread-test",
  senderName: "Thảo", text, msgId: "mx", ...extra,
});

test("tự chen: câu hỏi kho hỏi chung thì chen", () => {
  assert.equal(classifyInterject(cfg, interjectPayload("mẫu 358 còn size M không nhỉ")).interject, true);
  assert.equal(classifyInterject(cfg, interjectPayload("đơn này đóng chưa mọi người")).interject, true);
  assert.equal(classifyInterject(cfg, interjectPayload("kho còn mẫu 590 size L không?")).interject, true);
});

test("tự chen: hỏi đích danh/chat thường/mơ hồ/nhạy cảm thì im", () => {
  assert.equal(classifyInterject(cfg, interjectPayload("chị Thủy ơi mẫu 358 còn size M không")).reason, "directed_name");
  assert.equal(classifyInterject(cfg, interjectPayload("@Thủy mẫu 358 còn không")).reason, "directed_mention");
  assert.equal(classifyInterject(cfg, interjectPayload("mẫu 358 còn size M không", { quote: { text: "để chị xem", authorPersonalUid: "uid-thuy", msgId: "q1" } })).reason, "directed_reply");
  assert.equal(classifyInterject(cfg, interjectPayload("hôm nay trời đẹp quá mọi người")).interject, false);
  assert.equal(classifyInterject(cfg, interjectPayload("mẫu 358 đẹp quá")).reason, "not_question");
  assert.equal(classifyInterject(cfg, interjectPayload("cái này sao rồi nhỉ")).reason, "not_warehouse");
  assert.equal(classifyInterject(cfg, interjectPayload("doanh số hôm nay bao nhiêu mọi người")).reason, "sensitive");
  assert.equal(classifyInterject(cfg, { ...interjectPayload("mẫu 358 còn size M không"), channel: "dm" }).reason, "not_group");
});

test("tự chen: tắt công tắc thì im, giới hạn giờ chặn lần thừa", () => {
  const off = { ...cfg, interjectEnabled: false };
  assert.equal(classifyInterject(off, interjectPayload("mẫu 358 còn size M không nhỉ")).reason, "interject_disabled");
  const now = 1_800_000_000_000;
  let ledger: any = {};
  for (let i = 0; i < 3; i++) {
    const r = claimInterjectSlot(ledger, "chat-test", 3, now + i * 1000);
    assert.equal(r.allowed, true); ledger = r.ledger;
  }
  assert.equal(claimInterjectSlot(ledger, "chat-test", 3, now + 4000).allowed, false);
  assert.equal(claimInterjectSlot(ledger, "chat-khac", 3, now + 4000).allowed, true);
  // Sau 1 giờ sổ cũ hết hạn.
  assert.equal(claimInterjectSlot(ledger, "chat-test", 3, now + 61 * 60 * 1000).allowed, true);
  assert.equal(claimInterjectSlot({}, "chat-test", 0, now).allowed, false);
});
