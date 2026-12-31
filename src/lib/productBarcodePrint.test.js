import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProductBarcodeLabelsPrintHtml, buildProductBarcodePrintHtml, productBarcodeCopies, productBarcodeValue, splitBarcodeLabelQueue } from './productBarcodePrint.js';

test('so tem theo SL hoan, toi thieu 1', () => {
  assert.equal(productBarcodeCopies({ expectedReturn: 2 }), 2);
  assert.equal(productBarcodeCopies({ expectedReturn: 0 }), 1);
  assert.equal(productBarcodeCopies({}), 1);
});

test('html tem 105x22, 3 tem/hang, escape ten/ma', () => {
  const html = buildProductBarcodePrintHtml({ name: 'LYNETTE <446>', code: '2000000033839', copies: 2, barcodeSvg: '<svg></svg>' });
  assert.match(html, /size: 105mm 22mm/);
  assert.equal((html.match(/class="label"/g) || []).length, 3);
  assert.equal((html.match(/2000000033839/g) || []).length, 3); // title + 2 tem
  assert.match(html, /LYNETTE &lt;446&gt;/);
  assert.doesNotMatch(html, /<script>/); // trang cha goi print tren iframe an
});

test('tem in barcode so ton kho, khong in SKU', () => {
  assert.equal(productBarcodeValue({ barcode: '2000000033839', productCode: '26ATS9-AI720P-SB-M' }), '2000000033839');
  assert.equal(productBarcodeValue({ productCode: '26ATS9-AI720P-SB-M' }), '');
});

test('hang cho 3 tem khac nhau in chung 1 hang 105x22', () => {
  const html = buildProductBarcodeLabelsPrintHtml([
    { name: 'AINO 720 - M', code: '2000000033839', barcodeSvg: '<svg></svg>' },
    { name: 'CERSEI 284 - S', code: '2000000033840', barcodeSvg: '<svg></svg>' },
    { name: 'LYNETTE 446 - L', code: '2000000033841', barcodeSvg: '<svg></svg>' },
  ]);
  assert.equal((html.match(/class="row"/g) || []).length, 1);
  assert.equal((html.match(/class="label"/g) || []).length, 3);
  for (const code of ['2000000033839', '2000000033840', '2000000033841']) assert.match(html, new RegExp(code));
});

test('du 3 tem thi in hang day, phan le treo lai', () => {
  const queue = ['a', 'b', 'c', 'd'].map((code) => ({ code }));
  const { ready, waiting } = splitBarcodeLabelQueue(queue);
  assert.deepEqual(ready.map((item) => item.code), ['a', 'b', 'c']);
  assert.deepEqual(waiting.map((item) => item.code), ['d']);
  assert.deepEqual(splitBarcodeLabelQueue(queue.slice(0, 2)), { ready: [], waiting: queue.slice(0, 2) });
});
