import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  bbbgBreakdown,
  bbbgOrderLine,
  bbbgWindow,
  hasBbbg,
  markBbbgReported,
  sanitizeBbbgLedger,
  selectBbbgCandidates,
  shouldMarkBbbgReport,
} from "./bbbg-report.ts";

const TODAY = "2026-12-22";
const row = (id: string, printedDate: string, status = 59, extra: any = {}) => ({
  id,
  printed_at: `${printedDate}T03:00:00.000Z`, // 10:00 Vietnam
  status,
  sale_channel: 42,
  ecom_order_id: `SP-${id}`,
  carrier_code: `SPXVN${id}`,
  carrier_name: "SPX Express",
  handover_ids: null,
  raw_data: { info: { handoverIds: [] } },
  ...extra,
});

test("first run starts yesterday, then uses a rolling 7-calendar-day window", () => {
  const first = sanitizeBbbgLedger("", TODAY);
  assert.equal(first.startDate, "2026-12-21");
  assert.deepEqual(bbbgWindow(TODAY, first), { from: "2026-12-21", to: TODAY });

  const later = sanitizeBbbgLedger({ startDate: "2026-12-21", reported: {} }, "2026-12-30");
  assert.deepEqual(bbbgWindow("2026-12-30", later), { from: "2026-12-24", to: "2026-12-30" });
});

test("only shipped statuses without BBBG in column or raw are candidates", () => {
  const ledger = sanitizeBbbgLedger({ startDate: "2026-12-01", reported: {} }, TODAY);
  const rows = [
    ...[43, 59, 60, 61, 71, 72, 74].map((status) => row(String(status), "2026-12-21", status)),
    ...[40, 42, 54, 55, 56, 57, 58, 63, 64].map((status) => row(`x${status}`, "2026-12-21", status)),
    row("column", "2026-12-21", 59, { handover_ids: ["6809"] }),
    row("raw", "2026-12-21", 59, { raw_data: { info: { handoverIds: ["6810"] } } }),
    row("raw-data", "2026-12-21", 59, { raw_data: { data: { info: { handoverIds: [6811] } } } }),
    row("old", "2026-12-15", 59),
    row("future", "2026-12-23", 59),
  ];
  const picked = selectBbbgCandidates(rows, ledger, TODAY);
  assert.deepEqual(picked.map((x) => x.status), [43, 59, 60, 61, 71, 72, 74]);
  assert.equal(hasBbbg(rows.find((x) => x.id === "raw")), true);
  assert.deepEqual(bbbgBreakdown(picked).map((x) => x.count), [1, 1, 1, 1, 1, 1, 1]);
});

test("reported orders never repeat; slow status change is caught next morning", () => {
  const ledger = sanitizeBbbgLedger("", TODAY);
  const yesterdayPacked = row("slow", "2026-12-21", 40);
  assert.equal(selectBbbgCandidates([yesterdayPacked], ledger, TODAY).length, 0);

  const tomorrow = "2026-12-23";
  const shipped = { ...yesterdayPacked, status: 59 };
  const candidates = selectBbbgCandidates([shipped], ledger, tomorrow);
  assert.deepEqual(candidates.map((x) => x.id), ["slow"]);

  const marked = markBbbgReported(ledger, candidates, "2026-12-23T01:30:00.000Z", tomorrow);
  assert.equal(marked.reported.slow.status, 59);
  assert.equal(marked.reported.slow.printedDate, "2026-12-21");
  assert.equal(selectBbbgCandidates([{ ...shipped, status: 60 }], marked, "2026-12-24").length, 0);
});

test("failed send leaves ledger untouched because marking is a separate step", () => {
  const ledger = sanitizeBbbgLedger("", TODAY);
  const candidates = selectBbbgCandidates([row("retry", "2026-12-21")], ledger, TODAY);
  assert.equal(candidates.length, 1);
  // Dispatcher only calls markBbbgReported after sendChunked resolves.
  assert.deepEqual(ledger.reported, {});
  assert.equal(selectBbbgCandidates(candidates, ledger, "2026-12-23").length, 1);
});

test("order line carries marketplace id, Nhanh id, carrier, status and print date", () => {
  assert.equal(
    bbbgOrderLine(row("908123", "2026-12-21")),
    "- SP-908123 | ID 908123 | SPXVN908123 | Shopee | SPX | Đang chuyển | in 21/12",
  );
  assert.equal(shouldMarkBbbgReport("Tổng {so_truot_bbbg}\n{danh_sach_truot_bbbg}"), true);
  assert.equal(shouldMarkBbbgReport("Tổng {so_truot_bbbg}"), false);
});

test("index integration seeds 08:30 silent report and marks ledger only after send", () => {
  const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.match(src, /bbbg_missing:\{label:/);
  assert.match(src, /id:"truot_bbbg_0830".*?times:\["08:30"\].*?silentWhenEmpty:true/);
  assert.match(src, /const n=await sendChunked\(token,chatId,text\);[^]*?if\(rendered\.returnContext\)/);
  assert.match(src, /if\(rendered\.bbbgContext&&shouldMarkBbbgReport\(r\.template\)\)/);
  assert.match(src, /zalo_bbbg_reported_orders/);
});
