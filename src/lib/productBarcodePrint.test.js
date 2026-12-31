import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProductBarcodePrintHtml, productBarcodeCopies } from './productBarcodePrint.js';

test('so tem theo SL hoan, toi thieu 1', () => {
  assert.equal(productBarcodeCopies({ expectedReturn: 2 }), 2);
  assert.equal(productBarcodeCopies({ expectedReturn: 0 }), 1);
  assert.equal(productBarcodeCopies({}), 1);
});

test('html tem 105x22, 3 tem/hang, escape ten/ma', () => {
  const html = buildProductBarcodePrintHtml({ name: 'LYNETTE <446>', code: '25AD12-LY446P-GB-L', copies: 2, barcodeSvg: '<svg></svg>' });
  assert.match(html, /size: 105mm 22mm/);
  assert.equal((html.match(/class="label"/g) || []).length, 3);
  assert.equal((html.match(/25AD12-LY446P-GB-L/g) || []).length, 3); // title + 2 tem
  assert.match(html, /LYNETTE &lt;446&gt;/);
  assert.match(html, /window\.print\(\)/);
});
