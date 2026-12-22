import { assertEquals } from "https://deno.land/std@0.168.0/testing/asserts.ts";
import { fetchUnpackedReasonBreakdown, formatUnpackedReasonLines, isUnpackedReturnOrder } from "./unpacked-reasons.ts";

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
Deno.test("zalo and mcp copies stay identical", async () => {
  const a = await Deno.readTextFile(new URL("./unpacked-reasons.ts", import.meta.url));
  const b = await Deno.readTextFile(new URL("../wms-mcp/unpacked-reasons.ts", import.meta.url));
  assertEquals(a,b);
});
