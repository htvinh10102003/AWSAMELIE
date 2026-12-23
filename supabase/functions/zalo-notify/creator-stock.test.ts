import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  formatCreatorStockAnswer,
  formatCreatorStockUncertain,
  isCreatorStockQuestion,
  parseCreatorStockQuestion,
  selectCreatorStockOrders,
  type CreatorStockRow,
} from "./creator-stock.ts";

// 22/12/2026, Vietnam daytime.
const NOW = new Date("2026-12-22T03:00:00Z");

const Q1 =
  "kiểm tra những đơn hàng đã có hàng trạng thái chờ xác nhận của Phạm Thị Thảo";
const Q3 =
  "kiểm tra những đơn hàng đã có đủ hàng nhưng trạng thái chờ xác nhận của Phạm Thị Thảo từ 01/12/2026 đến 22/12/2026";

const IDS = [
  "897644576", "899169307", "901819798", "902609562",
  "904190377", "907799528", "909080410", "909081369",
];

function row(partial: Partial<CreatorStockRow> & { id: string }): CreatorStockRow {
  return {
    created_at: "2026-12-10T03:00:00Z",
    created_by_name: "Phạm Thị Thảo",
    status: 57,
    sale_channel: 1,
    carrier_code: null,
    ...partial,
  };
}

// The 8 real orders, spread over December, plus distractors that each fail
// exactly one condition (status 55, other creator, outside period, and
// status-57/Thảo/in-period but NOT in the allocation printable set).
const ROWS: CreatorStockRow[] = [
  ...IDS.map((id, i) =>
    row({
      id,
      created_at: `2026-12-${String(2 + i * 2).padStart(2, "0")}T03:00:00Z`,
      sale_channel: i % 3 === 0 ? 42 : 1,
      ecom_order_id: i % 3 === 0 ? `ECOM${id}` : null,
      carrier_code: i % 2 === 0 ? `SPXVN${id}` : null,
    }),
  ),
  row({ id: "distractor-status55", status: 55 }),
  row({ id: "distractor-creator", created_by_name: "Bùi Phương Dung" }),
  row({ id: "distractor-before", created_at: "2026-11-20T03:00:00Z" }),
  row({ id: "distractor-after", created_at: "2026-12-23T03:00:00Z" }),
  row({ id: "distractor-not-printable" }),
  row({ id: IDS[0] }), // duplicate row must not double-count
];
const PRINTABLE = new Set([
  ...IDS,
  "distractor-status55",
  "distractor-creator",
  "distractor-before",
  "distractor-after",
  // distractor-not-printable deliberately absent
]);

function matched(q: string, context = "") {
  const parsed = parseCreatorStockQuestion(q, context, NOW);
  assert.ok(isCreatorStockQuestion(parsed), `expected match, got ${JSON.stringify(parsed)}`);
  return parsed;
}

test("Q1: no period defaults to latest 30 days, status 57, 8 orders", () => {
  const parsed = matched(Q1);
  assert.equal(parsed.creator, "Phạm Thị Thảo");
  assert.equal(parsed.creatorNormalized, "pham thi thao");
  assert.equal(parsed.status, 57);
  assert.equal(parsed.stock, "full");
  assert.deepEqual([parsed.period.from, parsed.period.to, parsed.period.explicit],
    ["2026-11-23", "2026-12-22", false]);
  assert.deepEqual(
    selectCreatorStockOrders(ROWS, PRINTABLE, parsed).map((r) => r.id),
    IDS,
  );
});

test("Q2: follow-up 'trong tháng 12' inherits from nearest Hỏi, ignores wrong Đáp", () => {
  const context = [
    "Hỏi: kiểm tra đơn đủ hàng đang xác nhận của Bùi Phương Dung tháng 11",
    "Đáp: Dữ liệu từ 01/11/2026 đến 30/11/2026, tổng 99 đơn trạng thái Đang xác nhận (55).",
    `Hỏi: ${Q1}`,
    // Bot's wrong previous answer: wrong dates, wrong status, wrong total.
    "Đáp: Dữ liệu từ 01/10/2026 đến 31/10/2026, tổng 3 đơn trạng thái Đang xác nhận (55) của Phạm Thị Thảo.",
  ].join("\n");
  const parsed = matched("trong tháng 12", context);
  assert.equal(parsed.followUp, true);
  assert.equal(parsed.creator, "Phạm Thị Thảo");
  assert.equal(parsed.status, 57);
  // December of the current year, capped at today 22/12 — not 31/12.
  assert.deepEqual([parsed.period.from, parsed.period.to], ["2026-12-01", "2026-12-22"]);
  assert.deepEqual(
    selectCreatorStockOrders(ROWS, PRINTABLE, parsed).map((r) => r.id),
    IDS,
  );
});

test("Q3: explicit range 01/12/2026-22/12/2026, 8 orders", () => {
  const parsed = matched(Q3);
  assert.equal(parsed.status, 57);
  assert.deepEqual([parsed.period.from, parsed.period.to, parsed.period.explicit],
    ["2026-12-01", "2026-12-22", true]);
  assert.deepEqual(
    selectCreatorStockOrders(ROWS, PRINTABLE, parsed).map((r) => r.id),
    IDS,
  );
});

test("creator/status/stock parse with and without diacritics; 55 != 57 != 56", () => {
  const noAccent = matched(
    "kiem tra nhung don hang da co du hang trang thai cho xac nhan cua Pham Thi Thao tu 01/12/2026 den 22/12/2026",
  );
  assert.equal(noAccent.status, 57);
  assert.equal(noAccent.creatorNormalized, "pham thi thao");
  assert.equal(matched("đơn đủ hàng đang xác nhận của Phạm Thị Thảo").status, 55);
  assert.equal(matched("đơn đủ hàng chờ khách xác nhận của Phạm Thị Thảo").status, 57);
  assert.equal(matched("đơn đủ hàng đã xác nhận của Phạm Thị Thảo").status, 56);
  assert.equal(matched("đơn đủ hàng trạng thái 57 của chị Thảo").creator, "Thảo");
  assert.equal(matched("đơn mới đủ hàng do Phạm Thị Thảo tạo").status, 54);
  assert.equal(matched("đơn đang đóng gói đủ hàng của Phạm Thị Thảo").status, 42);
  assert.equal(matched("đơn đã đóng gói đủ hàng của Phạm Thị Thảo").status, 40);
  assert.equal(matched("người tạo Phạm Thị Thảo, đơn đủ hàng chờ xác nhận tháng này").status, 57);
  // "tháng này" after the name is a period, not part of the name.
  assert.equal(
    matched("liệt kê đơn đủ hàng chờ xác nhận của Phạm Thị Thảo tháng này").creator,
    "Phạm Thị Thảo",
  );
  // Bare year is that year capped at today, never a silent 30-day fallback.
  assert.deepEqual(
    (() => { const p = matched("đơn đủ hàng chờ xác nhận của Phạm Thị Thảo năm 2026"); return [p.period.from, p.period.to]; })(),
    ["2026-01-01", "2026-12-22"],
  );
});

test("live 22/12/2026 subject form: chị Thảo có/còn bao nhiêu đơn -> deterministic 8", () => {
  // 14:49, exact live wording (short name + period before verb).
  const q1449 =
    "mày check cho a xem chị Thảo trong tháng 12 còn bao nhiêu đơn đủ hàng ở trạng thái Chờ khách xác nhận thế em ?";
  const p1449 = matched(q1449);
  assert.equal(p1449.creator, "Thảo");
  assert.equal(p1449.status, 57);
  assert.deepEqual([p1449.period.from, p1449.period.to], ["2026-12-01", "2026-12-22"]);
  assert.deepEqual(
    selectCreatorStockOrders(ROWS, PRINTABLE, p1449).map((r) => r.id),
    IDS,
  );
  // 14:51, exact live wording (full name, no period -> latest 30 days).
  // Context carries the wrong 2024 answer; it must not leak into the query.
  const q1451 =
    "mày check lại xem chị Phạm Thị Thảo có bao nhiêu đơn Chờ khách xác nhận mà đủ hàng rồi ?";
  const context1451 = [
    `Hỏi: ${q1449}`,
    "Đáp: Chị Thảo còn 3 đơn đủ hàng. (Dữ liệu từ 01/12/2024 đến 31/12/2024)",
  ].join("\n");
  const p1451 = matched(q1451, context1451);
  assert.equal(p1451.creator, "Phạm Thị Thảo");
  assert.equal(p1451.status, 57);
  assert.deepEqual([p1451.period.from, p1451.period.to, p1451.period.explicit],
    ["2026-11-23", "2026-12-22", false]);
  assert.deepEqual(
    selectCreatorStockOrders(ROWS, PRINTABLE, p1451).map((r) => r.id),
    IDS,
  );
  // Other subject shapes: bare name, check/xem + name, anh/em + name.
  assert.equal(matched("Thảo trong tháng 12 còn bao nhiêu đơn đủ hàng chờ xác nhận").creator, "Thảo");
  assert.equal(matched("check Thảo có bao nhiêu đơn đủ hàng chờ xác nhận").creator, "Thảo");
  assert.equal(matched("xem Phạm Thị Thảo còn mấy đơn đủ hàng đang xác nhận").status, 55);
  assert.equal(matched("anh Long còn mấy đơn đủ hàng đang xác nhận").creator, "Long");
  assert.equal(matched("em Thảo có bao nhiêu đơn đủ hàng chờ khách xác nhận").creator, "Thảo");
  // Quantifier words are not creators: still missing_creator, not a guess.
  for (const q of [
    "kiểm tra các đơn đủ hàng chờ xác nhận tháng 12",
    "xem còn bao nhiêu đơn đủ hàng chờ xác nhận",
    "đơn đủ hàng chờ xác nhận tháng 12 có bao nhiêu?",
  ]) {
    const parsed = parseCreatorStockQuestion(q, "", NOW);
    assert.equal(parsed?.kind, "uncertain", q);
    if (parsed?.kind === "uncertain") assert.equal(parsed.reason, "missing_creator", q);
  }
});

test("selection: printable objects, partial creator, VN date boundaries", () => {
  const parsed = matched("đơn đủ hàng chờ xác nhận của Thảo trong tháng 12");
  const rows = [
    row({ id: "a", created_at: "2026-11-30T17:30:00Z" }), // 01/12 00:30 VN
    row({ id: "b", created_at: "2026-12-22T16:59:00Z" }), // 22/12 23:59 VN
    row({ id: "c", created_at: "2026-12-22T17:00:00Z" }), // 23/12 00:00 VN
    row({ id: "d", created_at: "2026-11-30T16:59:00Z" }), // 30/11 23:59 VN
  ];
  const selected = selectCreatorStockOrders(rows, rows.map((r) => ({ id: r.id })), parsed);
  assert.deepEqual(selected.map((r) => r.id), ["a", "b"]);
});

test("format states period, total, creator, status, ids; caps list with remainder", () => {
  const parsed = matched(Q3);
  const answer = formatCreatorStockAnswer(
    parsed,
    selectCreatorStockOrders(ROWS, PRINTABLE, parsed),
  );
  assert.match(answer, /Dữ liệu từ 01\/12\/2026 đến 22\/12\/2026/);
  assert.match(answer, /Tổng: 8 đơn đủ hàng, trạng thái Chờ khách xác nhận \(57\), người tạo Phạm Thị Thảo\./);
  for (const id of IDS) assert.ok(answer.includes(id), id);
  assert.match(answer, /Shopee/);
  assert.match(answer, /mã vận đơn SPXVN897644576/);
  assert.doesNotMatch(answer, /distractor/);

  const many = Array.from({ length: 25 }, (_, i) => row({ id: `id${i}` }));
  const capped = formatCreatorStockAnswer(parsed, many);
  assert.match(capped, /Tổng: 25 đơn/);
  assert.match(capped, /còn 5 đơn nữa \(tổng 25 đơn\)/);
  assert.ok(!capped.includes("id24"));

  const empty = formatCreatorStockAnswer(parsed, []);
  assert.match(empty, /Tổng: 0 đơn/);
  assert.match(empty, /Không có đơn nào/);
});

test("does not hijack questions missing creator/status/stock or other routes", () => {
  const cases = [
    "kiểm tra đơn hàng của Phạm Thị Thảo trong tháng 12", // no status/stock
    "đơn chờ xác nhận của Phạm Thị Thảo tháng 12", // no stock
    "đơn đủ hàng của Phạm Thị Thảo tháng 12", // no status
    "trong tháng 12", // period only, no context
    "đơn 897644576 đủ hàng chưa em?", // single order
    "in đơn đủ hàng chờ xác nhận của Phạm Thị Thảo", // action, not a query
    "mã 590 tháng 12 có bao nhiêu đơn trả hàng hoàn tiền?", // returns route
    "hôm nay đóng gói bao nhiêu đơn?", // summary route
  ];
  for (const q of cases) {
    assert.equal(parseCreatorStockQuestion(q, "", NOW), null, q);
  }
  // A fresh full question must not inherit a creator from group context:
  // status + đủ hàng + đơn but no creator is uncertain, never AI guessing.
  const context = `Hỏi: ${Q1}\nĐáp: Tổng: 8 đơn.`;
  for (const ctx of ["", context]) {
    const parsed = parseCreatorStockQuestion(
      "kiểm tra những đơn hàng đã có đủ hàng trạng thái chờ xác nhận trong tháng 12",
      ctx,
      NOW,
    );
    assert.equal(parsed?.kind, "uncertain");
    if (parsed?.kind === "uncertain") {
      assert.equal(parsed.reason, "missing_creator");
      assert.match(parsed.message, /^Em không chắc /);
    }
  }
});

test("ambiguous/missing/conflicting pieces return uncertain, never a guess", () => {
  const cases: [string, string, string][] = [
    // [question, context, expected reason]
    ["đơn đủ hàng chưa xác nhận của Phạm Thị Thảo", "", "ambiguous_status"],
    ["đơn đủ hàng xác nhận của Phạm Thị Thảo", "", "ambiguous_status"],
    ["đơn đủ hàng chờ xác nhận hay đang xác nhận của Phạm Thị Thảo", "", "ambiguous_status"],
    ["đơn đủ hàng trạng thái 59 của Phạm Thị Thảo", "", "unsupported_status"],
    ["đơn chờ xác nhận của Phạm Thị Thảo đủ hàng chưa em", "", "ambiguous_stock"],
    ["đơn chờ xác nhận của Phạm Thị Thảo thiếu hàng tháng 12", "", "ambiguous_stock"],
    ["đơn đủ hàng chờ xác nhận của chị ấy tháng 12", "", "ambiguous_creator"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo và Bùi Phương Dung", "", "ambiguous_creator"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo tháng 11 tháng 12", "", "conflicting_period"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo tháng 11 từ 01/12/2026 đến 22/12/2026", "", "conflicting_period"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo từ 22/12/2026 đến 01/12/2026", "", "conflicting_period"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo từ 31/02/2026 đến 22/12/2026", "", "invalid_period"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo tháng 13", "", "invalid_period"],
    ["đơn đủ hàng chờ xác nhận của Phạm Thị Thảo từ 01/01/2027 đến 31/01/2027", "", "future_period"],
    // Follow-up whose previous Hỏi does not pin down the pieces.
    ["trong tháng 12", "Hỏi: kiểm tra đơn của Phạm Thị Thảo\nĐáp: Tổng: 8 đơn.", "missing_status"],
    ["trong tháng 12", "Hỏi: đơn đủ hàng chờ xác nhận tháng 11\nĐáp: Tổng: 8 đơn.", "missing_creator"],
    ["trong tháng 12", "Hỏi: đơn chờ xác nhận của Phạm Thị Thảo\nĐáp: Tổng: 8 đơn.", "missing_stock"],
  ];
  for (const [q, context, reason] of cases) {
    const parsed = parseCreatorStockQuestion(q, context, NOW);
    assert.equal(parsed?.kind, "uncertain", q);
    if (parsed?.kind === "uncertain") {
      assert.equal(parsed.reason, reason, q);
      assert.match(parsed.message, /^Em không chắc /);
      assert.equal(parsed.message, formatCreatorStockUncertain(parsed));
      // No invented total/date/status code in the uncertainty reply.
      assert.doesNotMatch(parsed.message, /\d+\s*đơn|\(5[0-9]\)|\d{2}\/\d{2}\/\d{4}/);
    }
  }
  // "tháng 12" asked in January: which December is not certain.
  const jan = parseCreatorStockQuestion(
    "đơn đủ hàng chờ xác nhận của Phạm Thị Thảo tháng 12",
    "",
    new Date("2027-01-15T03:00:00Z"),
  );
  assert.equal(jan?.kind, "uncertain");
  if (jan?.kind === "uncertain") assert.equal(jan.reason, "future_period");
});

test("zalo-notify wires deterministic creator-stock, uncertainty rule, SQL period validator and QA redact", () => {
  const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.match(index, /answerCreatorStockQuestion\(sb, question, context, trace\)/);
  assert.match(index, /functions\/v1\/wms-allocation/);
  assert.match(index, /selectCreatorStockOrders\(rows,alloc\.printable,parsed\)/);
  assert.match(index, /UNCERTAINTY_PROMPT_RULE/);
  const caseMemory = readFileSync(new URL("./case-memory.ts", import.meta.url), "utf8");
  assert.match(caseMemory, /khong-chac-khong-biet/);
  assert.match(caseMemory, /em không chắc/);
  assert.match(caseMemory, /em không biết/);
  assert.match(caseMemory, /tuyệt đối không tự điền/);
  assert.match(index, /validateAiSqlPeriod\(question, sanitizeAiSql\(sqlCandidate\(plan\)\)/);
  assert.match(index, /blocked:sql_period_uncertain/);
  assert.match(index, /validateAiAnswerPeriod\(question, finalAnswer/);
  assert.match(index, /blocked:answer_period_uncertain/);
  assert.match(index, /import \{ redactQa \} from "\.\/qa-log\.ts"/);
});
