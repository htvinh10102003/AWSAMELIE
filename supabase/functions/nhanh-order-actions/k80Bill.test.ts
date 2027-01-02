import assert from "node:assert/strict";
import test from "node:test";
import { buildK80BillModel, code128BarWidths, K80_BILL_WIDTH_PT, layoutK80Bill } from "./k80Bill.ts";

// Ca thật đơn 914984896 (2 SP) + 914909572 (1 SP) như ảnh Vinh gửi.
const rawTwoProducts = {
  info: { id: 914984896, depotId: 180540 },
  carrier: { customerShipFee: 0 },
  payment: { codAmount: 1979000, discount: { amount: 220000 } },
  products: [
    { name: "IMANI 821 - Beige - M", quantity: 1, price: 1200000 },
    { name: "THERESA 698 - Xanh da trời - M", quantity: 1, price: 999000 },
  ],
  shippingAddress: {
    name: "Mỹ Linh Đinh Nguyễn",
    mobile: "0939859196",
    address: "Tổ 31 .ấp 2, xã thanh hưng . Đồng tháp",
    location: "Xã An Thái Trung, Huyện Cái Bè, Tiền Giang",
  },
  description: "",
  private_description: "30/12/2026 22:14:02",
};

// Đo chữ xấp xỉ Roboto: ~0.5em/ký tự thường, đậm rộng hơn chút.
const measure = (text: string, bold: boolean, size: number) =>
  text.length * size * (bold ? 0.54 : 0.5);

test("K80 model matches Nhanh bill totals", () => {
  const model = buildK80BillModel(rawTwoProducts);
  assert.ok(model);
  assert.equal(model.shopName, "Amelie");
  assert.equal(model.codAmount, 1979000);
  assert.equal(model.discount, 220000);
  assert.equal(model.total, 2199000);
  assert.equal(model.note, ""); // private_description không in
  assert.match(model.recipientLine, /Mỹ Linh Đinh Nguyễn - 0939859196 - Tổ 31/);
  assert.match(model.recipientLine, /Tiền Giang$/);
});

test("K80 layout is full 80mm width with aligned SL/price columns", () => {
  const model = buildK80BillModel(rawTwoProducts)!;
  const layout = layoutK80Bill(model, measure);
  assert.equal(layout.width, K80_BILL_WIDTH_PT);
  assert.ok(layout.contentBottom > 250 && layout.height > layout.contentBottom);
  const allRuns = layout.lines.flatMap((l) => l.runs);
  // Mọi run nằm trong khổ giấy, nội dung chạm gần mép phải (tràn ngang).
  for (const run of allRuns) {
    assert.ok(run.x >= 0, run.text);
    assert.ok(run.x + measure(run.text, run.bold, run.size) <= layout.width + 0.01, run.text);
  }
  const priceRuns = allRuns.filter((r) => ["1.200.000", "999.000", "Giá"].includes(r.text));
  assert.equal(priceRuns.length, 3);
  const rightEdges = priceRuns.map((r) => r.x + measure(r.text, r.bold, r.size));
  assert.ok(Math.max(...rightEdges) - Math.min(...rightEdges) < 0.01, "Giá thẳng cột phải");
  const qtyRuns = allRuns.filter((r) => r.text === "SL" || r.text === "1");
  assert.ok(qtyRuns.length >= 3);
  const qtyCenters = qtyRuns.map((r) => r.x + measure(r.text, r.bold, r.size) / 2);
  assert.ok(Math.max(...qtyCenters) - Math.min(...qtyCenters) < 0.01, "SL thẳng cột giữa");
  // Tên SP dài xuống dòng trong cột tên, không đè cột SL/Giá.
  const theresa = allRuns.filter((r) => r.text.includes("THERESA") || r.text.includes("trời"));
  assert.ok(theresa.length >= 1);
  for (const run of theresa) assert.ok(run.x + measure(run.text, run.bold, run.size) <= layout.columns.nameX + layout.columns.nameWidth + 0.01);
  // Tổng kết thẳng cột giá trị, nhãn không bị bẻ dọc từng chữ.
  const totalRun = allRuns.find((r) => r.text === "2.199.000")!;
  const discountRun = allRuns.find((r) => r.text === "220.000")!;
  assert.equal(totalRun.x, discountRun.x);
  assert.ok(allRuns.some((r) => r.text === "Chiết Khấu:"));
  assert.ok(allRuns.some((r) => r.text === "Tổng Tiền:"));
});

test("K80 barcode is Code128 with checksum and stop", () => {
  const widths = code128BarWidths("914909572");
  // 9 ký tự + start + checksum = 11 symbol x11 module + stop 13.
  assert.equal(widths.reduce((a, b) => a + b, 0), 11 * 11 + 13);
  assert.deepEqual(widths.slice(0, 6), [2, 1, 1, 2, 1, 4]); // Start B = 104
});

test("K80 mẫu HPW 916345202: phí ship không đè nhãn, ghi chú giữ dòng", () => {
  const model = buildK80BillModel({
    info: { id: 916345202, depotId: 180540 },
    carrier: { customerShipFee: 255000 },
    payment: { codAmount: 0, discount: { amount: 0 } },
    products: [
      { name: "MAEVA 650 - Xanh da trời - S", quantity: 1, price: 1657500 },
      { name: "RIPPLY 674 - Xanh da trời - S", quantity: 1, price: 1785000 },
    ],
    shippingAddress: {
      name: "HPW - Nước Ngoài",
      mobile: "0919001656",
      address: "Số 46, ngõ 189 Hoàng Hoa Thám, Ngọc Hồ, Ba Đình, Hà Nội",
      location: "Phường Ngọc Hà, Quận Ba Đình, Hà Nội",
    },
    description: "Leann Lu\n450 W Longden Ave\nArcadia CA 91007\nUnited States\n+1 626-616-9936\n#4441",
  })!;
  assert.equal(model.note.split("\n").length, 6);
  const layout = layoutK80Bill(model, measure, { reserveBottom: 62 });
  const runs = layout.lines.flatMap((l) => l.runs.map((r) => ({ ...r, yTop: l.yTop })));
  const shipLabel = runs.find((r) => r.text === "Phí Ship báo khách:")!;
  const shipValue = runs.find((r) => r.text === "255.000")!;
  assert.ok(shipValue.x >= shipLabel.x + measure(shipLabel.text, true, shipLabel.size));
  // Chiết khấu 0 để trống như Nhanh; tổng tiền thẳng cột giá trị.
  assert.ok(!runs.some((r) => r.text === "0" && r.yTop > shipLabel.yTop));
  const total = runs.find((r) => r.text === "3.442.500")!;
  const noteFirst = runs.find((r) => r.text === "Leann Lu")!;
  assert.equal(total.x, noteFirst.x);
  for (const text of ["450 W Longden Ave", "Arcadia CA 91007", "United States", "+1 626-616-9936", "#4441"]) {
    assert.ok(runs.some((r) => r.text === text && r.x === noteFirst.x), text);
  }
  assert.ok(layout.height >= layout.contentBottom + 62);
});
