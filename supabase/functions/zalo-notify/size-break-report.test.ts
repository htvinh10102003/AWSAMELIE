import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_STOCK_SHEET,
  filterSizeBreakAlerts,
  formatSizeBreakList,
  normalizeVariantName,
  pendingVariantNames,
  selectStockSheet,
  stockSheetCsvUrl,
} from "./size-break-report.ts";

const header = "Mã,Số lượng đơn,Tổng số lượng đã giao,Số lượng còn lại,Ngày,Po đặt hàng,Dự kiến trả hàng";

test("excludes exact model+colour+size when any PO still has remaining > 0", () => {
  const csv = [
    header,
    "CANDACE 515 - Xanh trắng - M,50,0,50,01/12/2026,80,",
    "CANDACE 515 - Xanh trắng - L,20,25,-5,01/12/2026,79,",
    "CANDACE 515 - Xanh trắng - L,20,0,20,10/12/2026,81,",
    "CANDACE 515 - Đen - M,10,10,0,01/12/2026,80,",
    "YURI 615 - Hồng đào - S,10,12,-2,01/12/2026,80,",
  ].join("\n");
  const pending = pendingVariantNames(csv);
  const candidates = [
    { n: "CANDACE 515 - Xanh trắng - M", q: 20, stock: 0 },
    { n: "candace 515 - xanh trang - l", q: 16, stock: 0 },
    { n: "CANDACE 515 - Xanh trắng - S", q: 12, stock: 1 },
    { n: "CANDACE 515 - Đen - M", q: 11, stock: 1 },
    { n: "YURI 615 - Hồng đào - S", q: 8, stock: 0 },
    { n: "PRISCA 610 - Beige - M", q: 10, stock: 1 },
  ];

  const result = filterSizeBreakAlerts(candidates, pending);
  assert.equal(result.excluded, 2);
  assert.deepEqual(result.alerts.map((x) => x.n), [
    "CANDACE 515 - Xanh trắng - S",
    "CANDACE 515 - Đen - M",
    "YURI 615 - Hồng đào - S",
    "PRISCA 610 - Beige - M",
  ]);
});

test("filters before top 30 so later eligible variants fill the report", () => {
  const pending = new Set(
    Array.from({ length: 10 }, (_, i) => normalizeVariantName(`PENDING ${i} - Beige - M`)),
  );
  const candidates = [
    ...Array.from({ length: 10 }, (_, i) => ({ n: `PENDING ${i} - Beige - M`, q: 20, stock: 0 })),
    ...Array.from({ length: 35 }, (_, i) => ({ n: `KEEP ${i} - Beige - M`, q: 10, stock: 1 })),
  ];

  const result = filterSizeBreakAlerts(candidates, pending);
  assert.equal(result.excluded, 10);
  assert.equal(result.alerts.length, 30);
  assert.equal(result.alerts[0].n, "KEEP 0 - Beige - M");
  assert.equal(result.alerts[29].n, "KEEP 29 - Beige - M");
});

test("headerless positional layout uses the remaining column", () => {
  const csv = [
    ",,,,,",
    ",,,,,",
    "RHODE 685 - Xanh lá - S,15,0,15,29/08/2026,54",
    "SYLVIE 369 - Beige - S,50,52,-2,25/09/2026,59",
    "SYLVIE 369 - Beige - M,30,28,2,25/09/2026,59",
    "YURI 615 - Hồng đào - S,10,10,0,01/12/2026,80",
  ].join("\r\n");
  assert.deepEqual(
    [...pendingVariantNames(csv)].sort(),
    [normalizeVariantName("RHODE 685 - Xanh lá - S"), normalizeVariantName("SYLVIE 369 - Beige - M")].sort(),
  );
});

test("live two-row header without remaining column computes ordered minus delivered per PO", () => {
  const csv = [
    "Mã,Số lượng đơn,,Tổng số lượng đã giao,Ngày,Po đặt hàng,Dự kiến trả hàng",
    ",,Số lượng,,,,",
    "CANDACE 515 - Xanh trắng - M,40,,40,27/11/2026,74,",
    "CANDACE 515 - Xanh trắng - M,50,,,15/12/2026,80,",
    "CANDACE 515 - Xanh trắng - L,25,,26,27/11/2026,74,",
    "YURI 615 - Hồng đào - S,10,,12,01/12/2026,80,",
  ].join("\n");
  assert.deepEqual([...pendingVariantNames(csv)], [normalizeVariantName("CANDACE 515 - Xanh trắng - M")]);
});

test("explicit remaining column wins over ordered minus delivered", () => {
  const csv = [
    header,
    "ABC 123 - M,10,0,0,01/12/2026,80,",
    "ABC 124 - M,10,10,3,01/12/2026,80,",
  ].join("\n");
  assert.deepEqual([...pendingVariantNames(csv)], [normalizeVariantName("ABC 124 - M")]);
});

test("header below a title row is still recognized", () => {
  const csv = ["Data theo dõi hàng", header, "ABC 123 - M,10,0,10,01/12/2026,80,"].join("\n");
  assert.deepEqual([...pendingVariantNames(csv)], [normalizeVariantName("ABC 123 - M")]);
});

test("missing headers or unreadable remaining values are sheet errors", () => {
  assert.throws(
    () => pendingVariantNames("Mã,Số lượng đơn\nABC 123 - M,10"),
    /thiếu cột Mã hoặc Số lượng còn lại/,
  );
  assert.throws(
    () => pendingVariantNames(`${header}\nABC 123 - M,10,0,chưa rõ,01/12/2026,80,`),
    /không đọc được/,
  );
  assert.throws(() => pendingVariantNames(""), /trống/);
});

test("remaining parser accepts blank, negative and thousand separators", () => {
  const csv = [
    header,
    "ABC 123 - M,10,10,,01/12/2026,80,",
    "ABC 124 - M,10,12,-2,01/12/2026,80,",
    'ABC 125 - M,1000,0,"1.000",01/12/2026,80,',
  ].join("\n");
  assert.deepEqual([...pendingVariantNames(csv)], [normalizeVariantName("ABC 125 - M")]);
});

test("format appends excluded count, or warning when sheet could not be checked", () => {
  const alerts = [{ n: "YURI 615 - Hồng đào - S", q: 8, stock: 0 }];
  assert.match(formatSizeBreakList(alerts, { excluded: 11 }), /Đã loại 11 mã đang chờ hàng về\./);
  assert.match(
    formatSizeBreakList(alerts, { sheetError: true }),
    /chưa đối chiếu được file theo dõi hàng.*chưa lọc mã đã đặt hàng/,
  );
});

test("selects configured Data theo dõi hàng and falls back only when unidentified", () => {
  const configured = {
    name: "Data theo dõi hàng",
    url: "https://docs.google.com/spreadsheets/d/configured-id/edit#gid=123",
    description: "Hàng đặt còn lại",
  };
  assert.equal(selectStockSheet([{ name: "KCS", url: "https://docs.google.com/spreadsheets/d/kcs/edit" }, configured]), configured);
  assert.equal(selectStockSheet([{ name: "KCS", url: "https://docs.google.com/spreadsheets/d/kcs/edit" }]), DEFAULT_STOCK_SHEET);
  assert.equal(selectStockSheet([]), DEFAULT_STOCK_SHEET);
  assert.equal(
    stockSheetCsvUrl(configured),
    "https://docs.google.com/spreadsheets/d/configured-id/export?format=csv&gid=123",
  );
  assert.throws(() => stockSheetCsvUrl({ name: "Data theo dõi hàng", url: "not-a-sheet" }), /chưa có đường dẫn hợp lệ/);
});
