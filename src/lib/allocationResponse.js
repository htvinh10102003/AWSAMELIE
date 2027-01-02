// Chuẩn hóa response wms-allocation cho OrderReport.
//
// - Mode full (mặc định, caller cũ): { printable, holding, outOfStock }
//   là mảng object đơn đầy đủ, giữ nguyên.
// - Mode compact (trang Đơn hàng đặc biệt): { mode: 'compact',
//   allocation: { [orderId]: { group, debug_shortItems, printable_date,
//   ...trường tối thiểu } } }. Hàm này dựng lại 3 mảng object gọn để phần
//   còn lại của OrderReport (filter options, lọc tồn/tồn lâu, miss mã vận
//   đơn, badge thiếu hàng) dùng chung một shape như trước.

export function normalizeAllocationResponse(data) {
  if (!data || typeof data !== 'object') {
    return { printable: [], holding: [], outOfStock: [], invalidCount: 0 };
  }
  if (data.mode !== 'compact' || !data.allocation || typeof data.allocation !== 'object') {
    return {
      printable: data.printable || [],
      holding: data.holding || [],
      outOfStock: data.outOfStock || [],
      invalidCount: data.invalidCount || 0,
      total_orders: data.total_orders,
      total_products: data.total_products,
    };
  }

  const groups = { printable: [], holding: [], outOfStock: [] };
  Object.entries(data.allocation).forEach(([id, info]) => {
    const group = info?.group;
    if (!groups[group]) return;
    groups[group].push({
      id,
      status: info.status,
      sale_channel: info.sale_channel,
      carrier_name: info.carrier_name,
      carrier_code: info.carrier_code,
      created_by_name: info.created_by_name,
      depot_id: info.depot_id,
      created_at: info.created_at,
      printed_at: info.printed_at,
      printable_date: info.printable_date || null,
      debug_shortItems: info.debug_shortItems || [],
      // Chỉ cần biết đơn có sản phẩm hay không cho cảnh báo miss webhook;
      // chi tiết sản phẩm của bảng đặc biệt lấy từ query trang riêng.
      order_products: info.has_products ? [{}] : [],
    });
  });

  return {
    ...groups,
    invalidCount: data.invalidCount || 0,
    total_orders: data.total_orders,
    total_products: data.total_products,
  };
}
