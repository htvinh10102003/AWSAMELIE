import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePhone, normalizeName, ruleMatchesOrder, matchPrintCustomerAlerts,
  notesByOrderId, formatPrintAlertMessage, validateAlertRuleInput,
  alertRulePayload, findDuplicateRule, ruleReminds, ruleInsertsNote, buildPageManifest,
  manifestMatchesPageCount, resolveOverlayCfg, customerOfOrder, extractBillNoteValue, resolveBillNote,
  sanitizeBillNoteHtml, renderBillNoteHtml, normalizeBillNoteStyle, billNotesByOrderId,
  normalizeBillNotePosition, billNotePositionOfRule, resolveBillNotePosition,
} from './printCustomerAlerts.js';

test('normalizePhone: +84/84/dấu cách/gạch về 0, khớp toàn bộ', () => {
  assert.equal(normalizePhone('0901 234-567'), '0901234567');
  assert.equal(normalizePhone('+84 901.234.567'), '0901234567');
  assert.equal(normalizePhone('84901234567'), '0901234567');
  assert.equal(normalizePhone('(090) 123 4567'), '0901234567');
  assert.equal(normalizePhone(''), '');
  assert.notEqual(normalizePhone('0901234568'), normalizePhone('0901234567'));
});

test('normalizeName: bỏ dấu/thừa khoảng trắng, đ->d', () => {
  assert.equal(normalizeName('  Nguyễn   Văn Đạt '), 'nguyen van dat');
  assert.equal(normalizeName('TRẦN THỊ B'), 'tran thi b');
});

const order = (over = {}) => ({
  id: 1, sale_channel: 42, ecom_order_id: 'SP1', carrier_code: 'VN1',
  customer_name: 'Nguyễn Văn A', customer_phone: '+84901234567', ...over,
});

test('rule SĐT khớp mọi định dạng, số gần giống không khớp', () => {
  assert.equal(ruleMatchesOrder({ phone: '0901 234 567', note: 'x', enabled: true }, order()), true);
  assert.equal(ruleMatchesOrder({ phone: '0901234568', note: 'x', enabled: true }, order()), false);
  assert.equal(ruleMatchesOrder({ phone: '090123456', note: 'x', enabled: true }, order()), false);
});

test('rule tên khớp không dấu, trùng một từ không khớp', () => {
  assert.equal(ruleMatchesOrder({ customer_name: 'nguyen van a', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ customer_name: 'Nguyễn Văn', note: 'x' }, order()), false);
  assert.equal(ruleMatchesOrder({ customer_name: 'Văn A', note: 'x' }, order()), false);
});

test('rule cả tên+SĐT: OR; rule tắt/kênh khác không khớp', () => {
  const rule = { customer_name: 'Người Khác', phone: '0901234567', note: 'x', channels: ['all'] };
  assert.equal(ruleMatchesOrder(rule, order()), true);
  assert.equal(ruleMatchesOrder({ ...rule, enabled: false }, order()), false);
  assert.equal(ruleMatchesOrder({ ...rule, channels: ['tiktok'] }, order()), false);
  assert.equal(ruleMatchesOrder({ ...rule, channels: ['shopee'] }, order()), true);
  assert.equal(ruleMatchesOrder({ ...rule, channels: [] }, order({ sale_channel: 1 })), true);
});

test('customerOfOrder fallback raw_data 2 dạng', () => {
  assert.deepEqual(
    customerOfOrder({ raw_data: { data: { shippingAddress: { name: 'A', mobile: '0901' } } } }),
    { name: 'A', phone: '0901' });
  assert.deepEqual(
    customerOfOrder({ raw_data: JSON.stringify({ shippingAddress: { name: 'B', mobile: '0902' } }) }),
    { name: 'B', phone: '0902' });
});

test('match gom nhóm, đơn trùng ID 1 lần, 1 đơn nhiều rule đủ note', () => {
  const orders = [order(), order(), order({ id: 2 })];
  const rules = [
    { id: 'r1', phone: '0901234567', note: 'Gọi trước', enabled: true },
    { id: 'r2', customer_name: 'Nguyen Van A', note: 'Không COD', enabled: true },
    { id: 'r3', phone: '0999999999', note: 'không khớp', enabled: true },
  ];
  const groups = matchPrintCustomerAlerts(orders, rules);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].orders.map((o) => o.id), [1, 2]);
  assert.deepEqual(notesByOrderId(groups).get('1'), ['Gọi trước', 'Không COD']);
  const msg = formatPrintAlertMessage(groups);
  assert.match(msg, /Nguyễn Văn A — Gọi trước \(2 đơn\)/);
  assert.match(msg, /mã sàn SP1/);
});

test('format cap 20 đơn/nhóm và ghi còn bao nhiêu', () => {
  const orders = Array.from({ length: 25 }, (_, i) => order({ id: i + 1 }));
  const groups = matchPrintCustomerAlerts(orders, [{ phone: '0901234567', note: 'x' }]);
  assert.match(formatPrintAlertMessage(groups), /còn 5 đơn nữa/);
});

test('validate + payload + trùng rule', () => {
  assert.match(validateAlertRuleInput({ note: 'x' }), /ít nhất/);
  assert.match(validateAlertRuleInput({ phone: '0901', note: 'x' }), /SĐT/);
  assert.match(validateAlertRuleInput({ phone: '0901234567' }), /nội dung/);
  assert.equal(validateAlertRuleInput({ phone: '+84901234567', note: 'x' }), '');
  const payload = alertRulePayload({ customer_name: ' Nguyễn Văn A ', phone: '+84 901234567', note: ' x ' }, 'a@b.c');
  assert.equal(payload.normalized_name, 'nguyen van a');
  assert.equal(payload.normalized_phone, '0901234567');
  assert.deepEqual(payload.channels, ['all']);
  const existing = [{ id: 'r1', ...payload }];
  assert.equal(findDuplicateRule(existing, payload)?.id, 'r1');
  assert.equal(findDuplicateRule(existing, payload, 'r1'), null);
  assert.equal(findDuplicateRule(existing, { ...payload, note: 'khác' }), null);
});

test('manifest: nhãn nhiều trang + đơn lỗi không lệch trang sau', () => {
  const m = buildPageManifest([
    { orderId: 1, ok: true, pageCount: 2 },
    { orderId: 2, ok: false, error: 'fetch lỗi' },
    { orderId: 3, ok: true, pageCount: 1 },
  ]);
  assert.deepEqual(m.pages, [
    { orderId: '1', pageIndex: 0 }, { orderId: '1', pageIndex: 1 }, { orderId: '3', pageIndex: 2 },
  ]);
  assert.deepEqual(m.orderIds, ['1', '3']);
  assert.equal(m.failures[0].orderId, '2');
  assert.equal(manifestMatchesPageCount(m, 3), true);
  assert.equal(manifestMatchesPageCount(m, 2), false);
});

test('overlay cfg mặc định dải đáy, clamp trong trang', () => {
  const cfg = resolveOverlayCfg(null, 'shopee', 297, 420);
  assert.equal(cfg.fontSize, 14);
  assert.ok(cfg.yTop + cfg.boxHeight <= 420);
  assert.ok(cfg.x + cfg.width <= 297);
  const custom = resolveOverlayCfg({ shopee: { x: 9999, yTop: -5, fontSize: 99 } }, 'shopee', 297, 420);
  assert.ok(custom.x + custom.width <= 297);
  assert.equal(custom.fontSize, 20);
  assert.ok(custom.yTop >= 4);
});


test('mẫu *cụm*: chứa/bắt đầu/kết thúc cho tên và SĐT', () => {
  assert.equal(ruleMatchesOrder({ customer_name: '*Văn*', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ customer_name: '*nguyen*', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ customer_name: 'Nguyễn*', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ customer_name: '*Văn A', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ customer_name: '*Trần*', note: 'x' }, order()), false);
  assert.equal(ruleMatchesOrder({ phone: '*2345*', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ phone: '0901*', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ phone: '*4567', note: 'x' }, order()), true);
  assert.equal(ruleMatchesOrder({ phone: '*9999*', note: 'x' }, order()), false);
  const payload = alertRulePayload({ customer_name: '*Nguyễn*', phone: '*0901*', note: 'x', action: 'note' });
  assert.equal(payload.normalized_name, '*nguyen*');
  assert.equal(payload.normalized_phone, '*0901*');
  assert.equal(payload.action, 'note');
  assert.equal(validateAlertRuleInput({ customer_name: '*Nguyễn*', note: 'x', action: 'remind' }), '');
});

test('hành động: nhắc chỉ popup, ghi chú chỉ overlay, mặc định cả hai', () => {
  const groups = matchPrintCustomerAlerts([order()], [
    { phone: '0901234567', note: 'Chỉ nhắc', action: 'remind' },
    { phone: '0901234567', note: 'Chỉ ghi chú', action: 'note' },
    { phone: '0901234567', note: 'Cả hai' },
  ]);
  assert.deepEqual(notesByOrderId(groups).get('1'), ['Chỉ ghi chú', 'Cả hai']);
  const msg = formatPrintAlertMessage(groups);
  assert.match(msg, /Chỉ nhắc/);
  assert.doesNotMatch(msg, /Chỉ ghi chú/);
  assert.match(msg, /Cả hai/);
  assert.equal(ruleReminds({ action: 'note' }), false);
  assert.equal(ruleInsertsNote({ action: 'remind' }), false);
});

test('chèn bill: cố định riêng, trích sau # theo mẫu, không có # thì bỏ', () => {
  assert.equal(extractBillNoteValue('HPW #4435', '#'), '4435');
  assert.equal(extractBillNoteValue('địa chỉ\n#4435, China', '#'), '4435');
  assert.equal(extractBillNoteValue('HPW không mã', '#'), '');
  const groups = matchPrintCustomerAlerts([
    order({ description: 'HPW #4435' }),
    order({ id: 2, description: 'HPW' }),
  ], [
    { phone: '0901234567', note: 'Nhắc riêng', action: 'both', bill_note_mode: 'fixed', bill_note_text: 'Cố định lên bill' },
    { phone: '0901234567', note: 'x', action: 'note', bill_note_mode: 'extract', bill_note_marker: '#', bill_note_template: 'HPW #{value}' },
  ]);
  assert.deepEqual(notesByOrderId(groups).get('1'), ['Cố định lên bill', 'HPW #4435']);
  assert.deepEqual(notesByOrderId(groups).get('2'), ['Cố định lên bill']);
  assert.equal(resolveBillNote({ action: 'note', bill_note_mode: 'extract', bill_note_marker: '#', bill_note_template: '{value}' }, { description: 'HPW #4435' }), '4435');
  assert.equal(validateAlertRuleInput({ phone: '0901234567', action: 'note', bill_note_mode: 'extract', bill_note_marker: '#', bill_note_template: 'HPW' }), 'Mẫu chèn bill cần chứa {value}, ví dụ HPW #{value}.');
  const payload = alertRulePayload({ phone: '0901234567', action: 'note', bill_note_mode: 'extract', bill_note_marker: '#', bill_note_template: '{value}' });
  assert.equal(payload.bill_note_mode, 'extract');
  assert.match(payload.note, /Chèn bill/);
});


test('HTML ghi chú an toàn + style khung !', () => {
  const dirty = '<div onclick="x()"><script>alert(1)</script><strong style="color:#dc2626;font-size:22px;background:url(x)">!</strong><span>{note}</span><img src=x onerror=alert(1)></div>';
  const clean = sanitizeBillNoteHtml(dirty);
  assert.doesNotMatch(clean, /script|onclick|onerror|img|url\(/i);
  assert.match(clean, /color:#dc2626/);
  const rule = { action: 'note', bill_note_mode: 'extract', bill_note_marker: '#', bill_note_template: 'HPW #{value}', bill_note_html: dirty, bill_note_style: { borderColor: 'red', fontSize: 99, icon: '!!' } };
  const html = renderBillNoteHtml(rule, { description: 'HPW #4435<' });
  assert.match(html, /HPW #4435&lt;/);
  assert.equal(normalizeBillNoteStyle(rule.bill_note_style).borderColor, '#dc2626');
  assert.equal(normalizeBillNoteStyle(rule.bill_note_style).fontSize, 28);
  const groups = matchPrintCustomerAlerts([order({ description: 'HPW #4435' })], [{ phone: '0901234567', ...rule }]);
  assert.equal(billNotesByOrderId(groups).get('1')[0].style.icon, '!!');
  const payload = alertRulePayload({ phone: '0901234567', ...rule });
  assert.doesNotMatch(payload.bill_note_html, /script|onclick/i);
  assert.equal(payload.bill_note_style.fontSize, 28);
});

test('vị trí khung ghi chú theo rule từng mặt in', () => {
  const pos = normalizeBillNotePosition({ bill: { x: 20, yTop: 100, width: 200 }, shopee: { x: 999, yTop: -5, width: 999 } });
  assert.deepEqual(pos.bill, { x: 20, yTop: 100, width: 200 });
  assert.equal(pos.shopee.x + pos.shopee.width <= 283, true);
  assert.equal(pos.shopee.yTop, 0);
  assert.equal(billNotePositionOfRule({}), null);
  assert.deepEqual(resolveBillNotePosition({ bill_note_position: pos }, 'bill', 594, 840), { x: 40, yTop: 200, width: 400 });
  const payload = alertRulePayload({ phone: '0901234567', action: 'note', bill_note_text: 'X', bill_note_position: pos });
  assert.deepEqual(payload.bill_note_position.bill, { x: 20, yTop: 100, width: 200 });
  const groups = matchPrintCustomerAlerts([order({})], [{ phone: '0901234567', action: 'note', bill_note_text: 'X', bill_note_position: pos }]);
  assert.deepEqual(billNotesByOrderId(groups).get('1')[0].position.bill, { x: 20, yTop: 100, width: 200 });
  // K80 rộng 227pt: vị trí riêng, Y tuyệt đối không co theo chiều dài bill.
  const k80 = normalizeBillNotePosition({ k80: { x: 8, yTop: 300, width: 211 } });
  assert.deepEqual(k80.k80, { x: 8, yTop: 300, width: 211 });
  assert.deepEqual(resolveBillNotePosition({ bill_note_position: k80 }, 'k80', 227, 900), { x: 8, yTop: 300, width: 211 });
  assert.deepEqual(resolveBillNotePosition({ bill_note_position: k80 }, 'k80', 227, 340), { x: 8, yTop: 300, width: 211 });
});

test('HPW kênh API thuộc Admin/ngoài sàn, rule "HPW" chứa cụm', () => {
  const hpw = order({ id: '910179956', sale_channel: 10, customer_name: 'HPW - Nước Ngoài', customer_phone: '0919001656', description: 'Zen\n#4422' });
  const rules = [
    { customer_name: '"HPW"', normalized_name: 'hpw', channels: ['admin'], action: 'note', bill_note_mode: 'extract', bill_note_marker: '#', bill_note_template: '{value}' },
    { customer_name: '*nước ngoài*', channels: ['admin'], action: 'note', bill_note_mode: 'fixed', bill_note_text: 'ĐƠN NƯỚC NGOÀI' },
  ];
  const groups = matchPrintCustomerAlerts([hpw], rules);
  assert.equal(groups.length, 2);
  assert.deepEqual(notesByOrderId(groups).get('910179956'), ['4422', 'ĐƠN NƯỚC NGOÀI']);
});
