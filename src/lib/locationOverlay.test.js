import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_LOCATION_OVERLAY_CONFIG,
  formatLocationOverlayLine,
  locationOverlaySurfaceForChannel,
  normalizeLocationOverlayConfig,
  resolveLocationOverlayLayout,
} from './locationOverlay.js';

const measure = (text, fontSize) => String(text).length * fontSize * 0.5;

test('default label overlay is compact and below barcode area', () => {
  const layout = resolveLocationOverlayLayout({
    surface: 'shopee',
    pageWidth: 283,
    pageHeight: 425,
    lines: [
      { name: 'LAHEA 710 - Xanh cốm - L', quantity: 1, location: 'K-4' },
      { name: 'QUILA 834 - Tím - L', quantity: 1, location: '' },
    ],
    measure,
  });
  assert.equal(layout.x, 8);
  assert.equal(layout.yTop, 218);
  assert.equal(layout.width, 156);
  assert.equal(layout.fontSize, 8);
  assert.ok(layout.yTop > 170);
  assert.match(layout.lines.join('\n'), /Chưa có vị trí/);
});

test('normalize clamps unsafe setting values', () => {
  const cfg = normalizeLocationOverlayConfig({
    bill: { x: -10, yTop: 9999, width: 9999, fontSize: 99 },
  });
  assert.deepEqual(cfg.bill, { x: 0, yTop: 700, width: 340, fontSize: 14 });
  assert.deepEqual(cfg.shopee, DEFAULT_LOCATION_OVERLAY_CONFIG.shopee);
});

test('channel maps to overlay surface and line shows missing location', () => {
  assert.equal(locationOverlaySurfaceForChannel(42), 'shopee');
  assert.equal(locationOverlaySurfaceForChannel(48), 'tiktok');
  assert.equal(locationOverlaySurfaceForChannel(1), 'bill');
  assert.equal(
    formatLocationOverlayLine({ name: 'QUILA 834 - Tím - L', quantity: 1 }),
    'QUILA 834 - Tím - L x1 · Chưa có vị trí',
  );
});

test('layout stays inside a smaller page', () => {
  const layout = resolveLocationOverlayLayout({
    config: { shopee: { x: 250, yTop: 400, width: 300, fontSize: 14 } },
    surface: 'shopee',
    pageWidth: 200,
    pageHeight: 300,
    lines: ['Sản phẩm tên rất dài cần xuống dòng để không tràn khỏi nhãn'],
    measure,
  });
  assert.ok(layout.x + layout.width <= 200 - 6);
  assert.ok(layout.yTop + layout.boxHeight <= 300 - 4);
});


test('K80 location preset keeps absolute Y on variable-height bill', () => {
  const layout = resolveLocationOverlayLayout({
    surface: 'k80',
    pageWidth: 227,
    pageHeight: 430,
    lines: [{ name: 'LEDA 554 - Trắng - M', quantity: 1, location: 'K-4' }],
    measure,
  });
  assert.equal(layout.x, 8);
  assert.equal(layout.yTop, 300);
  assert.equal(layout.width, 211);
  assert.deepEqual(normalizeLocationOverlayConfig(null).k80, DEFAULT_LOCATION_OVERLAY_CONFIG.k80);
});
