import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPersonalWebhookBody,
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
  assert.deepEqual(c, { enabled: true, userMap: { a: "1" }, groupMap: {} });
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
