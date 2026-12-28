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
  ruleMatchesOrder,
  summarizeAlertGroups,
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
