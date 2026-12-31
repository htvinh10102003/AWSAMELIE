import assert from "node:assert/strict";
import test from "node:test";
import {
  chunkPrintOrderIds,
  invalidPrintOrderIds,
  normalizePrintOrderIds,
  planPrintStatusTransition,
  resolveNhanhPrintOptions,
} from "./printLabel.ts";

test("normalize and chunk print ids", () => {
  assert.deepEqual(normalizePrintOrderIds(["2", 2, 0, -1, "x", 3]), [2, 3]);
  assert.deepEqual(chunkPrintOrderIds([1, 2, 3], 2), [[1, 2], [3]]);
});

test("map WMS print sizes to Nhanh printlabel", () => {
  assert.deepEqual(resolveNhanhPrintOptions({ printSize: "K80" }), {
    type: "k80", paper: "k80", format: "pdf",
  });
  assert.deepEqual(resolveNhanhPrintOptions({ printSize: "A4" }), {
    type: "order", paper: "a5", format: "pdf",
  });
  assert.match(resolveNhanhPrintOptions({ type: "label", paper: "10x10" }).error, /Khổ giấy/);
});

test("read invalid ids from ERR_DATA_404", () => {
  assert.deepEqual(invalidPrintOrderIds({ errorCode: "ERR_DATA_404", data: { ids: [4, "4", 5] } }), [4, 5]);
  assert.deepEqual(invalidPrintOrderIds({ errorCode: "OTHER", data: { ids: [4] } }), []);
});


test("after print link, only pre-packing orders move to packing", () => {
  for (const status of [54, 55, 56, 57]) assert.equal(planPrintStatusTransition(status), "transition");
  assert.equal(planPrintStatusTransition(42), "already_packing");
  for (const status of [40, 43, 58, 59, 60, 72, null, undefined]) {
    assert.equal(planPrintStatusTransition(status), "skip");
  }
});
