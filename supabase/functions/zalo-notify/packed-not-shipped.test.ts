import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isSelfTransport,
  packedNotShippedCarrierBreakdown,
  packedNotShippedCutoff,
  packedNotShippedCutoffLabel,
  stripPackedNotShippedListFromTemplate,
  packedNotShippedStatusBreakdown,
  selectPackedNotShipped,
} from "./packed-not-shipped.ts";

const TODAY = "2026-12-25";
const row = (id: string, packedAt: string, status = 40, extra: any = {}) => ({
  id,
  packed_at: packedAt,
  status,
  sale_channel: 42,
  ecom_order_id: `SP-${id}`,
  carrier_code: `SPXVN${id}`,
  carrier_name: "SPX Express",
  handover_ids: null,
  raw_data: { info: { handoverIds: [] } },
  ...extra,
});

test("cutoffs are inclusive Vietnam boundaries", () => {
  assert.equal(packedNotShippedCutoff(TODAY, "morning"), "2026-12-24T12:00:00+07:00");
  assert.equal(packedNotShippedCutoff(TODAY, "afternoon"), "2026-12-25T00:00:00+07:00");
  assert.match(packedNotShippedCutoffLabel(TODAY, "morning"), /12:00 24\/12\/2026/);
  assert.match(packedNotShippedCutoffLabel(TODAY, "afternoon"), /00:00 25\/12\/2026/);

  const rows = [
    row("before-noon", "2026-12-24T04:59:59.999Z"), // 11:59:59 VN
    row("at-noon", "2026-12-24T05:00:00.000Z"), // 12:00 VN
    row("after-noon", "2026-12-24T05:00:00.001Z"),
    row("before-midnight", "2026-12-24T16:59:59.999Z"), // 23:59:59 VN
    row("at-midnight", "2026-12-24T17:00:00.000Z"), // 00:00 VN today
    row("after-midnight", "2026-12-24T17:00:00.001Z"),
  ];
  assert.deepEqual(
    selectPackedNotShipped(rows, TODAY, "morning").map((x) => x.id),
    ["before-noon", "at-noon"],
  );
  assert.deepEqual(
    selectPackedNotShipped(rows, TODAY, "afternoon").map((x) => x.id),
    ["before-noon", "at-noon", "after-noon", "before-midnight", "at-midnight"],
  );
});

test("only status 40/43, excludes self transport, keeps BBBG orders", () => {
  const packed = "2026-12-20T02:00:00.000Z";
  const rows = [
    row("s40", packed, 40),
    row("s43", packed, 43, { carrier_name: "Giao Hàng Nhanh", handover_ids: ["6809"] }),
    row("s59", packed, 59),
    row("cancel", packed, 64),
    row("self", packed, 40, { carrier_name: "Tự Vận Chuyển" }),
    row("self-plain", packed, 43, { carrier_name: "Tu van chuyen" }),
    row("blank-carrier", packed, 40, { carrier_name: "", carrier_code: "" }),
    row("s40", packed, 40), // duplicate id
  ];
  const picked = selectPackedNotShipped(rows, TODAY, "morning");
  assert.deepEqual(picked.map((x) => x.id), ["blank-carrier", "s40", "s43"]);
  assert.equal(isSelfTransport(rows[4]), true);
  assert.deepEqual(packedNotShippedStatusBreakdown(picked).map((x) => x.count), [2, 1]);
  assert.deepEqual(packedNotShippedCarrierBreakdown(picked), [
    { label: "Chưa có ĐVVC", count: 1 },
    { label: "GHN", count: 1 },
    { label: "SPX", count: 1 },
  ]);
});

test("stored template migration removes only packed-not-shipped order list", () => {
  const oldMorning = "{ten_bao_cao} {ngay} lúc {gio}\n{moc_dong_chua_di_sang}. Tổng: {so_dong_chua_di_sang} đơn\n{tong_hop_dong_chua_di_sang}\nTheo ĐVVC:\n{dong_chua_di_theo_dvvc_sang}\nDanh sách:\n{danh_sach_dong_chua_di_sang}";
  assert.equal(
    stripPackedNotShippedListFromTemplate(oldMorning),
    "{ten_bao_cao} {ngay} lúc {gio}\n{moc_dong_chua_di_sang}. Tổng: {so_dong_chua_di_sang} đơn\n{tong_hop_dong_chua_di_sang}\nTheo ĐVVC:\n{dong_chua_di_theo_dvvc_sang}",
  );
  assert.equal(
    stripPackedNotShippedListFromTemplate("Tổng {so_dong_chua_di_chieu}\nDanh sách: {danh_sach_dong_chua_di_chieu}\nTheo ĐVVC:\n{dong_chua_di_theo_dvvc_chieu}"),
    "Tổng {so_dong_chua_di_chieu}\nTheo ĐVVC:\n{dong_chua_di_theo_dvvc_chieu}",
  );
  const bbbg = "Danh sách:\n{danh_sach_truot_bbbg}";
  assert.equal(stripPackedNotShippedListFromTemplate(bbbg), bbbg);
});

test("index seeds both silent reports and paginates by packed_at,id", () => {
  const src = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  assert.match(src, /packed_not_shipped_morning:\{label:/);
  assert.match(src, /packed_not_shipped_afternoon:\{label:/);
  assert.match(src, /id:"dong_chua_di_0835".*?times:\["08:35"\].*?silentWhenEmpty:true/);
  assert.match(src, /id:"dong_chua_di_1335".*?times:\["13:35"\].*?silentWhenEmpty:true/);
  assert.match(src, /fetchAll\(sb,"orders","id,ecom_order_id,carrier_code,carrier_name,status,sale_channel,packed_at,handover_ids,raw_data"/);
  assert.match(src, /\.lte\("packed_at",cutoff\)\.in\("status",\[\.\.\.PACKED_NOT_SHIPPED_STATUSES\]\),\["packed_at","id"\]\)/);
  assert.doesNotMatch(src, /vars:\[[^\]]*danh_sach_dong_chua_di/);
  assert.doesNotMatch(src, /id:"dong_chua_di_(?:0835|1335)"[^\n]*Danh sách:/);
  assert.match(src, /stripPackedNotShippedListFromTemplate\(r\.template\)/);
  assert.match(src, /details\.push\(reportDetail\(m\.key,[^\n]*"order",picked\.map\(\(o:any\)=>o\.id\)/);
});
