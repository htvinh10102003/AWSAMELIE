import assert from 'node:assert/strict';
import test from 'node:test';
import { smartPrintRecommendation } from './smartPrint.js';

test('marketplace with tracking recommends ecom label', () => {
  assert.equal(smartPrintRecommendation({ sale_channel: 42 }, true).primary, 'ecom-label');
});
test('marketplace without tracking recommends Nhanh A5', () => {
  assert.equal(smartPrintRecommendation({ sale_channel: 48 }, false).primary, 'nhanh-a5');
});
test('admin recommends Nhanh A5', () => {
  assert.equal(smartPrintRecommendation({ sale_channel: 1 }, true).primary, 'nhanh-a5');
});
