// Cảnh báo khách/SĐT khi in đơn — logic thuần (không import supabase)
// để test offline bằng node. Edge nhanh-order-actions có bản sao TS
// (printAlerts.ts) cùng semantics — sửa 1 nơi phải sửa cả 2.
//
// Quy tắc đã chốt trong bản đồ logic 28/12/2026:
// - SĐT: bỏ mọi ký tự không phải số, +84/84 -> 0, khớp TOÀN BỘ số.
// - Tên/SĐT không có *: khớp TOÀN BỘ. Có * ở đầu/cuối: *cụm* = chứa,
//   cụm* = bắt đầu bằng, *cụm = kết thúc bằng (tên vẫn bỏ dấu).
// - Rule có cả tên + SĐT: khớp MỘT trong hai (OR) là cảnh báo.
// - Kênh: rule.channels rỗng/null/'all' = mọi kênh; còn lại theo
//   sale_channel: 1 admin, 42 shopee, 48 tiktok, 41 lazada.

export const ALERT_CHANNELS = [
  { id: 'all', label: 'Tất cả kênh' },
  { id: 'admin', label: 'Admin' },
  { id: 'shopee', label: 'Shopee' },
  { id: 'tiktok', label: 'TikTok' },
  { id: 'lazada', label: 'Lazada' },
];

export const ALERT_ACTIONS = [
  { id: 'remind', label: 'Nhắc nhở' },
  { id: 'note', label: 'Chèn ghi chú lên bill' },
  { id: 'both', label: 'Cả hai' },
];
export const alertActionOfRule = (rule) =>
  ALERT_ACTIONS.some((a) => a.id === rule?.action) ? rule.action : 'both';
export const ruleReminds = (rule) => ['remind', 'both'].includes(alertActionOfRule(rule));
export const ruleInsertsNote = (rule) => ['note', 'both'].includes(alertActionOfRule(rule));

const SALE_CHANNEL_TO_ALERT = { '1': 'admin', '42': 'shopee', '48': 'tiktok', '41': 'lazada' };
export const alertChannelOfOrder = (order) =>
  SALE_CHANNEL_TO_ALERT[String(order?.sale_channel ?? '')] || 'other';

export function normalizePhone(raw) {
  let digits = String(raw ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('84') && digits.length >= 11) digits = '0' + digits.slice(2);
  return digits;
}

export function normalizeName(raw) {
  return String(raw ?? '')
    .replace(/[đĐ]/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeNamePattern(raw) {
  const value = String(raw ?? '').trim();
  const lead = value.startsWith('*') ? '*' : '';
  const trail = value.length > 1 && value.endsWith('*') ? '*' : '';
  const core = normalizeName(value.replace(/\*/g, ' '));
  return core ? `${lead}${core}${trail}` : '';
}
export function normalizePhonePattern(raw) {
  const value = String(raw ?? '').trim();
  const lead = value.startsWith('*') ? '*' : '';
  const trail = value.length > 1 && value.endsWith('*') ? '*' : '';
  const core = normalizePhone(value.replace(/\*/g, ''));
  return core ? `${lead}${core}${trail}` : '';
}
function patternMatches(pattern, value) {
  if (!pattern || !value) return false;
  const lead = pattern.startsWith('*');
  const trail = pattern.length > 1 && pattern.endsWith('*');
  const core = pattern.replace(/^\*|\*$/g, '');
  if (!core) return false;
  if (lead && trail) return value.includes(core);
  if (lead) return value.endsWith(core);
  if (trail) return value.startsWith(core);
  return value === core;
}

// Tên/SĐT khách của 1 đơn từ các nguồn đã tải: cột gọn
// customer_name/customer_phone trước, fallback raw_data.shippingAddress
// (2 dạng webhook/direct) hoặc alias raw_* từ PostgREST json path.
export function customerOfOrder(order) {
  let raw = order?.raw_data;
  if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
  const addr = raw?.data?.shippingAddress || raw?.shippingAddress || order?.shippingAddress || {};
  return {
    name: String(order?.customer_name || addr.name || order?.raw_name || order?.raw_name2 || '').trim(),
    phone: String(order?.customer_phone || addr.mobile || order?.raw_phone || order?.raw_phone2 || '').trim(),
  };
}

export function ruleChannels(rule) {
  const list = Array.isArray(rule?.channels) ? rule.channels : [];
  const clean = [...new Set(list.map((c) => String(c).trim().toLowerCase()).filter(Boolean))];
  if (clean.length === 0 || clean.includes('all')) return ['all'];
  return clean.filter((c) => c !== 'all');
}

export function ruleAppliesToChannel(rule, order) {
  const chans = ruleChannels(rule);
  return chans.includes('all') || chans.includes(alertChannelOfOrder(order));
}

// Rule khớp đơn? Dùng normalized_* đã lưu nếu có, không thì tự chuẩn hóa.
export function ruleMatchesOrder(rule, order) {
  if (!rule || rule.enabled === false) return false;
  if (!ruleAppliesToChannel(rule, order)) return false;
  const cust = customerOfOrder(order);
  const rulePhone = rule.normalized_phone || normalizePhonePattern(rule.phone);
  const ruleName = rule.normalized_name || normalizeNamePattern(rule.customer_name);
  const phoneHit = patternMatches(rulePhone, normalizePhone(cust.phone));
  const nameHit = patternMatches(ruleName, normalizeName(cust.name));
  return phoneHit || nameHit;
}

// Gom khớp theo rule: [{ rule, orders: [...] }] — đơn trùng ID chỉ tính
// 1 lần, 1 đơn khớp nhiều rule thì nằm trong nhiều nhóm (hiện đủ note).
export function matchPrintCustomerAlerts(orders, rules) {
  const seen = new Set();
  const uniqueOrders = [];
  for (const o of orders || []) {
    const id = String(o?.id ?? '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    uniqueOrders.push(o);
  }
  const groups = [];
  for (const rule of rules || []) {
    if (rule?.enabled === false) continue;
    const hit = uniqueOrders.filter((o) => ruleMatchesOrder(rule, o));
    if (hit.length) groups.push({ rule, orders: hit });
  }
  return groups;
}

// Map orderId -> [note...] cho overlay/bill (giữ thứ tự rule, bỏ trùng).
export function notesByOrderId(groups) {
  const map = new Map();
  for (const g of groups || []) {
    if (!ruleInsertsNote(g.rule)) continue;
    const note = String(g.rule?.note || '').trim();
    if (!note) continue;
    for (const o of g.orders) {
      const id = String(o.id);
      if (!map.has(id)) map.set(id, []);
      if (!map.get(id).includes(note)) map.get(id).push(note);
    }
  }
  return map;
}

const orderRef = (o) => {
  const bits = [`#${o.id}`];
  if (o.ecom_order_id) bits.push(`mã sàn ${o.ecom_order_id}`);
  if (o.carrier_code) bits.push(`mã vận đơn ${o.carrier_code}`);
  return bits.join(' · ');
};

// Nội dung hộp xác nhận gộp (tối đa 20 đơn/nhóm, ghi rõ còn bao nhiêu).
export function formatPrintAlertMessage(groups, perGroupCap = 20) {
  const lines = ['Danh sách in có khách cần lưu ý:'];
  for (const g of (groups || []).filter((x) => ruleReminds(x.rule))) {
    const cust = customerOfOrder(g.orders[0]);
    const who = cust.name || g.rule.customer_name || 'khách';
    lines.push('', `• ${who} — ${String(g.rule.note || '').trim()} (${g.orders.length} đơn)`);
    g.orders.slice(0, perGroupCap).forEach((o) => lines.push(`  - Đơn ${orderRef(o)}, kênh ${alertChannelOfOrder(o)}`));
    if (g.orders.length > perGroupCap) lines.push(`  - … còn ${g.orders.length - perGroupCap} đơn nữa cùng khách này.`);
  }
  lines.push('', 'Bấm Tiếp tục in nếu đã đọc kỹ ghi chú trên.');
  return lines.join('\n');
}

// Validate form rule ở UI (server/DB cũng chặn bằng CHECK + unique).
export function validateAlertRuleInput({ customer_name, phone, note, channels, action } = {}) {
  const name = String(customer_name || '').trim();
  const ph = String(phone || '').trim();
  const nt = String(note || '').trim();
  if (!name && !ph) return 'Nhập ít nhất tên khách hoặc SĐT.';
  if (name && !normalizeNamePattern(name)) return 'Tên/cụm tên chưa đúng. Dùng *cụm* nếu muốn khớp chứa cụm.';
  if (ph && normalizePhone(ph).length < (ph.includes('*') ? 3 : 9)) return ph.includes('*') ? 'Cụm SĐT cần ít nhất 3 số, ví dụ *0901*.' : 'SĐT chưa đúng (cần đủ số, ví dụ 0901234567).';
  if (action && !ALERT_ACTIONS.some((a) => a.id === action)) return 'Hành động không hợp lệ.';
  if (!nt) return 'Nhập nội dung nhắc khi in.';
  if (nt.length > 500) return 'Nội dung nhắc tối đa 500 ký tự.';
  const chans = ruleChannels({ channels });
  if (chans.some((c) => !ALERT_CHANNELS.some((a) => a.id === c))) return 'Kênh áp dụng không hợp lệ.';
  return '';
}

export function alertRulePayload(input, email) {
  const name = String(input?.customer_name || '').trim();
  const phone = String(input?.phone || '').trim();
  return {
    customer_name: name || null,
    normalized_name: name ? normalizeNamePattern(name) : null,
    phone: phone || null,
    normalized_phone: phone ? normalizePhonePattern(phone) : null,
    note: String(input?.note || '').trim(),
    action: alertActionOfRule(input),
    channels: ruleChannels(input),
    enabled: input?.enabled !== false,
    ...(email ? { updated_by: email } : {}),
  };
}

// Trùng hệt (tên chuẩn hóa + SĐT chuẩn hóa + nội dung + kênh) -> chặn lưu.
export function findDuplicateRule(rules, payload, excludeId = null) {
  const key = (r) => [
    r.normalized_name || normalizeNamePattern(r.customer_name),
    r.normalized_phone || normalizePhonePattern(r.phone),
    String(r.note || '').trim().toLowerCase(),
    alertActionOfRule(r),
    ruleChannels(r).slice().sort().join(','),
  ].join('|');
  const target = key(payload);
  return (rules || []).find((r) => String(r.id) !== String(excludeId ?? '') && key(r) === target) || null;
}

// ---- Manifest trang PDF nhãn ----
// entries: [{ orderId, pageCount, ok, error }] theo thứ tự gộp.
// Trả { pages: [{orderId, pageIndex}], totalPages, failures, orderIds }
// pageIndex là vị trí trang trong file gộp (0-based). Đơn lỗi nhãn nằm
// ở failures, KHÔNG chiếm trang — overlay theo manifest này, không giả
// định 1 đơn = 1 trang.
export function buildPageManifest(entries) {
  const pages = [];
  const failures = [];
  const orderIds = [];
  for (const e of entries || []) {
    const orderId = String(e?.orderId ?? '');
    const pageCount = Number(e?.pageCount) || 0;
    if (!e?.ok || pageCount < 1) {
      failures.push({ orderId, error: e?.error || 'Không lấy được nhãn PDF.' });
      continue;
    }
    orderIds.push(orderId);
    for (let i = 0; i < pageCount; i += 1) pages.push({ orderId, pageIndex: pages.length });
  }
  return { pages, totalPages: pages.length, failures, orderIds };
}

// Manifest có khớp số trang thật của file gộp không (lệch -> dừng overlay).
export function manifestMatchesPageCount(manifest, actualPageCount) {
  return !!manifest && manifest.totalPages === actualPageCount
    && manifest.pages.every((p, i) => p.pageIndex === i);
}

// Vùng overlay mặc định: dải đáy nhãn (barcode/QR thường ở nửa trên),
// cấu hình được theo kênh qua system_configs print_alert_overlay_config
// dạng { default:{...}, shopee:{...}, tiktok:{...}, lazada:{...} }.
// x/yTop tính từ góc trên-trái (pt), width pt, fontSize pt.
// CHƯA duyệt trên nhãn thật từng sàn — phải xem nhãn mẫu trước khi dùng.
export const DEFAULT_OVERLAY_CFG = { x: 10, yTop: null, width: null, fontSize: 14, maxLines: 3 };
export function resolveOverlayCfg(config, channel, pageWidth, pageHeight) {
  const raw = (config && (config[channel] || config.default)) || {};
  const fontSize = Math.min(20, Math.max(10, Number(raw.fontSize) || DEFAULT_OVERLAY_CFG.fontSize));
  const maxLines = Math.min(4, Math.max(1, Number(raw.maxLines) || DEFAULT_OVERLAY_CFG.maxLines));
  const boxHeight = Math.ceil(maxLines * fontSize * 1.3 + 10);
  const x = Math.max(4, Math.min(Number(raw.x ?? DEFAULT_OVERLAY_CFG.x) || 0, Math.max(4, pageWidth - 60)));
  const width = Math.max(60, Math.min(Number(raw.width) || (pageWidth - x - 10), pageWidth - x - 4));
  const yTop = raw.yTop === null || raw.yTop === undefined
    ? Math.max(4, pageHeight - boxHeight - 8)
    : Math.max(4, Math.min(Number(raw.yTop) || 0, Math.max(4, pageHeight - boxHeight - 4)));
  return { x, yTop, width, fontSize, maxLines, boxHeight };
}
