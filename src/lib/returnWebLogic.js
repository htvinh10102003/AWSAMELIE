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
  const code = Number(status && typeof status === 'object' ? status.id : status);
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

// Danh sach job mac dinh thu gon toi da 5 dong ke ca loi/unknown/blocked
// (jobs da sap xep moi nhat truoc). Header van bao tong so loi/chua ro,
// bam Xem them moi hien tat ca.
export function selectVisibleTickJobs(jobs, expanded = false, limit = 5) {
  const rows = Array.isArray(jobs) ? jobs : [];
  if (expanded) return rows;
  return rows.slice(0, Math.max(0, limit));
}

export const TICK_JOB_UNRESOLVED_STATUSES = new Set([
  'queued', 'sending', 'verifying', 'unknown', 'failed', 'blocked',
]);

// Job tick hom nay chi gom job tao trong ngay gio Viet Nam. Job cu con
// loi/chua ro/dang xu ly tach rieng de van xu ly duoc, khong tron vao
// danh sach hom nay (ke ca khi Edge cu tra gop trong cung mang jobs).
export function splitTickJobsByDay(jobs, dateKey = vnDateKey()) {
  const todayJobs = [];
  const oldUnresolvedJobs = [];
  const seen = new Set();
  for (const job of Array.isArray(jobs) ? jobs : []) {
    if (!job || (job.id != null && seen.has(String(job.id)))) continue;
    if (job.id != null) seen.add(String(job.id));
    const createdMs = Date.parse(String(job.createdAt || job.created_at || ''));
    const jobDateKey = Number.isFinite(createdMs) ? vnDateKey(new Date(createdMs)) : '';
    if (jobDateKey === dateKey) todayJobs.push(job);
    else if (jobDateKey < dateKey && TICK_JOB_UNRESOLVED_STATUSES.has(job.status)) {
      oldUnresolvedJobs.push(job);
    }
  }
  return { todayJobs, oldUnresolvedJobs };
}

// Excel job tick hom nay: mot dong moi san pham, thong tin job lap lai de
// loc/sap xep duoc. Ma don giu dang chuoi, khong de Excel cat so 0 dau.
export function buildTickJobExcelRows(jobs) {
  const rows = [];
  const supersededParentIds = new Set((jobs || []).filter((j) => j?.jobKind === 'amendment' && j?.status === 'ticked' && j?.parentJobId).map((j) => String(j.parentJobId)));
  for (const job of jobs || []) {
    const amendment = job?.jobKind === 'amendment';
    const lines = amendment && Array.isArray(job?.deltaManifest) && job.deltaManifest.length
      ? job.deltaManifest
      : Array.isArray(job?.manifest) && job.manifest.length ? job.manifest : [{}];
    const lostOnly = lines.some((l) => Number(l?.lost || 0) > 0)
      && lines.every((l) => Number(l?.received || 0) === 0);
    const status = supersededParentIds.has(String(job?.id))
      ? 'Đã gộp/thay bằng tick bổ sung'
      : amendment && job?.status === 'ticked'
      ? 'Tick bổ sung'
      : job?.status === 'ticked' && lostOnly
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
        'SL Xuất': Number(line?.quantity || 0),
        'SL nhận': Number(line?.received || 0),
        'SL đã tick trước': amendment ? Number(line?.priorReceived || 0) : 0,
        'SL tổng sau tick': amendment ? Number(line?.cumulativeReceived || 0) : Number(line?.received || 0),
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

// Key DOM on dinh giua dong provisional local va dong da doi chieu Nhanh.
// orderProductId local thuong trong/sai khac ID that tu inspect; dung no lam
// key se remount the + anh sau ~0.5s gay nhay popup. productId/barcode co o
// ca hai buoc, them thu tu xuat hien de don trung cung SP khong trung key.
export function stableReturnLineKey(lines, line, index) {
  const identity = line?.productId != null && String(line.productId) !== ''
    ? `product:${line.productId}`
    : canonicalBarcode(line?.productCode)
      ? `code:${canonicalBarcode(line.productCode)}`
      : `line:${index}`;
  const occurrence = (lines || []).slice(0, index).filter((candidate, candidateIndex) => {
    const candidateIdentity = candidate?.productId != null && String(candidate.productId) !== ''
      ? `product:${candidate.productId}`
      : canonicalBarcode(candidate?.productCode)
        ? `code:${canonicalBarcode(candidate.productCode)}`
        : `line:${candidateIndex}`;
    return candidateIdentity === identity;
  }).length;
  return `${identity}#${occurrence}`;
}

// Anh provisional da hien thi thi giu nguyen URL do khi inspect ve; doi sang
// URL Nhanh (du cung anh) bat trinh duyet tai lai va nhay khung. Chi dung
// anh verified khi buoc provisional chua co anh.
export function stableReturnLineImage(verifiedImage, provisionalImage) {
  return provisionalImage || verifiedImage || '';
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
    const missing = l.priorReceived != null
      ? Math.max(0, exp - rec)
      : Math.max(0, qty - rec);
    if (l.priorReceived != null) {
      const lineLost = l.missingDisposition === 'receipt' ? 0 : missing;
      lost += lineLost;
      receipt += Math.max(0, qty - Number(l.priorReceived || 0) - rec - lineLost);
    } else if (l.missingDisposition === 'receipt') receipt += missing;
    else lost += missing;
  }
  let state = 'pending';
  if (rows.length && received >= expected && lost === 0 && (receipt === 0 || rows.some((l) => l.priorReceived != null))) state = 'complete';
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
      errors.push(`Dòng ${i + 1}: SL Xuất không hợp lệ`);
    }
    if (!Number.isInteger(received) || received < 0 || received > quantity) {
      errors.push(`Dòng ${i + 1}: SL nhận thực tế vượt SL Xuất`);
    }
    if (received > expected) {
      errors.push(`Dòng ${i + 1}: SL nhận vượt SL Hoàn`);
    }
    const priorReceived = Number(l.priorReceived || 0);
    const cumulativeReceived = priorReceived + received;
    const missing = l.priorReceived != null
      ? Math.max(0, expected - received)
      : quantity - received;
    const lost = l.missingDisposition === 'receipt' ? 0 : missing;
    const receipt = l.priorReceived != null
      ? quantity - cumulativeReceived - lost
      : (l.missingDisposition === 'receipt' ? missing : 0);
    out.push({
      orderProductId: Number(l.orderProductId),
      productId: Number(l.productId),
      productCode: l.productCode || '',
      name: l.name || '',
      quantity,
      received: l.priorReceived != null ? cumulativeReceived : received,
      priorReceived,
      deltaReceived: received,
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
  // Sentinel noi bo: extension doc option that tren trang addreturn
  // (label ID don san/TMDT), khong gui thang chuoi nay len Nhanh.
  ecom: 'ecomOrderId',
};

// Auto-tick khi ban du barcode: chi khi moi dong nhan dung ky vong va
// khong con mat/khach giu. Thieu/mat/partial van xac nhan ngoai le tay.
// Bien ban ambiguous khong auto (phai chon tay); none van auto tick khong
// bien ban vi canh bao da hien truoc khi ban va nguoi ban da thay trang thai.
export function shouldAutoTick(lines, {
  canProcess = true, handoverStatus = 'matched', restricted = false,
  returnRequestAmbiguous = false, amendment = false,
} = {}) {
  if (!canProcess || restricted || handoverStatus === 'ambiguous') return false;
  // Tick bo sung khong vao bien ban nao (Vinh chot 30/12): du phan con
  // thieu thi tu tick du chua map bien ban. Tick thuong chua map thi
  // khong auto-tick khong bien ban; tick tay xac nhan moi duoc.
  if (handoverStatus === 'none' && !amendment) return false;
  // Nhieu yeu cau tra khop mo (chi ten / khong khop / vuot SL) thi chi
  // tick tay sau khi nguoi ban doi chieu, khong auto.
  if (returnRequestAmbiguous) return false;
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

// ----------------------------------------------------------------------------
// Dot 1+2+3 (UI-only, khong mirror Edge): fallback unknown co tran,
// nhieu yeu cau tra,
// hoan tac nhan, phan loai thieu hang loat, pipeline 1 tick, khay loi.
// ----------------------------------------------------------------------------

export const UNKNOWN_LOOKUP_FALLBACK_MAX = 6;

// Barcode SP ban nham o o ma don: SKU co dau gach + chu/so (vd
// 26AD9-PE729P-PK-M, SOMIN613-XL). Ma van don/ma san khong co dang nay
// (SPXVN..., 8541..., ma san so/chu lien). Chi dung sau khi DB khong
// thay don, de bao ngay thay vi fallback lookup Nhanh.
export function isLikelyProductBarcode(rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code || code.length > 40) return false;
  if (/^(SPX|SHOPEE|VNGH|VTP|GHN|JT|GHTK)/.test(code)) return false;
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)+$/.test(code)) return false;
  return /[A-Z]/.test(code) && /\d/.test(code);
}

// Suy kenh tu ma khi DB chua kip: chi suy chac chan SPX/SHOPEE -> Shopee.
// JT/GHN/VTP dung o nhieu kenh nen khong ket luan; hint tu yeu cau tra
// (platform_name) thang suy doan. Khong suy duoc -> null.
export function inferReturnChannelFromCode(rawCode, hintChannel = null) {
  if (hintChannel && RETURN_CHANNELS[hintChannel]) return hintChannel;
  const code = String(rawCode || '').trim().toUpperCase().replace(/[\s_-]+/g, '');
  if (/^(SPX|SHOPEE)/.test(code)) return 'shopee';
  return null;
}

// Ke hoach fallback khi DB khong thay don: toi da 6 lookup, tuan tu,
// dung ngay khi thay. Barcode SP -> 0 lookup. Suy duoc kenh -> chi kenh
// do. Khong suy duoc -> chi cac kenh da map tay bien ban hom nay
// (allowedChannels, khong mo tab kenh la); chua map kenh nao thi khong
// fallback mo tab.
export function planUnknownLookupFallback(rawCode, { hintChannel = null, allowedChannels = [] } = {}) {
  const code = String(rawCode || '').trim();
  if (!code || isLikelyProductBarcode(code)) return [];
  const inferred = inferReturnChannelFromCode(code, hintChannel);
  const allowed = ['tiktok', 'shopee', 'lazada']
    .filter((channel) => (allowedChannels || []).includes(channel));
  const channels = inferred ? [inferred] : allowed;
  const plan = [];
  for (const suggestType of [SUGGEST_TYPES.return, SUGGEST_TYPES.tracking]) {
    for (const channel of channels) {
      plan.push({ channel, appId: RETURN_CHANNELS[channel].appId, suggestType, keyword: code });
      if (plan.length >= UNKNOWN_LOOKUP_FALLBACK_MAX) return plan;
    }
  }
  return plan;
}

// --- Nhieu yeu cau tra cua cung don goc -----------------------------------
function normalizedNameKey(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function isCancelledReturnRequest(row) {
  if (!row) return false;
  const nhanhId = Number(row.nhanh_status_id ?? row.nhanhStatusId);
  if (nhanhId === 3) return true;
  const text = [row.nhanh_status_name, row.ecom_status_name, row.status_name, row.status]
    .map((v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .join(' ');
  return /(^|\s)(da huy|huy yeu cau|cancelled|canceled)(\s|$)/.test(text)
    || text.includes('da huy yeu cau');
}

// Trang thai hoan tien hien tren cung popup, canh ID Nhanh. Lay tu
// ecom_return_orders da dong bo tu Nhanh/san (nhanh_status_* truoc,
// ecom_status_name du phong). Nhieu yeu cau tra khac trang thai thi liet
// ke kem so luong, khong tu rut gon thanh mot trang thai sai.
export function summarizeRefundStatus(returnRows) {
  const labels = {
    1: 'Đã hoàn tiền',
    2: 'Đang xử lý',
    3: 'Đã hủy yêu cầu',
    4: 'Đang khiếu nại',
    5: 'Đang hoàn tiền',
  };
  const tones = {
    1: 'emerald',
    2: 'amber',
    3: 'slate',
    4: 'violet',
    5: 'sky',
  };
  const seen = new Set();
  const deduped = [];
  for (const row of returnRows || []) {
    if (!row) continue;
    const key = String(row.return_id || row.returnId || '');
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    deduped.push(row);
  }
  if (!deduped.length) {
    return { label: 'Chưa rõ', tone: 'slate', requestCount: 0, statuses: [] };
  }
  const active = deduped.filter((row) => !isCancelledReturnRequest(row));
  const rows = active.length ? active : deduped;
  const counts = new Map();
  for (const row of rows) {
    const statusId = Number(row.nhanh_status_id ?? row.nhanhStatusId);
    const known = Number.isInteger(statusId) && labels[statusId];
    const label = known
      ? labels[statusId]
      : String(row.nhanh_status_name || row.ecom_status_name || row.status_name || '').trim() || 'Chưa rõ';
    const key = known ? `id:${statusId}` : `label:${label}`;
    const existing = counts.get(key);
    if (existing) existing.count += 1;
    else counts.set(key, {
      statusId: known ? statusId : null,
      label,
      tone: known ? tones[statusId] : 'slate',
      count: 1,
    });
  }
  const priority = [1, 5, 2, 4, 3];
  const statuses = [...counts.values()].sort((a, b) => {
    const ai = a.statusId == null ? 99 : priority.indexOf(a.statusId);
    const bi = b.statusId == null ? 99 : priority.indexOf(b.statusId);
    return ai - bi || a.label.localeCompare(b.label, 'vi');
  });
  return {
    label: statuses
      .map((status) => (rows.length > 1 && status.count > 1
        ? `${status.label} ×${status.count}`
        : status.label))
      .join(' · '),
    tone: statuses.length === 1 ? statuses[0].tone : 'amber',
    requestCount: rows.length,
    statuses,
  };
}

function plainTokens(value) {
  return String(value || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')
    .split(/[^a-z0-9]+/).filter(Boolean);
}
function modelNumbers(value) {
  const out = new Set();
  for (const token of plainTokens(value)) {
    for (const m of token.matchAll(/\d{2,4}/g)) out.add(String(Number(m[0])));
  }
  return out;
}
function sizeToken(productCode, name) {
  const sizes = new Set(['xs','s','m','l','xl','xxl','xxxl','2xl','3xl']);
  const codeTokens = plainTokens(productCode);
  const nameTokens = plainTokens(name);
  for (const token of [...codeTokens].reverse()) if (sizes.has(token)) return token;
  for (const token of [...nameTokens].reverse()) if (sizes.has(token)) return token;
  return '';
}
// Ten set tren san (vd "AMELIE - Set ao + vay ... Sylvie set Ame369",
// sku chi la size "S") khong trung ten dong Nhanh "SYLVIE 369 - Beige - S"
// va khong co productId/barcode day du. Khop chac khi cung ma mau 369,
// cung tu ten rieng (sylvie) va cung size; chi auto khi duy nhat mot dong.
function setNameMatchIndexes(product, lines) {
  const returnModels = modelNumbers(`${product.name} ${product.productCode}`);
  if (!returnModels.size) return [];
  const stop = new Set(['amelie','lunara','set','ao','vay','dam','quan','chan','to','anh','sang','trong','thiet','ke','nu','mau','size']);
  const returnWords = new Set(plainTokens(product.name).filter((t) => /^[a-z]{3,}$/.test(t) && !stop.has(t)));
  const returnSize = sizeToken(product.productCode, product.name);
  return lines.map((line, i) => i).filter((i) => {
    const line = lines[i];
    const lineModels = modelNumbers(`${line.name} ${line.productCode}`);
    if (![...returnModels].some((m) => lineModels.has(m))) return false;
    const lineWords = new Set(plainTokens(line.name).filter((t) => /^[a-z]{3,}$/.test(t) && !stop.has(t)));
    if (returnWords.size && ![...returnWords].some((w) => lineWords.has(w))) return false;
    const lineSize = sizeToken(line.productCode, line.name);
    if (returnSize && lineSize && returnSize !== lineSize) return false;
    return true;
  });
}

// Ten san doi khi khong co ma mau (vd "Vay Amelie - Ellis Dress ...",
// sku chi la size "S") trong khi dong Nhanh la "ELLIS 189 - Trang - S".
// Chi khop chac khi don co duy nhat 1 dong, duy nhat 1 yeu cau tra active
// voi 1 san pham, cung SL, cung size va cung ten rieng. Co productId/
// barcode day du nhung khong khop, nhieu dong/yeu cau, lech SL/size/ten
// rieng deu mo de khong auto-tick nham.
function singleLineProperNameMatch(product, lines, activeRows, activeProducts) {
  if (lines.length !== 1 || activeRows.length !== 1 || activeProducts.length !== 1) return false;
  if (product.productId != null && String(product.productId) !== '') return false;
  const productCodeTokens = plainTokens(product.productCode);
  const sizes = new Set(['xs', 's', 'm', 'l', 'xl', 'xxl', 'xxxl', '2xl', '3xl']);
  if (productCodeTokens.length && !(productCodeTokens.length === 1 && sizes.has(productCodeTokens[0]))) {
    return false;
  }
  const line = lines[0];
  if (Number(product.quantity || 0) <= 0
    || Number(product.quantity || 0) !== Number(line.quantity || 0)) return false;
  const returnSize = sizeToken(product.productCode, product.name);
  const lineSize = sizeToken(line.productCode, line.name);
  if (!returnSize || !lineSize || returnSize !== lineSize) return false;

  const generic = new Set([
    'amelie', 'lunara', 'set', 'ao', 'vay', 'dam', 'quan', 'chan', 'dress',
    'top', 'skirt', 'pants', 'shirt', 'to', 'anh', 'sang', 'trong', 'thiet',
    'ke', 'nu', 'mau', 'size', 'beige', 'white', 'black', 'trang', 'den',
    'hong', 'xanh', 'do', 'nau', 'kem', 'xam', 'tim', 'vang', 'mint', 'baby',
    'la', 'com', 'ren', 'dai', 'ngan', 'tay', 'ong', 'bong', 'benh',
  ]);
  const lineTokens = plainTokens(line.name);
  const firstModelIndex = lineTokens.findIndex((token) => /\d/.test(token));
  const properTokens = (firstModelIndex >= 0 ? lineTokens.slice(0, firstModelIndex) : lineTokens)
    .filter((token) => /^[a-z]{3,}$/.test(token) && !generic.has(token));
  if (!properTokens.length) return false;
  const returnWords = new Set(plainTokens(product.name));
  return properTokens.some((token) => returnWords.has(token));
}

function returnRequestProducts(row) {
  const products = Array.isArray(row?.products) ? row.products : [];
  return products.map((p) => ({
    productId: p?.productId ?? p?.product_id ?? p?.nhanhProductId ?? null,
    productCode: p?.sku || p?.product_code || p?.productCode || p?.barcode || '',
    name: p?.name || p?.product_name || '',
    quantity: Math.max(0, Number(p?.quantity || 0)),
    image: p?.image || p?.image_url || p?.imageUrl || '',
  })).filter((p) => p.quantity > 0);
}

// Gom SL Hoàn tu nhieu yeu cau tra (da loc huy, dedupe return_id) vao
// cac dong don goc. Khop productId truoc, barcode sau; chi khop ten thi
// gan nhung danh dau ambiguous (canh bao + khong auto-tick). Cung SKU
// tach nhieu dong thi chia SL theo tran tung dong. Dong khong nam trong
// yeu cau nao (khi yeu cau co san pham ro) -> SL Hoàn 0 (khach giu phan
// con lai). Khong co yeu cau active/san pham -> SL Hoàn = SL Xuất nhu cu,
// rieng truong hop toan bo yeu cau bi huy thi ambiguous de tick tay.
export function aggregateReturnExpectations(returnRows, orderLines) {
  const lines = Array.isArray(orderLines) ? orderLines : [];
  const seen = new Set();
  const deduped = [];
  for (const row of returnRows || []) {
    if (!row) continue;
    const key = String(row.return_id || row.returnId || '');
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    deduped.push(row);
  }
  const cancelledRows = deduped.filter(isCancelledReturnRequest);
  const activeRows = deduped.filter((r) => !isCancelledReturnRequest(r));
  const expectations = lines.map(() => ({
    expectedReturn: 0, match: 'none', ambiguous: false, requestIds: [],
  }));
  const warnings = [];
  let ambiguous = false;

  const activeProducts = activeRows.flatMap((row) => returnRequestProducts(row)
    .map((p) => ({ ...p, returnId: row.return_id || row.returnId || null })));

  if (!activeProducts.length) {
    lines.forEach((line, i) => {
      expectations[i].expectedReturn = Number(line.quantity || 0);
      expectations[i].match = 'none';
    });
    if (deduped.length && !activeRows.length) {
      ambiguous = true;
      warnings.push('Toàn bộ yêu cầu trả đã hủy — kiểm tra tay trước khi tick.');
    } else if (activeRows.length) {
      ambiguous = true;
      warnings.push('Yêu cầu trả không có chi tiết sản phẩm — SL Hoàn tạm bằng SL Xuất, kiểm tra tay.');
    }
    return {
      activeRows, cancelledRows, requestCount: activeRows.length,
      expectations, ambiguous, warnings,
      totalExpected: expectations.reduce((sum, e) => sum + e.expectedReturn, 0),
    };
  }

  for (const product of activeProducts) {
    let remaining = product.quantity;
    let matchKind = 'none';
    let indexes = [];
    if (product.productId != null && String(product.productId) !== '') {
      indexes = lines.map((l, i) => i)
        .filter((i) => String(lines[i].productId ?? '') === String(product.productId));
      if (indexes.length) matchKind = 'productId';
    }
    if (!indexes.length && product.productCode) {
      const canon = canonicalBarcode(product.productCode);
      indexes = lines.map((l, i) => i)
        .filter((i) => canon && canonicalBarcode(lines[i].productCode) === canon);
      if (indexes.length) matchKind = 'barcode';
    }
    if (!indexes.length) {
      const setIndexes = setNameMatchIndexes(product, lines);
      // Chi auto khi duy nhat; nhieu dong cung mau/size (khac mau) thi mo.
      if (setIndexes.length === 1) { indexes = setIndexes; matchKind = 'set-name'; }
    }
    if (!indexes.length && singleLineProperNameMatch(product, lines, activeRows, activeProducts)) {
      indexes = [0];
      matchKind = 'single-line-name';
    }
    if (!indexes.length && product.name) {
      const key = normalizedNameKey(product.name);
      indexes = lines.map((l, i) => i)
        .filter((i) => key && normalizedNameKey(lines[i].name) === key);
      if (indexes.length) matchKind = 'name';
    }
    if (!indexes.length) {
      ambiguous = true;
      warnings.push(`Yêu cầu trả có sản phẩm không khớp đơn gốc: ${product.name || product.productCode || product.productId}.`);
      continue;
    }
    if (matchKind === 'name') {
      ambiguous = true;
      warnings.push(`Chỉ khớp theo tên sản phẩm: ${product.name}. Kiểm tra tay, không tự tick.`);
    }
    for (const i of indexes) {
      if (remaining <= 0) break;
      const cap = Math.max(0, Number(lines[i].quantity || 0) - expectations[i].expectedReturn);
      const take = Math.min(cap, remaining);
      if (take > 0) {
        expectations[i].expectedReturn += take;
        expectations[i].match = expectations[i].match === 'none' ? matchKind : expectations[i].match;
        if (matchKind === 'name') expectations[i].ambiguous = true;
        if (product.returnId && !expectations[i].requestIds.includes(String(product.returnId))) {
          expectations[i].requestIds.push(String(product.returnId));
        }
        remaining -= take;
      }
    }
    if (remaining > 0) {
      ambiguous = true;
      warnings.push(`SL Hoàn của ${product.name || product.productCode} vượt SL Xuất ${remaining} chiếc.`);
    }
  }

  return {
    activeRows, cancelledRows, requestCount: activeRows.length,
    expectations, ambiguous, warnings,
    totalExpected: expectations.reduce((sum, e) => sum + e.expectedReturn, 0),
  };
}

// Hoan tac lan nhan cuoi (barcode hoac nhan tay): history la stack
// {lineIndex, kind}. Chi tru dung 1 chiec cua lan cuoi, khong am.
export function undoLastReceive(lines, history) {
  const next = (lines || []).map((l) => ({ ...l }));
  const stack = Array.isArray(history) ? [...history] : [];
  while (stack.length) {
    const last = stack.pop();
    const line = next[last?.lineIndex];
    if (!line || Number(line.received || 0) <= 0) continue;
    line.received = Number(line.received || 0) - 1;
    if (last.kind === 'manual') {
      line.manualReceived = Math.max(0, Number(line.manualReceived || 0) - 1);
    }
    return { lines: next, history: stack, result: 'undone', lineIndex: last.lineIndex, kind: last.kind };
  }
  return { lines: next, history: stack, result: 'empty', lineIndex: -1, kind: null };
}

// Pill phan loai thieu: ap dung cho toan bo dong con thieu (hoac 1 dong
// khi truyen lineIndex). disposition: 'lost' | 'receipt'.
export function applyMissingDisposition(lines, disposition, lineIndex = null) {
  const value = disposition === 'receipt' ? 'receipt' : 'lost';
  return (lines || []).map((line, i) => {
    if (lineIndex != null && i !== lineIndex) return { ...line };
    const missing = line.priorReceived != null
      ? Number(line.expectedReturn || 0) - Number(line.received || 0)
      : Number(line.quantity || 0) - Number(line.received || 0);
    if (missing <= 0) return { ...line };
    return { ...line, missingDisposition: value, userChangedDisposition: true };
  });
}

// Ma quet lai cua don dang mo (ma da ban/ID don/ma san/ma van don goc/
// ma tra) thi bo qua; ma khac la don tiep theo.
export function isSameOpenOrderCode(rawCode, current) {
  if (!current) return false;
  const code = normalizeRestrictedCode(rawCode);
  if (!code) return false;
  const aliases = [
    current.scannedCode, current.order?.id, current.order?.ecom_order_id,
    current.order?.carrier_code, current.returnRow?.return_id,
    current.returnRow?.return_tracking_number,
    ...(current.returnRows || []).flatMap((r) => [r?.return_id, r?.return_tracking_number]),
  ].map(normalizeRestrictedCode).filter(Boolean);
  return aliases.includes(code);
}

// Pipeline: chi khi don hien tai da du + khong han che + PC ready moi
// duoc tick nen va mo don tiep theo song song; toi da 1 tick dang chay.
// Mobile ma PC ngu/chua ready thi khong pipeline (job se nam cho).
export function canPipelineNextOrder({
  current, deviceReady = false, compact = false,
  tickInFlight = false, errorLocked = false,
} = {}) {
  if (!current) return { allowed: false, reason: 'no_current' };
  if (errorLocked) return { allowed: false, reason: 'error_locked' };
  if (tickInFlight) return { allowed: false, reason: 'tick_in_flight' };
  if (!current.lookupVerified) return { allowed: false, reason: 'not_verified' };
  if (current.amendment) return { allowed: false, reason: 'amendment_no_pipeline' };
  if (current.restricted) return { allowed: false, reason: 'restricted' };
  if (current.returnRequestAmbiguous) return { allowed: false, reason: 'ambiguous' };
  if (!deviceReady) return { allowed: false, reason: compact ? 'mobile_pc_sleeping' : 'pc_not_ready' };
  const summary = summarizeCount(current.lines || []);
  if (!(summary.state === 'complete' && summary.received === summary.expected && summary.expected > 0)) {
    return { allowed: false, reason: 'not_complete' };
  }
  return { allowed: true, reason: 'ready' };
}

// Khay loi ghim: loi/unknown/blocked cua tick giu lai tren man hinh,
// dedupe theo don/job, moi nhat truoc, khong bi job thanh cong day mat.
export function upsertTickErrorTray(tray, entry, limit = 5) {
  if (!entry) return Array.isArray(tray) ? tray : [];
  const key = String(entry.jobId || entry.originalOrderId || entry.id || '');
  const rest = (Array.isArray(tray) ? tray : [])
    .filter((row) => String(row.jobId || row.originalOrderId || row.id || '') !== key);
  return [{ ...entry, pinnedAt: entry.pinnedAt || Date.now() }, ...rest].slice(0, limit);
}

export function removeTickErrorTrayEntry(tray, key) {
  return (Array.isArray(tray) ? tray : [])
    .filter((row) => String(row.jobId || row.originalOrderId || row.id || '') !== String(key));
}

// Xac nhan tick ngan (Enter la tick): 1-2 dong, du so lieu quyet dinh.
export function buildShortTickConfirm({ summary, handoverLabel = '', restrictedReason = '' } = {}) {
  const s = summary || {};
  const lines = [
    `Nhận ${s.received || 0}/${s.expected || 0} · mất ${s.lost || 0} · khách giữ ${s.receipt || 0}`,
    handoverLabel ? `Biên bản: ${handoverLabel}` : 'Không biên bản hôm nay',
  ];
  if (restrictedReason) lines.push(`ĐƠN HẠN CHẾ: ${restrictedReason} (ghi audit)`);
  lines.push('Enter để Tick.');
  return lines.join('\n');
}


// Tick bo sung don da tick mot phan (Vinh chot 30/12/2026): baseline la
// manifest job tick gan nhat da xac minh. Dong UI giu received = phan
// moi ban them (delta), expectedReturn = phan con thieu truoc lan nay,
// priorReceived = da tick truoc. Payload Nhanh hai pha do Edge dung:
// bo cu receipt=quantity/lost=0, roi tong luy ke prior+delta.
export function applyAmendmentBaseline(lines, baselineLines) {
  const byOrderProduct = new Map((baselineLines || []).map((l) => [String(l.orderProductId), l]));
  const byProduct = new Map((baselineLines || []).map((l) => [String(l.productId), l]));
  let remaining = 0;
  let priorTotal = 0;
  let clamped = false;
  const next = (lines || []).map((line) => {
    const base = byOrderProduct.get(String(line.orderProductId))
      || byProduct.get(String(line.productId)) || {};
    const originalExpectedReturn = Number(line.originalExpectedReturn ?? line.expectedReturn ?? line.quantity ?? 0);
    const priorReceived = Math.max(0, Number(base.received || 0));
    const remainingReturn = Math.max(0, originalExpectedReturn - priorReceived);
    remaining += remainingReturn;
    priorTotal += priorReceived;
    if (Number(line.received || 0) > remainingReturn) clamped = true;
    return {
      ...line,
      originalExpectedReturn,
      expectedReturn: remainingReturn,
      priorReceived,
      priorLost: Math.max(0, Number(base.lost || 0)),
      priorReceipt: Math.max(0, Number(base.receipt || 0)),
      received: Math.min(Number(line.received || 0), remainingReturn),
      missingDisposition: remainingReturn > 0
        ? (line.userChangedDisposition ? line.missingDisposition : (Number(base.lost || 0) > 0 ? 'lost' : 'receipt'))
        : line.missingDisposition,
    };
  });
  return { lines: next, remaining, priorTotal, clamped };
}

export function buildAmendmentSheetRows(orderId, lines) {
  return (lines || [])
    .filter((line) => Number(line.received || 0) > 0)
    .map((line) => ({
      orderId: String(orderId),
      productName: String(line.name || line.productCode || ''),
      quantity: Number(line.received || 0),
      text: `${orderId} - ${line.name || line.productCode || ''} - ${Number(line.received || 0)}`,
    }));
}

export function buildAmendmentSheetText(orderId, lines) {
  return buildAmendmentSheetRows(orderId, lines).map((row) => row.text).join('\n');
}

// Tick mat hang loat: dan ID don goc tren san, moi dong mot ID. Giu nguyen
// thu tu + danh dau trung de preview bao ro, khong am tham bo dong.
export const BULK_LOST_MAX = 200;
export function parseBulkLostIds(text, max = BULK_LOST_MAX) {
  const raw = String(text || '').split(/[\r\n,;\t]+/).map((v) => v.trim()).filter(Boolean);
  const seen = new Set();
  const rows = raw.slice(0, max).map((ecomOrderId, index) => {
    const duplicate = seen.has(ecomOrderId);
    seen.add(ecomOrderId);
    return { index, ecomOrderId, duplicate };
  });
  return { rows, total: raw.length, truncated: raw.length > max, max };
}

export function bulkLostChannelCandidates(ecomOrderId) {
  const code = String(ecomOrderId || '').trim().toUpperCase();
  if (/^\d{15,22}R?$/.test(code)) return ['tiktok'];
  if (/^\d{6}[A-Z0-9]{6,10}$/.test(code) && /[A-Z]/.test(code)) return ['shopee'];
  return ['shopee', 'tiktok'];
}

export function buildBulkLostTickLines(products) {
  const lines = (products || []).map((prod) => ({
    orderProductId: Number(prod.orderProductId),
    productId: Number(prod.productId),
    productCode: String(prod.productCode || prod.code || ''),
    name: String(prod.name || ''),
    quantity: Number(prod.quantity),
    received: 0,
    expectedReturn: Number(prod.quantity),
    price: Number(prod.price || 0),
    missingDisposition: 'lost',
  }));
  const valid = lines.length > 0 && lines.every((l) =>
    Number.isInteger(l.orderProductId) && l.orderProductId > 0
    && Number.isInteger(l.productId) && l.productId > 0
    && Number.isInteger(l.quantity) && l.quantity > 0);
  return { ok: valid, lines: valid ? lines : [], totalQuantity: lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0) };
}

export function bulkLostResultState(res) {
  if (res?.ok && ['lost_ticked', 'ticked'].includes(res.code)) return 'ticked';
  if (res?.code === 'already_ticked' || res?.code === 'already_ticked_on_nhanh') return 'blocked';
  if (res?.pending || res?.job?.status === 'unknown'
    || ['tick_unknown', 'extension_job_unknown', 'extension_job_poll_timeout',
      'extension_job_missing_id', 'extension_job_status_unavailable',
      'extension_job_poll_cancelled', 'unknown_retry_needs_confirm'].includes(String(res?.code || ''))) return 'unknown';
  if (['restricted_order', 'order_already_returned', 'order_cancelled',
    'duplicate_job', 'duplicate_live_job', 'tick_job_live', 'tick_job_unknown'].includes(String(res?.code || ''))) return 'blocked';
  return 'failed';
}
