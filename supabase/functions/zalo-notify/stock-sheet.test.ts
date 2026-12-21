import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatCheckHang, formatStockSheet, parseCsv, readStockSheet } from "./stock-sheet.ts";

const header = "Mã,Số lượng đơn ,Tổng số lượng đã giao,Số lượng còn lại,Ngày,Po đặt hàng,Dự kiến trả hàng ";

test("358: expected-date column exists but blank cells say chưa điền", () => {
  const csv = [
    header,
    "LOUISA 358 - Beige - S,15,,15,15/12/2026,80,",
    "LOUISA 358 - Beige - M,15,,15,15/12/2026,80,",
    "LOUISA 358 - Beige - L,10,,10,15/12/2026,80,",
  ].join("\n");

  const stock = formatStockSheet(csv, "358");
  assert.match(stock, /header thật:.*Dự kiến trả hàng/);
  assert.match(stock, /Ngày đặt: 15\/12\/2026; PO: 80; Dự kiến trả hàng: chưa điền/);
  assert.doesNotMatch(stock, /Sheet không có cột này/);

  assert.equal(
    formatCheckHang(csv, "358"),
    [
      "Mã LOUISA 358 - Beige, PO 80, đặt 15/12/2026, dự kiến trả hàng: chưa điền",
      "-S đặt 15, đã về 0, chưa về 15",
      "-M đặt 15, đã về 0, chưa về 15",
      "-L đặt 10, đã về 0, chưa về 10",
    ].join("\n"),
  );
});

test("code with an expected date returns that date", () => {
  const csv = [header, "ARETE 788 - Đen - M,20,5,15,01/12/2026,70,08/12/2026"].join("\n");
  assert.match(formatStockSheet(csv, "788"), /Dự kiến trả hàng: 08\/12\/2026/);
  assert.match(formatCheckHang(csv, "788"), /dự kiến trả hàng: 08\/12\/2026/);
});

test("aliases and trailing header spaces are recognized", () => {
  for (const alias of ["Dự kiến về", "Ngày dự kiến về", "Ngày dự kiến trả hàng", "Dự kiến hàng về", "Lịch hàng về"]) {
    const csv = `Mã,Số lượng đặt,Đã giao,Còn lại,Ngày đặt,PO, ${alias} \nABC 123 - S,3,1,2,02/12/2026,9,20/12/2026`;
    assert.equal(readStockSheet(csv, "123").hasExpectedReturnDateColumn, true, alias);
    assert.match(formatStockSheet(csv, "123"), /Dự kiến trả hàng: 20\/12\/2026/);
  }
});

test("only a truly absent expected-date header says the column is missing", () => {
  const csv = "Mã,Số lượng đơn,Tổng số lượng đã giao,Số lượng còn lại,Ngày,Po đặt hàng\nLOUISA 358 - Beige - S,15,,15,15/12/2026,80";
  assert.equal(readStockSheet(csv, "358").hasExpectedReturnDateColumn, false);
  assert.match(formatStockSheet(csv, "358"), /Dự kiến trả hàng: Sheet không có cột này/);
  assert.match(formatCheckHang(csv, "358"), /dự kiến trả hàng: Sheet không có cột này/);
});

test("CSV commas, escaped quotes and embedded newlines do not shift columns", () => {
  const csv = [
    header,
    '"LOUISA 358, bản ""đặc biệt"" - Beige - S",15,,15,15/12/2026,80,21/12/2026',
    '"MULTI 999 - Beige\n- M",4,1,3,03/12/2026,81,22/12/2026',
  ].join("\r\n");
  assert.deepEqual(parseCsv(csv)[1], ["LOUISA 358, bản \"đặc biệt\" - Beige - S", "15", "", "15", "15/12/2026", "80", "21/12/2026"]);
  assert.match(formatStockSheet(csv, "358"), /PO: 80; Dự kiến trả hàng: 21\/12\/2026/);
  assert.match(formatStockSheet(csv, "999"), /PO: 81; Dự kiến trả hàng: 22\/12\/2026/);
});

test("different PO/date/expected values are shown per size", () => {
  const csv = [
    header,
    "ABC 456 - Beige - S,10,0,10,01/12/2026,80,20/12/2026",
    "ABC 456 - Beige - M,10,0,10,02/12/2026,81,",
  ].join("\n");
  const out = formatCheckHang(csv, "456");
  assert.match(out, /-S đặt 10, đã về 0, chưa về 10 \(PO 80, đặt 01\/12\/2026, dự kiến trả hàng: 20\/12\/2026\)/);
  assert.match(out, /-M đặt 10, đã về 0, chưa về 10 \(PO 81, đặt 02\/12\/2026, dự kiến trả hàng: chưa điền\)/);
});

test("code matching is token-exact", () => {
  const csv = [header, "ABC 3581 - S,1,0,1,01/12/2026,80,20/12/2026"].join("\n");
  assert.equal(formatStockSheet(csv, "358"), "Không tìm thấy mã 358 trong sheet theo dõi hàng");
});

test("zalo-notify and wms-mcp stock-sheet copies stay byte-identical", () => {
  const zalo = readFileSync(new URL("./stock-sheet.ts", import.meta.url));
  const mcp = readFileSync(new URL("../wms-mcp/stock-sheet.ts", import.meta.url));
  assert.deepEqual(zalo, mcp);
});
