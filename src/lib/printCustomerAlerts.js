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
//   sale_channel: Admin/ngoài sàn gồm 1 Admin, 2 Website, 10 API,
//   20 Facebook, 21 Instagram, 49 Zalo OA, 52 Zalo cá nhân;
//   42/50 Shopee, 48 TikTok, 41/51 Lazada. Đơn HPW từ Shopify là
//   sale_channel=10 (API) nên phải thuộc nhóm Admin/ngoài sàn.

export const ALERT_CHANNELS = [
  { id: 'all', label: 'Tất cả kênh' },
  { id: 'admin', label: 'Admin / ngoài sàn' },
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

export const BILL_NOTE_MODES = [
  { id: 'fixed', label: 'Nội dung cố định tự viết' },
  { id: 'extract', label: 'Trích từ ghi chú đơn' },
];
export const billNoteModeOfRule = (rule) =>
  BILL_NOTE_MODES.some((m) => m.id === rule?.bill_note_mode) ? rule.bill_note_mode : 'fixed';

const stripNoteHtml = (raw) => String(raw ?? '')
  .replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
  .replace(/[ \t]+/g, ' ').trim();

export function orderNoteText(order) {
  return [order?.description, order?.private_description]
    .map(stripNoteHtml).filter(Boolean).join('\n');
}

// Lấy dãy đầu tiên ngay sau dấu mốc, ví dụ "HPW #4435" + "#" -> "4435".
export function extractBillNoteValue(text, marker = '#') {
  const source = stripNoteHtml(text);
  const mark = String(marker || '#').trim() || '#';
  const at = source.indexOf(mark);
  if (at < 0) return '';
  const rest = source.slice(at + mark.length).trimStart();
  const hit = rest.match(/^[^\s,;|]+/);
  return hit ? hit[0].replace(/[.)\]}]+$/, '') : '';
}

export function resolveBillNote(rule, order) {
  if (!ruleInsertsNote(rule)) return '';
  if (billNoteModeOfRule(rule) === 'extract') {
    const value = extractBillNoteValue(orderNoteText(order), rule?.bill_note_marker || '#');
    if (!value) return '';
    const template = String(rule?.bill_note_template || '{value}').trim() || '{value}';
    return template.split('{value}').join(value).trim();
  }
  return String(rule?.bill_note_text || rule?.note || '').trim();
}


export const DEFAULT_BILL_NOTE_HTML = '<div><strong>!</strong><span>{note}</span></div>';
export const BILL_NOTE_STYLE_PRESETS = [
  { id: 'alert', label: 'Khung ! đỏ / vàng', style: { borderColor: '#dc2626', backgroundColor: '#fef08a', textColor: '#111827', borderWidth: 3, fontSize: 18, icon: '!', iconSize: 34 } },
  { id: 'mono', label: 'Khung ! đen / trắng', style: { borderColor: '#111827', backgroundColor: '#ffffff', textColor: '#111827', borderWidth: 3, fontSize: 18, icon: '!', iconSize: 34 } },
  { id: 'blue', label: 'Khung ! xanh', style: { borderColor: '#2563eb', backgroundColor: '#dbeafe', textColor: '#1e3a8a', borderWidth: 3, fontSize: 18, icon: '!', iconSize: 34 } },
];
const safeHex = (v, fallback) => /^#[0-9a-f]{6}$/i.test(String(v || '')) ? String(v).toLowerCase() : fallback;
const clampNum = (v, fallback, min, max) => Math.min(max, Math.max(min, Number(v) || fallback));
export function normalizeBillNoteStyle(raw) {
  const base = BILL_NOTE_STYLE_PRESETS[0].style;
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    borderColor: safeHex(src.borderColor, base.borderColor),
    backgroundColor: safeHex(src.backgroundColor, base.backgroundColor),
    textColor: safeHex(src.textColor, base.textColor),
    borderWidth: clampNum(src.borderWidth, base.borderWidth, 1, 8),
    fontSize: clampNum(src.fontSize, base.fontSize, 10, 28),
    icon: String(src.icon ?? base.icon).trim().slice(0, 3) || '!',
    iconSize: clampNum(src.iconSize, base.iconSize, 18, 48),
  };
}
export const escapeBillNoteHtml = (raw) => String(raw ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
// HTML an toàn: chỉ div/span/b/strong/br và style trình bày whitelist.
// Mọi thuộc tính/sự kiện/script/link/ảnh đều bị loại; {note}/{value}
// được thay bằng nội dung đã escape ở renderBillNoteHtml.
export function sanitizeBillNoteHtml(raw) {
  let html = String(raw ?? '').slice(0, 2000);
  html = html.replace(/<(script|style|iframe|object|embed|link|meta)[\s\S]*?(?:<\/\1\s*>|\/?>)/gi, '');
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  html = html.replace(/<\/?([a-z][a-z0-9-]*)([^>]*)>/gi, (whole, tagRaw, attrsRaw) => {
    const tag = String(tagRaw).toLowerCase();
    if (!['div', 'span', 'b', 'strong', 'br'].includes(tag)) return '';
    if (whole.startsWith('</')) return tag === 'br' ? '' : `</${tag}>`;
    if (tag === 'br') return '<br>';
    const styleHit = String(attrsRaw || '').match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const styleRaw = styleHit ? (styleHit[1] ?? styleHit[2] ?? '') : '';
    const allowed = new Set(['color', 'background-color', 'font-size', 'font-weight', 'text-align', 'border', 'border-color', 'border-width', 'border-radius', 'padding']);
    const decls = [];
    for (const part of styleRaw.split(';')) {
      const [propRaw, ...rest] = part.split(':');
      const prop = String(propRaw || '').trim().toLowerCase();
      const value = rest.join(':').trim();
      if (!allowed.has(prop) || !value || /url\s*\(|expression|javascript:|[<>{}]/i.test(value)) continue;
      if (/color/.test(prop) && !/^#[0-9a-f]{3,8}$|^(red|blue|green|black|white|yellow|orange)$/i.test(value)) continue;
      if (/font-size|border-width|border-radius|padding/.test(prop) && !/^\d{1,3}(px|pt)?(\s+\d{1,3}(px|pt)?){0,3}$/i.test(value)) continue;
      if (prop === 'font-weight' && !/^(normal|bold|[1-9]00)$/i.test(value)) continue;
      if (prop === 'text-align' && !/^(left|center|right)$/i.test(value)) continue;
      if (prop === 'border' && !/^\d{1,2}px\s+(solid|dashed)\s+(#[0-9a-f]{3,8}|red|blue|green|black|white|yellow|orange)$/i.test(value)) continue;
      decls.push(`${prop}:${value}`);
    }
    return decls.length ? `<${tag} style="${escapeBillNoteHtml(decls.join(';'))}">` : `<${tag}>`;
  });
  return html.trim() || DEFAULT_BILL_NOTE_HTML;
}
export function renderBillNoteHtml(rule, order) {
  const note = resolveBillNote(rule, order);
  if (!note) return '';
  const template = sanitizeBillNoteHtml(rule?.bill_note_html || DEFAULT_BILL_NOTE_HTML);
  const safe = escapeBillNoteHtml(note).replace(/\n/g, '<br>');
  return template.includes('{note}') || template.includes('{value}')
    ? template.split('{note}').join(safe).split('{value}').join(safe)
    : `${template}<span>${safe}</span>`;
}
export function billNoteStyleOfRule(rule) {
  return normalizeBillNoteStyle(rule?.bill_note_style);
}

// Vị trí khung ghi chú lưu THEO RULE, riêng từng mặt in (pt, gốc trên-trái
// của trang mẫu). Rule cũ chưa có bill_note_position -> null, Edge dùng
// vùng mặc định chung print_alert_overlay_config như trước.
export const BILL_NOTE_POSITION_SURFACES = [
  { id: 'bill', label: 'Bill Nhanh A6', pageWidth: 297, pageHeight: 420 },
  // K80: rộng 80mm (~227pt), dài theo nội dung. Preview mẫu cao
  // 420pt, nội dung mẫu kết thúc ở 330pt; Y của K80 là khoảng cách
  // từ cuối nội dung (anchor content), không phải từ đầu trang.
  { id: 'k80', label: 'Bill K80', pageWidth: 227, pageHeight: 420, variableHeight: true, contentBottom: 330 },
  { id: 'shopee', label: 'Nhãn Shopee', pageWidth: 283, pageHeight: 425 },
  { id: 'tiktok', label: 'Nhãn TikTok', pageWidth: 283, pageHeight: 425 },
  { id: 'lazada', label: 'Nhãn Lazada', pageWidth: 283, pageHeight: 425 },
];
export const DEFAULT_BILL_NOTE_POSITION = Object.fromEntries(
  BILL_NOTE_POSITION_SURFACES.map((m) => [m.id, m.id === 'k80'
    ? { x: 8, yTop: 8, width: m.pageWidth - 16, anchor: 'content' }
    : { x: 8, yTop: m.pageHeight - 68, width: m.pageWidth - 16, anchor: 'page' }]),
);
const clampPos = (v, fallback, min, max) => {
  const n = Number(v);
  return Math.round(Math.min(max, Math.max(min, Number.isFinite(n) ? n : fallback)));
};
export function normalizeBillNotePosition(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  // Hỗ trợ dạng phẳng {x,yTop,width} áp cho mọi mặt in.
  const flat = ['x', 'yTop', 'y', 'width'].some((k) => src[k] !== undefined);
  const out = {};
  for (const m of BILL_NOTE_POSITION_SURFACES) {
    const cfg = (flat ? src : src[m.id]) || {};
    const d = DEFAULT_BILL_NOTE_POSITION[m.id];
    const width = clampPos(cfg.width, d.width, 90, m.pageWidth - 8);
    let yTop = clampPos(cfg.yTop ?? cfg.y, d.yTop, 0, m.pageHeight - 24);
    let anchor = 'page';
    if (m.id === 'k80') {
      anchor = cfg.anchor === 'page' ? 'page' : 'content';
      if (anchor === 'content') {
        if (cfg.anchor === 'content') {
          yTop = clampPos(cfg.yTop ?? cfg.y, d.yTop, -320, 180);
        } else if (cfg.yTop === undefined && cfg.y === undefined) {
          yTop = d.yTop;
        } else {
          const legacy = Number(cfg.yTop ?? cfg.y);
          const offset = Number.isFinite(legacy) ? legacy - 330 : d.yTop;
          yTop = offset > 80 ? d.yTop : clampPos(offset, d.yTop, -320, 80);
        }
      }
    }
    out[m.id] = {
      x: clampPos(cfg.x, d.x, 0, Math.max(0, m.pageWidth - width)),
      yTop,
      width,
      anchor,
    };
  }
  return out;
}
export function billNotePositionOfRule(rule) {
  const raw = rule?.bill_note_position;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.keys(raw).length) return null;
  return normalizeBillNotePosition(raw);
}
// Quy đổi vị trí đã lưu sang trang thật (co theo tỉ lệ khổ, kẹp trong trang).
export function resolveBillNotePosition(rule, surface, pageWidth, pageHeight, contentBottom) {
  const pos = billNotePositionOfRule(rule);
  if (!pos) return null;
  const meta = BILL_NOTE_POSITION_SURFACES.find((m) => m.id === surface) || BILL_NOTE_POSITION_SURFACES[0];
  const cfg = pos[meta.id];
  const sx = pageWidth / meta.pageWidth;
  const sy = meta.variableHeight ? 1 : pageHeight / meta.pageHeight;
  const width = Math.max(60, Math.min(cfg.width * sx, pageWidth - 8));
  const anchoredY = meta.id === 'k80' && cfg.anchor !== 'page' && Number.isFinite(contentBottom)
    ? Number(contentBottom) + cfg.yTop
    : cfg.yTop * sy;
  return {
    x: Math.max(0, Math.min(cfg.x * sx, Math.max(0, pageWidth - width))),
    yTop: Math.max(0, Math.min(anchoredY, Math.max(0, pageHeight - 24))),
    width,
    anchor: cfg.anchor,
  };
}

const SALE_CHANNEL_TO_ALERT = {
  '1': 'admin', '2': 'admin', '10': 'admin', '20': 'admin', '21': 'admin', '49': 'admin', '52': 'admin',
  '42': 'shopee', '50': 'shopee', '48': 'tiktok', '41': 'lazada', '51': 'lazada',
};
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
  // "HPW" (bọc ngoặc kép) hiểu là chứa cụm HPW, tương đương *HPW*.
  const quoted = value.length > 1 && value.startsWith('"') && value.endsWith('"');
  const lead = quoted || value.startsWith('*') ? '*' : '';
  const trail = quoted || (value.length > 1 && value.endsWith('*')) ? '*' : '';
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
  const rulePhone = rule.phone ? normalizePhonePattern(rule.phone) : rule.normalized_phone;
  const ruleName = rule.customer_name ? normalizeNamePattern(rule.customer_name) : rule.normalized_name;
  const phoneHit = patternMatches(rulePhone, normalizePhone(cust.phone));
  const nameHit = patternMatches(ruleName, normalizeName(cust.name));
  return phoneHit || nameHit;
}

// Gom khớp theo rule: [{ rule, orders: [...] }] — đơn trùng ID chỉ tính
// 1 lần. Nhắc nhở vẫn hiện đủ rule khớp; riêng ghi chú chèn bill chỉ
// lấy MỘT rule mạnh nhất cho mỗi đơn (xem billNoteRuleStrength).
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

// Độ mạnh của rule chèn bill cho MỘT đơn. Một đơn chỉ in một khung:
// khớp toàn bộ > bắt đầu/kết thúc bằng > chứa cụm; SĐT mạnh hơn tên;
// khớp cả tên+SĐT, kênh riêng, cụm dài hơn đều cộng điểm. Rule trích
// dữ liệu riêng của đơn (ví dụ HPW #4436) mạnh hơn rule cố định cùng
// mức khớp (ví dụ *nước ngoài* -> ĐƠN NƯỚC NGOÀI), nên mã riêng của
// đơn không bị khung cố định chung chung che mất.
function patternStrength(pattern, value, fieldBonus) {
  if (!patternMatches(pattern, value)) return -1;
  const lead = pattern.startsWith('*');
  const trail = pattern.length > 1 && pattern.endsWith('*');
  const core = pattern.replace(/^\*|\*$/g, '');
  const kind = !lead && !trail ? 400 : (lead && trail ? 200 : 300);
  return kind + fieldBonus + Math.min(core.length, 30) * 2;
}

export function billNoteRuleStrength(rule, order) {
  if (!ruleInsertsNote(rule) || !resolveBillNote(rule, order)) return -1;
  const cust = customerOfOrder(order);
  const rulePhone = rule.phone ? normalizePhonePattern(rule.phone) : rule.normalized_phone;
  const ruleName = rule.customer_name ? normalizeNamePattern(rule.customer_name) : rule.normalized_name;
  const phoneScore = patternStrength(rulePhone, normalizePhone(cust.phone), 40);
  const nameScore = patternStrength(ruleName, normalizeName(cust.name), 0);
  const best = Math.max(phoneScore, nameScore);
  if (best < 0) return -1;
  return best
    + (phoneScore >= 0 && nameScore >= 0 ? 25 : 0)
    + (ruleChannels(rule).includes('all') ? 0 : 10)
    + (billNoteModeOfRule(rule) === 'extract' ? 30 : 0);
}

// Chọn đúng một rule chèn bill mạnh nhất cho mỗi đơn. Hòa điểm thì
// rule đứng trước trong danh sách thắng (ổn định, không đổi theo lần in).
function strongestBillNoteByOrderId(groups) {
  const best = new Map();
  for (const g of groups || []) {
    if (!ruleInsertsNote(g.rule)) continue;
    for (const o of g.orders) {
      const strength = billNoteRuleStrength(g.rule, o);
      if (strength < 0) continue;
      const id = String(o.id);
      if (!best.has(id) || strength > best.get(id).strength) {
        best.set(id, { rule: g.rule, order: o, strength });
      }
    }
  }
  return best;
}

// Map orderId -> [note] cho overlay/bill: tối đa MỘT ghi chú/đơn.
export function notesByOrderId(groups) {
  const map = new Map();
  for (const [id, hit] of strongestBillNoteByOrderId(groups)) {
    map.set(id, [resolveBillNote(hit.rule, hit.order)]);
  }
  return map;
}

export function billNotesByOrderId(groups) {
  const map = new Map();
  for (const [id, hit] of strongestBillNoteByOrderId(groups)) {
    const text = resolveBillNote(hit.rule, hit.order);
    map.set(id, [{
      text,
      html: renderBillNoteHtml(hit.rule, hit.order),
      style: billNoteStyleOfRule(hit.rule),
      position: billNotePositionOfRule(hit.rule),
    }]);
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
export function validateAlertRuleInput({ customer_name, phone, note, channels, action, bill_note_mode, bill_note_text, bill_note_marker, bill_note_template, bill_note_html, bill_note_style, bill_note_position } = {}) {
  const name = String(customer_name || '').trim();
  const ph = String(phone || '').trim();
  const nt = String(note || '').trim();
  if (!name && !ph) return 'Nhập ít nhất tên khách hoặc SĐT.';
  if (name && !normalizeNamePattern(name)) return 'Tên/cụm tên chưa đúng. Dùng *cụm* nếu muốn khớp chứa cụm.';
  if (ph && normalizePhone(ph).length < (ph.includes('*') ? 3 : 9)) return ph.includes('*') ? 'Cụm SĐT cần ít nhất 3 số, ví dụ *0901*.' : 'SĐT chưa đúng (cần đủ số, ví dụ 0901234567).';
  if (action && !ALERT_ACTIONS.some((a) => a.id === action)) return 'Hành động không hợp lệ.';
  const act = alertActionOfRule({ action });
  if (act !== 'note' && !nt) return 'Nhập nội dung nhắc khi in.';
  if (nt.length > 500) return 'Nội dung nhắc tối đa 500 ký tự.';
  if (act !== 'remind') {
    const mode = billNoteModeOfRule({ bill_note_mode });
    if (bill_note_mode && !BILL_NOTE_MODES.some((m) => m.id === bill_note_mode)) return 'Loại nội dung chèn bill không hợp lệ.';
    if (mode === 'fixed') {
      const fixed = String(bill_note_text || nt).trim();
      if (!fixed) return 'Nhập nội dung cố định sẽ chèn lên bill.';
      if (fixed.length > 500) return 'Nội dung chèn bill tối đa 500 ký tự.';
    } else {
      const marker = String(bill_note_marker || '#').trim();
      const template = String(bill_note_template || '{value}').trim();
      if (!marker || marker.length > 20) return 'Nhập dấu mốc trích ghi chú (tối đa 20 ký tự), ví dụ #.';
      if (!template.includes('{value}')) return 'Mẫu chèn bill cần chứa {value}, ví dụ HPW #{value}.';
      if (template.length > 500) return 'Mẫu chèn bill tối đa 500 ký tự.';
    }
  }
  if (act !== 'remind') {
    if (String(bill_note_html || '').length > 2000) return 'Mẫu HTML ghi chú tối đa 2000 ký tự.';
    if (bill_note_style && (typeof bill_note_style !== 'object' || Array.isArray(bill_note_style))) return 'Kiểu khung ghi chú không hợp lệ.';
    if (bill_note_position && (typeof bill_note_position !== 'object' || Array.isArray(bill_note_position))) return 'Vị trí khung ghi chú không hợp lệ.';
  }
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
    note: String(input?.note || '').trim() || (billNoteModeOfRule(input) === 'extract'
      ? `Chèn bill: ${String(input?.bill_note_template || '{value}').trim()} (sau ${String(input?.bill_note_marker || '#').trim() || '#'})`
      : String(input?.bill_note_text || '').trim()),
    action: alertActionOfRule(input),
    bill_note_mode: billNoteModeOfRule(input),
    bill_note_text: billNoteModeOfRule(input) === 'fixed'
      ? (String(input?.bill_note_text || input?.note || '').trim() || null) : null,
    bill_note_marker: billNoteModeOfRule(input) === 'extract'
      ? (String(input?.bill_note_marker || '#').trim() || '#') : null,
    bill_note_template: billNoteModeOfRule(input) === 'extract'
      ? (String(input?.bill_note_template || '{value}').trim() || '{value}') : null,
    bill_note_html: alertActionOfRule(input) !== 'remind'
      ? sanitizeBillNoteHtml(input?.bill_note_html || DEFAULT_BILL_NOTE_HTML) : null,
    bill_note_style: alertActionOfRule(input) !== 'remind'
      ? normalizeBillNoteStyle(input?.bill_note_style) : null,
    bill_note_position: alertActionOfRule(input) !== 'remind'
      ? normalizeBillNotePosition(input?.bill_note_position) : null,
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
    billNoteModeOfRule(r),
    String(r.bill_note_text || '').trim().toLowerCase(),
    String(r.bill_note_marker || '').trim(),
    String(r.bill_note_template || '').trim().toLowerCase(),
    sanitizeBillNoteHtml(r.bill_note_html || DEFAULT_BILL_NOTE_HTML),
    JSON.stringify(normalizeBillNoteStyle(r.bill_note_style)),
    JSON.stringify(billNotePositionOfRule(r)),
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
