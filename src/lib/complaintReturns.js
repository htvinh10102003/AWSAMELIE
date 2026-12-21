export const RETURN_SELECT = [
  'return_id',
  'platform_id',
  'platform_name',
  'shop_id',
  'return_type',
  'original_ecom_order_id',
  'return_tracking_number',
  'reason_name',
  'amount',
  'ecom_status_id',
  'ecom_status_name',
  'nhanh_status_id',
  'nhanh_status_name',
  'return_created_at',
  'return_updated_at',
  'products',
].join(',');

const NHANH_STATUS_NAMES = {
  1: 'Đã hoàn tiền',
  2: 'Đang xử lý',
  3: 'Đã hủy yêu cầu',
  4: 'Đang khiếu nại',
  5: 'Đang hoàn tiền',
};

const RETURN_TYPE_NAMES = {
  1: 'Hoàn tiền ngay',
  2: 'Trả hàng và hoàn tiền',
  3: 'Đổi mới',
};

export function normalizeReturnCode(value) {
  return String(value || '').trim().replace(/[\s,]+/g, '').toUpperCase();
}

export function escapePostgrestLike(value) {
  return String(value || '').replace(/[\\%_,()]/g, (char) => `\\${char}`);
}

export function returnCodeOf(row = {}) {
  return normalizeReturnCode(row.return_tracking_number || row.return_id);
}

export function returnProducts(row = {}) {
  const products = Array.isArray(row.products) ? row.products : [];
  return products.map((product, index) => ({
    key: `${product?.sku || product?.product_code || product?.name || product?.product_name || 'product'}-${index}`,
    name: String(product?.name || product?.product_name || product?.sku || product?.product_code || 'Sản phẩm chưa rõ'),
    sku: String(product?.sku || product?.product_code || ''),
    quantity: Math.max(1, Number(product?.quantity) || 1),
    price: product?.price === null || product?.price === undefined ? null : Number(product.price),
  }));
}

export function complaintProducts(item = {}) {
  const own = Array.isArray(item.products) ? item.products : [];
  if (own.length) {
    return own.map((product, index) => ({
      key: `${product?.product_code || product?.sku || product?.product_name || product?.name || 'product'}-${index}`,
      name: String(product?.product_name || product?.name || product?.product_code || product?.sku || 'Sản phẩm chưa rõ'),
      sku: String(product?.product_code || product?.sku || ''),
      quantity: Math.max(1, Number(product?.quantity) || 1),
      price: product?.price === null || product?.price === undefined ? null : Number(product.price),
    }));
  }
  return returnProducts(item.returnOrder || {});
}

export function returnStatusLabel(row = {}) {
  return row.nhanh_status_name || NHANH_STATUS_NAMES[row.nhanh_status_id] || row.ecom_status_name || 'Chưa rõ trạng thái';
}

export function returnTypeLabel(row = {}) {
  return RETURN_TYPE_NAMES[row.return_type] || '';
}

export function formatVnd(value) {
  if (value === null || value === undefined || value === '' || Number.isNaN(Number(value))) return '—';
  return `${new Intl.NumberFormat('vi-VN').format(Number(value))}đ`;
}

export function dedupeReturnRows(rows = []) {
  const seen = new Map();
  for (const row of rows || []) {
    if (!row) continue;
    const key = String(row.return_id || `${returnCodeOf(row)}|${row.original_ecom_order_id || ''}|${row.return_updated_at || ''}`);
    if (!seen.has(key)) seen.set(key, row);
  }
  return [...seen.values()].sort((a, b) => {
    const codeA = returnCodeOf(a);
    const codeB = returnCodeOf(b);
    const queryExact = 0;
    void queryExact;
    return String(b.return_updated_at || '').localeCompare(String(a.return_updated_at || '')) || codeA.localeCompare(codeB);
  });
}

export function classifyReturnMatches(rows = [], code = '') {
  const normalized = normalizeReturnCode(code);
  const exact = dedupeReturnRows(rows).filter((row) => (
    normalizeReturnCode(row.return_tracking_number) === normalized
    || normalizeReturnCode(row.return_id) === normalized
  ));
  return {
    exact,
    state: exact.length === 0 ? 'not-found' : exact.length === 1 ? 'linked' : 'duplicate',
  };
}

export function enrichComplaintsWithReturns(complaints = [], returnRows = []) {
  const byCode = new Map();
  for (const row of dedupeReturnRows(returnRows)) {
    for (const rawCode of [row.return_tracking_number, row.return_id]) {
      const code = normalizeReturnCode(rawCode);
      if (!code) continue;
      if (!byCode.has(code)) byCode.set(code, []);
      if (!byCode.get(code).some((item) => String(item.return_id) === String(row.return_id))) {
        byCode.get(code).push(row);
      }
    }
  }

  return (complaints || []).map((item) => {
    const matches = byCode.get(normalizeReturnCode(item.hvc_code)) || [];
    return {
      ...item,
      returnMatches: matches,
      returnOrder: matches.length === 1 ? matches[0] : null,
      returnLinkState: matches.length === 0 ? 'not-found' : matches.length === 1 ? 'linked' : 'duplicate',
    };
  });
}

export function productsToComplaintSelection(row = {}) {
  return returnProducts(row).map((product) => ({
    product_code: product.sku || product.name,
    product_name: product.name,
    quantity: product.quantity,
    price: product.price,
  }));
}
