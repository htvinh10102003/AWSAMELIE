// ============================================================================
// MIRROR TS cua src/lib/returnWebLogic.js (phan Edge can dung).
// Sua logic o file frontend thi sua ca day giong nhau — dac biet hang so
// kenh/appId, chuan hoa HVC, chon bien ban va form payload addreturn.
// ============================================================================

export const RETURN_CHANNELS: Record<string, { key: string; label: string; appId: number; saleChannel: string | null }> = {
  shopee: { key: 'shopee', label: 'Shopee', appId: 8195, saleChannel: '42' },
  tiktok: { key: 'tiktok', label: 'TikTok', appId: 8855, saleChannel: '48' },
  lazada: { key: 'lazada', label: 'Lazada', appId: 8142, saleChannel: null },
};

export const APP_ID_TO_CHANNEL: Record<number, string> = Object.fromEntries(
  Object.values(RETURN_CHANNELS).map((c) => [c.appId, c.key]),
);

export function channelFromSaleChannel(saleChannel: unknown): string | null {
  const code = String(saleChannel ?? '').trim();
  for (const c of Object.values(RETURN_CHANNELS)) {
    if (c.saleChannel && c.saleChannel === code) return c.key;
  }
  return null;
}

export function channelFromPlatformName(name: unknown): string | null {
  const n = String(name || '').toLowerCase();
  if (n.includes('shopee')) return 'shopee';
  if (n.includes('tiktok') || n.includes('tik tok')) return 'tiktok';
  if (n.includes('lazada')) return 'lazada';
  return null;
}

// Chuan hoa HVC cua DON GOC (khong suy tu ma tra — logic map muc 13.2).
export function carrierKeyFromName(raw: unknown): string {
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

export type MappingRow = {
  id?: string;
  channel: string;
  depot_id: number;
  carrier_key: string;
  handover_id: number;
  status: string;
  valid_from?: string | null;
  valid_until?: string | null;
  [k: string]: unknown;
};

export const DEPOTS: Record<number, string> = { 180540: 'AMELIE', 225005: 'LUNARA' };


// Don goc da hoan xong/da huy thi chan tick ngay, popup ro, khong unknown.
// 71 Dang chuyen hoan + 74 Xac nhan hoan van tick nhan hang duoc;
// 72 Da chuyen hoan = da hoan xong. 58/63/64 = da huy.
export function returnOrderBlockReason(status: unknown) {
  const code = Number(status);
  if (code === 72) return { code: 'order_already_returned', status: code, label: 'Đã chuyển hoàn' };
  if ([58, 63, 64].includes(code)) return { code: 'order_cancelled', status: code, label: 'Đã hủy' };
  return null;
}

// Bien ban mat theo ngay: chi dung bien ban cua ngay hien tai (gio VN,
// UTC+7 bang so hoc, khong dung Intl timezone). Mapping cu/session_date
// khac hom nay khong bao gio duoc chon, du status van active.
export function vnDateKey(now: Date = new Date()): string {
  const ms = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const d = new Date(ms + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

// Tick bo sung: phien truoc cung ngay VN thi tick lai vao bien ban hom
// nay nhu don thuong, khong popup Sheet. Khac ngay moi khong bien ban +
// popup Sheet phan moi. Ngay tick truoc khong doc duoc thi coi khac ngay
// (khong tu gan bien ban khi chua chac).
export function amendmentDayMode(tickedAt: unknown, now: Date = new Date()) {
  const currentDateKey = vnDateKey(now);
  const ms = tickedAt instanceof Date ? tickedAt.getTime() : Date.parse(String(tickedAt || ''));
  const priorDateKey = Number.isFinite(ms) ? vnDateKey(new Date(ms)) : null;
  return { sameDay: priorDateKey === currentDateKey, priorDateKey, currentDateKey };
}

export function vnDayWindow(now: Date = new Date()) {
  const dateKey = vnDateKey(now);
  const startUtcMs = Date.parse(`${dateKey}T00:00:00+07:00`);
  return {
    dateKey,
    validFrom: new Date(startUtcMs).toISOString(),
    validUntil: new Date(startUtcMs + 24 * 60 * 60 * 1000 - 1).toISOString(),
  };
}

function validDateKey(year: unknown, month: unknown, day: unknown): string | null {
  const y = Number(year); const m = Number(month); const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Ngay cua bien ban tu createdDate/label Nhanh. Nhan ISO, dd/MM/yyyy,
// dd-MM-yyyy, dd/MM (label "6996 - 29/12 - Amelie - JT Express").
export function handoverDateKey(handover: any, now: Date = new Date()): string | null {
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

export function depotIdFromHandover(handover: any): number | null {
  const text = [handover?.depotName, handover?.depot_label, handover?.label, handover?.description]
    .map((v) => String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
    .join(' ');
  if (/\blunara\b|\bluna\b/.test(text)) return 225005;
  if (/\bamelie\b|\bame\b/.test(text)) return 180540;
  return null;
}

function handoverSortValue(h: any): number[] {
  const raw = String(h?.createdDate || h?.createdAt || '');
  const parsed = Date.parse(raw);
  return [Number.isFinite(parsed) ? parsed : 0, Number(h?.id || h?.handover_id || 0)];
}

// Tu danh sach Nhanh cua mot kenh -> mapping hom nay theo kho + HVC goc.
// Trung cung to hop: chon bien ban moi nhat (createdDate, sau do ID lon
// nhat) va ghi duplicateCount de UI canh bao, khong bat chon tay.
export function deriveDailyHandoverMappings(handovers: any[], channel: string, now: Date = new Date()) {
  const { dateKey, validFrom, validUntil } = vnDayWindow(now);
  const groups = new Map<string, any[]>();
  const ignored: any[] = [];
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
export function selectHandover(
  mappings: MappingRow[],
  combo: { channel: string | null; depotId: number | null; carrierKey: string },
  now: Date = new Date(),
): { status: 'matched' | 'none'; handover: MappingRow | null; candidates: MappingRow[]; duplicate: boolean; dateKey: string } {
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

export type TickLine = {
  orderProductId: number;
  productId: number;
  productCode?: string;
  name?: string;
  quantity: number;
  received: number;
  lost: number;
  receipt: number;
  price: number;
  status: number;
};

// Form payload tick addreturn dung mau da bat (logic map muc 14.5).
export function buildAddReturnForm(opts: {
  appId: number;
  orderId: number;
  handoverId: number | null;
  lines: TickLine[];
  businessId?: number;
}): URLSearchParams {
  const form = new URLSearchParams();
  form.set('appId', String(opts.appId));
  form.set('id', String(opts.orderId));
  form.set('handoverId', opts.handoverId ? String(opts.handoverId) : '');
  (opts.lines || []).forEach((l, i) => {
    form.set(`products[${i}][orderProductId]`, String(l.orderProductId));
    form.set(`products[${i}][productId]`, String(l.productId));
    form.set(`products[${i}][lost]`, String(l.lost));
    form.set(`products[${i}][receipt]`, String(l.receipt));
    form.set(`products[${i}][price]`, String(l.price));
    form.set(`products[${i}][status]`, String(l.status));
  });
  form.set('businessId', String(opts.businessId ?? 176023));
  return form;
}

export function buildLookupForm(opts: {
  appId: number;
  suggestType: string;
  keyword: string;
  businessId?: number;
}): URLSearchParams {
  const form = new URLSearchParams();
  form.set('appId', String(opts.appId));
  form.set('suggestType', String(opts.suggestType));
  form.set('keyword', String(opts.keyword));
  form.set('tab', 'suggestorder');
  form.set('businessId', String(opts.businessId ?? 176023));
  return form;
}

export function buildHandoversForm(businessId = 176023): URLSearchParams {
  const form = new URLSearchParams();
  form.set('types[0]', '1');
  form.set('mode', '16');
  form.set('act', 'loadhandovers');
  form.set('businessId', String(businessId));
  return form;
}

export function buildHistoriesForm(opts: {
  orderId?: number;
  handoverId?: number | null;
  businessId?: number;
}): URLSearchParams {
  const form = new URLSearchParams();
  if (opts.handoverId) form.set('handoverId', String(opts.handoverId));
  else form.set('orderId', String(opts.orderId));
  form.set('tab', 'loadOrderReturnHistories');
  form.set('businessId', String(opts.businessId ?? 176023));
  return form;
}

export const SUGGEST_TYPES = {
  return: 'returnIdOrReturnTrackingNumber',
  tracking: 'trackingNumber',
  // Sentinel noi bo: extension doc option that tren trang addreturn
  // (label ID don san/TMDT), khong gui thang chuoi nay len Nhanh.
  ecom: 'ecomOrderId',
};

export function normalizeRestrictedCode(code: unknown): string {
  return String(code || '').trim().toUpperCase().replace(/[\s_-]+/g, '');
}

export function isRestrictedActive(row: any, now: Date = new Date()): boolean {
  if (!row || row.status !== 'active') return false;
  if (!row.expires_at && !row.expiresAt) return true;
  const expires = new Date(row.expires_at || row.expiresAt).getTime();
  return Number.isFinite(expires) && expires > now.getTime();
}

export function matchRestrictedOrder(rows: any[], identity: any = {}, now: Date = new Date()): any | null {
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
    return aliases.some((alias: string) => codes.has(alias));
  }) || null;
}

// ---------------------------------------------------------------------------
// Kiểm chứng phiên web Nhanh (29/12/2026): header AJAX giống request thật,
// giữ cookie trùng tên/thứ tự trình duyệt, chẩn đoán không lộ giá trị.
// ---------------------------------------------------------------------------
export type NhanhSessionCookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  expirationDate?: number | null;
  secure?: boolean;
  httpOnly?: boolean;
  hostOnly?: boolean;
  sameSite?: string | null;
};

export const NHANH_REFERER_APP_IDS = new Set([8195, 8855, 8142]);

export function validNhanhRefererAppId(value: unknown): number | null {
  const n = Number(value);
  return NHANH_REFERER_APP_IDS.has(n) ? n : null;
}

export const NHANH_REFERER_APP_ID_SOURCES = new Set([
  'request-header-referer',
  'document-url',
  'initiator',
  'request-url',
  'tab',
  'page-hook',
  'content-script',
]);

export function validNhanhRefererAppIdSource(value: unknown): string | null {
  const v = String(value || '').toLowerCase();
  return NHANH_REFERER_APP_ID_SOURCES.has(v) ? v : null;
}

// Thông điệp Nhanh có thể chứa HTML, URL query hoặc chuỗi giống token.
// Chỉ giữ chữ đọc được cho người dùng/audit; che mọi chuỗi dài không có
// khoảng trắng và các cặp khóa=giá trị nhạy cảm trước khi lưu/trả ra.
export function sanitizeNhanhMessages(messages: unknown): string[] {
  if (!Array.isArray(messages)) return [];
  return messages
    .map((m) => String(m ?? '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/https?:\/\/[^\s]+/gi, '[url]')
      .replace(/\b(cookie|csrf|token|authorization|password|passwd|secret)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
      .replace(/[A-Za-z0-9._~+/=-]{32,}/g, '[redacted]')
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300))
    .filter(Boolean)
    .slice(0, 5);
}

// Metadata cookie an toàn cho audit/response: tuyệt đối không có value.
// Thứ tự mảng giữ nguyên thứ tự sẽ gửi trong header Cookie, kể cả trùng tên.
export function nhanhCookieMetadata(cookies: NhanhSessionCookie[] = []) {
  return (cookies || []).slice(0, 60).map((c) => ({
    name: String(c.name || '').slice(0, 200),
    domain: String(c.domain || '').toLowerCase().slice(0, 200),
    path: String(c.path || '/').slice(0, 200),
    valueLength: String(c.value || '').length,
    secure: c.secure === true,
    httpOnly: c.httpOnly === true,
    hostOnly: c.hostOnly === true,
    sameSite: typeof c.sameSite === 'string' ? c.sameSite.slice(0, 32) : null,
    expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : null,
  }));
}

export function buildNhanhAjaxHeaders(opts: {
  businessId: number;
  refererAppId?: number | null;
  cookieHeader: string;
  csrfToken: string;
  appVersion?: string;
  userAgent?: string;
}): Record<string, string> {
  const appId = validNhanhRefererAppId(opts.refererAppId);
  return {
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    Accept: 'application/json, text/javascript, */*; q=0.01',
    Cookie: opts.cookieHeader,
    'Npos-Csrf-Token-V1': opts.csrfToken,
    ...(opts.appVersion ? { 'App-Version': opts.appVersion } : {}),
    Origin: 'https://nhanh.vn',
    'X-Requested-With': 'XMLHttpRequest',
    Referer: `https://nhanh.vn/ecommerce/manage/addreturn?businessId=${opts.businessId}${appId ? `&appId=${appId}` : ''}`,
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
    'User-Agent': opts.userAgent || 'Mozilla/5.0 (compatible; AWSAMELIE-WMS/1.0)',
  };
}

function isNhanhCookieDomain(domain: unknown): boolean {
  const d = String(domain || '').toLowerCase().replace(/^\./, '');
  return d === 'nhanh.vn' || d.endsWith('.nhanh.vn');
}

// Trộn Set-Cookie xoay phiên theo đúng danh tính cookie của trình duyệt
// (name + domain + path), không gộp mất cookie trùng tên ở domain/path
// khác. Cookie mới chèn theo thứ tự header trình duyệt: path dài trước,
// các cookie cùng độ dài path giữ thứ tự hiện có.
export function mergeNhanhSetCookies(
  cookies: NhanhSessionCookie[],
  setCookies: string[],
): { cookies: NhanhSessionCookie[]; changed: boolean } {
  const out = [...(cookies || [])];
  let changed = false;
  for (const raw of setCookies || []) {
    const parts = String(raw).split(';');
    const pair = parts.shift() || '';
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!name) continue;
    const attrs = new Map<string, string>();
    for (const part of parts) {
      const i = part.indexOf('=');
      if (i > 0) attrs.set(part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim());
      else if (part.trim()) attrs.set(part.trim().toLowerCase(), '');
    }
    const domain = (attrs.get('domain') || 'nhanh.vn').toLowerCase();
    if (!isNhanhCookieDomain(domain)) continue;
    const path = attrs.get('path') || '/ecommerce/manage';
    const maxAge = Number(attrs.get('max-age'));
    const expires = attrs.get('expires') ? Date.parse(attrs.get('expires') || '') : NaN;
    const deleted = !value || maxAge === 0 || (Number.isFinite(expires) && expires <= Date.now());
    const idx = out.findIndex((c) =>
      c.name === name &&
      String(c.domain || '').toLowerCase().replace(/^\./, '') === domain.replace(/^\./, '') &&
      String(c.path || '/') === path
    );
    if (deleted) {
      if (idx >= 0) { out.splice(idx, 1); changed = true; }
      continue;
    }
    const next: NhanhSessionCookie = {
      name,
      value,
      domain,
      path,
      expirationDate: Number.isFinite(expires) ? Math.floor(expires / 1000) : null,
      secure: attrs.has('secure'),
      httpOnly: attrs.has('httponly'),
      hostOnly: !attrs.has('domain'),
      sameSite: attrs.get('samesite') || null,
    };
    if (idx >= 0) {
      if (JSON.stringify(out[idx]) !== JSON.stringify(next)) {
        out[idx] = { ...out[idx], ...next };
        changed = true;
      }
    } else {
      const insertAt = out.findIndex((c) => String(c.path || '/').length < path.length);
      if (insertAt < 0) out.push(next);
      else out.splice(insertAt, 0, next);
      changed = true;
    }
  }
  return { cookies: out, changed };
}

// ---------------------------------------------------------------------------
// Dot 1+3 (29/12/2026): inspect composite, circuit-breaker loadhandovers,
// tai dung histories tuoi khi tick. Helper thuan de test rieng.
// ---------------------------------------------------------------------------

// Loi quyen loadhandovers tu Nhanh (code 0). Chi dung de mo circuit-
// breaker, khong suy ra nguyen nhan (quyen tai khoan/CSRF/endpoint).
export function isNhanhPermissionMessage(messages: unknown): boolean {
  const list = Array.isArray(messages) ? messages : [];
  return list.some((m) => /không có quyền truy cập trang này|khong co quyen truy cap trang nay/i.test(String(m || '')));
}

export function compareExtensionVersion(a: unknown, b: unknown): number {
  const pa = String(a || '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

export const HISTORIES_REUSE_MAX_AGE_MS = 10 * 1000;

// Histories con tuoi de tai dung lam beforeRecords khi tick: tuoi
// 0..10s, lech dong ho tuong lai toi da 2s.
export function historiesReusable(historiesAt: unknown, nowMs: number = Date.now()): boolean {
  const at = Number(historiesAt);
  if (!Number.isFinite(at) || at <= 0) return false;
  const age = nowMs - at;
  return age >= -2000 && age <= HISTORIES_REUSE_MAX_AGE_MS;
}

// Chuan hoa records lich su (tu result job inspect/histories) truoc khi
// gui lai cho extension trong payload tick. Chi truong verify can.
export function sanitizeHistoryRecordsInput(records: unknown): any[] | null {
  if (!Array.isArray(records)) return null;
  return records.slice(0, 100).map((raw: any) => {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      id: String(r.id ?? '').slice(0, 64),
      typeId: Number(r.typeId || 0),
      typeName: String(r.typeName || '').slice(0, 200),
      statusId: Number(r.statusId || 0),
      statusName: String(r.statusName || '').slice(0, 200),
      totalQuantity: Number(r.totalQuantity || 0),
      totalProductValue: Number(r.totalProductValue || 0),
      createdAt: String(r.createdAt || '').slice(0, 64),
      handoverId: Number(r.handoverId || 0) || null,
      createdBy: r.createdBy ? String(r.createdBy).slice(0, 200) : null,
    };
  });
}
