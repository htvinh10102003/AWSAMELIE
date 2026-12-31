import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProductBarcodePrintHtml, productBarcodeCopies, productBarcodeValue } from './productBarcodePrint.js';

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
  assert.match(html, /window\.print\(\)/);
});

test('tem in barcode so ton kho, khong in SKU', () => {
  assert.equal(productBarcodeValue({ barcode: '2000000033839', productCode: '26ATS9-AI720P-SB-M' }), '2000000033839');
  assert.equal(productBarcodeValue({ productCode: '26ATS9-AI720P-SB-M' }), '');
});
