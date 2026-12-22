import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { calculateRevenue, fetchRevenueRows, selectRevenueEmployee } from "./revenue.ts";

test("revenue helper is byte-identical in zalo-notify and wms-mcp", () => {
  const a = readFileSync(new URL("./revenue.ts", import.meta.url));
  const b = readFileSync(new URL("../wms-mcp/revenue.ts", import.meta.url));
  assert.deepEqual(a, b);
});

test("calculates Admin revenue excluding cancelled, copy and duplicate rows", () => {
  const rows = [
    { id: "1", status: 60, sale_channel: 1, created_by_name: "Phạm Thị Thảo", private_description: "", order_value: 100 },
    { id: "1", status: 60, sale_channel: 1, created_by_name: "Phạm Thị Thảo", private_description: "", order_value: 100 },
    { id: "2", status: 63, sale_channel: 1, created_by_name: "Phạm Thị Thảo", private_description: "", order_value: 200 },
    { id: "3", status: 60, sale_channel: 42, created_by_name: "Phạm Thị Thảo", private_description: "", order_value: 300 },
    { id: "4", status: 60, sale_channel: 1, created_by_name: "Phạm Thị Thảo", private_description: "- Copy từ đơn hàng 1", order_value: 400 },
    { id: "5", status: 59, sale_channel: 1, created_by_name: "Phạm Thị Thảo", private_description: "", order_value: null, products: [{ price: 50, quantity: 2, discount: 10 }] },
    { id: "6", status: 60, sale_channel: 1, created_by_name: "Người Khác", private_description: "", order_value: 600 },
  ];
  assert.deepEqual(selectRevenueEmployee(rows, "pham thi thao"), ["Phạm Thị Thảo"]);
  assert.deepEqual(calculateRevenue(rows, "Phạm Thị Thảo"), {
    total: 190,
    orders: 2,
    missingValueIds: ["5"],
  });
});

test("fetchRevenueRows filters server-side, orders stably and retries an incomplete page set", async () => {
  const all = Array.from({ length: 1200 }, (_, i) => ({
    id: String(i + 1),
    status: 60,
    sale_channel: 1,
    created_by_name: "Phạm Thị Thảo",
    private_description: "",
    order_value: 1000,
  }));
  let attempt = 0;
  const calls: any[] = [];

  const sb = {
    from(table: string) {
      assert.equal(table, "orders");
      const state: any = { filters: [], orders: [] };
      const q: any = {
        select(_cols: string, opts?: any) { state.count = !!opts?.count; return q; },
        gte(col: string, v: string) { state.filters.push(["gte", col, v]); return q; },
        lt(col: string, v: string) { state.filters.push(["lt", col, v]); return q; },
        eq(col: string, v: any) { state.filters.push(["eq", col, v]); return q; },
        not(col: string, op: string, v: string) { state.filters.push(["not", col, op, v]); return q; },
        order(col: string, opts: any) { state.orders.push([col, opts.ascending]); return q; },
        range(from: number, to: number) {
          calls.push(structuredClone(state));
          if (from === 0) attempt++;
          // Lan dau mo phong phan trang mat dong: trang 2 lap lai trang 1.
          const start = attempt === 1 && from === 500 ? 0 : from;
          return Promise.resolve({
            data: all.slice(start, start + (to - from + 1)),
            count: state.count ? all.length : null,
            error: null,
          });
        },
      };
      return q;
    },
  };

  const rows = await fetchRevenueRows(sb, "2026-12-01T00:00:00+07:00", "2027-01-01T00:00:00+07:00");
  assert.equal(rows.length, 1200);
  assert.equal(new Set(rows.map((r) => r.id)).size, 1200);
  assert.equal(attempt, 2);
  assert.deepEqual(calls[0].filters, [
    ["gte", "created_at", "2026-12-01T00:00:00+07:00"],
    ["lt", "created_at", "2027-01-01T00:00:00+07:00"],
    ["eq", "sale_channel", 1],
    ["not", "status", "in", "(58,63,64)"],
  ]);
  assert.deepEqual(calls[0].orders, [["created_at", true], ["id", true]]);
});
