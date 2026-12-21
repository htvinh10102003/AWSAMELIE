import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkOrderStockConclusion, formatCheckOrderStock } from "./check-order.ts";

const products = [
  { product_name: "ZENDAYA 782 - Vàng - M", quantity: 4 },
  { product_name: "ZENDAYA 782 - Vàng - L", quantity: 3 },
  { product_name: "KATLA 792 - Xanh biển nhạt - S", quantity: 1 },
];

test("all products in stock says the order is fully stocked and lists products", () => {
  assert.equal(
    formatCheckOrderStock("900000183", products, []),
    [
      "Đơn đã đủ hết rồi nhé ạ (900000183):",
      "ZENDAYA 782 - Vàng - M x4",
      "ZENDAYA 782 - Vàng - L x3",
      "KATLA 792 - Xanh biển nhạt - S x1",
    ].join("\n"),
  );
});

test("one missing size keeps the existing available-products message", () => {
  const message = formatCheckOrderStock("900000183", products, ["ZENDAYA 782 - Vàng - L"]);
  assert.equal(
    message,
    [
      "Đơn 900000183 đã có:",
      "ZENDAYA 782 - Vàng - M x4",
      "KATLA 792 - Xanh biển nhạt - S x1",
    ].join("\n"),
  );
  assert.doesNotMatch(message, /đủ hết/);
});

test("all products missing keeps the existing no-available-product message", () => {
  assert.equal(
    formatCheckOrderStock("900000183", products, products.map((p) => p.product_name)),
    "Đơn 900000183 đã có:\nChưa có sản phẩm nào đủ hàng",
  );
});

test("missing allocation data does not claim the order is fully stocked", () => {
  const message = formatCheckOrderStock("900000183", products, null);
  assert.match(message, /^Đơn 900000183: chưa kiểm tra được tồn kho lúc này ạ/);
  assert.match(message, /Sản phẩm trong đơn:/);
  assert.doesNotMatch(message, /đủ hết|đã có/);
});

test("missing product data is reported as unchecked", () => {
  assert.equal(
    formatCheckOrderStock("900000183", [], []),
    "Đơn 900000183: chưa kiểm tra được tồn kho vì đơn chưa có dữ liệu sản phẩm ạ",
  );
});

test("AI order conclusion distinguishes full, missing, and unknown stock", () => {
  assert.equal(checkOrderStockConclusion(products, []), "Đơn đã đủ hết rồi nhé ạ");
  assert.equal(
    checkOrderStockConclusion(products, ["ZENDAYA 782 - Vàng - L thiếu 1"]),
    "Đang thiếu: ZENDAYA 782 - Vàng - L thiếu 1",
  );
  assert.equal(checkOrderStockConclusion(products, null), "Chưa kiểm tra được tồn kho lúc này");
  assert.equal(checkOrderStockConclusion([], []), "Chưa kiểm tra được tồn kho lúc này");
});

test("zalo-notify and wms-mcp check-order copies stay byte-identical", () => {
  const zalo = readFileSync(new URL("./check-order.ts", import.meta.url));
  const mcp = readFileSync(new URL("../wms-mcp/check-order.ts", import.meta.url));
  assert.deepEqual(zalo, mcp);
});
