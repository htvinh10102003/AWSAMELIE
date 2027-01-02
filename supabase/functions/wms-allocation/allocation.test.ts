import assert from "node:assert/strict";
import test from "node:test";
import {
  allocateOrders,
  buildCompactAllocation,
  computePrintableDateChanges,
} from "./allocation.ts";

const order = (id: string, status: number, created_at: string, products: any[]) => ({
  id,
  status,
  created_at,
  order_products: products,
});
const line = (product_id: any, product_code: any, product_name: any, quantity: number) => ({
  product_id,
  product_code,
  product_name,
  quantity,
});

test("priority + greedy: đơn thiếu một phần vẫn giữ/trừ phần đã phân bổ", () => {
  const orders = [
    order("2", 54, "2027-01-02T00:00:00Z", [line("p1", "A", "Áo A", 2)]),
    order("1", 56, "2027-01-03T00:00:00Z", [
      line("p1", "A", "Áo A", 2),
      line("p2", "B", "Áo B", 1),
    ]),
    order("3", 56, "2027-01-01T00:00:00Z", [line("p1", "A", "Áo A", 1)]),
  ];
  const inventory = [
    { product_id: "p1", product_code: "A", product_name: "Áo A", on_hand: 3 },
    { product_id: "p2", product_code: "B", product_name: "Áo B", on_hand: 0 },
  ];

  const got = allocateOrders(orders, inventory, ["STATUS_56", "DATE_ASC"]);

  // STATUS_56 trước: đơn 3 lấy 1, đơn 1 lấy nốt 2 của p1 nhưng thiếu p2
  // nên holding; đơn 2 sau cùng hết p1 nên outOfStock.
  assert.deepEqual(got.printable.map((o) => o.id), ["3"]);
  assert.deepEqual(got.holding.map((o) => o.id), ["1"]);
  assert.deepEqual(got.outOfStock.map((o) => o.id), ["2"]);
  assert.deepEqual(got.holding[0].debug_shortItems, [
    { name: "Áo B", req: 1, allocated: 0, missing: 1, original: 0, remaining: 0 },
  ]);
  assert.deepEqual(got.outOfStock[0].debug_shortItems, [
    { name: "Áo A", req: 2, allocated: 0, missing: 2, original: 3, remaining: 0 },
  ]);
});

test("status 40 luôn printable và vẫn trừ tồn cho đơn sau", () => {
  const orders = [
    order("1", 40, "2027-01-01T00:00:00Z", [line("p1", "A", "Áo A", 5)]),
    order("2", 56, "2027-01-02T00:00:00Z", [line("p1", "A", "Áo A", 1)]),
  ];
  const inventory = [
    { product_id: "p1", product_code: "A", product_name: "Áo A", on_hand: 3 },
  ];

  const got = allocateOrders(orders, inventory, ["DATE_ASC"]);

  assert.deepEqual(got.printable.map((o) => o.id), ["1"]);
  assert.deepEqual(got.printable[0].debug_shortItems, []);
  assert.deepEqual(got.outOfStock.map((o) => o.id), ["2"]);
  assert.deepEqual(got.outOfStock[0].debug_shortItems, [
    { name: "Áo A", req: 1, allocated: 0, missing: 1, original: 3, remaining: -2 },
  ]);
});

test("fallback id -> code chuẩn hóa -> name chuẩn hóa, thiếu inventory thì hết hàng", () => {
  const orders = [
    order("1", 56, "2027-01-01T00:00:00Z", [line(" p1 ", "sai", "Sai", 1)]),
    order("2", 56, "2027-01-02T00:00:00Z", [line(null, "ao-a_01", "Sai", 1)]),
    order("3", 56, "2027-01-03T00:00:00Z", [line("", "", "áo a 01", 1)]),
    order("4", 56, "2027-01-04T00:00:00Z", [line(null, null, null, 1)]),
    order("5", 56, "2027-01-05T00:00:00Z", []),
  ];
  const inventory = [
    { product_id: "p1", product_code: "AO A 01", product_name: "Áo A-01", on_hand: 3 },
  ];

  const got = allocateOrders(orders, inventory, ["DATE_ASC"]);

  assert.deepEqual(got.printable.map((o) => o.id), ["1", "2", "3"]);
  assert.deepEqual(got.outOfStock.map((o) => o.id), ["4", "5"]);
  assert.equal(got.invalidCount, 1);
  assert.deepEqual(got.outOfStock[0].debug_shortItems, [
    { name: "Mã: null", req: 1, allocated: 0, missing: 1, original: 0, remaining: 0 },
  ]);
});

test("alias trùng: dòng inventory sau ghi đè code/name, id vẫn thắng fallback", () => {
  const inventory = [
    { product_id: "p1", product_code: "X", product_name: "Tên chung", on_hand: 1 },
    { product_id: "p2", product_code: "x", product_name: "Tên khác", on_hand: 1 },
    { product_id: "p3", product_code: "Y", product_name: "tên-chung", on_hand: 1 },
  ];
  const orders = [
    // id p1 thắng code X (code đang trỏ p2): lấy tồn p1.
    order("1", 56, "2027-01-01T00:00:00Z", [line("p1", "X", "Tên chung", 1)]),
    // Thiếu id, code X trỏ p2 (dòng sau ghi đè): lấy tồn p2.
    order("2", 56, "2027-01-02T00:00:00Z", [line(null, "X", "Tên khác", 1)]),
    // Thiếu id/code, name chuẩn hóa trỏ p3 (dòng sau ghi đè name của p1).
    order("3", 56, "2027-01-03T00:00:00Z", [line(null, "", "Tên chung", 1)]),
  ];

  const got = allocateOrders(orders, inventory, ["DATE_ASC"]);

  assert.deepEqual(got.printable.map((o) => o.id), ["1", "2", "3"]);
  assert.deepEqual(got.holding, []);
  assert.deepEqual(got.outOfStock, []);
});

test("printable_date changes: vào đủ hàng ghi, rớt đủ hàng xóa, ngoài đợt không đụng", () => {
  const changes = computePrintableDateChanges(
    [{ id: "1" }, { id: "2" }],
    [{ id: "3" }],
    [{ id: "4" }, { id: "5" }],
    {
      "2": "2027-01-01T00:00:00Z",
      "3": "2027-01-01T00:00:00Z",
      "5": "2027-01-01T00:00:00Z",
      "99": "2027-01-01T00:00:00Z",
    },
  );
  assert.deepEqual(changes, { insertIds: ["1"], deleteIds: ["3", "5"] });
});

test("compact response chỉ mang map tình trạng kho và trường tối thiểu", () => {
  const groups = allocateOrders(
    [{
      id: "10",
      status: 56,
      sale_channel: 42,
      carrier_name: "SPX Express",
      carrier_code: "SPX1",
      created_by_name: "Thảo",
      depot_id: 180540,
      created_at: "2027-01-01T00:00:00Z",
      printed_at: null,
      printable_date: "2027-01-02T00:00:00Z",
      raw_data: { secret: "không được mang theo" },
      description: "không mang theo",
      order_products: [line("p1", "A", "Áo A", 2)],
    }],
    [{ product_id: "p1", product_code: "A", product_name: "Áo A", on_hand: 1 }],
    [],
  );

  const compact = buildCompactAllocation(groups, 1, 2987);

  assert.equal(compact.mode, "compact");
  assert.equal(compact.total_orders, 1);
  assert.equal(compact.total_products, 2987);
  assert.deepEqual(compact.allocation["10"], {
    group: "holding",
    debug_shortItems: [
      { name: "Áo A", req: 2, allocated: 1, missing: 1, original: 1, remaining: 0 },
    ],
    printable_date: "2027-01-02T00:00:00Z",
    status: 56,
    sale_channel: 42,
    carrier_name: "SPX Express",
    carrier_code: "SPX1",
    created_by_name: "Thảo",
    depot_id: 180540,
    created_at: "2027-01-01T00:00:00Z",
    printed_at: null,
    has_products: true,
  });
  assert.doesNotMatch(JSON.stringify(compact), /raw_data|không được mang theo/);
});
