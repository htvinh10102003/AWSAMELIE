import assert from "node:assert/strict";
import test from "node:test";
import {
  addPendingAction,
  classifyPendingReply,
  formatPendingConfirmPrompt,
  parsePendingActions,
  serializePendingActions,
  splitPendingActions,
  type PendingActionItem,
} from "./pending-actions.ts";

const now = Date.parse("2026-12-21T07:33:00Z");
const item = (patch: Partial<PendingActionItem> = {}): PendingActionItem => ({
  id: patch.id || "id-1",
  code: patch.code || "TT101",
  chatId: "group-1",
  fromId: "requester",
  requesterId: "requester",
  requesterName: "Người yêu cầu",
  action: { type: "cancel_order", orderId: "900000183", ecomOrderId: "261220ABC", carrierCode: "SPXVN123" },
  aliases: ["900000183", "261220ABC", "SPXVN123"],
  label: "hủy đơn 261220ABC",
  at: now,
  expiresAt: now + 5 * 60 * 1000,
  ...patch,
});

test("legacy single pending object still parses and expires", () => {
  const legacy = JSON.stringify({ chatId: "g", fromId: "u", actorName: "A", action: { type: "cancel_order", orderId: "1" }, at: now });
  assert.equal(parsePendingActions(legacy).length, 1);
  assert.equal(splitPendingActions(legacy, now + 5 * 60 * 1000).alive.length, 1);
  assert.equal(splitPendingActions(legacy, now + 5 * 60 * 1000 + 1).expired.length, 1);
});

test("multiple pending actions do not overwrite each other; exact duplicate is reused", () => {
  const first = item();
  const second = item({ id: "id-2", code: "TT102", action: { type: "print_request", channel: "shopee", orderId: "900000184" }, aliases: ["900000184"], label: "in Shopee đơn 900000184" });
  const added = addPendingAction([first], second, now);
  assert.equal(added.items.length, 2);
  const duplicate = addPendingAction(added.items, { ...first, id: "id-3", code: "TT103" }, now);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.items.length, 2);
  assert.equal(parsePendingActions(serializePendingActions(added.items, now)).length, 2);
});

test("natural affirmations confirm a single pending action", () => {
  for (const text of [
    "@Bot WMS Announcement xacnhan",
    "oke hủy đi em nhé",
    "hủy đi em nhé",
    "hủy nhé",
    "ừ làm đi",
    "duyệt",
    "chốt em",
    "được rồi",
    "vâng em",
    "tiến hành luôn",
  ]) {
    const decision = classifyPendingReply(text, [item()]);
    assert.equal(decision.kind, "confirm", text);
    assert.equal(decision.item?.code, "TT101", text);
  }
});

test("negation and bare huy withdraw instead of executing", () => {
  for (const text of ["huy", "không hủy", "thôi đừng làm", "khoan đã", "bỏ yêu cầu này", "không đồng ý"]) {
    assert.equal(classifyPendingReply(text, [item()]).kind, "reject", text);
  }
  const print = item({ action: { type: "print_request", channel: "shopee" }, label: "in Shopee" });
  assert.equal(classifyPendingReply("hủy nhé", [print]).kind, "reject");
  assert.equal(classifyPendingReply("in đi em", [print]).kind, "confirm");
});

test("questions, fresh requests and ordinary chat do not confirm", () => {
  for (const text of [
    "oke chưa em?",
    "hủy được không",
    "hủy đơn 900000183 giúp em",
    "đơn này còn mã nào chưa đủ hàng",
    "oke nhưng kiểm tra lại đã",
    "nếu oke thì báo anh",
  ]) assert.equal(classifyPendingReply(text, [item()]).kind, "none", text);
});

test("multiple pending actions require an order, action, channel or code selector", () => {
  const cancel = item();
  const print = item({ id: "id-2", code: "TT102", action: { type: "print_request", channel: "shopee", orderId: "900000184" }, aliases: ["900000184"], label: "in Shopee đơn 900000184" });
  assert.equal(classifyPendingReply("oke em", [cancel, print]).kind, "ambiguous");
  assert.equal(classifyPendingReply("oke hủy đơn 900000183", [cancel, print]).item?.code, "TT101");
  assert.equal(classifyPendingReply("in Shopee đi", [cancel, print]).item?.code, "TT102");
  assert.equal(classifyPendingReply("duyệt TT102", [cancel, print]).item?.code, "TT102");
  assert.equal(classifyPendingReply("oke đơn 999999999", [cancel, print]).kind, "ambiguous");
});

test("same action type on two orders remains ambiguous without order selector", () => {
  const a = item();
  const b = item({ id: "id-2", code: "TT102", action: { type: "cancel_order", orderId: "900000184" }, aliases: ["900000184"], label: "hủy đơn 900000184" });
  assert.equal(classifyPendingReply("hủy đi em", [a, b]).kind, "ambiguous");
  assert.equal(classifyPendingReply("hủy đơn 900000184 đi", [a, b]).item?.code, "TT102");
});

test("reject all is explicit and safe", () => {
  const decision = classifyPendingReply("thôi hủy hết đi", [item(), item({ id: "2", code: "TT102" })]);
  assert.equal(decision.kind, "reject_all");
  assert.equal(decision.candidates.length, 2);
});

import { extractReplyContext, extractSentMessageId } from "./pending-actions.ts";

test("reply prompt message_id selects the exact pending action", () => {
  const a = item({ promptMessageId: "msg-a", promptText: "Em xác nhận hủy đơn 261220ABC này nhé? Mã yêu cầu TT101" });
  const b = item({ id: "id-2", code: "TT102", action: { type: "cancel_order", orderId: "900000184" }, aliases: ["900000184"], label: "hủy đơn 900000184", promptMessageId: "msg-b" });
  const decision = classifyPendingReply("oke em", [a, b], { isReply: true, messageId: "msg-b", quotedText: "" });
  assert.equal(decision.kind, "confirm");
  assert.equal(decision.item?.code, "TT102");
});

test("quoted prompt text selects by request code without making the quote itself approval", () => {
  const a = item();
  const b = item({ id: "id-2", code: "TT102", action: { type: "print_request", channel: "shopee" }, aliases: ["shopee"], label: "in Shopee 10 đơn" });
  const quote = "Em xác nhận in Shopee 10 đơn này nhé? Mã yêu cầu TT102";
  assert.equal(classifyPendingReply("oke nhé", [a, b], { isReply: true, quotedText: quote }).item?.code, "TT102");
  assert.equal(classifyPendingReply("sao vậy em", [a, b], { isReply: true, quotedText: quote }).kind, "none");
  assert.equal(classifyPendingReply("không", [a, b], { isReply: true, quotedText: quote }).kind, "reject");
});

test("reply without quote payload falls back to newest prompt in the chat", () => {
  const a = item({ promptSentAt: now });
  const b = item({ id: "id-2", code: "TT102", action: { type: "print_request", channel: "tiktok" }, aliases: ["tiktok"], label: "in TikTok 5 đơn", promptSentAt: now + 1000 });
  assert.equal(classifyPendingReply("oke em", [a, b], { isReply: true }).item?.code, "TT102");
  assert.equal(classifyPendingReply("oke em", [a, b]).kind, "ambiguous");
});

test("reply context and sent message id parse documented and variant shapes", () => {
  assert.deepEqual(
    extractReplyContext({ reply_to_message: { message_id: "m1", text: "Em xác nhận hủy đơn X này nhé?", from: { id: "bot", display_name: "Bot WMS Announcement" } } }, {}),
    { isReply: true, messageId: "m1", quotedText: "Em xác nhận hủy đơn X này nhé?", authorId: "bot", authorName: "Bot WMS Announcement" },
  );
  assert.equal(extractReplyContext({ quoted_message_id: "m2" }, {}).messageId, "m2");
  assert.equal(extractReplyContext({ text: "oke" }, {}).isReply, false);
  assert.equal(extractSentMessageId({ ok: true, result: { message_id: "sent-1" } }), "sent-1");
  assert.equal(extractSentMessageId({ data: { id: 123 } }), "123");
});


test("confirmation prompt is only the short question", () => {
  assert.equal(
    formatPendingConfirmPrompt(item({ label: "hủy đơn 261220ABC", requesterName: "Thảo", code: "TTSECRET" })),
    "Em xác nhận hủy đơn 261220ABC của Thảo nhé ạ?",
  );
  assert.equal(
    formatPendingConfirmPrompt(item({ label: "in Shopee 10 đơn", requesterName: "Long" })),
    "Em xác nhận in Shopee 10 đơn của Long nhé ạ?",
  );
  assert.equal(
    formatPendingConfirmPrompt(item({ label: "sửa ghi chú nội bộ đơn 900000183", requesterName: "" })),
    "Em xác nhận sửa ghi chú nội bộ đơn 900000183 nhé ạ?",
  );
});
