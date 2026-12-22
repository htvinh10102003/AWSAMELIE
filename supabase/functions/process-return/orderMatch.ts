// Guard cho Nhanh order/list theo mã đơn (22/12/2026).
//
// Nhanh order/list KHÔNG có filters.id — trường đúng là filters.ids
// (mảng). Gửi filters { id } khiến Nhanh bỏ qua lọc và trả đơn mới
// nhất; lấy data[0] không kiểm tra mã từng kết luận sai trạng thái
// 71/74 và sai sản phẩm/khách của đơn hoàn. Vì vậy: luôn gửi
// filters.ids và chỉ dùng dòng có info.id khớp đúng mã yêu cầu.
//
// File này tách riêng để unit-test không cần Deno.serve/Supabase/Nhanh;
// bản sao tương tự nằm ở nhanh-order-actions/orderMatch.ts (mỗi edge
// function bundle độc lập, không import chéo thư mục).

/** Body gọi Nhanh order/list lấy đúng 1 đơn theo mã số. */
export function nhanhOrderListByIdBody(numericId: number) {
  return { filters: { ids: [numericId] }, paginator: { size: 1 } };
}

/**
 * Chọn dòng đơn khớp đúng mã yêu cầu trong mảng data của Nhanh.
 * Trả null khi: data không phải mảng/rỗng, mã yêu cầu không hợp lệ,
 * không dòng nào khớp (Nhanh trả đơn khác), hoặc có từ 2 dòng cùng
 * khớp (mơ hồ, không đoán). Caller coi null như không gọi được Nhanh:
 * giữ trạng thái local, không dùng dữ liệu của đơn khác.
 */
export function pickExactNhanhOrder(data: unknown, numericId: number): any | null {
  if (!Array.isArray(data) || !Number.isSafeInteger(numericId) || numericId <= 0) return null;
  const exact = data.filter((order: any) => {
    const raw = order?.info?.id ?? order?.id;
    if (raw === null || raw === undefined || String(raw).trim() === '') return false;
    return Number(raw) === numericId;
  });
  return exact.length === 1 ? exact[0] : null;
}
