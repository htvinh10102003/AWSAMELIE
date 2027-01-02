import test from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import {
  buildEcomLabelManifest,
  decodeEcomLabelManifestHeader,
  encodeEcomLabelManifestHeader,
  firstPageIndexes,
  manifestMatchesActualPageCount,
} from './ecomLabelManifest.js';

const entries52 = () => Array.from({ length: 52 }, (_, i) => ({
  orderId: String(1000 + i),
  ok: true,
  // Hai đơn có trang phụ: tổng 50*1 + 2*2 = 54 trang.
  pageCount: i === 10 || i === 37 ? 2 : 1,
}));

test('52 đơn/54 trang: manifest giữ range và chỉ overlay trang đầu từng đơn', async () => {
  const manifest = buildEcomLabelManifest(entries52());
  assert.equal(manifest.orderIds.length, 52);
  assert.equal(manifest.totalPages, 54);
  assert.equal(manifestMatchesActualPageCount(manifest, 54), true);
  assert.equal(manifestMatchesActualPageCount(manifest, 52), false);
  assert.deepEqual(manifest.orders[10], {
    orderId: '1010', pageCount: 2, startPageIndex: 10, firstPageIndex: 10, endPageIndex: 11,
  });
  assert.deepEqual(manifest.orders[11], {
    orderId: '1011', pageCount: 1, startPageIndex: 12, firstPageIndex: 12, endPageIndex: 12,
  });
  assert.deepEqual(manifest.orders[37], {
    orderId: '1037', pageCount: 2, startPageIndex: 38, firstPageIndex: 38, endPageIndex: 39,
  });

  const overlayIndexes = firstPageIndexes(manifest);
  assert.equal(overlayIndexes.length, 52);
  assert.equal(overlayIndexes.includes(11), false, 'trang phụ đơn 1010 không overlay');
  assert.equal(overlayIndexes.includes(39), false, 'trang phụ đơn 1037 không overlay');

  const doc = await PDFDocument.create();
  for (let i = 0; i < manifest.totalPages; i += 1) doc.addPage([283, 425]);
  const pages = doc.getPages();
  overlayIndexes.forEach((pageIndex) => {
    pages[pageIndex].drawRectangle({ x: 8, y: 20, width: 156, height: 30 });
  });
  const saved = await PDFDocument.load(await doc.save());
  assert.equal(saved.getPageCount(), 54, 'overlay không làm đổi tổng trang');
});

test('header manifest round-trip đúng thứ tự, lỗi giữ vị trí và chặn lệch thứ tự', () => {
  const manifest = buildEcomLabelManifest([
    { orderId: 1, ok: true, pageCount: 2 },
    { orderId: 2, ok: false, error: 'Không tải được nhãn PDF từ URL.' },
    { orderId: 3, ok: true, pageCount: 1 },
  ]);
  const decoded = decodeEcomLabelManifestHeader(
    encodeEcomLabelManifestHeader(manifest),
    [1, 2, 3],
  );
  assert.deepEqual(decoded.pages.map((p) => [p.orderId, p.firstPage]), [
    ['1', true], ['1', false], ['3', true],
  ]);
  assert.deepEqual(decoded.failures, [{ orderId: '2', error: 'Không tải được nhãn PDF từ URL.' }]);
  assert.throws(
    () => decodeEcomLabelManifestHeader(encodeEcomLabelManifestHeader(manifest), [1, 3, 2]),
    /không khớp thứ tự đơn/,
  );
  assert.throws(() => decodeEcomLabelManifestHeader('', [1]), /chưa trả manifest/);
});
