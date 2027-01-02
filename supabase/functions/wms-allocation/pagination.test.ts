import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fetchAllPaged } from "./pagination.ts";

// Fake Supabase query builder: ghi lại mọi lời gọi select/order/range và
// trả trang theo kịch bản. attempts[i] là hàm (from, to, withCount) ->
// { data, count, error } cho lượt kéo thứ i (lượt cuối lặp lại nếu kéo
// thêm). Mỗi lượt bắt đầu bằng trang có count exact.
function fakeSupabase(attempts: Array<(from: number, to: number, withCount: boolean) => any>) {
  const calls: any[] = [];
  let attempt = -1;
  const sb = {
    from(table: string) {
      const call: any = { table, filters: [] };
      calls.push(call);
      const builder: any = {
        select(sel: string, opts?: any) {
          call.select = sel;
          call.withCount = opts?.count === "exact";
          if (call.withCount) attempt++;
          return builder;
        },
        in(col: string, vals: any[]) {
          call.filters.push(["in", col, vals]);
          return builder;
        },
        order(col: string, opts?: any) {
          call.order = [col, opts?.ascending];
          return builder;
        },
        range(from: number, to: number) {
          call.range = [from, to];
          const fn = attempts[Math.min(attempt, attempts.length - 1)];
          return Promise.resolve(fn(from, to, call.withCount));
        },
      };
      return builder;
    },
  };
  return { sb, calls };
}

const rows = (n: number, key = "id") =>
  Array.from({ length: n }, (_, i) => ({ [key]: String(i + 1).padStart(6, "0") }));

// Kịch bản kéo đủ: trang nào cũng trả đúng lát cắt của all.
const complete = (all: any[]) => (from: number, to: number, withCount: boolean) => ({
  data: all.slice(from, to + 1),
  count: withCount ? all.length : null,
  error: null,
});

test("kéo đủ nhiều trang: order khóa chính mọi trang, count exact trang đầu, giữ thứ tự", async () => {
  const all = rows(2500);
  const { sb, calls } = fakeSupabase([complete(all)]);
  const got = await fetchAllPaged(sb, {
    table: "orders",
    select: "*, order_products!order_id(*)",
    key: "id",
    label: "đơn hàng",
    applyFilters: (q) => q.in("status", ["54", "55"]),
  });
  assert.equal(got.length, 2500);
  assert.deepEqual(got.map((r) => r.id), all.map((r) => r.id));
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.map((c) => c.range), [[0, 999], [1000, 1999], [2000, 2999]]);
  assert.deepEqual(calls.map((c) => c.withCount), [true, false, false]);
  for (const c of calls) {
    assert.equal(c.table, "orders");
    assert.deepEqual(c.order, ["id", true]);
    assert.deepEqual(c.filters, [["in", "status", ["54", "55"]]]);
  }
});

test("bảng rỗng và bảng dưới 1 trang không kéo thừa", async () => {
  const empty = fakeSupabase([complete([])]);
  assert.deepEqual(
    await fetchAllPaged(empty.sb, { table: "deleted_orders", select: "order_id", key: "order_id", label: "đơn đã xóa" }),
    [],
  );
  assert.equal(empty.calls.length, 1);

  const small = fakeSupabase([complete(rows(3, "product_id"))]);
  const got = await fetchAllPaged(small.sb, {
    table: "product_inventories",
    select: "*",
    key: "product_id",
    label: "tồn kho",
  });
  assert.equal(got.length, 3);
  assert.equal(small.calls.length, 1);
  assert.deepEqual(small.calls[0].order, ["product_id", true]);
});

test("trang trùng/sót ở lượt đầu: khử trùng, lệch count thì kéo lại và đủ", async () => {
  const all = rows(1500);
  // Lượt đầu trang 2 trả trùng 500 dòng đầu của trang 1 (mẫu lỗi offset
  // không ORDER BY) -> duy nhất 1000/1500 -> phải kéo lại.
  const dupSecondPage = (from: number, to: number, withCount: boolean) => ({
    data: from === 0 ? all.slice(0, 1000) : all.slice(0, 500),
    count: withCount ? all.length : null,
    error: null,
  });
  const { sb, calls } = fakeSupabase([dupSecondPage, complete(all)]);
  const got = await fetchAllPaged(sb, { table: "orders", select: "*", key: "id", label: "đơn hàng" });
  assert.equal(got.length, 1500);
  assert.equal(new Set(got.map((r) => r.id)).size, 1500);
  // 2 trang lượt đầu + 2 trang lượt kéo lại.
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map((c) => c.withCount), [true, false, true, false]);
});

test("thiếu dòng cả hai lượt: throw báo lỗi, không trả dữ liệu thiếu", async () => {
  const all = rows(1500, "product_id");
  const missing = (from: number, to: number, withCount: boolean) => ({
    data: from === 0 ? all.slice(0, 1000) : all.slice(1000, 1400),
    count: withCount ? all.length : null,
    error: null,
  });
  const { sb, calls } = fakeSupabase([missing]);
  await assert.rejects(
    fetchAllPaged(sb, { table: "product_inventories", select: "*", key: "product_id", label: "tồn kho" }),
    /Không đọc đủ dữ liệu tồn kho \(1400\/1500 dòng\)/,
  );
  assert.equal(calls.length, 4); // đúng 1 lần thử lại, không vòng vô hạn
});

test("không lấy được count exact: thử lại rồi throw thay vì tin dữ liệu chưa kiểm chứng", async () => {
  const noCount = (from: number, to: number) => ({
    data: rows(5, "order_id").slice(from, to + 1),
    count: null,
    error: null,
  });
  const { sb, calls } = fakeSupabase([noCount]);
  await assert.rejects(
    fetchAllPaged(sb, { table: "orders_printabledate", select: "order_id, printable_date", key: "order_id", label: "ngày đủ hàng" }),
    /Không đọc đủ dữ liệu ngày đủ hàng \(5\/\? dòng\)/,
  );
  assert.equal(calls.length, 2);
});

test("lỗi truy vấn ở bất kỳ trang nào cũng throw ngay", async () => {
  const all = rows(1500);
  const errSecondPage = (from: number, to: number, withCount: boolean) =>
    from === 0
      ? { data: all.slice(0, 1000), count: all.length, error: null }
      : { data: null, count: null, error: new Error("boom") };
  const { sb } = fakeSupabase([errSecondPage]);
  await assert.rejects(
    fetchAllPaged(sb, { table: "orders", select: "*", key: "id", label: "đơn hàng" }),
    /boom/,
  );
});

test("các trang sau trang đầu kéo song song nhưng giữ thứ tự dòng", async () => {
  const all = rows(4500);
  let active = 0;
  let maxActive = 0;
  const sb = {
    from() {
      const call: any = {};
      const builder: any = {
        select(_sel: string, opts?: any) {
          call.withCount = opts?.count === "exact";
          return builder;
        },
        order() {
          return builder;
        },
        async range(from: number, to: number) {
          active++;
          maxActive = Math.max(maxActive, active);
          // Trang sau trả nhanh hơn trang trước để chứng minh gộp theo
          // offset, không theo thứ tự hoàn thành.
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, 20 - from / 1000)));
          active--;
          return {
            data: all.slice(from, to + 1),
            count: call.withCount ? all.length : null,
            error: null,
          };
        },
      };
      return builder;
    },
  };

  const got = await fetchAllPaged(sb, {
    table: "orders",
    select: "id",
    key: "id",
    label: "đơn hàng",
  });

  assert.ok(maxActive > 1, "phải có nhiều trang chạy đồng thời");
  assert.deepEqual(got.map((r: any) => r.id), all.map((r) => r.id));
});

test("index/data: mọi vòng kéo qua fetchAllPaged đúng khóa, không select * hay .range trần", () => {
  const indexSrc = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const dataSrc = readFileSync(new URL("./data.ts", import.meta.url), "utf8");
  const src = `${indexSrc}\n${dataSrc}`;
  const expected: Array<[string, string]> = [
    ["system_configs", "key"],
    ["product_inventories", "product_id"],
    ["orders", "id"],
    ["deleted_orders", "order_id"],
    ["orders_printabledate", "order_id"],
  ];
  for (const [table, key] of expected) {
    assert.match(
      src,
      new RegExp(`table: ["']${table}["'][\\s\\S]{0,240}?key: ["']${key}["']`),
      `${table} phải kéo qua fetchAllPaged với key ${key}`,
    );
  }
  assert.doesNotMatch(src, /select:\s*["']\*["']/, "không còn select *");
  assert.doesNotMatch(src, /order_products!order_id\(\*\)/, "không còn kéo mọi cột sản phẩm");
  assert.doesNotMatch(indexSrc, /\.range\(/, "không còn phân trang .range trần ngoài helper");
  assert.doesNotMatch(dataSrc, /\.range\(/, "không còn phân trang .range trần ngoài helper");
});
