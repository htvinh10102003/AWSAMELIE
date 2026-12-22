import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { appendUnpackedReason, chooseUnpackedReasonLabels, fetchUnpackedReasonBreakdown, fetchUnpackedReasonLabels, formatUnpackedReasonLines, isUnpackedReturnOrder } from "./unpacked-reasons.ts";

Deno.test("unpacked set excludes packed and cancelled", () => {
  assertEquals(isUnpackedReturnOrder({status:56}), true);
  assertEquals(isUnpackedReturnOrder({status:40}), false);
  assertEquals(isUnpackedReturnOrder({status:64}), false);
});
Deno.test("breakdown reconciles and ignores stale orders", async () => {
  const sb = { from: () => ({ select: () => ({ eq: async () => ({ data: [
    {order_id:"1",reason_code:"lech_kho"}, {order_id:"9",reason_code:"mat_don"},
  ], error:null }) }) }) };
  const b = await fetchUnpackedReasonBreakdown(sb, [{id:"1",status:56},{id:"2",status:42},{id:"3",status:40}], "2026-12-22");
  assertEquals([b.total,b.filled,b.unfilled],[2,1,1]);
  assertEquals(formatUnpackedReasonLines(b),["  + Lệch kho: 1","  + Chưa điền lý do: 1"]);
});
Deno.test("missing migration table falls back to all unfilled", async () => {
  const sb = { from: () => ({ select: () => ({ eq: async () => ({ data:null, error:new Error("missing") }) }) }) };
  const b = await fetchUnpackedReasonBreakdown(sb, [{id:"1",status:56}], "2026-12-22");
  assertEquals([b.total,b.filled,b.unfilled],[1,0,1]);
});
Deno.test("stale reason prefers printed date, then latest, and leaves unfilled unchanged", () => {
  const orders = [
    {id:"1", printed_at:"2026-12-20T17:30:00.000Z"}, // 21/12 giờ Việt Nam
    {id:"2", printed_at:"2026-12-19T03:00:00.000Z"},
    {id:"3", printed_at:"2026-12-19T03:00:00.000Z"},
  ];
  const rows = [
    {order_id:"1",operation_date:"2026-12-22",reason_code:"mat_don",reason_label_snapshot:"Mất đơn",updated_at:"2026-12-22T01:00:00Z"},
    {order_id:"1",operation_date:"2026-12-21",reason_code:"lech_kho",reason_label_snapshot:"Lệch kho cũ",updated_at:"2026-12-21T01:00:00Z"},
    {order_id:"2",operation_date:"2026-12-20",reason_code:"chua_kcs_xong",updated_at:"2026-12-20T01:00:00Z"},
    {order_id:"2",operation_date:"2026-12-21",reason_code:"custom_reason",updated_at:"2026-12-21T01:00:00Z"},
  ];
  const labels = chooseUnpackedReasonLabels(orders, rows, [
    {code:"custom_reason",label:"Lý do tùy chỉnh",sort_order:90},
  ]);
  assertEquals(orders.map((o) => appendUnpackedReason(`- ${o.id} | SPX${o.id}`, o, labels)), [
    "- 1 | SPX1 | Lý do: Lệch kho cũ",
    "- 2 | SPX2 | Lý do: Lý do tùy chỉnh",
    "- 3 | SPX3",
  ]);
});
Deno.test("fetch stale reason labels by order ids and falls back empty on read failure", async () => {
  const sb = { from: (table: string) => ({
    select: () => table === "order_unpacked_reason_catalog"
      ? { order: async () => ({ data: [{code:"lech_kho",label:"Lệch kho",sort_order:10}], error:null }) }
      : { in: () => ({ range: async () => ({ data: [
          {order_id:"1",operation_date:"2026-12-21",reason_code:"lech_kho",reason_label_snapshot:"",updated_at:"2026-12-21T01:00:00Z"},
        ], error:null }) }) },
  }) };
  const labels = await fetchUnpackedReasonLabels(sb, [{id:"1",printed_at:"2026-12-21T03:00:00Z"}]);
  assertEquals(labels.get("1"), "Lệch kho");

  const broken = { from: () => ({ select: () => ({ in: () => ({ range: async () => ({ data:null, error:new Error("missing") }) }) }) }) };
  assertEquals((await fetchUnpackedReasonLabels(broken, [{id:"1"}])).size, 0);
});
Deno.test("zalo and mcp copies stay identical", async () => {
  const a = await Deno.readTextFile(new URL("./unpacked-reasons.ts", import.meta.url));
  const b = await Deno.readTextFile(new URL("../wms-mcp/unpacked-reasons.ts", import.meta.url));
  assertEquals(a,b);
});
