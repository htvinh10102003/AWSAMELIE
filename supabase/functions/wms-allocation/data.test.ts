import assert from "node:assert/strict";
import test from "node:test";
import { allocateOrders } from "./allocation.ts";
import {
  fetchConfigMap,
  fetchInventoryCandidates,
  fetchInventoryTotal,
  fetchRowsByIds,
  normalizedKeyPattern,
  trimmedIdPattern,
} from "./data.ts";

// Fake Supabase tối thiểu: hỗ trợ select/in/filter(match|imatch)/order/
// range + count exact/head, ghi lại mọi query để assert phạm vi kéo.
function fakeSupabase(tables: Record<string, any[]>) {
  const calls: any[] = [];
  const sb = {
    from(table: string) {
      const call: any = { table, filters: [] };
      calls.push(call);
      let rows = [...(tables[table] || [])];
      const builder: any = {
        select(sel: string, opts?: any) {
          call.select = sel;
          call.withCount = opts?.count === "exact";
          call.head = Boolean(opts?.head);
          return builder;
        },
        in(col: string, vals: any[]) {
          call.filters.push(["in", col, vals]);
          const wanted = new Set(vals.map(String));
          rows = rows.filter((row) => wanted.has(String(row[col])));
          return builder;
        },
        filter(col: string, op: string, pattern: string) {
          call.filters.push(["filter", col, op, pattern]);
          const re = new RegExp(pattern, op === "imatch" ? "i" : "");
          rows = rows.filter((row) => re.test(String(row[col] ?? "")));
          return builder;
        },
        order(col: string, opts?: any) {
          call.order = [col, opts?.ascending];
          rows.sort((a, b) => String(a[col]).localeCompare(String(b[col]), "en-US"));
          return builder;
        },
        range(from: number, to: number) {
          call.range = [from, to];
          return Promise.resolve({
            data: rows.slice(from, to + 1),
            count: call.withCount ? rows.length : null,
            error: null,
          });
        },
        then(resolve: any, reject: any) {
          return Promise.resolve({
            data: call.head ? null : rows,
            count: call.withCount ? rows.length : null,
            error: null,
          }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  return { sb, calls };
}

test("config chỉ kéo 2 key cần thiết; tổng inventory chỉ đếm head", async () => {
  const { sb, calls } = fakeSupabase({
    system_configs: [
      { key: "print_allowed_statuses", value: "54,56", description: "x" },
      { key: "print_priority_mode", value: "DATE_ASC", description: "y" },
      { key: "secret_khac", value: "không kéo", description: "z" },
    ],
    product_inventories: [
      { product_id: "p1" },
      { product_id: "p2" },
      { product_id: "p3" },
    ],
  });

  assert.deepEqual(await fetchConfigMap(sb), {
    print_allowed_statuses: "54,56",
    print_priority_mode: "DATE_ASC",
  });
  assert.equal(await fetchInventoryTotal(sb), 3);
  assert.equal(calls[0].select, "key, value");
  assert.deepEqual(calls[0].filters, [
    ["in", "key", ["print_allowed_statuses", "print_priority_mode"]],
  ]);
  assert.equal(calls[1].head, true);
});

test("rows by ids: chunk song song, dedupe, chỉ ID được hỏi", async () => {
  const ids = Array.from({ length: 450 }, (_, i) => String(i + 1));
  const { sb, calls } = fakeSupabase({
    orders_printabledate: [
      ...ids.map((id) => ({ order_id: id, printable_date: "2027-01-01" })),
      { order_id: "9999", printable_date: "2026-01-01" },
    ],
  });

  const rows = await fetchRowsByIds(sb, {
    table: "orders_printabledate",
    select: "order_id, printable_date",
    key: "order_id",
    label: "ngày đủ hàng",
    ids: [...ids, "1"],
  });

  assert.equal(rows.length, 450);
  assert.equal(calls.length, 3); // 200 + 200 + 50
  assert.ok(calls.every((c) => c.filters[0][2].length <= 200));
});

test("pattern chuẩn hóa khớp đúng cleanStr, pattern id giữ hoa thường", () => {
  const codeRe = new RegExp(`^${normalizedKeyPattern("aoa01")}$`, "i");
  assert.ok(codeRe.test("AO A-01"));
  assert.ok(codeRe.test("ao_a_01"));
  assert.ok(!codeRe.test("AO A-02"));

  const idRe = new RegExp(`^${trimmedIdPattern("P1")}$`);
  assert.ok(idRe.test(" P1 "));
  assert.ok(!idRe.test("p1"));
});

test("inventory candidate: id/code/name fallback + alias trùng, không kéo dòng thừa", async () => {
  const inventory = [
    { product_id: "p1", product_code: "X", product_name: "Tên chung", on_hand: 1 },
    { product_id: "p2", product_code: "x", product_name: "Tên khác", on_hand: 1 },
    { product_id: "p3", product_code: "Y", product_name: "tên-chung", on_hand: 1 },
    { product_id: " p4 ", product_code: "Z", product_name: "Áo Z", on_hand: 1 },
    { product_id: "p99", product_code: "THUA", product_name: "Không liên quan", on_hand: 99 },
  ];
  const orders = [
    {
      id: "1",
      status: 56,
      created_at: "2027-01-01T00:00:00Z",
      order_products: [{ product_id: "p1", product_code: "X", product_name: "Tên chung", quantity: 1 }],
    },
    {
      id: "2",
      status: 56,
      created_at: "2027-01-02T00:00:00Z",
      order_products: [{ product_id: null, product_code: "X", product_name: "Tên khác", quantity: 1 }],
    },
    {
      id: "3",
      status: 56,
      created_at: "2027-01-03T00:00:00Z",
      order_products: [{ product_id: "", product_code: "", product_name: "Tên chung", quantity: 1 }],
    },
    {
      id: "4",
      status: 56,
      created_at: "2027-01-04T00:00:00Z",
      order_products: [{ product_id: "p4", product_code: "sai", product_name: "Sai", quantity: 1 }],
    },
  ];
  const { sb, calls } = fakeSupabase({ product_inventories: inventory });

  const candidates = await fetchInventoryCandidates(sb, orders);

  assert.deepEqual(
    candidates.map((row) => row.product_id),
    [" p4 ", "p1", "p2", "p3"],
  );
  assert.ok(calls.every((c) => c.select === "product_id, product_code, product_name, on_hand"));

  // Kết quả phân bổ bằng candidate phải giống hệt khi dùng toàn bộ tồn kho.
  const clone = (value: any) => JSON.parse(JSON.stringify(value));
  const withCandidates = allocateOrders(clone(orders), clone(candidates), ["DATE_ASC"]);
  const withAll = allocateOrders(clone(orders), clone(inventory), ["DATE_ASC"]);
  const summarize = (g: any) => ({
    printable: g.printable.map((o: any) => [o.id, o.debug_shortItems]),
    holding: g.holding.map((o: any) => [o.id, o.debug_shortItems]),
    outOfStock: g.outOfStock.map((o: any) => [o.id, o.debug_shortItems]),
    invalidCount: g.invalidCount,
  });
  assert.deepEqual(summarize(withCandidates), summarize(withAll));
  assert.deepEqual(withCandidates.printable.map((o: any) => o.id), ["1", "2", "3", "4"]);
});

test("inventory candidate rỗng khi đơn không có sản phẩm", async () => {
  const { sb, calls } = fakeSupabase({ product_inventories: [{ product_id: "p1" }] });
  assert.deepEqual(await fetchInventoryCandidates(sb, [{ id: "1", order_products: [] }]), []);
  assert.equal(calls.length, 0);
});
