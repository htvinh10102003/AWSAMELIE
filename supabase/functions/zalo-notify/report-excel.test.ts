import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addReportContext,
  chooseReportContext,
  parseReportExcelRequest,
  sanitizeReportContexts,
  sheetName,
} from "./report-excel.ts";
import { buildXlsxSheets } from "./returns.ts";

const NOW = Date.parse("2026-12-25T02:00:00Z");
const ctx = (id: string, name: string, sentAt: number, metricKey = "packed_not_shipped_morning") => ({
  contextId: id,
  reportId: id.toLowerCase(),
  reportName: name,
  sentAt,
  details: [{ metricKey, title: name, entity: "order" as const, ids: ["1"], count: 1, generatedAt: new Date(sentAt).toISOString() }],
});

test("parser nhận Excel/danh sách chi tiết, không cướp câu trả hàng theo mã", () => {
  assert.ok(parseReportExcelRequest("gửi Excel danh sách này"));
  assert.ok(parseReportExcelRequest("gui excel danh sach chi tiet bao cao dong chua di 08:35"));
  assert.ok(parseReportExcelRequest("liệt kê đơn"));
  assert.equal(parseReportExcelRequest("mã 590 gửi Excel nhận xét khách"), null);
  assert.equal(parseReportExcelRequest("doanh số hôm nay bao nhiêu"), null);
  assert.equal(parseReportExcelRequest("không gửi Excel nữa"), null);
  const req = parseReportExcelRequest("xuất file báo cáo đóng chưa đi 13:35");
  assert.deepEqual(req?.metricKeys.sort(), ["packed_not_shipped_afternoon", "packed_not_shipped_morning"]);
  assert.equal(req?.time, "13:35");
});

test("chọn snapshot: một lượt gần nhất, nhiều lượt mơ hồ thì hỏi chọn", () => {
  const one = [ctx("BC-AAAAAA", "Đóng chưa đi", NOW - 60000)];
  assert.equal(chooseReportContext(one, parseReportExcelRequest("gửi Excel")!, "gửi Excel", "", NOW).kind, "one");
  const many = [
    ctx("BC-AAAAAA", "Đóng chưa đi", NOW - 60000),
    ctx("BC-BBBBBB", "Quá hạn", NOW - 120000, "overdue"),
  ];
  assert.equal(chooseReportContext(many, parseReportExcelRequest("gửi Excel")!, "gửi Excel", "", NOW).kind, "ambiguous");
  const picked = chooseReportContext(many, parseReportExcelRequest("gửi Excel BC-BBBBBB")!, "gửi Excel BC-BBBBBB", "", NOW);
  assert.equal(picked.kind, "one");
  if (picked.kind === "one") assert.equal(picked.context.contextId, "BC-BBBBBB");
  const byMetric = chooseReportContext(many, parseReportExcelRequest("Excel quá hạn")!, "Excel quá hạn", "", NOW);
  assert.equal(byMetric.kind, "one");
  if (byMetric.kind === "one") assert.equal(byMetric.context.reportName, "Quá hạn");
});

test("snapshot hết hạn 7 ngày, tối đa 10 lượt/nhóm", () => {
  let all: any = {};
  for (let i = 0; i < 12; i++) all = addReportContext(all, "g1", ctx(`BC-${i}`, `Báo cáo ${i}`, NOW - i * 1000) as any, NOW);
  assert.equal(all.g1.length, 10);
  const expired = sanitizeReportContexts({ g1: [ctx("BC-OLD", "Cũ", NOW - 8 * 86400000)] }, NOW);
  assert.deepEqual(expired, {});
});

test("workbook nhiều sheet, ID dài và ô công thức giữ dạng text", () => {
  const bytes = buildXlsxSheets([
    { name: "Đơn quá hạn / chi tiết rất dài vượt giới hạn", headers: ["ID", "Ghi chú"], rows: [["587955603819889893", "=2+2"], ["00123", "@SUM(A1:A2)"]] },
    { name: "Đơn quá hạn / chi tiết rất dài vượt giới hạn", headers: ["Mã"], rows: [["590"]] },
  ]);
  const text = new TextDecoder().decode(bytes);
  assert.match(text, /587955603819889893/);
  assert.match(text, /t="inlineStr"><is><t[^>]*>=2\+2/);
  assert.match(text, /sheet2\.xml/);
  const used = new Set<string>();
  assert.ok(sheetName("Đơn quá hạn / chi tiết rất dài vượt giới hạn", used).length <= 31);
  assert.notEqual(sheetName("Đơn quá hạn / chi tiết rất dài vượt giới hạn", used), sheetName("x", new Set()));
});

test("index nối snapshot mọi bề mặt và gate Owner", () => {
  const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  for (const needle of [
    "zalo_report_detail_contexts",
    "saveReportDetailContext(sb,chatId,r.id,r.name,rendered.details)",
    "saveReportDetailContext(sb,chatId,r.id,r.name,rendered.details,true)",
    "baocao_quahan", "baocao_duhang", "baocao_tonthang", "baocao_tongket", "thieuhang",
    "Xuất Excel danh sách chi tiết chỉ chủ bot mới dùng được",
    "REPORT_EXCEL_MAX_ROWS",
    "packed_not_shipped_morning", "revenue_today", "packing_progress", "db_size",
  ]) assert.ok(src.includes(needle), needle);
  // Preview Admin không lưu snapshot.
  const preview = src.slice(src.indexOf('action === "reports_preview"'), src.indexOf('action === "reports_send_test"'));
  assert.ok(!preview.includes("saveReportDetailContext"));
});
