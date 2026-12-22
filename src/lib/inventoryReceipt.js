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

// Trích từ OCR (tesseract.js v7) ra mảng từ {text, bbox} cho
// Tiền xử lý ảnh phiếu trước OCR (chạy trên canvas trong trình duyệt;
// hàm thuần nên test được bằng Node với ImageData giả).
// - Phóng to làm ở ngoài (canvas drawImage 2x, cap 3000px cạnh dài);
//   ở đây chỉ xử lý điểm ảnh.
// - 'contrast': xám + kéo dãn histogram (autocontrast, min→0, max→255);
//   ảnh đã tương phản cao (span < 30) thì giữ nguyên để khỏi khuếch
//   đại nhiễu.
// - 'threshold': như 'contrast' rồi nhị phân hóa tại 160.
// ĐÃ KIỂM CHỨNG TRÊN ẢNH THẬT (2026-12-10, phiếu xuất kho số 102,
// 15 dòng, tổng 487): không xử lý + 'eng' chỉ đúng 3/15 dòng, mất
// dòng 802; 2x + autocontrast + 'vie+eng' đúng 12/15; 2x + threshold
// + 'vie+eng' đúng 14/15 (chỉ sai tổng dòng 803: 33→3).
export const preprocessSlipPixels = (imageData, mode = 'contrast') => {
  const { data, width, height } = imageData;
  const n = width * height;
  const gray = new Uint8ClampedArray(n);
  let min = 255, max = 0;
  for (let i = 0; i < n; i++) {
    const v = Math.round(0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]);
    gray[i] = v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const out = new Uint8ClampedArray(data.length);
  const span = max - min;
  for (let i = 0; i < n; i++) {
    let v = gray[i];
    if (span >= 30) v = Math.round(((v - min) / span) * 255);
    if (mode === 'threshold') v = v > 160 ? 255 : 0;
    const o = i * 4;
    out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
  }
  return { data: out, width, height };
};

// Sửa lỗi đọc số kép (11 đọc thành 1, 33 đọc thành 3 — chữ in mỏng
// + kẻ bảng làm tesseract nuốt mất 1 chữ số): nếu chỉ có ĐÚNG 1
// cách nhân đôi 1 chữ số (ở số lượng hoặc ở tổng) làm S+M+L ==
// Tổng thì áp dụng và đánh dấu repaired để người dùng kiểm tra lại.
// Không sửa khi không có cách nào hoặc có nhiều hơn 1 cách.
export const repairDoubledDigits = (quantities, total) => {
  const vals = Object.entries(quantities || {});
  const sum = vals.reduce((a, [, v]) => a + v, 0);
  if (total === null || total === undefined || sum === total) return { quantities, total, repaired: false };
  const fixes = [];
  for (const [size, v] of vals) {
    if (v >= 1 && v <= 9 && sum - v + v * 11 === total) fixes.push({ kind: 'qty', size, to: v * 11 });
  }
  if (total >= 1 && total <= 9 && sum === total * 11) fixes.push({ kind: 'total', to: total * 11 });
  if (fixes.length !== 1) return { quantities, total, repaired: false };
  const f = fixes[0];
  if (f.kind === 'qty') return { quantities: { ...quantities, [f.size]: f.to }, total, repaired: true };
  return { quantities, total: f.to, repaired: true };
};

// Chọn bản parse OCR tốt hơn. Ưu tiên tuyệt đối bản khớp checksum
// TỔNG trên phiếu; nếu chưa bản nào khớp thì GIỮ ĐỦ DÒNG trước
// (thiếu dòng là mất hẳn, không ai biết), rồi mới xét độ lệch tổng
// và số dòng lệch S+M+L. Lịch sử: bản cũ chấm mismatch*10 - rows
// nên trên phiếu 101 đã chọn bản threshold (15 dòng, 1 lệch) thay
// vì contrast (17 dòng, 2 lệch) — làm mất 2 dòng 784 + SYRRA.
const ocrParseMetrics = (p) => {
  const rows = p?.rows || [];
  const slipTotal = Number.isFinite(p?.slipTotal) ? p.slipTotal : null;
  const sumTotals = Number.isFinite(p?.sumTotals)
    ? p.sumTotals
    : rows.reduce((s, r) => s + (Number(r.total) || 0), 0);
  return {
    rows: rows.length,
    mismatch: rows.filter((r) => r.totalMismatch).length,
    ambiguous: rows.filter((r) => r.sizeAmbiguous).length,
    exactChecksum: rows.length > 0 && slipTotal !== null && sumTotals === slipTotal,
    grandDiff: slipTotal === null ? Infinity : Math.abs(sumTotals - slipTotal),
  };
};

export const pickBetterOcrParse = (a, b) => {
  if (!a) return b;
  if (!b) return a;
  const ma = ocrParseMetrics(a);
  const mb = ocrParseMetrics(b);
  if (ma.exactChecksum !== mb.exactChecksum) return ma.exactChecksum ? a : b;
  if (ma.exactChecksum && mb.exactChecksum) {
    if (ma.mismatch !== mb.mismatch) return ma.mismatch < mb.mismatch ? a : b;
    if (ma.ambiguous !== mb.ambiguous) return ma.ambiguous < mb.ambiguous ? a : b;
    return ma.rows >= mb.rows ? a : b;
  }
  if (ma.rows !== mb.rows) return ma.rows > mb.rows ? a : b;
  if (ma.grandDiff !== mb.grandDiff) return ma.grandDiff < mb.grandDiff ? a : b;
  if (ma.mismatch !== mb.mismatch) return ma.mismatch < mb.mismatch ? a : b;
  return ma.ambiguous <= mb.ambiguous ? a : b;
};

// Đủ tốt để dừng retry: có dòng, tổng các dòng khớp TỔNG trên phiếu
// và tối đa 1 dòng còn lệch S+M+L (dòng đó vẫn được đánh dấu để soát).
export const isAcceptableOcrParse = (p) => {
  const m = ocrParseMetrics(p);
  return m.exactChecksum && m.mismatch <= 1;
};

// Ảnh phiếu thật 22/12/2026: canvas phóng 2x làm nét số mảnh trong
// cột S/M/L/Tổng biến mất (141 từ, 0 dòng), nhưng 1,6x đọc đúng
// 28 dòng/TỔNG 58. Vì vậy retry giảm dần thang phóng thay vì chỉ
// đổi contrast/threshold ở cùng thang 2x.
export const OCR_CONTRAST_SCALES = [2, 1.6, 1.3, 1];

export const ocrThresholdScale = (bestParse, bestScale) => (
  (bestParse?.rows || []).length > 0 && Number.isFinite(bestScale) ? bestScale : 1.6
);

// Chạy OCR theo các thang contrast, giữ bản tốt nhất và dừng sớm khi
// khớp checksum. Chưa đạt thì thử threshold ở thang của bản tốt nhất
// (toàn 0 dòng thì dùng 1,6x). Lỗi một lượt không chặn các lượt sau.
export const runOcrRetryAttempts = async (runAttempt, onAttempt) => {
  let best = null;
  let bestAttempt = null;
  let lastError = null;
  const tried = [];

  const consider = async (attempt) => {
    tried.push(attempt);
    if (onAttempt) onAttempt(attempt, tried.length);
    try {
      const candidate = await runAttempt(attempt);
      if (!candidate?.parsed) throw new Error('OCR không trả kết quả phân tích');
      if (!best || pickBetterOcrParse(best.parsed, candidate.parsed) === candidate.parsed) {
        best = candidate;
        bestAttempt = attempt;
      }
      return candidate;
    } catch (err) {
      lastError = err;
      return null;
    }
  };

  for (const scale of OCR_CONTRAST_SCALES) {
    const candidate = await consider({ mode: 'contrast', scale });
    if (candidate && isAcceptableOcrParse(candidate.parsed)) {
      return { ...best, attempt: bestAttempt, attempts: tried };
    }
  }

  const thresholdAttempt = {
    mode: 'threshold',
    scale: ocrThresholdScale(best?.parsed, bestAttempt?.scale),
  };
  await consider(thresholdAttempt);
  if (!best) throw lastError || new Error('Không đọc được ảnh phiếu');
  return { ...best, attempt: bestAttempt, attempts: tried };
};

// parseOcrWords. Tesseract.js v7 mặc định không trả tọa độ; phải gọi
// recognize(..., {}, { text: true, blocks: true }) mới có cây
// blocks → paragraphs → lines → words kèm bbox để gán đúng cột size.
// Thứ tự nguồn: data.words (tương thích v6) → layoutBlocks → hOCR
// chuỗi → blocks → [] (không có tọa độ: gọi parseOcrText(data.text)).
export const extractOcrWords = (data) => {
  if (!data || typeof data !== 'object') return [];
  const norm = (w) => {
    if (!w || typeof w !== 'object') return null;
    const text = String(w.text ?? '');
    if (!text.trim()) return null;
    const b = w.bbox || w;
    return {
      text,
      bbox: {
        x0: Number(b.x0) || 0, y0: Number(b.y0) || 0,
        x1: Number(b.x1) || 0, y1: Number(b.y1) || 0,
      },
    };
  };
  if (Array.isArray(data.words) && data.words.length > 0) {
    return data.words.map(norm).filter(Boolean);
  }
  // layoutBlocks / blocks: cây {lines|paragraphs|blocks} chứa words.
  const fromTree = (roots) => {
    const out = [];
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node.words)) {
        for (const w of node.words) { const n = norm(w); if (n) out.push(n); }
      }
      for (const key of ['lines', 'paragraphs', 'blocks']) {
        if (Array.isArray(node[key])) for (const child of node[key]) walk(child);
      }
    };
    if (Array.isArray(roots)) for (const r of roots) walk(r);
    return out;
  };
  const fromLayout = fromTree(data.layoutBlocks);
  if (fromLayout.length > 0) return fromLayout;
  if (typeof data.hocr === 'string' && data.hocr.length > 0) {
    const out = [];
    const re = /<span[^>]*class=['"]?ocrx_word['"]?[^>]*title=['"]bbox\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)[^'"]*['"][^>]*>([^<]*)<\/span>/gi;
    let m;
    while ((m = re.exec(data.hocr)) !== null) {
      const text = String(m[5] || '').trim();
      if (!text) continue;
      out.push({ text, bbox: { x0: Number(m[1]), y0: Number(m[2]), x1: Number(m[3]), y1: Number(m[4]) } });
    }
    if (out.length > 0) return out;
  }
  const fromBlocks = fromTree(data.blocks);
  if (fromBlocks.length > 0) return fromBlocks;
  return [];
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
  let slipTotal = null; // số TỔNG cuối bảng, để đối chiếu tổng các dòng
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
    if (labelWords.length > 0 && normUpper(labelWords[0].text) === 'TONG') {
      // Dòng TỔNG cuối bảng: lấy số để đối chiếu, không tính là dòng SP.
      if (slipTotal === null && qtyWords.length > 0) slipTotal = qtyWords[qtyWords.length - 1].value;
      continue;
    }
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
    // Không có tọa độ cột (tesseract.js v7 không trả) thì gán số
    // theo thứ tự — dòng thiếu số sẽ gán sai cột, bắt xác nhận tay.
    const orderFallback = columns[0]?.x === null || columns[0]?.x === undefined;
    // Tự sửa lỗi số kép theo cột Tổng (vd 11→1) khi chỉ có đúng 1
    // cách sửa — vẫn đánh dấu repaired để kiểm tra lại.
    const repaired = repairDoubledDigits(quantities, total);
    rows.push({
      label,
      quantities: repaired.quantities,
      total: repaired.total,
      totalMismatch: repaired.repaired ? false : (total !== null && sumQty !== total),
      sizeAmbiguous: orderFallback && Object.keys(quantities).length < columns.length,
      repaired: repaired.repaired,
    });
  }
  // Đối chiếu tổng các dòng với TỔNG trên phiếu: lệch là dấu hiệu
  // mất dòng hoặc sai số — báo rõ để kiểm tra lại, đừng mất âm thầm.
  const sumTotals = rows.reduce((s, r) => s + (r.total || 0), 0);
  const grandTotalMismatch = slipTotal !== null && sumTotals !== slipTotal;
  if (grandTotalMismatch) {
    warnings.push(`Tổng các dòng đọc được là ${sumTotals}, phiếu ghi TỔNG ${slipTotal} (lệch ${slipTotal - sumTotals}) — kiểm tra lại, có thể thiếu dòng hoặc sai số.`);
  }
  return { sizes: columns.map((c) => c.size), rows, warnings, slipTotal, sumTotals, grandTotalMismatch };
};

// Phân tích TEXT thuần của OCR (fallback khi blocks không có tọa độ
// dùng được). Trả về cùng shape với
// parseOcrWords: {sizes, rows, warnings} — row: {label, quantities,
// total, totalMismatch}. Mỗi dòng phiếu: nhãn + các số cuối dòng
// (tối đa S/M/L/Tổng). Số cuối luôn là Tổng; 3 số thì kiểm tra
// a+b=c, ống "|" giữa 2 số đầu nghĩa là cột S trống (M/L), không có
// "|" thì S/M (L trống); 2 số là 1 size + Tổng. Nhãn số trơn ("514")
// giữ nguyên làm nhãn, không bao giờ thành số lượng.
const OCR_SKIP_LABEL = ['PHIEU', 'NGUOI', 'DIA CHI', 'DIEN GIAI', 'THUE', 'BIEN BAN', 'THONG TIN', 'SO LUONG', 'MA SO'];
const isOcrSkipLabel = (label) => {
  const n = normUpper(label);
  if (/^(TONG)\b/.test(n)) return true;
  return OCR_SKIP_LABEL.some((k) => n.includes(k));
};
const parseOcrTextQty = (t) => {
  const s = String(t || '').trim().replace(/[.,\s]/g, '');
  return /^\d+$/.test(s) ? Number(s) : null;
};
const ocrTokenHasDigit = (t) => /\d/.test(String(t || ''));

export const parseOcrText = (text) => {
  const rawLines = String(text || '').split('\n').map((l) => l.trim()).filter((l) => l !== '');
  if (rawLines.length === 0) return { sizes: [], rows: [], warnings: ['Không đọc được chữ nào trong ảnh.'] };
  const warnings = [];
  // Dòng TỔNG cuối bảng ("TONG 488", "TÓNG 487"): lấy số để đối chiếu.
  let slipTotal = null;
  for (const l of rawLines) {
    const m = normUpper(l).match(/^TONG\D*(\d+)/);
    if (m) { slipTotal = Number(m[1]); break; }
  }
  // Hàng tiêu đề Size: dòng có >= 2 token là chữ cái size (S/M/L...).
  const hasSizeHeader = rawLines.some((l) => l.split(/\s+/).filter((t) => SIZE_SET.has(normUpper(t))).length >= 2);
  if (!hasSizeHeader) warnings.push('Không thấy hàng tiêu đề Size — số lượng gán theo thứ tự S/M/L, kiểm tra lại trước khi thêm.');
  const labelFor = (tokens, runNums, k) => {
    const firstIdx = runNums[runNums.length - k].idx;
    return tokens.slice(0, firstIdx).filter((t) => t !== '|').join(' ').trim();
  };
  const labelHasCode = (label) => /(^|\s)\d+(\s|$)/.test(label);
  const rows = [];
  for (const line of rawLines) {
    const tokens = line.split(/\s+/);
    if (!tokens.some(ocrTokenHasDigit)) continue;
    if (/^(TONG)\b/.test(normUpper(tokens[0]))) continue; // dòng TỔNG cuối bảng
    // Quét từ cuối dòng: số thuần, dấu "|" (phân cách cột), token
    // chứa số nhưng đọc lỗi (vd "1s", "2%", "a7") thì bỏ qua.
    const runNums = []; // [{idx, value}] theo thứ tự trong dòng
    for (let i = tokens.length - 1; i >= 0; i--) {
      const tk = tokens[i];
      if (tk === '|') continue;
      const v = parseOcrTextQty(tk);
      if (v !== null) { runNums.unshift({ idx: i, value: v }); continue; }
      if (ocrTokenHasDigit(tk)) continue; // số đọc lỗi: bỏ
      // Token lạ NGẮN (≤2 ký tự, vd "bì", "I") nằm giữa các số:
      // thường là 1 số lượng đọc lỗi — bỏ qua token đó thay vì bỏ
      // cả dòng (phiếu 101: "18 13 bì 36" mất dòng 784, "1 I 2"
      // mất dòng SYRRA). Từ dài hơn là chữ thật (tên/màu) → dừng.
      if (tk.length <= 2) continue;
      break;
    }
    if (runNums.length === 0) continue;
    const maxK = Math.min(4, runNums.length);
    const numsOf = (k) => runNums.slice(-k).map((n) => n.value);
    const isConsistent = (k) => {
      const nums = numsOf(k);
      return nums.slice(0, -1).reduce((a, b) => a + b, 0) === nums[nums.length - 1];
    };
    let pick = null;
    // 1) k lớn nhất mà tổng khớp + nhãn không rỗng.
    for (let k = maxK; k >= 2; k--) {
      const label = labelFor(tokens, runNums, k);
      if (!label || !isConsistent(k)) continue;
      pick = { nums: numsOf(k), label, mismatch: false };
      break;
    }
    // 2) Không có k khớp: k lớn nhất mà nhãn còn giữ mã số (tránh
    // ăn mã trên phiếu thành số lượng, vd "SYRRA 483" mất 483).
    if (!pick) {
      for (let k = maxK; k >= 2; k--) {
        const label = labelFor(tokens, runNums, k);
        if (!label || !labelHasCode(label)) continue;
        const nums = numsOf(k);
        pick = { nums, label, mismatch: nums.slice(0, -1).reduce((a, b) => a + b, 0) !== nums[nums.length - 1] };
        break;
      }
    }
    // 3) Còn lại: k lớn nhất, nhãn không rỗng.
    if (!pick) {
      for (let k = maxK; k >= 2; k--) {
        const label = labelFor(tokens, runNums, k);
        if (!label) continue;
        const nums = numsOf(k);
        pick = { nums, label, mismatch: nums.slice(0, -1).reduce((a, b) => a + b, 0) !== nums[nums.length - 1] };
        break;
      }
    }
    if (!pick) continue;
    if (isOcrSkipLabel(pick.label)) continue;
    const { nums, label } = pick;
    const total = nums[nums.length - 1];
    const quantities = {};
    // Không có tọa độ cột nên cột size chỉ là đoán khi thiếu số:
    // - đủ 4 số (S/M/L/Tổng) → chắc chắn.
    // - 3 số có "|" giữa 2 số đầu → có bằng chứng cột S trống (M/L).
    // - còn lại (3 số không "|", 2 số) → đoán, bắt xác nhận tay.
    let sizeAmbiguous = false;
    if (nums.length === 4) {
      quantities.S = nums[0]; quantities.M = nums[1]; quantities.L = nums[2];
    } else if (nums.length === 3) {
      // Ống "|" giữa 2 số đầu → cột S trống (M/L); không thì S/M.
      const i0 = runNums[runNums.length - 3].idx;
      const i1 = runNums[runNums.length - 2].idx;
      const pipeBetween = tokens.slice(i0 + 1, i1).some((t) => t === '|');
      if (pipeBetween) { quantities.M = nums[0]; quantities.L = nums[1]; }
      else { quantities.S = nums[0]; quantities.M = nums[1]; sizeAmbiguous = true; }
    } else { // 2 số: 1 size + Tổng — gán L chỉ là đoán
      quantities.L = nums[0];
      sizeAmbiguous = true;
    }
    // Tự sửa lỗi số kép theo cột Tổng (vd 11→1, 33→3) khi chỉ có
    // đúng 1 cách sửa — vẫn đánh dấu repaired để kiểm tra lại.
    const repaired = repairDoubledDigits(quantities, total);
    rows.push({
      label,
      quantities: repaired.quantities,
      total: repaired.total,
      totalMismatch: repaired.repaired ? false : pick.mismatch,
      sizeAmbiguous,
      repaired: repaired.repaired,
    });
  }
  // Đối chiếu tổng các dòng với TỔNG trên phiếu: lệch là dấu hiệu
  // mất dòng hoặc sai số — báo rõ để kiểm tra lại, đừng mất âm thầm.
  const sumTotals = rows.reduce((s, r) => s + (r.total || 0), 0);
  const grandTotalMismatch = slipTotal !== null && sumTotals !== slipTotal;
  if (grandTotalMismatch) {
    warnings.push(`Tổng các dòng đọc được là ${sumTotals}, phiếu ghi TỔNG ${slipTotal} (lệch ${slipTotal - sumTotals}) — kiểm tra lại, có thể thiếu dòng hoặc sai số.`);
  }
  return { sizes: ['S', 'M', 'L'], rows, warnings, slipTotal, sumTotals, grandTotalMismatch };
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
      sizeAmbiguous: row.sizeAmbiguous === true,
      totalMismatch: row.totalMismatch === true,
      repaired: row.repaired === true,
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
