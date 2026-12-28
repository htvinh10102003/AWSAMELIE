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
