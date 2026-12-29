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

export function selectHandover(
  mappings: MappingRow[],
  combo: { channel: string | null; depotId: number | null; carrierKey: string },
  now: Date = new Date(),
): { status: 'matched' | 'none' | 'ambiguous'; handover: MappingRow | null; candidates: MappingRow[] } {
  const nowMs = now.getTime();
  const candidates = (mappings || []).filter((m) => {
    if (!m || m.status !== 'active') return false;
    if (m.channel !== combo.channel) return false;
    if (Number(m.depot_id) !== Number(combo.depotId)) return false;
    if (m.carrier_key !== combo.carrierKey) return false;
    if (m.valid_from && new Date(m.valid_from).getTime() > nowMs) return false;
    if (m.valid_until && new Date(m.valid_until).getTime() < nowMs) return false;
    return true;
  });
  if (candidates.length === 1) return { status: 'matched', handover: candidates[0], candidates };
  if (candidates.length === 0) return { status: 'none', handover: null, candidates };
  return { status: 'ambiguous', handover: null, candidates };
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
