import assert from "node:assert/strict";
import test from "node:test";
import {
  compareExtensionVersion,
  historiesReusable,
  isNhanhPermissionMessage,
  sanitizeHistoryRecordsInput,
} from "./logic.ts";

test("circuit-breaker: nhan dien loi quyen loadhandovers", () => {
  assert.equal(isNhanhPermissionMessage(["Bạn không có quyền truy cập trang này"]), true);
  assert.equal(isNhanhPermissionMessage(["Khong co quyen truy cap trang nay"]), true);
  assert.equal(isNhanhPermissionMessage(["Không tìm thấy đơn"]), false);
  assert.equal(isNhanhPermissionMessage(null), false);
  assert.equal(isNhanhPermissionMessage("Bạn không có quyền truy cập trang này"), false);
});

test("inspect gate: so phien ban extension", () => {
  assert.ok(compareExtensionVersion("0.4.7", "0.4.8") < 0);
  assert.equal(compareExtensionVersion("0.4.8", "0.4.8"), 0);
  assert.ok(compareExtensionVersion("0.5.0", "0.4.8") > 0);
  assert.ok(compareExtensionVersion(null, "0.4.8") < 0);
  assert.ok(compareExtensionVersion("", "0.4.8") < 0);
});

test("tai dung histories: tuoi 0..10s, lech tuong lai toi da 2s", () => {
  const now = 1_800_000_000_000;
  assert.equal(historiesReusable(now, now), true);
  assert.equal(historiesReusable(now - 10_000, now), true);
  assert.equal(historiesReusable(now - 10_001, now), false);
  assert.equal(historiesReusable(now + 2_000, now), true);
  assert.equal(historiesReusable(now + 2_001, now), false);
  assert.equal(historiesReusable(null, now), false);
  assert.equal(historiesReusable("abc", now), false);
});

test("sanitize records truoc khi gui lai payload tick", () => {
  const out = sanitizeHistoryRecordsInput([
    { id: 999, typeId: 16, statusId: 72, handoverId: 6962, secret: "x" },
    null,
  ]);
  assert.equal(out?.length, 2);
  assert.deepEqual(out?.[0], {
    id: "999", typeId: 16, typeName: "", statusId: 72, statusName: "",
    totalQuantity: 0, totalProductValue: 0, createdAt: "",
    handoverId: 6962, createdBy: null,
  });
  assert.equal(sanitizeHistoryRecordsInput("nope"), null);
});
