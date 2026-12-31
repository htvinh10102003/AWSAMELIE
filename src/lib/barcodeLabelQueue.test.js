import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBarcodeLabelQueue } from './barcodeLabelQueue.js';

test('hang cho tem: bo muc thieu code, chuan hoa code/name', () => {
  assert.deepEqual(normalizeBarcodeLabelQueue([
    { id: 'a', name: 'AINO 720', code: ' 2000000033839 ' },
    { id: 'b', name: 'Thieu code', code: '' },
    null,
  ]), [{ id: 'a', name: 'AINO 720', code: '2000000033839' }]);
  assert.deepEqual(normalizeBarcodeLabelQueue('khong phai mang'), []);
});
