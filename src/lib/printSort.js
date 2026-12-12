// Sắp xếp đơn theo sản phẩm khi in (quyền orders.print_sort_product):
// gom đơn cùng mẫu + mã, trong mẫu gom theo màu, trong màu theo size
// S → M → L → XL; cùng tất cả thì đơn cũ trước. Đơn nhiều sản phẩm
// khác nhau đẩy xuống cuối (Vinh chốt 12/12/2026).
//
// Tên sản phẩm dạng "ACANTHA 790 - Xanh tiffany - L"
// (mẫu + mã - màu - size). Không tách được thì lấy nguyên tên làm mẫu.

const SIZE_RANK = {
  XXXS: 0, XXS: 1, XS: 2, S: 3, M: 4, L: 5, XL: 6, XXL: 7, '2XL': 7,
  XXXL: 8, '3XL': 8, '4XL': 9, '5XL': 10, FREESIZE: 11, FREE: 11,
};

export function parseProductName(name) {
  const parts = String(name || '').split(' - ').map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 3) {
    return { model: parts[0], color: parts.slice(1, -1).join(' - '), size: parts[parts.length - 1] };
  }
  if (parts.length === 2) return { model: parts[0], color: '', size: parts[1] };
  return { model: parts[0] || '', color: '', size: '' };
}

export function sizeRank(size) {
  const key = String(size || '').trim().toUpperCase();
  if (key in SIZE_RANK) return SIZE_RANK[key];
  const num = Number(key);
  if (Number.isFinite(num) && key !== '') return 20 + num; // size số: 35, 36...
  return 99;
}

// Khóa sắp xếp của 1 đơn: [nhóm (0 đơn 1 sản phẩm, 1 đơn nhiều sản
// phẩm/không có sản phẩm), mẫu, màu, hạng size, size, thời gian tạo].
export function orderSortKey(order) {
  const lines = (order?.order_products || []).filter((l) => l && (l.product_name || l.product_id));
  const distinct = new Set(lines.map((l) => String(l.product_id ?? l.product_name)));
  const created = order?.created_at ? new Date(order.created_at).getTime() : 0;
  if (lines.length === 0 || distinct.size > 1) {
    return [1, '', '', 99, '', created];
  }
  const p = parseProductName(lines[0].product_name);
  return [0, p.model.toUpperCase(), p.color.toUpperCase(), sizeRank(p.size), p.size.toUpperCase(), created];
}

export function compareOrdersByProduct(a, b) {
  const ka = orderSortKey(a);
  const kb = orderSortKey(b);
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] < kb[i]) return -1;
    if (ka[i] > kb[i]) return 1;
  }
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

export function sortOrdersByProduct(orders) {
  return [...(orders || [])].sort(compareOrdersByProduct);
}
