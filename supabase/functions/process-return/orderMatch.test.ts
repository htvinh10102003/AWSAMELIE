import assert from "node:assert/strict";
import test from "node:test";
import { nhanhOrderListByIdBody, pickExactNhanhOrder } from "./orderMatch.ts";

test("payload dùng filters.ids dạng mảng, không dùng filters.id", () => {
  assert.deepEqual(nhanhOrderListByIdBody(909549768), {
    filters: { ids: [909549768] },
    paginator: { size: 1 },
  });
});

test("guard: khớp đúng mã mới dùng, kể cả info.id dạng chuỗi/0 đầu", () => {
  const row = { info: { id: 909549768, status: 71 } };
  assert.equal(pickExactNhanhOrder([row], 909549768), row);
  assert.equal(pickExactNhanhOrder([{ info: { id: "0909549768" } }], 909549768)?.info.id, "0909549768");
});

test("guard: Nhanh trả đơn mới nhất khác mã -> null, giữ trạng thái local", () => {
  assert.equal(pickExactNhanhOrder([{ info: { id: 909761807, status: 71 } }], 909549768), null);
});

test("guard: rỗng/không phải mảng/mã không hợp lệ -> null", () => {
  assert.equal(pickExactNhanhOrder([], 123), null);
  assert.equal(pickExactNhanhOrder(null, 123), null);
  assert.equal(pickExactNhanhOrder([{ info: { id: 123 } }], NaN), null);
  assert.equal(pickExactNhanhOrder([{ info: { id: 123 } }], 0), null);
  assert.equal(pickExactNhanhOrder([{ info: {} }, {}], 123), null);
});

test("guard: nhiều dòng chỉ lấy dòng khớp; trùng 2 dòng khớp -> null", () => {
  const row = { info: { id: 123 } };
  assert.equal(pickExactNhanhOrder([{ info: { id: 999 } }, row], 123), row);
  assert.equal(pickExactNhanhOrder([row, { info: { id: 123 } }], 123), null);
});
