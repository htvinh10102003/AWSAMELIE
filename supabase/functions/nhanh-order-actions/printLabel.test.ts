import assert from "node:assert/strict";
import test from "node:test";
import {
  chunkPrintOrderIds,
  invalidPrintOrderIds,
  normalizePrintOrderIds,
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

