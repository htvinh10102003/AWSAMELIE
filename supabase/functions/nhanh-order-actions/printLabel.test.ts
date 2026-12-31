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
  // Bill kho in giay A6: nut A6 va legacy A4/A5 deu phai ra paper a6
  // (a5 in len A6 scale 60% tran trang phu).
  assert.deepEqual(resolveNhanhPrintOptions({ printSize: "A6" }), {
    type: "order", paper: "a6", format: "pdf",
  });
  assert.deepEqual(resolveNhanhPrintOptions({ printSize: "A4" }), {
    type: "order", paper: "a6", format: "pdf",
  });
  assert.deepEqual(resolveNhanhPrintOptions({ printSize: "A5" }), {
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

import { buildPrintPageManifest, shouldSplitPrintChunk, splitPrintChunk } from "./printLabel.ts";

test("multi-page bill manifest maps every page to its order", () => {
  assert.equal(shouldSplitPrintChunk(16, 15), true);
  assert.equal(shouldSplitPrintChunk(15, 15), false);
  assert.equal(shouldSplitPrintChunk(2, 1), false);
  assert.deepEqual(splitPrintChunk([1, 2, 3, 4, 5]), [[1, 2, 3], [4, 5]]);
  assert.deepEqual(
    buildPrintPageManifest([
      { orderId: 101, pageCount: 1 },
      { orderId: 102, pageCount: 2 },
      { orderId: 103, pageCount: 1 },
    ]),
    {
      orderIds: ["101", "102", "103"],
      totalPages: 4,
      pages: [
        { orderId: "101", pageIndex: 0, firstPage: true },
        { orderId: "102", pageIndex: 1, firstPage: true },
        { orderId: "102", pageIndex: 2, firstPage: false },
        { orderId: "103", pageIndex: 3, firstPage: true },
      ],
    },
  );
});

import { estimatePdfContentBox, K80_OUTPUT_WIDTH_PT, K80_WIDTH_PT, planK80PageNormalization } from "./printLabel.ts";

test("K80 content box ignores full-page background and clip", () => {
  const content = `
    q 1 1 1 rg 0 0 420 595 re f Q
    q 0 0 420 595 re W n
    BT /F1 12 Tf 1 0 0 1 110 540 Tm <0041006D0065006C00690065> Tj ET
    q 0 0 0 rg 120 430 180 36 re f Q
    q 1 0 0 1 110 300 cm 180 0 0 40 0 0 cm /Im1 Do Q
    BT /F1 11 Tf 1 0 0 1 110 250 Tm (Tong tien) Tj ET
  `;
  const box = estimatePdfContentBox(content, {
    pageBox: { minX: 0, minY: 0, maxX: 420, maxY: 595 },
  });
  assert.ok(box);
  assert.equal(Math.round(box.minX), 110);
  assert.equal(Math.round(box.maxX), 300);
  assert.ok(box.minY > 240 && box.minY < 250);
  assert.ok(box.maxY > 545 && box.maxY < 555);
});

test("K80 page normalization crops blank height and stretches wider", () => {
  const plan = planK80PageNormalization(
    { minX: 0, minY: 0, maxX: 420, maxY: 595 },
    { minX: 110, minY: 245, maxX: 300, maxY: 550 },
  );
  assert.equal(plan.outputWidth, K80_OUTPUT_WIDTH_PT);
  assert.equal(Math.round(plan.cropWidth), 202);
  assert.equal(Math.round(plan.cropHeight), 317);
  assert.ok(plan.scaleX > 1.34 && plan.scaleX < 1.36);
  assert.ok(plan.scaleY > 1.05 && plan.scaleY < 1.06);
  assert.ok(plan.outputHeight < 340);
});

test("K80 real Nhanh page 227x522 spreads wider, less vertical", () => {
  const plan = planK80PageNormalization(
    { minX: 0, minY: 0, maxX: 227, maxY: 522 },
    { minX: 8, minY: 6, maxX: 219, maxY: 516 },
  );
  assert.equal(Math.round(plan.outputWidth), 272);
  assert.ok(plan.outputHeight < 500);
  assert.ok(plan.scaleX / plan.scaleY > 1.27);
});

test("K80 narrow content on an 80mm-wide tall page fills the width", () => {
  const plan = planK80PageNormalization(
    { minX: 0, minY: 0, maxX: K80_WIDTH_PT, maxY: 595 },
    { minX: 28, minY: 180, maxX: 198, maxY: 560 },
  );
  assert.equal(plan.outputWidth, K80_OUTPUT_WIDTH_PT);
  assert.equal(Math.round(plan.cropWidth), 182);
  assert.ok(plan.scaleX > 1.49 && plan.scaleX < 1.51);
  assert.ok(plan.outputHeight < 465);
});

test("K80 page without measurable content still spreads wider", () => {
  const wide = planK80PageNormalization(
    { minX: 0, minY: 0, maxX: 420, maxY: 595 },
    null,
  );
  assert.equal(wide.outputWidth, K80_OUTPUT_WIDTH_PT);
  assert.equal(Math.round(wide.cropX), 97);
  const narrow = planK80PageNormalization(
    { minX: 0, minY: 0, maxX: 170, maxY: 400 },
    null,
  );
  assert.equal(narrow.outputWidth, K80_OUTPUT_WIDTH_PT);
  assert.ok(narrow.scaleX > 1.6 && narrow.scaleX < 1.61);
});
