// ============================================================================
// LOGIC THUAN: BAN HANG HOAN QUA PHIEN WEB NHANH (slice B, 28/12/2026)
// Logic map muc 13-14. Module nay khong import supabase, khong goi mang —
// chi tinh toan de unit-test duoc (returnWebLogic.test.js).
// Ban mirror TS cho Edge: supabase/functions/nhanh-return-web/logic.ts —
// sua logic o day thi sua ca ben do giong nhau (payload/hang so).
// ============================================================================

// Kenh ban -> appId web Nhanh (da bat payload TikTok 8855; Shopee 8195 /
// Lazada 8142 theo URL trang, can kiem chung payload tung kenh khi chay
// that) va sale_channel trong bang orders (42 Shopee, 48 TikTok theo
// src/lib/overdue.js; Lazada chua co bang chung ma sale_channel -> null,
// nhan dien qua platform_name cua yeu cau tra).
export const RETURN_CHANNELS = {
  shopee: { key: 'shopee', label: 'Shopee', appId: 8195, saleChannel: '42' },
  tiktok: { key: 'tiktok', label: 'TikTok', appId: 8855, saleChannel: '48' },
  lazada: { key: 'lazada', label: 'Lazada', appId: 8142, saleChannel: null },
};

export const APP_ID_TO_CHANNEL = Object.fromEntries(
  Object.values(RETURN_CHANNELS).map((c) => [c.appId, c.key]),
);

// Kho/brand theo depot_id don goc (muc 13.1).
export const DEPOTS = {
  180540: 'AMELIE',
  225005: 'LUNARA',
};

export function depotLabel(depotId) {
  return DEPOTS[Number(depotId)] || (depotId ? `Kho ${depotId}` : 'Chưa rõ kho');
}

export function channelFromSaleChannel(saleChannel) {
  const code = String(saleChannel ?? '').trim();
  for (const c of Object.values(RETURN_CHANNELS)) {
    if (c.saleChannel && c.saleChannel === code) return c.key;
  }
  return null;
}

export function channelFromPlatformName(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('shopee')) return 'shopee';
  if (n.includes('tiktok') || n.includes('tik tok')) return 'tiktok';
  if (n.includes('lazada')) return 'lazada';
  return null;
}

// Chuan hoa HVC cua DON GOC (khong bao gio suy tu ma tra — muc 13.2).
// Nhan ca carrier_name ("SPX Express", "Giaohangnhanh", "JT Express"...)
// lan carrier_code neu trung ten hang. Khong nhan dien duoc -> 'OTHER'
// (can mapping rieng, khong gom vao SPX/GHN).
export function carrierKeyFromName(raw) {
  const n = String(raw || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!n) return 'OTHER';
  if (n === 'spx' || n.includes('spx express') || n.includes('shopee express')) return 'SPX';
  if (n === 'ghn' || n.includes('giaohangnhanh') || n.includes('giao hang nhanh')) return 'GHN';
  if (n === 'vtp' || n.includes('viettel')) return 'VTP';
  if (n === 'jt' || n.includes('jt express') || n.includes('j t express')) return 'JT';
  if (n.includes('tu van chuyen') || n === 'self') return 'SELF';
  if (n.includes('grab')) return 'GRAB';
  return 'OTHER';
}

export const CARRIER_LABELS = {
  SPX: 'SPX Express',
  GHN: 'Giaohangnhanh',
  VTP: 'Viettel Post',
  JT: 'JT Express',
  SELF: 'Tự Vận Chuyển',
  GRAB: 'Grab Express',
  OTHER: 'HVC khác',
};


// Don goc da hoan xong/da huy thi chan tick ngay, popup ro, khong unknown.
// 71 Dang chuyen hoan + 74 Xac nhan hoan van tick nhan hang duoc;
// 72 Da chuyen hoan = da hoan xong. 58/63/64 = da huy.
export function returnOrderBlockReason(status) {
  const code = Number(status);
  if (code === 72) return { code: 'order_already_returned', status: code, label: 'Đã chuyển hoàn' };
  if ([58, 63, 64].includes(code)) return { code: 'order_cancelled', status: code, label: 'Đã hủy' };
  return null;
}

// Bien ban mat theo ngay: chi dung bien ban cua ngay hien tai (gio VN,
// UTC+7 bang so hoc, khong dung Intl timezone). Mapping cu/session_date
// khac hom nay khong bao gio duoc chon, du status van active.
export function vnDateKey(now = new Date()) {
  const ms = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const d = new Date(ms + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function vnDayWindow(now = new Date()) {
  const dateKey = vnDateKey(now);
  const startUtcMs = Date.parse(`${dateKey}T00:00:00+07:00`);
  return {
    dateKey,
    validFrom: new Date(startUtcMs).toISOString(),
    validUntil: new Date(startUtcMs + 24 * 60 * 60 * 1000 - 1).toISOString(),
  };
}

export function formatVnDateTime(value) {
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value || ''));
  if (!Number.isFinite(ms)) return '';
  const d = new Date(ms + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

const TICK_JOB_STATUS_LABELS = {
  pending: 'Đang chờ PC chính chủ', queued: 'Đang chờ PC chính chủ',
  running: 'PC chính chủ đang xử lý', sending: 'Đang gửi Nhanh',
  verifying: 'Đang xác minh', ticked: 'Đã tick Nhanh',
  already_ticked: 'Đã tick từ trước', blocked: 'Bị chặn',
  failed: 'Lỗi, chưa ghi', unknown: 'Chưa rõ kết quả', cancelled: 'Đã hủy',
};

export const TICK_JOB_ATTENTION_STATUSES = new Set(['failed', 'unknown', 'blocked']);

// Danh sach job mac dinh thu gon: 5 job moi nhat (jobs da sap xep moi
// nhat truoc) + moi job loi/unknown/blocked nam ngoai 5 job do, de loi
// khong bi an sau cac job thanh cong moi hon. Mo rong thi hien tat ca.
export function selectVisibleTickJobs(jobs, expanded = false, limit = 5) {
  const rows = Array.isArray(jobs) ? jobs : [];
  if (expanded) return rows;
  const visibleIds = new Set(rows.slice(0, limit).map((job) => job?.id));
  return rows.filter((job, index) => (
    index < limit || TICK_JOB_ATTENTION_STATUSES.has(job?.status) || visibleIds.has(job?.id)
  ));
}

// Excel job tick hom nay: mot dong moi san pham, thong tin job lap lai de
// loc/sap xep duoc. Ma don giu dang chuoi, khong de Excel cat so 0 dau.
export function buildTickJobExcelRows(jobs) {
  const rows = [];
  for (const job of jobs || []) {
    const lines = Array.isArray(job?.manifest) && job.manifest.length ? job.manifest : [{}];
    const lostOnly = lines.some((l) => Number(l?.lost || 0) > 0)
      && lines.every((l) => Number(l?.received || 0) === 0);
    const status = job?.status === 'ticked' && lostOnly
      ? 'Đơn tick mất hàng'
      : (TICK_JOB_STATUS_LABELS[job?.status] || job?.status || '');
    for (const line of lines) {
      rows.push({
        'Thời gian tick': formatVnDateTime(job?.verifiedAt || job?.createdAt),
        'Thời gian tạo job': formatVnDateTime(job?.createdAt),
        'Đơn gốc Nhanh': String(job?.originalOrderId ?? ''),
        'Mã trả / yêu cầu trả': String(job?.returnId ?? ''),
        'Đơn sàn': String(job?.ecomOrderId ?? ''),
        'Mã đã bắn': String(job?.scannedCode ?? ''),
        'Kênh': RETURN_CHANNELS[job?.channel]?.label || job?.channel || '',
        'Kho': depotLabel(job?.depotId),
        'HVC gốc': CARRIER_LABELS[job?.carrierKey] || job?.carrierKey || '',
        'Biên bản': job?.handoverId ? String(job.handoverId) : 'Không biên bản',
        'Mã hoàn Nhanh': String(job?.nhanhReturnOrderId ?? ''),
        'Sản phẩm': line?.name || '',
        'Barcode / mã SP': String(line?.productCode ?? ''),
        'SL xuất': Number(line?.quantity || 0),
        'SL nhận': Number(line?.received || 0),
        'SL mất': Number(line?.lost || 0),
        'SL khách giữ': Number(line?.receipt || 0),
        'Giá': Number(line?.price || 0),
        'Trạng thái': status,
        'Người tick': job?.createdByEmail || '',
        'Lỗi': job?.lastErrorMessage || '',
      });
    }
  }
  return rows;
}

function validDateKey(year, month, day) {
  const y = Number(year); const m = Number(month); const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Ngay cua bien ban tu createdDate/label Nhanh. Nhan ISO, dd/MM/yyyy,
// dd-MM-yyyy, dd/MM (label "6996 - 29/12 - Amelie - JT Express").
export function handoverDateKey(handover, now = new Date()) {
  const texts = [handover?.createdDate, handover?.created_date, handover?.createdAt, handover?.label, handover?.description]
    .map((v) => String(v || '').trim()).filter(Boolean);
  for (const text of texts) {
    let m = text.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})/);
    if (m) { const key = validDateKey(m[1], m[2], m[3]); if (key) return key; }
    m = text.match(/\b(\d{1,2})[-/](\d{1,2})[-/](20\d{2})\b/);
    if (m) { const key = validDateKey(m[3], m[2], m[1]); if (key) return key; }
  }
  const today = vnDateKey(now);
  const todayYear = Number(today.slice(0, 4));
  for (const text of texts) {
    const m = text.match(/\b(\d{1,2})\/(\d{1,2})\b/);
    if (!m) continue;
    const candidates = [todayYear - 1, todayYear, todayYear + 1]
      .map((y) => validDateKey(y, m[2], m[1])).filter(Boolean)
      .sort((a, b) => Math.abs(Date.parse(a) - Date.parse(today)) - Math.abs(Date.parse(b) - Date.parse(today)));
    if (candidates[0]) return candidates[0];
  }
  return null;
}

export function depotIdFromHandover(handover) {
  const text = [handover?.depotName, handover?.depot_label, handover?.label, handover?.description]
    .map((v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .join(' ');
  if (/\blunara\b|\bluna\b/.test(text)) return 225005;
  if (/\bamelie\b|\bame\b/.test(text)) return 180540;
  return null;
}

function handoverSortValue(h) {
  const raw = String(h?.createdDate || h?.createdAt || '');
  const parsed = Date.parse(raw);
  return [Number.isFinite(parsed) ? parsed : 0, Number(h?.id || h?.handover_id || 0)];
}

// Tu danh sach Nhanh cua mot kenh -> mapping hom nay theo kho + HVC goc.
// Trung cung to hop: chon bien ban moi nhat (createdDate, sau do ID lon
// nhat) va ghi duplicateCount de UI canh bao, khong bat chon tay.
export function deriveDailyHandoverMappings(handovers, channel, now = new Date()) {
  const { dateKey, validFrom, validUntil } = vnDayWindow(now);
  const groups = new Map();
  const ignored = [];
  for (const h of handovers || []) {
    const id = Number(h?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    const sessionDate = handoverDateKey(h, now);
    const depotId = depotIdFromHandover(h);
    const carrierKey = h?.carrierKey || carrierKeyFromName(h?.carrierName || h?.label || '');
    if (sessionDate !== dateKey || !depotId || !carrierKey || carrierKey === 'OTHER') {
      ignored.push({ id, sessionDate, depotId, carrierKey });
      continue;
    }
    const key = `${depotId}|${carrierKey}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(h);
  }
  const mappings = [...groups.entries()].map(([key, rows]) => {
    const [depotId, carrierKey] = key.split('|');
    const sorted = [...rows].sort((a, b) => {
      const av = handoverSortValue(a); const bv = handoverSortValue(b);
      return bv[0] - av[0] || bv[1] - av[1];
    });
    const chosen = sorted[0];
    return {
      channel,
      app_id: RETURN_CHANNELS[channel]?.appId || null,
      depot_id: Number(depotId),
      depot_label: DEPOTS[Number(depotId)] || null,
      carrier_key: carrierKey,
      handover_id: Number(chosen.id),
      handover_label: String(chosen.label || chosen.id).slice(0, 200),
      session_date: dateKey,
      valid_from: validFrom,
      valid_until: validUntil,
      status: 'active',
      duplicateCount: sorted.length,
      candidateIds: sorted.map((r) => Number(r.id)),
    };
  }).sort((a, b) => a.depot_id - b.depot_id || a.carrier_key.localeCompare(b.carrier_key));
  return {
    dateKey,
    mappings,
    duplicates: mappings.filter((m) => m.duplicateCount > 1),
    ignored,
  };
}

// Chon bien ban hom nay theo kenh + kho + HVC don goc. Nhieu dong trung
// (du lieu cu/chua dedupe) thi chon dong moi nhat va canh bao duplicate;
// khong con trang thai ambiguous bat nguoi dung chon tay.
export function selectHandover(mappings, combo, now = new Date()) {
  const { channel, depotId, carrierKey } = combo || {};
  const today = vnDateKey(now);
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const candidates = (mappings || []).filter((m) => {
    if (!m || m.status !== 'active') return false;
    if (m.channel !== channel) return false;
    if (Number(m.depot_id) !== Number(depotId)) return false;
    if (m.carrier_key !== carrierKey) return false;
    const sessionDate = String(m.session_date || '').slice(0, 10);
    if (sessionDate !== today) return false;
    if (m.valid_from && new Date(m.valid_from).getTime() > nowMs) return false;
    if (m.valid_until && new Date(m.valid_until).getTime() < nowMs) return false;
    return true;
  }).sort((a, b) => {
    const at = Date.parse(a.updated_at || a.created_at || '') || 0;
    const bt = Date.parse(b.updated_at || b.created_at || '') || 0;
    return bt - at || Number(b.handover_id || 0) - Number(a.handover_id || 0);
  });
  if (!candidates.length) return { status: 'none', handover: null, candidates, duplicate: false, dateKey: today };
  return {
    status: 'matched',
    handover: candidates[0],
    candidates,
    duplicate: candidates.length > 1,
    dateKey: today,
  };
}

// ----------------------------------------------------------------------------
// Kiem dem barcode san pham (muc 13.4). Moi dong:
// { orderProductId, productId, productCode (barcode), name, quantity (SL
//   xuat), expectedReturn (SL ky vong hoan, mac dinh = quantity),
//   received (da ban barcode/xac nhan tay), manualReceived,
//   missingDisposition: 'lost' | 'receipt' }
// SL hoan tick = received. Phan con lai quantity - received chia theo
// missingDisposition: 'lost' -> lost (status 2 Dang khieu nai),
// 'receipt' -> receipt (khach nhan/giu lai). Cong thuc muc 14.5:
// SL hoan = SL xuat - receipt - lost.
// ----------------------------------------------------------------------------

export function normalizeBarcode(code) {
  return String(code || '').trim().toUpperCase();
}

// Dang chuan de doi chieu barcode: bo moi ky tu khong phai chu/so. Sung
// ban barcode tren nhan/sung quet co the khac dau gach, khoang trang hoac
// dau phan cach (vd "26AD9-PE729P-PK-M" vs "26AD9PE729PPKM") nhung van la
// cung mot ma; doi chieu nguyen van se bao sai san pham oan.
export function canonicalBarcode(code) {
  return normalizeBarcode(code).replace(/[^A-Z0-9]/g, '');
}

// Ban 1 barcode vao danh sach dong. Tra { lines, result, lineIndex } voi
// result: 'counted' | 'over' (thua, khong cong vuot ky vong) |
// 'wrong_item' (barcode thuoc SP khac trong danh muc) | 'unknown'.
// inventoryByCode: Map barcode chuan hoa -> { product_id, product_name }
// de phan biet sai SP vs khong nhan dien (co the bo trong).
export function applyBarcodeScan(lines, rawCode, inventoryByCode) {
  const code = normalizeBarcode(rawCode);
  const canon = canonicalBarcode(rawCode);
  const next = (lines || []).map((l) => ({ ...l }));
  if (!code || !canon) return { lines: next, result: 'unknown', lineIndex: -1, code };
  let idx = next.findIndex((l) => canonicalBarcode(l.productCode) === canon);
  // Du phong theo product_id: barcode ban vao thuoc danh muc ton kho va
  // product_id cua no trung mot dong trong don (ma tren nhan co the la
  // bien the khac product_code cua dong) thi van dem dung dong do.
  let known = inventoryByCode?.get?.(code) || null;
  if (!known && inventoryByCode?.forEach) {
    inventoryByCode.forEach((row, key) => {
      if (!known && canonicalBarcode(key) === canon) known = row;
    });
  }
  if (idx === -1 && known?.product_id != null) {
    idx = next.findIndex((l) => String(l.productId) === String(known.product_id));
  }
  if (idx === -1) {
    return {
      lines: next,
      result: known ? 'wrong_item' : 'unknown',
      lineIndex: -1,
      code,
      knownProduct: known || null,
    };
  }
  const line = next[idx];
  const expected = Number(line.expectedReturn ?? line.quantity ?? 0);
  if (Number(line.received || 0) >= expected) {
    return { lines: next, result: 'over', lineIndex: idx, code };
  }
  line.received = Number(line.received || 0) + 1;
  return { lines: next, result: 'counted', lineIndex: idx, code };
}

// Nhan tay khi tem/barcode mo: moi bam chi nhan 1 chiec (SL 2 bam 2 lan,
// du moi tu tick), khong nhan tat ca mot lan, khong vuot ky vong hoan.
// Ghi manualReceived de phan biet voi so da ban barcode.
export function applyManualReceive(lines, lineIndex) {
  const next = (lines || []).map((l) => ({ ...l }));
  const line = next[lineIndex];
  if (!line) return { lines: next, result: 'unknown', lineIndex: -1, added: 0 };
  const expected = Number(line.expectedReturn ?? line.quantity ?? 0);
  const received = Number(line.received || 0);
  if (received >= expected) return { lines: next, result: 'over', lineIndex, added: 0 };
  line.received = received + 1;
  line.manualReceived = Number(line.manualReceived || 0) + 1;
  return { lines: next, result: 'counted', lineIndex, added: 1 };
}

// Tong ket kiem dem: complete (du moi dong), partial (thieu 1 phan),
// lost_all (khong nhan duoc chiec nao, toan bo mat/khach giu),
// pending (chua ban gi). Thua/sai khong nam o day (applyBarcodeScan chan).
export function summarizeCount(lines) {
  const rows = lines || [];
  let expected = 0;
  let received = 0;
  let lost = 0;
  let receipt = 0;
  for (const l of rows) {
    const qty = Number(l.quantity || 0);
    const exp = Number(l.expectedReturn ?? qty);
    const rec = Number(l.received || 0);
    expected += exp;
    received += rec;
    const missing = Math.max(0, qty - rec);
    if (l.missingDisposition === 'receipt') receipt += missing;
    else lost += missing;
  }
  let state = 'pending';
  if (rows.length && received >= expected && lost === 0 && receipt === 0) state = 'complete';
  else if (rows.length && received === 0 && (lost > 0 || receipt > 0)) state = 'lost_all';
  else if (received > 0) state = 'partial';
  else if (rows.length && received >= expected) state = 'partial';
  return { state, expected, received, lost, receipt };
}

// Dung dong tick tu kiem dem + kiem tra chat. Tra { ok, errors[], lines[] }
// lines tick: { orderProductId, productId, productCode, name, quantity,
//   received, lost, receipt, price, status } — status 2 (Dang khieu nai)
//   khi lost > 0, nguoc lai 0 (muc 14.5, enum khac chua bat payload).
export function buildTickLines(lines) {
  const errors = [];
  const out = [];
  (lines || []).forEach((l, i) => {
    const quantity = Number(l.quantity || 0);
    const received = Number(l.received || 0);
    const expected = Number(l.expectedReturn ?? quantity);
    if (!Number.isInteger(Number(l.orderProductId)) || Number(l.orderProductId) <= 0) {
      errors.push(`Dòng ${i + 1}: thiếu orderProductId từ lookup Nhanh`);
    }
    if (!Number.isInteger(Number(l.productId)) || Number(l.productId) <= 0) {
      errors.push(`Dòng ${i + 1}: thiếu productId`);
    }
    if (!Number.isInteger(quantity) || quantity <= 0) {
      errors.push(`Dòng ${i + 1}: SL xuất không hợp lệ`);
    }
    if (!Number.isInteger(received) || received < 0 || received > quantity) {
      errors.push(`Dòng ${i + 1}: SL nhận thực tế vượt SL xuất`);
    }
    if (received > expected) {
      errors.push(`Dòng ${i + 1}: SL nhận vượt SL kỳ vọng hoàn`);
    }
    const missing = quantity - received;
    const lost = l.missingDisposition === 'receipt' ? 0 : missing;
    const receipt = l.missingDisposition === 'receipt' ? missing : 0;
    out.push({
      orderProductId: Number(l.orderProductId),
      productId: Number(l.productId),
      productCode: l.productCode || '',
      name: l.name || '',
      quantity,
      received,
      lost,
      receipt,
      price: Number(l.price || 0),
      status: lost > 0 ? 2 : 0,
    });
  });
  if (!out.length) errors.push('Đơn không có dòng sản phẩm nào để tick');
  return { ok: errors.length === 0, errors, lines: out };
}

// Form payload tick addreturn dung nguyen mau da bat (muc 14.5):
// appId, id (don goc), handoverId (rong neu khong bien ban),
// products[n][orderProductId|productId|lost|receipt|price|status],
// businessId. Thu tu field giu nhu payload that.
export function buildAddReturnForm({ appId, orderId, handoverId, lines, businessId = 176023 }) {
  const form = new URLSearchParams();
  form.set('appId', String(appId));
  form.set('id', String(orderId));
  form.set('handoverId', handoverId ? String(handoverId) : '');
  (lines || []).forEach((l, i) => {
    form.set(`products[${i}][orderProductId]`, String(l.orderProductId));
    form.set(`products[${i}][productId]`, String(l.productId));
    form.set(`products[${i}][lost]`, String(l.lost));
    form.set(`products[${i}][receipt]`, String(l.receipt));
    form.set(`products[${i}][price]`, String(l.price));
    form.set(`products[${i}][status]`, String(l.status));
  });
  form.set('businessId', String(businessId));
  return form;
}

export function buildLookupForm({ appId, suggestType, keyword, businessId = 176023 }) {
  const form = new URLSearchParams();
  form.set('appId', String(appId));
  form.set('suggestType', String(suggestType));
  form.set('keyword', String(keyword));
  form.set('tab', 'suggestorder');
  form.set('businessId', String(businessId));
  return form;
}

export function buildHandoversForm({ businessId = 176023 } = {}) {
  const form = new URLSearchParams();
  form.set('types[0]', '1');
  form.set('mode', '16');
  form.set('act', 'loadhandovers');
  form.set('businessId', String(businessId));
  return form;
}

export function buildHistoriesForm({ orderId, handoverId, businessId = 176023 }) {
  const form = new URLSearchParams();
  if (handoverId) form.set('handoverId', String(handoverId));
  else form.set('orderId', String(orderId));
  form.set('tab', 'loadOrderReturnHistories');
  form.set('businessId', String(businessId));
  return form;
}

// suggestType da bat payload (muc 14.3). Enum ID don Nhanh / ID don san
// CHUA bat — khong tu doan, chi 2 loai nay duoc gui len Nhanh.
export const SUGGEST_TYPES = {
  return: 'returnIdOrReturnTrackingNumber',
  tracking: 'trackingNumber',
};

// Auto-tick khi ban du barcode: chi khi moi dong nhan dung ky vong va
// khong con mat/khach giu. Thieu/mat/partial van xac nhan ngoai le tay.
// Bien ban ambiguous khong auto (phai chon tay); none van auto tick khong
// bien ban vi canh bao da hien truoc khi ban va nguoi ban da thay trang thai.
export function shouldAutoTick(lines, { canProcess = true, handoverStatus = 'matched', restricted = false } = {}) {
  if (!canProcess || restricted || handoverStatus === 'ambiguous') return false;
  const summary = summarizeCount(lines);
  return summary.state === 'complete' && summary.expected > 0
    && summary.received === summary.expected && summary.lost === 0 && summary.receipt === 0;
}

// Don han che: chuan hoa ma de doi chieu alias don goc/tra/san/ID.
export function normalizeRestrictedCode(code) {
  return String(code || '').trim().toUpperCase().replace(/[\s_-]+/g, '');
}

export function isRestrictedActive(row, now = new Date()) {
  if (!row || row.status !== 'active') return false;
  if (!row.expires_at && !row.expiresAt) return true;
  const expires = new Date(row.expires_at || row.expiresAt).getTime();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  return Number.isFinite(expires) && expires > nowMs;
}

// ----------------------------------------------------------------------------
// UI-only (khong mirror sang Edge): gate theo can flags cua status moi
// (moi nguoi mot phien), loi phien cua actor, trang thai phien gon, va
// chuan hoa danh sach phien Owner xem. Fallback ten field cu de khong vo
// trong luc backend chuyen doi.
// ----------------------------------------------------------------------------

export function normalizeReturnCanFlags(statusData, jobsCanRetry = false) {
  const can = statusData?.can || {};
  return {
    process: Boolean(can.process ?? statusData?.canProcess),
    restrictedManage: Boolean(can.restrictedManage ?? statusData?.canManageRestricted),
    restrictedOverride: Boolean(can.restrictedOverride ?? statusData?.canOverrideRestricted),
    sessionManage: Boolean(can.sessionManage ?? statusData?.canManageSession),
    handoverMappingManage: Boolean(can.handoverMappingManage ?? statusData?.canManageMapping),
    jobRetry: Boolean(can.jobRetry ?? (jobsCanRetry || statusData?.canRetry)),
    isOwner: Boolean(can.isOwner ?? statusData?.isOwner),
  };
}

// Loi tick/lookup do phien cua chinh actor: chua lien ket / het han.
export const NHANH_SESSION_ERROR_CODES = ['nhanh_session_not_linked', 'nhanh_session_expired'];

export function isNhanhSessionErrorCode(code) {
  return NHANH_SESSION_ERROR_CODES.includes(String(code || '').trim());
}

export function nhanhSessionErrorText(res) {
  if (String(res?.code || '').trim() === 'nhanh_session_not_linked') {
    return 'Phiên Nhanh của bạn chưa được liên kết nên chưa tra cứu/tick được. Bấm Liên kết lại để liên kết phiên của chính bạn trước khi bắn tiếp.';
  }
  return 'Phiên Nhanh của bạn đã hết hạn hoặc bị Nhanh từ chối nên chưa tra cứu/tick được. Đăng nhập lại Nhanh trên Chrome này rồi bấm Liên kết lại.';
}

// Phien tot = da lien ket, khong thieu CSRF, cookie chua het han. UI thu
// gon khoi lien ket khi phien tot; chi mo lai khi chua lien ket / thieu
// CSRF / het han / co loi phien.
export function isNhanhSessionUsable(session, now = Date.now()) {
  if (!session?.linked) return false;
  if (session.csrfPresent === false) return false;
  const expiresAt = session.cookieExpiresAt || session.expiresAt;
  if (expiresAt) {
    const expiresMs = new Date(expiresAt).getTime();
    if (Number.isFinite(expiresMs) && expiresMs <= Number(now)) return false;
  }
  return true;
}

// Danh sach phien tung nguoi cho Owner (metadata, khong co cookie/CSRF).
// Chap nhan vai dang dat ten field de khong vo khi backend doi nhe.
export function normalizeOwnerSessionRows(sessions) {
  return (Array.isArray(sessions) ? sessions : []).map((s) => {
    const status = String(s?.status || '').trim();
    const linked = Boolean(s?.linked ?? (status === 'linked' || status === 'active'));
    return {
      userId: s?.userId ?? s?.user_id ?? s?.id ?? null,
      name: s?.name || s?.displayName || s?.fullName || s?.userName || '',
      email: s?.email || s?.userEmail || '',
      linked,
      status,
      csrfPresent: s?.csrfPresent,
      accountLabelMasked: s?.accountLabelMasked || '',
      linkedAt: s?.linkedAt || s?.linked_at || null,
      lastCheckedAt: s?.lastCheckedAt || s?.last_checked_at || null,
      cookieExpiresAt: s?.cookieExpiresAt || s?.expiresAt || null,
    };
  });
}

export function ownerSessionStatusLabel(row, now = Date.now()) {
  if (!row?.linked) return 'Chưa liên kết';
  if (row.csrfPresent === false) return 'Đã liên kết · thiếu CSRF';
  if (row.cookieExpiresAt) {
    const expiresMs = new Date(row.cookieExpiresAt).getTime();
    if (Number.isFinite(expiresMs) && expiresMs <= Number(now)) return 'Đã hết hạn';
  }
  return 'Đã liên kết';
}

export function matchRestrictedOrder(rows, identity = {}, now = new Date()) {
  const codes = new Set([
    identity.scannedCode, identity.originalOrderId, identity.returnId,
    identity.ecomOrderId, identity.trackingNumber, identity.returnTrackingNumber,
  ].map(normalizeRestrictedCode).filter(Boolean));
  return (rows || []).find((row) => {
    if (!isRestrictedActive(row, now)) return false;
    if (identity.originalOrderId && Number(row.original_order_id || row.originalOrderId) === Number(identity.originalOrderId)) return true;
    const aliases = [
      row.normalized_code, row.input_code, row.original_order_id,
      row.return_id, row.ecom_order_id, ...(row.aliases || []),
    ].map(normalizeRestrictedCode).filter(Boolean);
    return aliases.some((alias) => codes.has(alias));
  }) || null;
}

// Popup chan tick chong: ngan gon, khong lap error/records/status.
// Chi hien ma hoan, bien ban, thoi gian Viet Nam, nguoi tick neu co.
function formatTickedAtVietnam(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const naive = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (naive) {
    const [, y, mo, d, h, mi, sec] = naive;
    return `${d}/${mo}/${y} ${h}:${mi}${sec ? `:${sec}` : ''}`;
  }
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return raw;
  const vn = new Date(ms + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(vn.getUTCDate())}/${pad(vn.getUTCMonth() + 1)}/${vn.getUTCFullYear()} ` +
    `${pad(vn.getUTCHours())}:${pad(vn.getUTCMinutes())}:${pad(vn.getUTCSeconds())}`;
}

export function formatAlreadyTickedMessage(res = {}) {
  const prior = res.priorTick || {};
  const records = Array.isArray(res.records) && res.records.length
    ? res.records
    : (Array.isArray(prior.records) ? prior.records : []);
  const record = records.find((r) => [16, 17].includes(Number(r.typeId))) || records[0] || {};
  const returnOrderId = prior.returnOrderId || record.id || null;
  const handoverId = prior.handoverId || record.handoverId || null;
  const tickedAt = formatTickedAtVietnam(prior.tickedAt || record.createdAt);
  const tickedBy = prior.tickedBy || record.createdBy || null;
  const details = [
    returnOrderId ? `Mã hoàn ${returnOrderId}` : '',
    handoverId ? `biên bản ${handoverId}` : '',
    tickedAt,
    tickedBy ? `người tick ${tickedBy}` : '',
  ].filter(Boolean);
  return [
    'Đã tick hoàn trước đó.',
    details.length ? `${details.join(', ')}.` : '',
    'Lên Nhanh xóa cũ rồi thêm mới.',
  ].filter(Boolean).join('\n');
}
