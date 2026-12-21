import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sanitizeAiSql } from "./sql-guard.ts";

test("exact 21/12/2026 failing query: sale_channel ILIKE Shopee", () => {
  const sql = `SELECT COUNT(o.id) AS so_don FROM orders o
WHERE o.created_by_name ILIKE '%Nguyễn Hải Long%'
  AND (o.sale_channel = '42' OR o.sale_channel ILIKE '%Shopee%')
  AND o.status NOT IN (58, 63, 64)`;
  const out = sanitizeAiSql(sql);
  assert.match(out, /o\.sale_channel = 42\)/);
  assert.doesNotMatch(out, /sale_channel\s+ILIKE/i);
  // Cot text giu nguyen ILIKE.
  assert.match(out, /o\.created_by_name ILIKE '%Nguyễn Hải Long%'/);
});

test("channel names map to codes, NOT ILIKE becomes <>", () => {
  assert.equal(
    sanitizeAiSql("select * from orders where sale_channel ilike '%TikTok%'"),
    "select * from orders where sale_channel = 48",
  );
  assert.equal(
    sanitizeAiSql("select * from orders where sale_channel NOT ILIKE '%admin%'"),
    "select * from orders where sale_channel <> 1",
  );
  assert.equal(
    sanitizeAiSql("select * from orders where o.sale_channel like '%Lazada%'"),
    "select * from orders where o.sale_channel = 41",
  );
});

test("other numeric columns get ::text before LIKE/ILIKE/~~*", () => {
  assert.match(
    sanitizeAiSql("select * from orders where status ilike '%40%'"),
    /status::text ilike '%40%'/,
  );
  assert.match(
    sanitizeAiSql("select * from orders where o.depot_id ~~* '180540'"),
    /o\.depot_id::text ~~\* '180540'/,
  );
  assert.match(
    sanitizeAiSql("select * from order_histories where status_new not ilike '%5%'"),
    /status_new::text not ilike '%5%'/,
  );
});

test("valid SQL is unchanged", () => {
  const sql = "select id from orders where sale_channel = 42 and customer_name ilike '%long%' and status in (54,56) limit 10";
  assert.equal(sanitizeAiSql(sql), sql);
});

test("zalo-notify and wms-mcp sql-guard copies stay byte-identical", () => {
  const zalo = readFileSync(new URL("./sql-guard.ts", import.meta.url));
  const mcp = readFileSync(new URL("../wms-mcp/sql-guard.ts", import.meta.url));
  assert.deepEqual(zalo, mcp);
});

test("exact 21/12/2026 14:13 failing query: text id = bare integer", () => {
  const sql = `SELECT p.product_code, p.product_name, p.quantity, pi.remain AS ton_kho
FROM order_products p
JOIN orders o ON p.order_id = o.id
LEFT JOIN product_inventories pi ON p.product_id = pi.product_id
WHERE o.id = 900000183 OR o.ecom_order_id = '900000183' OR o.carrier_code = '900000183'`;
  const out = sanitizeAiSql(sql);
  assert.match(out, /o\.id = '900000183'/);
  assert.doesNotMatch(out, /o\.id = 900000183/);
  // Join cot text voi cot text giu nguyen.
  assert.match(out, /p\.order_id = o\.id/);
  assert.match(out, /p\.product_id = pi\.product_id/);
});

test("text code columns: reversed, <>, IN list, ::int cast dropped", () => {
  assert.equal(
    sanitizeAiSql("select * from orders where 900000183 = o.id"),
    "select * from orders where '900000183' = o.id",
  );
  assert.equal(
    sanitizeAiSql("select * from orders where o.id <> 900000183::int"),
    "select * from orders where o.id <> '900000183'",
  );
  assert.equal(
    sanitizeAiSql("select * from order_products where order_id in (900000183, 900000184)"),
    "select * from order_products where order_id in ('900000183', '900000184')",
  );
  assert.equal(
    sanitizeAiSql("select * from orders where carrier_code = 123456"),
    "select * from orders where carrier_code = '123456'",
  );
});

test("numeric columns and string literals are not quoted/touched", () => {
  const sql = "select id from orders where depot_id = 180540 and status = 40 and sale_channel = 42 and quantity > 2 and description ilike '%id = 123%'";
  assert.equal(sanitizeAiSql(sql), sql);
});
