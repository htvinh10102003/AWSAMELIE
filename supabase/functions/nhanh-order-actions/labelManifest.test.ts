import assert from "node:assert/strict";
import test from "node:test";
import {
  buildEcomLabelManifest,
  decodeEcomLabelManifestHeader,
  encodeEcomLabelManifestHeader,
  firstPageIndexes,
  manifestMatchesActualPageCount,
} from "./labelManifest.ts";

test("52 đơn/54 trang: range đúng, trang phụ không phải trang overlay", () => {
  const entries = Array.from({ length: 52 }, (_, i) => ({
    orderId: String(1000 + i),
    ok: true,
    pageCount: i === 10 || i === 37 ? 2 : 1,
  }));
  const manifest = buildEcomLabelManifest(entries);
  assert.equal(manifest.orderIds.length, 52);
  assert.equal(manifest.totalPages, 54);
  assert.equal(manifestMatchesActualPageCount(manifest, 54), true);
  assert.equal(manifestMatchesActualPageCount(manifest, 52), false);
  assert.deepEqual(manifest.orders[10], {
    orderId: "1010", pageCount: 2, startPageIndex: 10, firstPageIndex: 10, endPageIndex: 11,
  });
  assert.deepEqual(manifest.orders[37], {
    orderId: "1037", pageCount: 2, startPageIndex: 38, firstPageIndex: 38, endPageIndex: 39,
  });
  const overlayIndexes = firstPageIndexes(manifest);
  assert.equal(overlayIndexes.length, 52);
  assert.equal(overlayIndexes.includes(11), false);
  assert.equal(overlayIndexes.includes(39), false);
});

test("header manifest giữ lỗi đúng vị trí và chặn lệch thứ tự/tổng trang", () => {
  const manifest = buildEcomLabelManifest([
    { orderId: 1, ok: true, pageCount: 2 },
    { orderId: 2, ok: false, error: "Nhãn PDF lỗi, không đọc được." },
    { orderId: 3, ok: true, pageCount: 1 },
  ]);
  const decoded = decodeEcomLabelManifestHeader(encodeEcomLabelManifestHeader(manifest), [1, 2, 3]);
  assert.equal(decoded.totalPages, 3);
  assert.deepEqual(decoded.failures, [{ orderId: "2", error: "Nhãn PDF lỗi, không đọc được." }]);
  assert.equal(manifestMatchesActualPageCount(decoded, 4), false);
  assert.throws(
    () => decodeEcomLabelManifestHeader(encodeEcomLabelManifestHeader(manifest), [1, 3, 2]),
    /không khớp thứ tự đơn/,
  );
});
