import test from 'node:test';
import assert from 'node:assert/strict';
import { UNPACKED_REASONS, isUnpackedReturnOrder, unpackedReasonBreakdown, formatUnpackedReasonLines, isAfterVn1630, matchesUnpackedSearch, formatUnpackedWebhookSyncMessage, runUnpackedWebhookPool, UNPACKED_WEBHOOK_CONCURRENCY, UNPACKED_WEBHOOK_DELAY_MS } from './unpackedReasons.js';

test('catalog has exactly the approved eight reasons', () => {
  assert.deepEqual(UNPACKED_REASONS.map((r) => r.label), ['Lệch kho','Bẩn đang xử lý','Bẩn không xử lý được','Lỗi trả về xưởng','Đang đóng gói','Không đóng kịp','Chưa KCS xong','Mất đơn']);
});
test('current set excludes packed/done and cancelled statuses', () => {
  for (const s of [40,43,59,60,61,71,72,74,58,63,64]) assert.equal(isUnpackedReturnOrder({status:s}), false);
  for (const s of [42,54,55,56,57,68]) assert.equal(isUnpackedReturnOrder({status:s}), true);
});
test('breakdown only counts current orders and totals reconcile', () => {
  const b = unpackedReasonBreakdown([{id:'1'},{id:'2'},{id:'3'}], [
    {order_id:'1',reason_code:'lech_kho'}, {order_id:'2',reason_code:'mat_don'},
    {order_id:'9',reason_code:'lech_kho'}, {order_id:'3',reason_code:'sai'},
  ]);
  assert.equal(b.total,3); assert.equal(b.filled,3); assert.equal(b.unfilled,0);
  assert.equal(Object.values(b.counts).reduce((a,n)=>a+n,0)+b.unfilled,b.total);
  assert.deepEqual(formatUnpackedReasonLines(b),['  + Lệch kho: 1','  + Mất đơn: 1','  + sai: 1']);
});
test('16:30 uses Vietnam time and search covers products', () => {
  assert.equal(isAfterVn1630(new Date('2026-12-22T09:29:00Z')), false);
  assert.equal(isAfterVn1630(new Date('2026-12-22T09:30:00Z')), true);
  assert.equal(matchesUnpackedSearch({id:'1',order_products:[{product_code:'AME590',product_name:'Noa'}]},'590'),true);
});

test('webhook pool defaults to 10 workers, 100ms delay, dedupes and reports progress', async () => {
  assert.equal(UNPACKED_WEBHOOK_CONCURRENCY, 10);
  assert.equal(UNPACKED_WEBHOOK_DELAY_MS, 100);
  let active = 0;
  let maxActive = 0;
  const delays = [];
  const progress = [];
  const result = await runUnpackedWebhookPool({
    orderIds: Array.from({ length: 17 }, (_, i) => String(i + 1)).concat(['1', '']),
    sleep: async (ms) => { delays.push(ms); },
    onProgress: ({ done, total }) => progress.push([done, total]),
    worker: async (id) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await Promise.resolve();
      active -= 1;
      if (id === '3') throw new Error('network');
    },
  });
  assert.equal(maxActive, 10);
  assert.deepEqual(result, { total: 17, done: 17, sent: 16, failed: 1 });
  assert.equal(delays.length, 17);
  assert.ok(delays.every((ms) => ms === 100));
  assert.deepEqual(progress.at(-1), [17, 17]);
  assert.deepEqual(await runUnpackedWebhookPool({ orderIds: [], worker: async () => {} }),
    { total: 0, done: 0, sent: 0, failed: 0 });
  assert.equal(
    formatUnpackedWebhookSyncMessage({ sent: 43, remaining: 5 }),
    'Đã gửi lệnh cập nhật webhook 43 đơn · còn 5 đơn chưa đóng gói.',
  );
  assert.equal(
    formatUnpackedWebhookSyncMessage({ sent: 40, remaining: null, failed: 3 }),
    'Đã gửi lệnh cập nhật webhook 40 đơn · 3 đơn chưa gửi được lệnh.',
  );
});

test('dynamic catalog keeps snapshot label after rename or disable', () => {
  const catalog = [
    { code: 'thieu_phu_kien', label: 'Thiếu phụ kiện mới', sort_order: 5, is_active: false },
    { code: 'lech_kho', label: 'Lệch kho', sort_order: 10, is_active: true },
  ];
  const b = unpackedReasonBreakdown([{id:'1'},{id:'2'}], [
    {order_id:'1',reason_code:'thieu_phu_kien',reason_label_snapshot:'Thiếu phụ kiện'},
    {order_id:'2',reason_code:'lech_kho',reason_label_snapshot:'Lệch kho'},
  ], catalog);
  assert.deepEqual(formatUnpackedReasonLines(b), ['  + Thiếu phụ kiện: 1', '  + Lệch kho: 1']);
});
