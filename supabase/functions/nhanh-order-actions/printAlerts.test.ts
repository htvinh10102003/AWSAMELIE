import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPageManifest,
  manifestMatchesPageCount,
  matchPrintCustomerAlerts,
  normalizeName,
  normalizePhone,
  notesByOrderId,
  resolveOverlayCfg,
  extractBillNoteValue,
  resolveBillNote,
  ruleMatchesOrder,
  summarizeAlertGroups,
  sanitizeBillNoteHtml,
  renderBillNoteHtml,
  billNotesByOrderId,
  normalizeBillNotePosition,
  billNotePositionOfRule,
  resolveBillNotePosition,
  billNoteRuleStrength,
} from "./printAlerts.ts";

const order = (over: Record<string, unknown> = {}) => ({
  id: 1,
  sale_channel: 42,
  customer_name: "Nguyễn Văn A",
  customer_phone: "+84901234567",
  ...over,
});

test("normalize phone/name khớp semantics web", () => {
  assert.equal(normalizePhone("+84 901.234.567"), "0901234567");
  assert.equal(normalizePhone("0901 234-567"), "0901234567");
  assert.equal(normalizeName("  Nguyễn   Văn Đạt "), "nguyen van dat");
});

test("rule OR tên/SĐT, kênh, tắt", () => {
  const rule = { customer_name: "Người Khác", phone: "0901234567", note: "x", channels: ["all"] };
  assert.equal(ruleMatchesOrder(rule, order()), true);
  assert.equal(ruleMatchesOrder({ ...rule, channels: ["tiktok"] }, order()), false);
  assert.equal(ruleMatchesOrder({ ...rule, enabled: false }, order()), false);
  assert.equal(ruleMatchesOrder({ customer_name: "Nguyễn Văn", note: "x" }, order()), false);
});

test("match + notes + summary không kèm SĐT", () => {
  const groups = matchPrintCustomerAlerts([order(), order({ id: 2 })], [
    { phone: "0901234567", note: "Gọi trước", enabled: true },
  ]);
  assert.deepEqual(notesByOrderId(groups).get("2"), ["Gọi trước"]);
  const summary = summarizeAlertGroups(groups);
  assert.deepEqual(summary[0].orderIds, ["1", "2"]);
  assert.equal(JSON.stringify(summary).includes("0901234567"), false);
});

test("manifest nhãn nhiều trang + lỗi không lệch", () => {
  const m = buildPageManifest([
    { orderId: 1, ok: true, pageCount: 2 },
    { orderId: 2, ok: false, error: "fetch lỗi" },
    { orderId: 3, ok: true, pageCount: 1 },
  ]);
  assert.deepEqual(m.pages.map((p) => p.orderId), ["1", "1", "3"]);
  assert.deepEqual(m.orderIds, ["1", "3"]);
  assert.equal(manifestMatchesPageCount(m, 3), true);
  assert.equal(manifestMatchesPageCount(m, 4), false);
});

test("overlay cfg đáy nhãn + clamp", () => {
  const cfg = resolveOverlayCfg(null, "shopee", 297, 420);
  assert.ok(cfg.yTop + cfg.boxHeight <= 420);
  assert.ok(cfg.x + cfg.width <= 297);
});


test("mẫu *cụm* và hành động chèn ghi chú", () => {
  assert.equal(ruleMatchesOrder({ customer_name: "*Văn*", note: "x" }, order()), true);
  assert.equal(ruleMatchesOrder({ phone: "*2345*", note: "x" }, order()), true);
  const groups = matchPrintCustomerAlerts([order()], [
    { phone: "0901234567", note: "Chỉ nhắc", action: "remind" },
    { phone: "0901234567", note: "Chỉ ghi chú", action: "note" },
  ]);
  assert.deepEqual(notesByOrderId(groups).get("1"), ["Chỉ ghi chú"]);
  assert.deepEqual(summarizeAlertGroups(groups).map((g) => g.action), ["remind", "note"]);
});

test("chèn bill cố định/trích sau #", () => {
  assert.equal(extractBillNoteValue("HPW #4435", "#"), "4435");
  const groups = matchPrintCustomerAlerts([
    order({ description: "HPW #4435" }),
    order({ id: 2, description: "HPW" }),
  ], [
    { phone: "0901234567", note: "Nhắc", action: "both", bill_note_mode: "fixed", bill_note_text: "Cố định" },
    { phone: "0901234567", note: "x", action: "note", bill_note_mode: "extract", bill_note_marker: "#", bill_note_template: "HPW #{value}" },
  ]);
  assert.deepEqual(notesByOrderId(groups).get("1"), ["HPW #4435"]); // trích riêng của đơn thắng cố định
  assert.deepEqual(notesByOrderId(groups).get("2"), ["Cố định"]);
  assert.equal(resolveBillNote({ action: "note", bill_note_mode: "extract", bill_note_marker: "#", bill_note_template: "{value}" }, { description: "HPW #4435" }), "4435");
});


test("HTML ghi chú an toàn + khung !", () => {
  const dirty = '<div onclick="x()"><script>alert(1)</script><strong style="color:#dc2626">!</strong>{note}<img src=x onerror=alert(1)></div>';
  assert.doesNotMatch(sanitizeBillNoteHtml(dirty), /script|onclick|onerror|img/i);
  const rule = { phone: "0901234567", action: "note", bill_note_mode: "extract", bill_note_marker: "#", bill_note_template: "HPW #{value}", bill_note_html: dirty, bill_note_style: { fontSize: 99 } };
  assert.match(renderBillNoteHtml(rule, order({ description: "HPW #4435<" })), /HPW #4435&lt;/);
  const groups = matchPrintCustomerAlerts([order({ description: "HPW #4435" })], [rule]);
  assert.equal(billNotesByOrderId(groups).get("1")?.[0].style.fontSize, 28);
});

test("vị trí khung ghi chú theo rule từng mặt in", () => {
  const pos = normalizeBillNotePosition({ bill: { x: 20, yTop: 100, width: 200 }, tiktok: { x: 10, yTop: 300, width: 150 } });
  assert.deepEqual(pos.bill, { x: 20, yTop: 100, width: 200, anchor: "page" });
  assert.equal(billNotePositionOfRule({}), null);
  assert.deepEqual(resolveBillNotePosition(pos, "bill", 594, 840), { x: 40, yTop: 200, width: 400, anchor: "page" });
  const groups = matchPrintCustomerAlerts([order({})], [{ phone: "0901234567", action: "note", bill_note_text: "X", bill_note_position: pos }]);
  assert.deepEqual(billNotesByOrderId(groups).get("1")?.[0].position?.tiktok, { x: 10, yTop: 300, width: 150, anchor: "page" });
  // K80 neo dưới nội dung: Y là khoảng cách từ cuối bill.
  const k80 = normalizeBillNotePosition({ k80: { x: 8, yTop: 8, width: 211, anchor: "content" } });
  assert.deepEqual(k80.k80, { x: 8, yTop: 8, width: 211, anchor: "content" });
  assert.deepEqual(resolveBillNotePosition(k80, "k80", 227, 460, 380), { x: 8, yTop: 388, width: 211, anchor: "content" });
  // Vị trí cũ mặc định 499 trên preview 567pt quy về ngay dưới nội dung.
  const legacy = normalizeBillNotePosition({ k80: { x: 8, yTop: 499, width: 211 } });
  assert.deepEqual(legacy.k80, { x: 8, yTop: 8, width: 211, anchor: "content" });
});

test("HPW kênh API thuộc Admin/ngoài sàn, rule \"HPW\" chứa cụm", () => {
  const hpw = order({ id: "910179956", sale_channel: 10, customer_name: "HPW - Nước Ngoài", customer_phone: "0919001656", description: "Zen\n#4422" });
  const groups = matchPrintCustomerAlerts([hpw], [
    { customer_name: '"HPW"', normalized_name: "hpw", channels: ["admin"], action: "note", bill_note_mode: "extract", bill_note_marker: "#", bill_note_template: "{value}" },
    { customer_name: "*nước ngoài*", channels: ["admin"], action: "note", bill_note_mode: "fixed", bill_note_text: "ĐƠN NƯỚC NGOÀI" },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(notesByOrderId(groups).get("910179956"), ["4422"]); // chỉ 1 khung
  assert.equal(billNotesByOrderId(groups).get("910179956")?.length, 1);
});


test("độ mạnh rule chèn bill: toàn bộ > neo đầu/cuối > chứa cụm", () => {
  const exact = { customer_name: "Nguyễn Văn A", action: "note", bill_note_text: "exact" };
  const anchored = { customer_name: "Nguyễn*", action: "note", bill_note_mode: "extract", bill_note_marker: "#", bill_note_template: "{value}" };
  const contains = { customer_name: "*Văn*", action: "note", bill_note_mode: "extract", bill_note_marker: "#", bill_note_template: "{value}" };
  const o = order({ description: "#123" });
  assert.ok(billNoteRuleStrength(exact, o) > billNoteRuleStrength(anchored, o));
  assert.ok(billNoteRuleStrength(anchored, o) > billNoteRuleStrength(contains, o));
  assert.deepEqual(notesByOrderId(matchPrintCustomerAlerts([o], [contains, anchored, exact])).get("1"), ["exact"]);
});
