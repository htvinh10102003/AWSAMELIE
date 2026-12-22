import test from 'node:test';
import assert from 'node:assert/strict';
import { UNPACKED_REASONS, isUnpackedReturnOrder, unpackedReasonBreakdown, formatUnpackedReasonLines, isAfterVn1630, matchesUnpackedSearch, chunkUnpackedOrderIds, formatUnpackedWebhookSyncMessage } from './unpackedReasons.js';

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

test('webhook sync batches are unique and summary reports remaining/errors', () => {
  assert.deepEqual(chunkUnpackedOrderIds(['1', '2', '2', '', '3', '4', '5'], 2), [['1', '2'], ['3', '4'], ['5']]);
  assert.equal(
    formatUnpackedWebhookSyncMessage({ total: 5, updated: 3, remaining: 2, notFound: 1, errors: 1 }),
    'Đã cập nhật webhook 3/5 đơn · còn 2 đơn chưa đóng gói · 1 đơn Nhanh không tìm thấy · 1 đơn lỗi.',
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
