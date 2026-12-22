import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fetchAll } from "./pagination.ts";

test("pagination helper is byte-identical in zalo-notify and wms-mcp", () => {
  const a = readFileSync(new URL("./pagination.ts", import.meta.url));
  const b = readFileSync(new URL("../wms-mcp/pagination.ts", import.meta.url));
  assert.deepEqual(a, b);
});

// Mock PostgREST builder: ghi lai filter/order/count, cat trang theo
// range. `serve(state, from, to)` tra {data, count, error} tuy kich ban.
function mockSb(serve: (state: any, from: number, to: number) => any) {
  const calls: any[] = [];
  const sb = {
    from(table: string) {
      const state: any = { table, filters: [], orders: [], count: false };
      const q: any = {
        select(_cols: string, opts?: any) { state.count = !!opts?.count; return q; },
        gte(col: string, v: any) { state.filters.push(["gte", col, v]); return q; },
        lt(col: string, v: any) { state.filters.push(["lt", col, v]); return q; },
        eq(col: string, v: any) { state.filters.push(["eq", col, v]); return q; },
        in(col: string, v: any) { state.filters.push(["in", col, v]); return q; },
        order(col: string, opts: any) { state.orders.push([col, opts.ascending]); return q; },
        range(from: number, to: number) {
          calls.push(structuredClone(state));
          return Promise.resolve(serve(state, from, to));
        },
      };
      return q;
    },
  };
  return { sb, calls };
}

const orders2500 = Array.from({ length: 2500 }, (_, i) => ({
  id: String(i + 1),
  created_at: `2026-12-${String(1 + Math.floor(i / 500)).padStart(2, "0")}T00:00:00Z`,
  status: 60,
}));

test("fetchAll requires a sort key", async () => {
  const { sb, calls } = mockSb(() => ({ data: [], count: 0, error: null }));
  await assert.rejects(
    () => fetchAll(sb, "orders", "id", (q: any) => q, []),
    /bắt buộc truyền khóa sắp xếp/,
  );
  assert.equal(calls.length, 0);
});

test("fetchAll orders by created_at+id before range and verifies count exact", async () => {
  const { sb, calls } = mockSb((state, from, to) => ({
    data: orders2500.slice(from, to + 1),
    count: state.count ? orders2500.length : null,
    error: null,
  }));
  const rows = await fetchAll(
    sb, "orders", "id,created_at,status",
    (q: any) => q.gte("created_at", "2026-12-01T00:00:00Z"),
    ["created_at", "id"],
  );
  assert.equal(rows.length, 2500);
  assert.equal(new Set(rows.map((r: any) => r.id)).size, 2500);
  assert.equal(rows[0].id, "1");
  assert.equal(rows[2499].id, "2500");
  assert.equal(calls.length, 3);
  for (const call of calls) {
    assert.deepEqual(call.orders, [["created_at", true], ["id", true]]);
    assert.deepEqual(call.filters, [["gte", "created_at", "2026-12-01T00:00:00Z"]]);
  }
  assert.deepEqual(calls.map((c: any) => c.count), [true, false, false]);
});

test("fetchAll retries once when a page duplicates/misses rows, then succeeds", async () => {
  let attempt = 0;
  const { sb } = mockSb((state, from, to) => {
    if (from === 0) attempt++;
    // Lan dau: trang 2 lap lai trang 1 (mo phong offset khong ORDER BY).
    const start = attempt === 1 && from === 1000 ? 0 : from;
    return {
      data: orders2500.slice(start, start + (to - from + 1)),
      count: state.count ? orders2500.length : null,
      error: null,
    };
  });
  const rows = await fetchAll(sb, "orders", "id,created_at", (q: any) => q, ["created_at", "id"]);
  assert.equal(rows.length, 2500);
  assert.equal(new Set(rows.map((r: any) => r.id)).size, 2500);
  assert.equal(attempt, 2);
});

test("fetchAll throws instead of returning wrong numbers when rows stay missing", async () => {
  let attempt = 0;
  const { sb } = mockSb((state, from, to) => {
    if (from === 0) attempt++;
    const start = from === 1000 ? 0 : from; // luon trung trang 1, sot 1000 dong
    return {
      data: orders2500.slice(start, start + (to - from + 1)),
      count: state.count ? orders2500.length : null,
      error: null,
    };
  });
  await assert.rejects(
    () => fetchAll(sb, "orders", "id,created_at", (q: any) => q, ["created_at", "id"]),
    /Không đọc đủ dữ liệu orders \(1500\/2500 dòng\)/,
  );
  assert.equal(attempt, 2);
});

test("fetchAll parallel pages stay in order even if they resolve out of order", async () => {
  const { sb, calls } = mockSb((state, from, to) => new Promise((resolve) => {
    // Trang sau tra ve truoc trang truoc.
    setTimeout(() => resolve({
      data: orders2500.slice(from, to + 1),
      count: state.count ? orders2500.length : null,
      error: null,
    }), from === 0 ? 0 : 30 - from / 100);
  }));
  const rows = await fetchAll(
    sb, "orders_printabledate", "order_id,printable_date",
    (q: any) => q.lt("printable_date", "2026-12-21T00:00:00Z"),
    ["id"],
    { parallel: true },
  );
  assert.equal(rows.length, 2500);
  assert.deepEqual(rows.map((r: any) => r.id), orders2500.map((r) => r.id));
  assert.equal(calls.length, 3);
  for (const call of calls) assert.deepEqual(call.orders, [["id", true]]);
});

test("fetchAll dedupes by composite key (order_products order_id+product_id)", async () => {
  const lines = Array.from({ length: 1500 }, (_, i) => ({
    order_id: String(1000 + Math.floor(i / 10)),
    product_id: String(i % 10),
    product_name: `Mẫu ${i % 10}`,
    quantity: 1,
  }));
  const { sb, calls } = mockSb((state, from, to) => ({
    data: lines.slice(from, to + 1),
    count: state.count ? lines.length : null,
    error: null,
  }));
  const rows = await fetchAll(
    sb, "order_products", "order_id,product_id,product_name,quantity",
    (q: any) => q.in("order_id", ["1000", "1001"]),
    ["order_id", "product_id"],
  );
  assert.equal(rows.length, 1500);
  assert.deepEqual(calls[0].orders, [["order_id", true], ["product_id", true]]);
});

test("fetchAll supports descending time + id key and rejects rows missing the key", async () => {
  const returns = Array.from({ length: 1200 }, (_, i) => ({
    return_id: String(1200 - i),
    return_created_at: "2026-12-22T00:00:00Z",
  }));
  const ok = mockSb((state, from, to) => ({
    data: returns.slice(from, to + 1),
    count: state.count ? returns.length : null,
    error: null,
  }));
  const rows = await fetchAll(
    ok.sb, "ecom_return_orders", "return_id,return_created_at",
    (q: any) => q,
    [{ column: "return_created_at", ascending: false }, "return_id"],
  );
  assert.equal(rows.length, 1200);
  assert.deepEqual(ok.calls[0].orders, [["return_created_at", false], ["return_id", true]]);

  // Select thieu cot khoa thi khong doi chieu duoc -> nem loi, khong tra so sai.
  const bad = mockSb((state, from, to) => ({
    data: orders2500.slice(from, to + 1).map(({ id }: any) => ({ id })),
    count: state.count ? orders2500.length : null,
    error: null,
  }));
  await assert.rejects(
    () => fetchAll(bad.sb, "product_inventories", "product_name,on_hand", (q: any) => q, ["product_id"]),
    /Không đọc đủ dữ liệu product_inventories/,
  );
});
