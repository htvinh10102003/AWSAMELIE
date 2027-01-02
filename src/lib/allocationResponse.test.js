import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeAllocationResponse } from './allocationResponse.js';

test('compact allocation dựng lại 3 nhóm gọn cho OrderReport đặc biệt', () => {
  const got = normalizeAllocationResponse({
    mode: 'compact',
    allocation: {
      10: {
        group: 'printable',
        debug_shortItems: [],
        printable_date: '2027-01-02T00:00:00Z',
        status: 56,
        sale_channel: 42,
        carrier_name: 'SPX Express',
        carrier_code: '',
        created_by_name: 'Thảo',
        depot_id: 180540,
        created_at: '2027-01-01T00:00:00Z',
        printed_at: null,
        has_products: true,
      },
      11: {
        group: 'outOfStock',
        debug_shortItems: [{ name: 'Áo A', missing: 1 }],
        printable_date: null,
        status: 54,
        sale_channel: 48,
        carrier_name: 'JT Express',
        carrier_code: 'JT1',
        created_by_name: 'Hệ thống',
        depot_id: 225005,
        created_at: '2027-01-01T01:00:00Z',
        printed_at: null,
        has_products: false,
      },
    },
    invalidCount: 1,
    total_orders: 2,
    total_products: 2987,
  });

  assert.deepEqual(got.printable.map((o) => o.id), ['10']);
  assert.deepEqual(got.holding, []);
  assert.deepEqual(got.outOfStock.map((o) => o.id), ['11']);
  assert.equal(got.printable[0].printable_date, '2027-01-02T00:00:00Z');
  assert.equal(got.printable[0].order_products.length, 1);
  assert.equal(got.outOfStock[0].order_products.length, 0);
  assert.equal(got.invalidCount, 1);
  assert.equal(got.total_products, 2987);
});

test('full allocation giữ nguyên mảng đơn cho caller cũ', () => {
  const full = {
    printable: [{ id: '1', raw_data: { info: {} } }],
    holding: [{ id: '2' }],
    outOfStock: [],
    invalidCount: 0,
    total_orders: 2,
    total_products: 10,
  };
  assert.deepEqual(normalizeAllocationResponse(full), full);
  assert.deepEqual(normalizeAllocationResponse(null), {
    printable: [],
    holding: [],
    outOfStock: [],
    invalidCount: 0,
  });
});
