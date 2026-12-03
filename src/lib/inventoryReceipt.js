// Helpers thuần cho tab Nhập / Xuất kho (InventoryReport).
// Dùng chung cho: upload file (mã + SL), upload ảnh phiếu (OCR) và
// tìm kiếm SP. Không gọi Supabase/Nhanh ở đây nên test được bằng Node.
//
// LUẬT KHỚP MÃ — ĐÃ KIỂM CHỨNG TRÊN DỮ LIỆU THẬT (2026-12-03):
// - CHỈ khớp theo product_name, KHÔNG BAO GIỜ tìm chuỗi con trong
//   product_code: mã vạch 13 số chứa số tình cờ, vd "514" dính cả
//   MALENA 297 / GUNNAR 740 / AGNES 280 qua mã 2000000015514...
//   (khớp đúng chỉ là "ANTOINE 514 - Beige" 3 size S/M/L).
// - Từ dòng trên phiếu tách ra {từ đứng trước?, mã số}: ưu tiên khớp
//   cụm "TỪ + SỐ" trong tên (vd "CHRISTA 342", "ANTOINE 514"); dòng
//   chỉ có số trơn ("514") thì khớp số như 1 TỪ ĐỘC LẬP trong tên
//   (ranh giới từ, để 514 không dính vào 15149).
// - Size (S/M/L/... từ cột trên phiếu, hoặc hậu tố size cuối tên SP)
//   chọn đúng 1 dòng. Không khớp / khớp nhiều dòng → để người dùng
//   chọn tay, không tự đoán.

export const SLIP_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '2XL', '3XL', '4XL', '5XL', 'F', 'FREE'];
const SIZE_SET = new Set(SLIP_SIZES);

// Từ chung chung trên phiếu (loại hàng) — không dùng làm "từ đứng
// trước mã số": "Váy 768" thì từ là "Váy", mã là 768 (số trơn).
const GENERIC_SLIP_WORDS = new Set([
  'VAY', 'VÁY', 'AO', 'ÁO', 'SET', 'QUAN', 'QUẦN', 'DAM', 'ĐẦM',
  'CHAN', 'CHÂN', 'JUMPSUIT', 'COMBO', 'BO', 'BỘ', 'YEM', 'YẾM',
]);

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Ranh giới từ cho tiếng Việt: \b của JS không nhận chữ có dấu nên
// dùng lớp ký tự Unicode (\p{L} = chữ, \p{N} = số).
const tokenRe = (token) => new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(String(token).trim())}($|[^\\p{L}\\p{N}])`, 'iu');
const stripDiacritics = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const normUpper = (s) => stripDiacritics(s).toUpperCase();

// Tên SP có chứa `token` như 1 từ độc lập không? (514 không khớp 15149).
export const nameContainsToken = (name, token) => {
  if (!name || token === null || token === undefined || String(token).trim() === '') return false;
  return tokenRe(token).test(String(name));
};

// Tên SP có chứa cụm `phrase` (các từ liên tiếp, đúng thứ tự) không?
export const nameContainsPhrase = (name, phrase) => {
  if (!name || !phrase) return false;
  const parts = String(phrase).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])${parts.map(escRe).join('\\s+')}($|[^\\p{L}\\p{N}])`, 'iu');
  return re.test(String(name));
};

// Size ở cuối tên SP ("ANTOINE 514 - Beige - S" → "S"), không có → null.
export const sizeOfProductName = (name) => {
  const n = String(name || '').trim();
  const idx = n.lastIndexOf(' - ');
  if (idx === -1) return null;
  const tail = n.slice(idx + 3).trim().toUpperCase();
  return SIZE_SET.has(tail) ? tail : null;
};

// Tách 1 dòng trên phiếu thành {từ đứng trước?, mã số}.
// "Váy CHRISTA 342 - Kem trắng" → {wordBefore:'CHRISTA', codeNumber:'342'}
// "514" → {wordBefore:null, codeNumber:'514'}
// "Set 795" / "Váy 768" → {wordBefore:null, codeNumber:'795'/'768'} (từ chung chung bỏ qua)
export const parseSlipLabel = (label) => {
  const cleaned = String(label || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return { wordBefore: null, codeNumber: null, cleaned: '' };
  const tokens = cleaned.split(' ');
  let codeIdx = -1;
  for (let i = tokens.length - 1; i >= 0; i--) {
    if (/^\d+$/.test(tokens[i])) { codeIdx = i; break; }
  }
  if (codeIdx === -1) return { wordBefore: null, codeNumber: null, cleaned };
  const codeNumber = tokens[codeIdx];
  let wordBefore = null;
  if (codeIdx > 0) {
    const prev = tokens[codeIdx - 1].replace(/[^A-Za-zÀ-ỹ]/g, '');
    if (prev && !GENERIC_SLIP_WORDS.has(prev.toUpperCase())) wordBefore = prev;
  }
  return { wordBefore, codeNumber, cleaned };
};

// Khớp SP theo tên (CHỈ tên — xem luật khớp ở đầu file). Trả về mảng
// các SP khớp; size (nếu có) lọc đúng 1 size, còn không lọc được thì
// trả nguyên danh sách để giao diện báo "khớp nhiều dòng".
export const matchProductsByName = (products, parsed, size) => {
  const list = Array.isArray(products) ? products : [];
  const { wordBefore, codeNumber } = parsed || {};
  if (!codeNumber) return [];
  let candidates;
  if (wordBefore) {
    const phrase = `${wordBefore} ${codeNumber}`;
    candidates = list.filter((p) => nameContainsPhrase(p.product_name, phrase));
    // Cụm từ không khớp (tên lưu khác 1 chút, OCR đọc sai chữ) thì
    // nới ra khớp số trơn — vẫn chỉ tìm trong tên.
    if (candidates.length === 0) candidates = list.filter((p) => nameContainsToken(p.product_name, codeNumber));
  } else {
    candidates = list.filter((p) => nameContainsToken(p.product_name, codeNumber));
  }
  if (size) {
    const sized = candidates.filter((p) => sizeOfProductName(p.product_name) === String(size).toUpperCase());
    if (sized.length > 0) return sized;
  }
  return candidates;
};

// Khớp 1 mã trong file upload: (1) đúng tuyệt đối product_code
// (so sánh bằng — KHÔNG substring), (2) mã kiểu trong tên SP.
export const resolveFileCode = (code, products) => {
  const c = String(code || '').trim();
  if (!c) return { product: null, matchCount: 0, via: 'empty' };
  const list = Array.isArray(products) ? products : [];
  const exact = list.filter((p) => String(p.product_code || '').trim().toUpperCase() === c.toUpperCase());
  if (exact.length === 1) return { product: exact[0], matchCount: 1, via: 'code' };
  if (exact.length > 1) return { product: null, matchCount: exact.length, via: 'code' };
  const parsed = parseSlipLabel(c);
  const matches = matchProductsByName(list, parsed, null);
  if (matches.length === 1) return { product: matches[0], matchCount: 1, via: 'name' };
  return { product: null, matchCount: matches.length, via: 'name' };
};

// Đọc các dòng từ sheet (mảng các mảng, header:1 của XLSX):
// cột 1 = mã SP, cột 2 = số lượng. Dòng đầu là tiêu đề (có chữ
// "Mã" + "Số lượng"/"SL") thì bỏ qua; dòng trống thì bỏ; dòng lỗi
// (thiếu mã / SL không phải số > 0) gom vào errors để báo lại.
export const parseFileRows = (rows) => {
  const lines = [];
  const errors = [];
  let skipped = 0;
  if (!Array.isArray(rows) || rows.length === 0) return { lines, errors, skipped };
  let start = 0;
  const first = (rows[0] || []).map((c) => String(c ?? '').trim().toLowerCase());
  const looksHeader = first.some((h) => /mã/.test(h)) && first.some((h) => /số lượng|^sl$|so luong/.test(h));
  if (looksHeader) start = 1;
  for (let i = start; i < rows.length; i++) {
    const row = rows[i] || [];
    const code = String(row[0] ?? '').trim();
    const qtyRaw = String(row[1] ?? '').trim().replace(/\s/g, '').replace(',', '.');
    if (!code && !qtyRaw) { skipped++; continue; }
    if (!code) { errors.push({ row: i + 1, reason: 'Thiếu mã SP' }); continue; }
    const qty = Number(qtyRaw);
    if (!qtyRaw || Number.isNaN(qty) || qty <= 0) {
      errors.push({ row: i + 1, reason: `Số lượng không hợp lệ: "${row[1]}"` });
      continue;
    }
    lines.push({ code, quantity: qty });
  }
  return { lines, errors, skipped };
};

// --- OCR: từ (text + bbox) của tesseract → các dòng trong bảng phiếu ---
// words: [{text, bbox:{x0,y0,x1,y1}}] hoặc [{text,x0,y0,x1,y1}].
// Tìm hàng tiêu đề Size (S/M/L/...) + cột Tổng theo tọa độ X, rồi gán
// mỗi số trong dòng dữ liệu vào cột gần nhất theo X. Dòng "TỔNG" cuối
// bảng và dòng không có số thì bỏ. Không thấy tiêu đề Size thì rớt về
// cách gán theo thứ tự S/M/L (kèm cảnh báo để người dùng kiểm tra lại).
const wordBox = (w) => {
  const b = w.bbox || w;
  return {
    text: String(w.text || ''),
    x0: Number(b.x0) || 0, y0: Number(b.y0) || 0,
    x1: Number(b.x1) || 0, y1: Number(b.y1) || 0,
  };
};
const isSizeToken = (t) => SIZE_SET.has(normUpper(t));
const isTotalToken = (t) => normUpper(t) === 'TONG';
const parseQtyWord = (t) => {
  const s = String(t || '').trim().replace(/[.,\s]/g, '');
  return /^\d+$/.test(s) ? Number(s) : null;
};

export const parseOcrWords = (rawWords) => {
  const words = (Array.isArray(rawWords) ? rawWords : []).map(wordBox).filter((w) => w.text.trim() !== '');
  if (words.length === 0) return { sizes: [], rows: [], warnings: ['Không đọc được chữ nào trong ảnh.'] };
  // Gom từ thành dòng theo tâm Y.
  const heights = words.map((w) => Math.max(1, w.y1 - w.y0)).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 10;
  const tol = Math.max(8, medianH * 0.6);
  const sorted = [...words].sort((a, b) => ((a.y0 + a.y1) / 2) - ((b.y0 + b.y1) / 2) || a.x0 - b.x0);
  const lines = [];
  for (const w of sorted) {
    const yc = (w.y0 + w.y1) / 2;
    const last = lines[lines.length - 1];
    if (last && Math.abs(yc - last.y) <= tol) {
      last.words.push(w);
      last.y = (last.y * (last.words.length - 1) + yc) / last.words.length;
    } else {
      lines.push({ y: yc, words: [w] });
    }
  }
  for (const l of lines) l.words.sort((a, b) => a.x0 - b.x0);

  // Hàng tiêu đề Size: dòng có nhiều token size nhất; cột Tổng lấy từ
  // từ "Tổng" gần đó nhất (có thể ở dòng khác).
  let sizeLine = null;
  let bestSizeCount = 0;
  for (const l of lines) {
    const n = l.words.filter((w) => isSizeToken(w.text)).length;
    if (n > bestSizeCount) { bestSizeCount = n; sizeLine = l; }
  }
  let totalX = null;
  for (const l of lines) {
    for (const w of l.words) {
      if (isTotalToken(w.text)) { totalX = (w.x0 + w.x1) / 2; break; }
    }
    if (totalX !== null) break;
  }
  const warnings = [];
  let columns = []; // [{size, x}]
  let headerY = -Infinity;
  if (sizeLine && bestSizeCount > 0) {
    columns = sizeLine.words
      .filter((w) => isSizeToken(w.text))
      .map((w) => ({ size: normUpper(w.text), x: (w.x0 + w.x1) / 2 }));
    headerY = sizeLine.y;
  } else {
    warnings.push('Không thấy hàng tiêu đề Size — số lượng gán theo thứ tự S/M/L, kiểm tra lại trước khi thêm.');
    columns = ['S', 'M', 'L'].map((size, i) => ({ size, x: null, order: i }));
  }
  const firstColX = columns.find((c) => c.x !== null)?.x ?? Infinity;

  const rows = [];
  for (const l of lines) {
    if (l.y <= headerY + tol) continue; // dòng tiêu đề trở lên
    const labelWords = [];
    const qtyWords = [];
    for (const w of l.words) {
      const q = parseQtyWord(w.text);
      const xc = (w.x0 + w.x1) / 2;
      if (q !== null && xc >= (firstColX === Infinity ? 0 : firstColX - 5)) qtyWords.push({ ...w, value: q, xc });
      else labelWords.push(w);
    }
    let label = labelWords.map((w) => w.text).join(' ').trim();
    if (labelWords.length > 0 && normUpper(labelWords[0].text) === 'TONG') continue; // dòng TỔNG cuối bảng
    if (qtyWords.length === 0) continue; // dòng chữ thường (người giao/nhận...)
    const quantities = {};
    let total = null;
    if (columns[0]?.x !== null && columns[0]?.x !== undefined) {
      // Gán mỗi số vào cột gần nhất theo X (tham lam theo khoảng cách).
      const cols = [...columns.map((c) => ({ ...c, kind: 'size' }))];
      if (totalX !== null) cols.push({ size: 'TOTAL', x: totalX, kind: 'total' });
      const assigned = [];
      for (const qw of qtyWords) {
        let best = null;
        let bestD = Infinity;
        for (const c of cols) {
          const d = Math.abs(qw.xc - c.x);
          if (d < bestD) { bestD = d; best = c; }
        }
        if (best) assigned.push({ qw, col: best, d: bestD });
      }
      assigned.sort((a, b) => a.d - b.d);
      const used = new Set();
      for (const { qw, col } of assigned) {
        const key = col.kind === 'total' ? 'TOTAL' : col.size;
        if (used.has(key)) continue;
        used.add(key);
        if (col.kind === 'total') total = qw.value;
        else quantities[col.size] = qw.value;
      }
    } else {
      // Không có tiêu đề Size: tách nhãn / các số theo khoảng trống X
      // lớn nhất trong dòng (cột nhãn nằm trái, các số nằm phải — vd
      // "514" ở đầu dòng là nhãn, không phải số lượng).
      const ws = l.words;
      const widths = ws.map((w) => Math.max(1, w.x1 - w.x0)).sort((a, b) => a - b);
      const medW = widths[Math.floor(widths.length / 2)] || 10;
      let splitIdx = -1;
      let maxGap = 0;
      for (let i = 0; i < ws.length - 1; i++) {
        const gap = ws[i + 1].x0 - ws[i].x1;
        if (gap > maxGap) { maxGap = gap; splitIdx = i; }
      }
      let qtyWords2;
      if (splitIdx >= 0 && maxGap > Math.max(30, medW * 2)) {
        label = ws.slice(0, splitIdx + 1).map((w) => w.text).join(' ').trim();
        qtyWords2 = ws.slice(splitIdx + 1);
      } else {
        qtyWords2 = ws;
      }
      // Rớt về gán theo thứ tự: số cuối = Tổng, các số trước = S/M/L...
      const vals = qtyWords2.map((w) => parseQtyWord(w.text)).filter((v) => v !== null);
      total = vals.length > 0 ? vals[vals.length - 1] : null;
      const sizeVals = vals.slice(0, -1);
      columns.forEach((c, i) => { if (sizeVals[i] !== undefined) quantities[c.size] = sizeVals[i]; });
    }
    if (Object.keys(quantities).length === 0 && total === null) continue;
    const sumQty = Object.values(quantities).reduce((a, b) => a + b, 0);
    rows.push({
      label,
      quantities,
      total,
      totalMismatch: total !== null && sumQty !== total,
    });
  }
  return { sizes: columns.map((c) => c.size), rows, warnings };
};

// Tách 1 dòng phiếu OCR thành từng dòng SP theo size + khớp tên SP.
export const expandSlipRowToLines = (row, products) => {
  const parsed = parseSlipLabel(row.label);
  const lines = [];
  for (const size of Object.keys(row.quantities || {})) {
    const qty = Number(row.quantities[size]) || 0;
    if (qty <= 0) continue;
    const matches = matchProductsByName(products, parsed, size);
    lines.push({
      label: row.label,
      wordBefore: parsed.wordBefore,
      codeNumber: parsed.codeNumber,
      size,
      quantity: qty,
      product: matches.length === 1 ? matches[0] : null,
      matchCount: matches.length,
    });
  }
  return lines;
};

// Body products gửi lên edge Nhanh: [{id, quantity}].
export const buildReceiptProducts = (lines) =>
  (lines || [])
    .filter((l) => l.product_id && Number(l.quantity) > 0)
    .map((l) => ({ id: Number(l.product_id), quantity: Number(l.quantity) }));

// Map hướng + loại phiếu → action của edge nhanh-inventory.
export const receiptAction = (direction, kind) => {
  if (direction === 'export') return kind === 'supplier' ? 'exportsupplier' : 'exportother';
  return kind === 'supplier' ? 'importsupplier' : 'importother';
};

// Kiểm tra trước khi lưu: đủ dòng, dòng nào cũng khớp SP và SL > 0.
export const validateReceiptLines = (lines) => {
  const problems = [];
  if (!lines || lines.length === 0) problems.push('Chưa có dòng sản phẩm nào.');
  (lines || []).forEach((l, i) => {
    if (!l.product_id) problems.push(`Dòng ${i + 1} chưa khớp sản phẩm.`);
    if (!(Number(l.quantity) > 0)) problems.push(`Dòng ${i + 1} chưa có số lượng.`);
  });
  return { ok: problems.length === 0, problems };
};
