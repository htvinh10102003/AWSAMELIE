import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { sanitizeAiSql, validateAiAnswerPeriod, validateAiSqlPeriod } from "./sql-guard.ts";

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

// --- validateAiSqlPeriod ----------------------------------------------------
// Moc "hom nay" co dinh: 22/12/2026 gio Viet Nam.
const NOW = new Date("2026-12-22T09:00:00+07:00");
const codes = (question: string, sql: string) =>
  validateAiSqlPeriod(question, sql, NOW).issues.map((i) => i.code);

test("no period in question + aggregate/list/ranking without date filter is blocked", () => {
  const count = validateAiSqlPeriod(
    "Long có bao nhiêu đơn Shopee?",
    "select count(*) from orders where created_by_name ilike '%Long%' and sale_channel = 42",
    NOW,
  );
  assert.equal(count.ok, false);
  assert.equal(count.action, "retry_once_then_block");
  assert.deepEqual(count.issues.map((i) => i.code), ["missing_date_filter"]);
  assert.match(count.issues[0].message, /30 ngày gần nhất/);
  // Vinh: khong chac bao khong chac, khong biet bao khong biet, khong doan.
  assert.match(count.issues[0].message, /Không đoán kỳ/);
  assert.match(count.issues[0].message, /không chắc\/không biết/);

  assert.deepEqual(
    codes("liệt kê đơn chờ thu gom", "select id from orders where status = 43 limit 50"),
    ["missing_date_filter"],
  );
  assert.deepEqual(
    codes(
      "mã nào bán chạy nhất?",
      "select p.product_code, sum(p.quantity) s from order_products p join orders o on p.order_id = o.id group by p.product_code order by s desc limit 10",
    ),
    ["missing_date_filter"],
  );
  assert.deepEqual(
    codes("bao nhiêu đơn trả hàng?", "select count(*) from ecom_return_orders"),
    ["missing_date_filter"],
  );
  assert.deepEqual(
    codes("mã 590 bán được bao nhiêu?", "select sum(quantity) from order_products where product_code = '590'"),
    ["missing_date_filter"],
  );
});

test("single order lookup by id/waybill/ecom code needs no period", () => {
  assert.equal(
    validateAiSqlPeriod(
      "đơn 900000183 trạng thái gì?",
      "select id, status from orders where id = '900000183' or ecom_order_id = '900000183' or carrier_code = '900000183'",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "mã vận đơn SPXVN123 đang ở đâu?",
      "select * from orders where carrier_code = 'SPXVN123' and status = 59",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "lịch sử đơn 900000183",
      "select * from order_histories where order_id = '900000183' order by created_at",
      NOW,
    ).ok,
    true,
  );
  // OR rong khong duoc mien: van la liet ke theo trang thai.
  assert.deepEqual(
    codes("đơn 900000183 và đơn chờ thu gom", "select id from orders where id = '900000183' or status = 43"),
    ["missing_date_filter"],
  );
});

test("current stock snapshot needs no period", () => {
  assert.equal(
    validateAiSqlPeriod(
      "tồn mã 590 còn bao nhiêu?",
      "select remain, available from product_inventories where product_code = '590'",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "mã nào tồn nhiều nhất hiện tại?",
      "select product_code, remain from product_inventories order by remain desc limit 10",
      NOW,
    ).ok,
    true,
  );
  // Hoi ton ky da qua ma snapshot khong co lich su: chan, khong doan.
  assert.deepEqual(
    codes("tồn mã 590 tháng 11/2026 là bao nhiêu?", "select remain from product_inventories where product_code = '590'"),
    ["wrong_period_range"],
  );
});

test("SQL with current_date/interval/date_trunc/valid created_at passes", () => {
  assert.equal(
    validateAiSqlPeriod(
      "Long có bao nhiêu đơn?",
      "select count(*) from orders where created_by_name ilike '%Long%' and created_at >= current_date - interval '30 days'",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "doanh số tháng này",
      "select sum(order_total) from orders where date_trunc('month', created_at) = date_trunc('month', current_date)",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "bao nhiêu đơn Shopee?",
      "select count(*) from orders where sale_channel = 42 and created_at >= '2026-11-22' and created_at < '2026-12-23'",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "đơn in hôm nay bao nhiêu?",
      "select count(*) from orders where printed_at::date = current_date",
      NOW,
    ).ok,
    true,
  );
});

test("explicit month: wrong year 2024/2025 blocked, correct bounds pass", () => {
  for (const year of [2024, 2025]) {
    const result = validateAiSqlPeriod(
      "doanh số tháng 12 được bao nhiêu?",
      `select sum(order_total) from orders where created_at >= '${year}-12-01' and created_at < '${year + 1}-01-01'`,
      NOW,
    );
    assert.equal(result.ok, false, String(year));
    assert.deepEqual(result.issues.map((i) => i.code), ["wrong_period_year"]);
    assert.match(result.issues[0].message, /tháng 12\/2026/);
    assert.match(result.issues[0].message, /không chắc\/không biết/);
  }
  // Can tren loai tru 01/01/2027 la dung cho thang 12/2026.
  assert.equal(
    validateAiSqlPeriod(
      "doanh số tháng 12/2026",
      "select sum(order_total) from orders where created_at >= '2026-12-01' and created_at < '2027-01-01'",
      NOW,
    ).ok,
    true,
  );
  assert.deepEqual(
    codes(
      "doanh số tháng 12/2026",
      "select sum(order_total) from orders where created_at >= '2026-11-01' and created_at < '2026-12-01'",
    ),
    ["wrong_period_month"],
  );
  assert.deepEqual(
    codes("doanh số tháng 12/2026", "select sum(order_total) from orders"),
    ["missing_date_filter"],
  );
});

test("explicit date range: wrong year blocked, correct range passes", () => {
  assert.deepEqual(
    codes(
      "từ 01/12/2026 đến 22/12/2026 có bao nhiêu đơn?",
      "select count(*) from orders where created_at >= '2025-12-01' and created_at < '2025-12-23'",
    ),
    ["wrong_period_year"],
  );
  assert.equal(
    validateAiSqlPeriod(
      "01/12/2026-22/12/2026 có bao nhiêu đơn?",
      "select count(*) from orders where created_at >= '2026-12-01' and created_at <= '2026-12-22'",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "từ 1/12 đến 22/12 có bao nhiêu đơn?",
      "select count(*) from orders where created_at between '2026-12-01' and '2026-12-22'",
      NOW,
    ).ok,
    true,
  );
});

test("relative period mismatch and incomplete filters are blocked", () => {
  // Thang truoc ma SQL lay thang nay.
  assert.deepEqual(
    codes(
      "doanh số tháng trước",
      "select sum(order_total) from orders where date_trunc('month', created_at) = date_trunc('month', current_date)",
    ),
    ["wrong_period_range"],
  );
  assert.equal(
    validateAiSqlPeriod(
      "doanh số tháng trước",
      "select sum(order_total) from orders where created_at >= '2026-11-01' and created_at < '2026-12-01'",
      NOW,
    ).ok,
    true,
  );
  // Hom nay ma SQL lay 30 ngay.
  assert.deepEqual(
    codes(
      "hôm nay bao nhiêu đơn?",
      "select count(*) from orders where created_at >= current_date - interval '30 days'",
    ),
    ["wrong_period_range"],
  );
  assert.equal(
    validateAiSqlPeriod(
      "30 ngày qua bao nhiêu đơn?",
      "select count(*) from orders where created_at >= current_date - interval '30 days'",
      NOW,
    ).ok,
    true,
  );
  // Ky da qua chi co can duoi: lan sang ky sau.
  assert.deepEqual(
    codes(
      "doanh số tháng 11/2026",
      "select sum(order_total) from orders where created_at >= '2026-11-01'",
    ),
    ["incomplete_period_filter"],
  );
  // extract thieu nam / sai nam.
  assert.deepEqual(
    codes(
      "doanh số tháng 12/2026",
      "select sum(order_total) from orders where extract(month from created_at) = 12",
    ),
    ["incomplete_period_filter"],
  );
  assert.deepEqual(
    codes(
      "doanh số tháng 12/2026",
      "select sum(order_total) from orders where extract(month from created_at) = 12 and extract(year from created_at) = 2025",
    ),
    ["wrong_period_year"],
  );
  assert.equal(
    validateAiSqlPeriod(
      "doanh số tháng 12/2026",
      "select sum(order_total) from orders where extract(month from created_at) = 12 and extract(year from created_at) = 2026",
      NOW,
    ).ok,
    true,
  );
});

test("all-time, current queue and latest order are not false positives", () => {
  assert.equal(
    validateAiSqlPeriod("từ trước đến nay có bao nhiêu đơn?", "select count(*) from orders", NOW).ok,
    true,
  );
  assert.deepEqual(
    codes(
      "từ trước đến nay có bao nhiêu đơn?",
      "select count(*) from orders where created_at >= current_date - interval '30 days'",
    ),
    ["wrong_period_range"],
  );
  assert.equal(
    validateAiSqlPeriod(
      "hiện có bao nhiêu đơn chờ thu gom?",
      "select count(*) from orders where status = 43",
      NOW,
    ).ok,
    true,
  );
  assert.equal(
    validateAiSqlPeriod(
      "đơn mới nhất là đơn nào?",
      "select id, created_at from orders order by created_at desc limit 1",
      NOW,
    ).ok,
    true,
  );
});

test("every issue tells the caller to block and say unsure instead of guessing", () => {
  const cases: Array<[string, string]> = [
    ["bao nhiêu đơn?", "select count(*) from orders"],
    ["tháng 12/2026 bao nhiêu đơn?", "select count(*) from orders where created_at >= '2024-12-01' and created_at < '2025-01-01'"],
    ["tháng 12/2026 bao nhiêu đơn?", "select count(*) from orders where created_at >= '2026-11-01' and created_at < '2026-12-01'"],
    ["tháng 11/2026 bao nhiêu đơn?", "select count(*) from orders where created_at >= '2026-11-01'"],
  ];
  for (const [question, sql] of cases) {
    const result = validateAiSqlPeriod(question, sql, NOW);
    assert.equal(result.ok, false, question);
    assert.equal(result.action, "retry_once_then_block");
    for (const issue of result.issues) {
      assert.match(issue.message, /Không đoán kỳ/);
      assert.match(issue.message, /chặn truy vấn và trả lời không chắc\/không biết/);
    }
  }
});


// --- validateAiAnswerPeriod -------------------------------------------------
// Live 22/12/2026 14:49/14:51: SQL loc thang 12/2026 dung nhung cau tra loi
// cuoi ghi ky 2024. Validator SQL khong bat duoc; validator cau tra loi phai
// chan de viet lai 1 lan, van lech thi noi khong chac/khong biet.
test("final answer period must match question/context/SQL, 2024 label blocked", () => {
  const sqlDec2026 =
    "select count(*) from orders where status = 57 and created_at >= '2026-12-01' and created_at < '2027-01-01'";
  const live1449 = validateAiAnswerPeriod(
    "mày check cho a xem chị Thảo trong tháng 12 còn bao nhiêu đơn đủ hàng ở trạng thái Chờ khách xác nhận thế em ?",
    "Chị Thảo còn 3 đơn đủ hàng ở trạng thái Chờ khách xác nhận anh Vinh nhé. (Dữ liệu từ 01/12/2024 đến 31/12/2024)",
    { sql: sqlDec2026, now: NOW },
  );
  assert.equal(live1449.ok, false);
  assert.equal(live1449.action, "block_uncertain");
  assert.deepEqual(live1449.issues.map((i) => i.code), ["wrong_period_year"]);
  assert.equal(live1449.expectedLabel, "tháng 12/2026");
  assert.equal(live1449.claimedLabel, "01/12/2024–31/12/2024");
  assert.match(live1449.issues[0].message, /em không chắc\/em không biết/);

  // 14:51: cau hoi khong ky, ky lay tu "Hoi:" thang 12 trong ngu canh;
  // "Dap:" sai 2024 khong duoc lam nguon ky.
  const live1451 = validateAiAnswerPeriod(
    "mày check lại xem chị Phạm Thị Thảo có bao nhiêu đơn Chờ khách xác nhận mà đủ hàng rồi ?",
    "Chị Thảo có 2 đơn đủ hàng ở trạng thái Chờ khách xác nhận anh Vinh nhé. (Dữ liệu từ 19/11/2024 đến 19/12/2024)",
    {
      sql: sqlDec2026,
      context:
        "Hỏi: chị Thảo trong tháng 12 còn bao nhiêu đơn đủ hàng?\nĐáp: Dữ liệu từ 01/12/2024 đến 31/12/2024",
      now: NOW,
    },
  );
  assert.equal(live1451.ok, false);
  assert.equal(live1451.expectedLabel, "tháng 12/2026");

  // Khong ky cau hoi/ngu canh: doi chieu cua so SQL da chay.
  assert.equal(
    validateAiAnswerPeriod(
      "bao nhiêu đơn?",
      "Dữ liệu từ 19/11/2024 đến 19/12/2024: 2 đơn",
      { sql: sqlDec2026, now: NOW },
    ).ok,
    false,
  );
  // Dung ky thang 12/2026, kep hom nay hay tron thang deu qua.
  for (const answer of [
    "Dữ liệu từ 01/12/2026 đến 22/12/2026: 8 đơn",
    "Dữ liệu từ 01/12/2026 đến 31/12/2026: 8 đơn",
    "Tháng 12/2026 có 8 đơn",
  ]) {
    assert.equal(
      validateAiAnswerPeriod("doanh số tháng 12", answer, { sql: sqlDec2026, now: NOW }).ok,
      true,
      answer,
    );
  }
  // Khoang ro rang phai dung hai moc; 30 ngay gan nhat lech 1 ngay moc dau ok.
  assert.equal(
    validateAiAnswerPeriod(
      "từ 01/12/2026 đến 22/12/2026 bao nhiêu đơn?",
      "Dữ liệu từ 01/12/2026 đến 31/12/2026: 8 đơn",
      { sql: sqlDec2026, now: NOW },
    ).ok,
    false,
  );
  assert.equal(
    validateAiAnswerPeriod(
      "bao nhiêu đơn?",
      "Dữ liệu từ 23/11/2026 đến 22/12/2026: 8 đơn",
      {
        sql: "select count(*) from orders where created_at >= current_date - interval '30 days'",
        now: NOW,
      },
    ).ok,
    true,
  );
  // Khong ghi khoang ky / chi ghi ngay tao mot don: khong chan oan.
  assert.equal(
    validateAiAnswerPeriod("đơn 900000183 trạng thái gì?", "Đơn tạo ngày 01/12/2026, đang chuyển", { now: NOW }).ok,
    true,
  );
  assert.equal(
    validateAiAnswerPeriod("doanh số tháng 12", "Doanh số là 5 tỷ", { sql: sqlDec2026, now: NOW }).ok,
    true,
  );
});
