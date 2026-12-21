import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyReturnMatches,
  complaintProducts,
  enrichComplaintsWithReturns,
  escapePostgrestLike,
  formatVnd,
  normalizeReturnCode,
  productsToComplaintSelection,
  returnStatusLabel,
} from './complaintReturns.js';

const row = {
  return_id: 'RET-1',
  return_tracking_number: 'SPXVN123',
  original_ecom_order_id: 'ORDER-1',
  platform_name: 'Shopee',
  amount: 450000,
  nhanh_status_id: 4,
  products: [{ name: 'Váy LOLA 543', sku: '543-M', quantity: 2, price: 225000 }],
};

test('chuẩn hóa mã trả và escape ký tự tìm kiếm', () => {
  assert.equal(normalizeReturnCode(' spxvn 123 '), 'SPXVN123');
  assert.equal(escapePostgrestLike('SPX%_1,2'), 'SPX\\%\\_1\\,2');
});

test('phân loại liên kết duy nhất, trùng và không tìm thấy', () => {
  assert.equal(classifyReturnMatches([row], 'spxvn123').state, 'linked');
  assert.equal(classifyReturnMatches([row, { ...row, return_id: 'RET-2' }], 'SPXVN123').state, 'duplicate');
  assert.equal(classifyReturnMatches([row], 'SPXVN999').state, 'not-found');
});

test('lấy tiền, trạng thái và sản phẩm từ đơn trả', () => {
  assert.equal(formatVnd(row.amount), '450.000đ');
  assert.equal(returnStatusLabel(row), 'Đang khiếu nại');
  assert.deepEqual(productsToComplaintSelection(row), [{
    product_code: '543-M',
    product_name: 'Váy LOLA 543',
    quantity: 2,
    price: 225000,
  }]);
});

test('gắn đơn trả vào khiếu nại và dùng sản phẩm hoàn khi khiếu nại chưa có', () => {
  const [linked, duplicate, missing] = enrichComplaintsWithReturns([
    { id: 1, hvc_code: 'SPXVN123', products: [] },
    { id: 2, hvc_code: 'DUP1', products: [] },
    { id: 3, hvc_code: 'NONE1', products: [] },
  ], [row, { ...row, return_id: 'RET-2', return_tracking_number: 'DUP1' }, { ...row, return_id: 'RET-3', return_tracking_number: 'DUP1' }]);
  assert.equal(linked.returnLinkState, 'linked');
  assert.equal(linked.returnOrder.amount, 450000);
  assert.equal(complaintProducts(linked)[0].name, 'Váy LOLA 543');
  assert.equal(duplicate.returnLinkState, 'duplicate');
  assert.equal(duplicate.returnOrder, null);
  assert.equal(missing.returnLinkState, 'not-found');
});
