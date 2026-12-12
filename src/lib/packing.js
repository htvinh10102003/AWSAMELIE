// Logic đóng gói đơn hàng (trang /packing-orders) — hàm thuần, test được
// bằng node (~/workspace/test-packing.cjs).
//
// Trạng thái đơn Nhanh (khớp STATUS_NAMES trong InventoryReport.jsx):
//   Đóng được: 54 Đơn mới, 55 Đang xác nhận, 56 Đã xác nhận,
//     57 Chờ khách xác nhận, 42 Đang đóng gói (đóng tiếp).
//   Hủy: 58 Hãng vận chuyển hủy đơn, 63 Khách hủy, 64 Hệ thống hủy.
//   Đã đóng: 40 Đã đóng gói, 43 Chờ thu gom, 59 Đang chuyển,
//     60 Thành công, 61 Thất bại, 71 Đang chuyển hoàn,
//     72 Đã chuyển hoàn, 74 Xác nhận hoàn.
//   Lỗi trạng thái: 68 Hết hàng, 73 Đổi kho xuất hàng + mã không biết.
export const ORDER_STATUS_NAMES = {
  '40': 'Đã đóng gói', '42': 'Đang đóng gói', '43': 'Chờ thu gom',
  '54': 'Đơn mới', '55': 'Đang xác nhận', '56': 'Đã xác nhận', '57': 'Chờ khách xác nhận',
  '58': 'Hãng vận chuyển hủy đơn', '59': 'Đang chuyển', '60': 'Thành công', '61': 'Thất bại',
  '63': 'Khách hủy', '64': 'Hệ thống hủy', '68': 'Hết hàng',
  '71': 'Đang chuyển hoàn', '72': 'Đã chuyển hoàn', '73': 'Đổi kho xuất hàng', '74': 'Xác nhận hoàn',
};

export function orderStatusName(code) {
  return ORDER_STATUS_NAMES[String(code)] ?? `Mã ${code}`;
}

const PACKABLE = new Set([54, 55, 56, 57, 42]);
const CANCELLED = new Set([58, 63, 64]);
const PACKED = new Set([40, 43, 59, 60, 61, 71, 72, 74]);

// 'packable' | 'cancelled' | 'packed' | 'error'
export function classifyOrderStatus(status) {
  const s = Number(status);
  if (PACKABLE.has(s)) return 'packable';
  if (CANCELLED.has(s)) return 'cancelled';
  if (PACKED.has(s)) return 'packed';
  return 'error';
}

// Chuẩn hóa mã quét/nhập vào: cắt khoảng trắng, bỏ khoảng trắng giữa,
// viết hoa. QR trên tem đôi khi là URL chứa mã — lấy param
// code/carrier_code/tracking, không có thì lấy đoạn cuối của path
// (cùng cách extractCarrierCode trong Mobile.jsx).
export function normalizeScannedCode(raw) {
  const t = String(raw || '').trim();
  if (!t) return '';
  if (/^https?:\/\//i.test(t)) {
    try {
      const url = new URL(t);
      const code = url.searchParams.get('code') || url.searchParams.get('carrier_code') || url.searchParams.get('tracking');
      if (code) return code.trim().replace(/\s+/g, '').toUpperCase();
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length) return decodeURIComponent(parts[parts.length - 1]).trim().replace(/\s+/g, '').toUpperCase();
    } catch (e) { /* không phải URL hợp lệ — rơi xuống xử lý thường */ }
  }
  return t.replace(/\s+/g, '').toUpperCase();
}

// Gộp các dòng order_products trùng product_id thành 1 dòng (cộng số
// lượng). Đầu vào: [{product_id, product_code, product_name, quantity}].
// Đầu ra: [{productId, productCode, productName, quantity}] — quantity số.
export function mergeOrderLines(rows) {
  const byId = new Map();
  for (const r of rows || []) {
    const productId = String(r.product_id ?? '');
    const qty = Number(r.quantity) || 0;
    if (!productId || qty <= 0) continue;
    const cur = byId.get(productId);
    if (cur) cur.quantity += qty;
    else byId.set(productId, {
      productId,
      productCode: r.product_code || '',
      productName: r.product_name || '',
      quantity: qty,
    });
  }
  return [...byId.values()];
}

// Quét 1 barcode sản phẩm (đã tra ra productId). scanned = {productId: n}.
// Trả {ok, reason, scanned, complete}: reason 'ok' | 'wrong' (sản phẩm
// không có trong đơn) | 'over' (đã đủ số lượng, quét thừa). Không sửa
// scanned gốc — trả bản mới khi ok.
export function applyProductScan(lines, scanned, productId) {
  const line = (lines || []).find((l) => l.productId === String(productId));
  if (!line) return { ok: false, reason: 'wrong', scanned, complete: false };
  const cur = scanned[line.productId] || 0;
  if (cur >= line.quantity) return { ok: false, reason: 'over', scanned, complete: false };
  const next = { ...scanned, [line.productId]: cur + 1 };
  return { ok: true, reason: 'ok', scanned: next, complete: isPackComplete(lines, next) };
}

export function isPackComplete(lines, scanned) {
  if (!lines || lines.length === 0) return false;
  return lines.every((l) => (scanned[l.productId] || 0) >= l.quantity);
}

export function packProgress(lines, scanned) {
  let needed = 0;
  let done = 0;
  for (const l of lines || []) {
    needed += l.quantity;
    done += Math.min(scanned[l.productId] || 0, l.quantity);
  }
  return { done, needed };
}
