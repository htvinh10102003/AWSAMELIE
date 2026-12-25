import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  alertReasonBreakdown,
  buildReturnExcel,
  matchReturns,
  parseReturnPeriod,
  parseReturnQuestion,
  productMatchesCode,
  reasonBreakdown,
  returnMoneyNote,
  shouldSendExcel,
  summarizeReturnMoney,
} from "./returns.ts";

// 22/12/2026 08:50 Vietnam time.
const NOW = new Date("2026-12-22T01:50:00Z");

test("missing period defaults to latest 30 calendar days with explicit range", () => {
  const q = parseReturnQuestion("Mã 590 có bao nhiêu đơn trả hàng hoàn tiền?", "", NOW);
  assert.equal(q?.kind, "count");
  assert.equal(q?.productCode, "590");
  assert.deepEqual([q?.period.from, q?.period.to, q?.period.explicit], ["2026-11-23", "2026-12-22", false]);

  const reasons = parseReturnQuestion("Các vấn đề của đơn trả về gồm những lý do gì?", "", NOW);
  assert.equal(reasons?.kind, "reasons");
  assert.equal(reasons?.period.from, "2026-11-23");
});

test("explicit periods are respected, including longer than 30 days", () => {
  assert.deepEqual(
    (() => { const p = parseReturnPeriod("mã 590 tháng này", NOW); return [p.from, p.to]; })(),
    ["2026-12-01", "2026-12-22"],
  );
  assert.deepEqual(
    (() => { const p = parseReturnPeriod("từ 01/01/2026 đến 22/12/2026", NOW); return [p.from, p.to, p.explicit]; })(),
    ["2026-01-01", "2026-12-22", true],
  );
  assert.deepEqual(
    (() => { const p = parseReturnPeriod("90 ngày qua", NOW); return [p.from, p.to]; })(),
    ["2026-09-24", "2026-12-22"],
  );
  assert.deepEqual(
    (() => { const p = parseReturnPeriod("tuần trước", NOW); return [p.from, p.to]; })(),
    ["2026-12-14", "2026-12-20"],
  );
});

test("return intent separates count, general reasons, detail Excel and report list", () => {
  assert.equal(parseReturnQuestion("Mã 590 tháng này lý do trả hàng là gì?", "", NOW)?.kind, "reasons");
  const q783 = parseReturnQuestion(
    "mã 783 khách trả hàng về với các lí do như nào em, tổng hợp trong tháng 12 nhé",
    "",
    NOW,
  );
  assert.equal(q783?.kind, "reasons");
  assert.equal(q783?.wantsReasons, true);
  assert.equal(q783?.productCode, "783");
  assert.deepEqual([q783?.period.from, q783?.period.to], ["2026-12-01", "2026-12-31"]);
  for (const phrase of ["lý do", "lí do", "ly do", "li do"]) {
    const q = parseReturnQuestion(`Mã 783 trả hàng ${phrase} như nào tháng 12?`, "", NOW);
    assert.equal(q?.kind, "reasons", phrase);
    assert.equal(q?.wantsReasons, true, phrase);
  }
  assert.equal(parseReturnQuestion("Mã 783 lí do cụ thể tháng 12", "", NOW)?.kind, "detail_excel");
  assert.equal(parseReturnQuestion("Mã 783 li do cu the thang 12", "", NOW)?.kind, "detail_excel");
  assert.equal(parseReturnQuestion("Mã 590 tháng này gửi nhận xét của khách bằng Excel", "", NOW)?.kind, "detail_excel");
  assert.equal(parseReturnQuestion("liệt kê đơn", "Báo cáo trả hàng hoàn tiền hôm nay", NOW)?.kind, "report_list");
  assert.equal(parseReturnQuestion("liệt kê đơn", "", NOW), null);
  assert.equal(parseReturnQuestion("liệt kê đơn", "", NOW, true)?.kind, "report_list");
  assert.equal(parseReturnQuestion("đơn này hoàn chưa em?", "", NOW), null);
  assert.equal(parseReturnQuestion("mã 831 còn tồn bao nhiêu?", "", NOW), null);
});

test("standalone hoàn with count/code is a return count, other hoàn senses are not", () => {
  // Live miss 23/12/2026: bot answered delivered quantity for this.
  const live = parseReturnQuestion("mày xem cho anh tháng 12 sản phẩm 590 hoàn bao nhiêu con", "", NOW);
  assert.equal(live?.kind, "count");
  assert.equal(live?.productCode, "590");
  assert.deepEqual([live?.period.from, live?.period.to], ["2026-12-01", "2026-12-31"]);
  for (const phrase of [
    "590 hoàn bao nhiêu con tháng 12?",
    "mã 590 hoàn mấy con tháng 12?",
    "tháng 12 mẫu 590 hoàn bao nhiêu?",
    "590 tháng 12 hoàn mấy cái?",
  ]) {
    const q = parseReturnQuestion(phrase, "", NOW);
    assert.equal(q?.kind, "count", phrase);
    assert.equal(q?.productCode, "590", phrase);
    assert.deepEqual([q?.period.from, q?.period.to], ["2026-12-01", "2026-12-31"], phrase);
  }
  const noCode = parseReturnQuestion("tháng này hoàn bao nhiêu con?", "", NOW);
  assert.equal(noCode?.kind, "count");
  assert.equal(noCode?.productCode, "");
  assert.equal(parseReturnQuestion("mã 590 hoàn lý do gì tháng 12?", "", NOW)?.kind, "reasons");
  // Exclusions keep their existing routes.
  assert.equal(parseReturnQuestion("mã 590 hoàn thành bao nhiêu đơn tháng 12?", "", NOW), null);
  assert.equal(parseReturnQuestion("đơn này hoàn chưa em?", "", NOW), null);
  assert.equal(parseReturnQuestion("mã 590 đã hoàn chưa?", "", NOW), null);
  assert.equal(parseReturnQuestion("hoàn kho bao nhiêu đơn tháng này?", "", NOW), null);
  assert.equal(parseReturnQuestion("chuyển hoàn bao nhiêu đơn tháng này?", "", NOW), null);
  assert.equal(parseReturnQuestion("sản phẩm 590 còn tồn bao nhiêu?", "", NOW), null);
  assert.equal(parseReturnQuestion("mẫu 590 còn hàng không?", "", NOW), null);
});

test("money questions total refund amount, ambiguous answers both, quantity unchanged", () => {
  const money = parseReturnQuestion("tháng 12 sản phẩm 590 hoàn bao nhiêu tiền", "", NOW);
  assert.equal(money?.kind, "money");
  assert.equal(money?.wantsMoney, true);
  assert.equal(money?.productCode, "590");
  assert.deepEqual([money?.period.from, money?.period.to], ["2026-12-01", "2026-12-31"]);

  const total = parseReturnQuestion("tổng tiền hoàn tháng này", "", NOW);
  assert.equal(total?.kind, "money");
  assert.equal(total?.productCode, "");
  assert.deepEqual([total?.period.from, total?.period.to], ["2026-12-01", "2026-12-22"]);

  const ambiguous = parseReturnQuestion("hoàn tiền bao nhiêu tháng này", "", NOW);
  assert.equal(ambiguous?.kind, "money");
  assert.equal(ambiguous?.wantsMoney, true);

  const quantity = parseReturnQuestion("590 hoàn bao nhiêu con tháng 12?", "", NOW);
  assert.equal(quantity?.kind, "count");
  assert.equal(quantity?.wantsMoney, false);

  // Reasons/list/detail keep their route and gain the money total.
  const reasonsMoney = parseReturnQuestion("mã 590 tháng 12 lý do hoàn và tổng tiền hoàn bao nhiêu?", "", NOW);
  assert.equal(reasonsMoney?.kind, "reasons");
  assert.equal(reasonsMoney?.wantsMoney, true);
  const listMoney = parseReturnQuestion("liệt kê đơn hoàn tiền mã 590 tháng 12, tổng tiền bao nhiêu?", "", NOW);
  assert.equal(listMoney?.kind, "list");
  assert.equal(listMoney?.wantsMoney, true);

  // Exclusions keep their existing routes.
  assert.equal(parseReturnQuestion("mã 590 hoàn thành bao nhiêu tiền tháng 12?", "", NOW), null);
  assert.equal(parseReturnQuestion("đơn này hoàn tiền bao nhiêu?", "", NOW), null);
  assert.equal(parseReturnQuestion("mã vận đơn SPXVN06859635829C hoàn tiền bao nhiêu?", "", NOW), null);
  assert.equal(parseReturnQuestion("doanh số tháng này bao nhiêu tiền?", "", NOW), null);
  assert.equal(parseReturnQuestion("doanh thu tháng này bao nhiêu tiền?", "", NOW), null);
});

test("money total dedupes return_id, skips missing amount, flags mixed products", () => {
  const rows = [
    { return_id: "1", amount: 100000, nhanh_status_id: 2, products: [{ name: "Ame590", quantity: 1 }] },
    { return_id: "1", amount: 100000, nhanh_status_id: 2, products: [{ name: "Ame590", quantity: 1 }] },
    { return_id: "2", amount: null, nhanh_status_id: 2, products: [{ name: "Ame590", quantity: 1 }] },
    { return_id: "3", amount: "250.000", nhanh_status_id: 2, products: [{ name: "Ame590", quantity: 1 }, { name: "Ame783", quantity: 1 }] },
    { return_id: "4", amount: 999000, nhanh_status_id: 3, products: [{ name: "Ame590", quantity: 1 }] },
  ];
  const matched = matchReturns(rows, "590");
  assert.deepEqual(summarizeReturnMoney(matched, "590"), { total: 350000, missingAmount: 1, mixedProduct: 1 });
  const note = returnMoneyNote(matched, "590");
  assert.match(note, /Tổng tiền hoàn của các yêu cầu có chứa mã 590: 350\.000đ/);
  assert.match(note, /1 yêu cầu chưa có số tiền hoàn/);
  assert.match(note, /1 yêu cầu có thêm sản phẩm khác, tiền tính theo cả yêu cầu/);
});

test("product code 590 matches Ame590/NO590P but not 5900 or 1590", () => {
  assert.equal(productMatchesCode({ name: "Noa set Ame590", sku: "\t26ATS6-NO590P-WP-S" }, "590"), true);
  assert.equal(productMatchesCode({ name: "Mẫu 5900", sku: "NO5900P" }, "590"), false);
  assert.equal(productMatchesCode({ name: "Mẫu 1590", sku: "NO1590P" }, "590"), false);
});

test("matching excludes cancelled requests and reason totals add up", () => {
  const rows = [
    { return_id: "1", reason_name: "Thiếu hàng", nhanh_status_id: 2, products: [{ name: "Ame590", quantity: 1 }] },
    { return_id: "2", reason_name: "", nhanh_status_id: 1, products: [{ name: "Ame590", quantity: 2 }] },
    { return_id: "3", reason_name: "Thiếu hàng", nhanh_status_id: 3, nhanh_status_name: "Đã hủy yêu cầu", products: [{ name: "Ame590", quantity: 1 }] },
    { return_id: "4", reason_name: "Khác", nhanh_status_id: 2, products: [{ name: "Ame5900", quantity: 1 }] },
  ];
  const matched = matchReturns(rows, "590");
  assert.deepEqual(matched.map((x) => x.row.return_id), ["1", "2"]);
  assert.equal(reasonBreakdown(matched).reduce((s, x) => s + x.count, 0), 2);
});

test("daily alert keeps only the five reasons, normalized, excluding cancelled", () => {
  const rows = [
    { return_id: "1", reason_name: "thieu hang", nhanh_status_id: 2, products: [] },
    { return_id: "2", reason_name: "Hàng giả, hàng nhái", nhanh_status_id: 2, products: [] },
    { return_id: "3", reason_name: "Thiếu hàng", nhanh_status_id: 3, products: [] },
    { return_id: "4", reason_name: "Khác với mô tả", nhanh_status_id: 2, products: [] },
  ];
  const alert = alertReasonBreakdown(rows);
  assert.deepEqual(alert.matched.map((x) => x.row.return_id), ["1", "2"]);
  assert.deepEqual(alert.breakdown, [
    { reason: "Thiếu hàng", count: 1 },
    { reason: "Hàng giả, hàng nhái", count: 1 },
  ]);
});

test("list threshold: 20 stays in chat, 21 goes to Excel", () => {
  assert.equal(shouldSendExcel(0), false);
  assert.equal(shouldSendExcel(20), false);
  assert.equal(shouldSendExcel(21), true);
});

test("Excel is a real xlsx zip containing customer comment", () => {
  const bytes = buildReturnExcel(matchReturns([{
    return_id: "R1",
    platform_name: "Shopee",
    original_ecom_order_id: "ORDER1",
    return_tracking_number: "SPXVN1",
    reason_name: "Thiếu hàng",
    amount: 123000,
    return_created_at: "2026-12-21T03:00:00Z",
    products: [{ name: "Noa set Ame590", sku: "NO590P-S", quantity: 1, price: 123000 }],
    raw_data: { reasonInfor: { reasonDescription: "Khách nói thiếu một món <rất rõ>" } },
  }], "590"));
  assert.deepEqual([...bytes.slice(0, 2)], [0x50, 0x4b]); // PK zip signature
  const text = new TextDecoder().decode(bytes);
  assert.match(text, /xl\/worksheets\/sheet1\.xml/);
  assert.match(text, /Khách nói thiếu một món &lt;rất rõ&gt;/);
  assert.match(text, /Nhận xét\/lý do cụ thể của khách/);
});

test("zalo-notify wires deterministic returns, 16:00 report, context and sendFile", () => {
  const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.match(index, /answerReturnQuestion\(sb, question, context, chatId, trace, isOwner\)/);
  assert.match(index, /id:"tra_hang_ly_do_1600"[^]*times:\["16:00"\][^]*silentWhenEmpty:true/);
  assert.match(index, /return_reason_alert:\{label:"Trả hàng hoàn tiền hôm nay/);
  assert.match(index, /fetchReturns\(sb,dayStart,new Date\(\)\.toISOString\(\)\)/);
  assert.match(index, /saveReturnReportContext\(sb,chatId/);
  assert.match(index, /bot\$\{token\}\/sendFile/);
  assert.match(index, /form\.append\("file", new Blob\(\[bytes\]/);
  assert.match(index, /Em chưa gửi được file Excel/);
});
