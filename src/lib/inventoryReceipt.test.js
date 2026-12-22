import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractOcrWords,
  isAcceptableOcrParse,
  ocrThresholdScale,
  parseOcrWords,
  pickBetterOcrParse,
  runOcrRetryAttempts,
} from './inventoryReceipt.js';

const parse = ({ rows = 0, mismatch = 0, slipTotal = null, sumTotals = 0, ambiguous = 0 } = {}) => ({
  rows: Array.from({ length: rows }, (_, i) => ({
    label: `SP ${i + 1}`,
    quantities: { S: 1 },
    total: 1,
    totalMismatch: i < mismatch,
    sizeAmbiguous: i < ambiguous,
  })),
  warnings: [],
  slipTotal,
  sumTotals,
  grandTotalMismatch: slipTotal !== null && sumTotals !== slipTotal,
});

test('pickBetterOcrParse ưu tiên checksum khớp hơn số dòng', () => {
  const exact = parse({ rows: 28, slipTotal: 58, sumTotals: 58 });
  const moreRowsWrongTotal = parse({ rows: 30, slipTotal: 58, sumTotals: 61 });
  assert.equal(pickBetterOcrParse(moreRowsWrongTotal, exact), exact);
  assert.equal(pickBetterOcrParse(exact, moreRowsWrongTotal), exact);
});

test('pickBetterOcrParse chưa khớp checksum thì giữ đủ dòng trước', () => {
  const complete = parse({ rows: 17, mismatch: 2, slipTotal: 488, sumTotals: 480 });
  const missingRows = parse({ rows: 15, mismatch: 1, slipTotal: 488, sumTotals: 487 });
  assert.equal(pickBetterOcrParse(missingRows, complete), complete);
});

test('isAcceptableOcrParse chỉ dừng sớm khi khớp TỔNG và ít dòng lệch', () => {
  assert.equal(isAcceptableOcrParse(parse({ rows: 28, slipTotal: 58, sumTotals: 58 })), true);
  assert.equal(isAcceptableOcrParse(parse({ rows: 28, mismatch: 1, slipTotal: 58, sumTotals: 58 })), true);
  assert.equal(isAcceptableOcrParse(parse({ rows: 28, mismatch: 2, slipTotal: 58, sumTotals: 58 })), false);
  assert.equal(isAcceptableOcrParse(parse({ rows: 28, slipTotal: 58, sumTotals: 57 })), false);
  assert.equal(isAcceptableOcrParse(parse({ rows: 0, slipTotal: 58, sumTotals: 0 })), false);
});

test('extractOcrWords đọc bbox từ cây blocks của tesseract.js v7', () => {
  const words = extractOcrWords({
    blocks: [{
      paragraphs: [{
        lines: [{
          words: [
            { text: 'S', bbox: { x0: 500, y0: 10, x1: 515, y1: 30 } },
            { text: '1', bbox: { x0: 502, y0: 50, x1: 512, y1: 70 } },
          ],
        }],
      }],
    }],
  });
  assert.deepEqual(words.map((w) => w.text), ['S', '1']);
  assert.equal(words[1].bbox.x0, 502);
});

// Regression ảnh phiếu thật 22/12/2026: 28 dòng, TỔNG 58. Tọa độ mô
// phỏng đúng bố cục bảng để kiểm tra bbox gán số vào S/M/L/Tổng.
const REAL_SLIP_ROWS = [
  ['Váy HERJA 736 - Hồng', { S: 1, M: 1 }, 2],
  ['Váy SYBIL 702 - Xanh cốm', { S: 1, M: 1, L: 1 }, 3],
  ['Váy LEBLANC 509 - Beige', { M: 1 }, 1],
  ['Váy GARMENT 158 - Beige', { M: 1 }, 1],
  ['Váy TALIA 655 - Xanh biển', { S: 1, L: 1 }, 2],
  ['Váy ELLIS 189 - Trắng', { S: 5, L: 2 }, 7],
  ['Váy 807', { S: 1, M: 2, L: 3 }, 6],
  ['Váy VESPERA 438 - Hồng', { S: 2 }, 2],
  ['Váy 801', { S: 1 }, 1],
  ['Váy 792', { S: 1 }, 1],
  ['AME 2001', { S: 1 }, 1],
  ['Váy MUSE 145 - Beige', { L: 1 }, 1],
  ['Váy ANASTA 680 - Xanh mint', { S: 2 }, 2],
  ['Váy LULLABY 133 - Trắng', { S: 1, L: 1 }, 2],
  ['Váy 798', { M: 1 }, 1],
  ['Váy 802', { S: 5, M: 3 }, 8],
  ['2005', { S: 2, M: 1 }, 3],
  ['Váy NIOBE 703 - Xanh lá', { M: 2 }, 2],
  ['Váy SOREN 753 - Xanh tiffany', { L: 1 }, 1],
  ['Váy ASTRID 213 - Beige', { S: 1 }, 1],
  ['Váy CANDACE 515 - Xanh trắng', { S: 1 }, 1],
  ['Set PELA 735 - Beige', { S: 1, M: 1 }, 2],
  ['Váy 786', { S: 1 }, 1],
  ['Váy ALYSSA 695 - Tím', { S: 1, M: 1 }, 2],
  ['Váy ANTHONY 417 - Beige', { L: 1 }, 1],
  ['Set MARYA 484 - Kem hồng', { M: 1 }, 1],
  ['Váy LOUISA 358 - Beige', { M: 1 }, 1],
  ['Váy 768', { S: 1 }, 1],
];

const word = (text, x, y) => ({
  text,
  bbox: { x0: x - 8, y0: y - 8, x1: x + 8, y1: y + 8 },
});

const realSlipWords = () => {
  const columns = { S: 500, M: 560, L: 620, TOTAL: 700 };
  const words = [
    word('Thông', 100, 20), word('tin', 160, 20), word('sản', 210, 20), word('phẩm', 270, 20),
    word('S', columns.S, 20), word('M', columns.M, 20), word('L', columns.L, 20),
    word('Tổng', columns.TOTAL, 20),
  ];
  REAL_SLIP_ROWS.forEach(([label, quantities, total], rowIndex) => {
    const y = 60 + rowIndex * 30;
    label.split(/\s+/).forEach((token, tokenIndex) => {
      words.push(word(token, 50 + tokenIndex * 55, y));
    });
    for (const [size, quantity] of Object.entries(quantities)) {
      words.push(word(String(quantity), columns[size], y));
    }
    words.push(word(String(total), columns.TOTAL, y));
  });
  const totalY = 60 + REAL_SLIP_ROWS.length * 30;
  words.push(word('TỔNG', 300, totalY), word('58', columns.TOTAL, totalY));
  return words;
};

test('regression phiếu thật: bbox parse đủ 28 dòng, TỔNG 58, đúng cột size', () => {
  const parsed = parseOcrWords(realSlipWords());
  assert.equal(parsed.rows.length, 28);
  assert.equal(parsed.sumTotals, 58);
  assert.equal(parsed.slipTotal, 58);
  assert.equal(parsed.grandTotalMismatch, false);
  assert.equal(isAcceptableOcrParse(parsed), true);
  assert.deepEqual(parsed.rows.find((r) => r.label.includes('ELLIS')).quantities, { S: 5, L: 2 });
  assert.deepEqual(parsed.rows.find((r) => r.label.includes('LEBLANC')).quantities, { M: 1 });
  assert.deepEqual(parsed.rows.find((r) => r.label.includes('MUSE')).quantities, { L: 1 });
  assert.deepEqual(parsed.rows.find((r) => r.label === 'Váy 807').quantities, { S: 1, M: 2, L: 3 });
});

test('retry: 2x ra 0 dòng thì 1,6x khớp checksum và dừng, không thử tiếp', async () => {
  const exact = parseOcrWords(realSlipWords());
  const calls = [];
  const result = await runOcrRetryAttempts(async (attempt) => {
    calls.push(attempt);
    return attempt.scale === 2
      ? { parsed: parse({ rows: 0, slipTotal: 58, sumTotals: 0 }), wordCount: 141 }
      : { parsed: exact, wordCount: 211 };
  });
  assert.deepEqual(calls, [
    { mode: 'contrast', scale: 2 },
    { mode: 'contrast', scale: 1.6 },
  ]);
  assert.equal(result.parsed.rows.length, 28);
  assert.equal(result.parsed.sumTotals, 58);
  assert.deepEqual(result.attempt, { mode: 'contrast', scale: 1.6 });
});

test('retry đủ contrast chưa khớp thì threshold ở thang bản tốt nhất', async () => {
  const calls = [];
  const result = await runOcrRetryAttempts(async (attempt) => {
    calls.push(attempt);
    if (attempt.mode === 'threshold') {
      return { parsed: parse({ rows: 28, slipTotal: 58, sumTotals: 58 }), wordCount: 200 };
    }
    return {
      parsed: parse({
        rows: attempt.scale === 1.3 ? 28 : 20,
        slipTotal: 58,
        sumTotals: attempt.scale === 1.3 ? 57 : 40,
      }),
      wordCount: 180,
    };
  });
  assert.deepEqual(calls.map((a) => `${a.mode}:${a.scale}`), [
    'contrast:2', 'contrast:1.6', 'contrast:1.3', 'contrast:1', 'threshold:1.3',
  ]);
  assert.deepEqual(result.attempt, { mode: 'threshold', scale: 1.3 });
});

test('threshold scale: toàn 0 dòng dùng 1,6x', () => {
  assert.equal(ocrThresholdScale(parse({ rows: 0 }), 2), 1.6);
  assert.equal(ocrThresholdScale(parse({ rows: 10 }), 1.3), 1.3);
});
