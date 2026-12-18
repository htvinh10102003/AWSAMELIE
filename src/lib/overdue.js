// Cảnh báo viền đỏ "cần đi gấp tránh quá hạn" dùng chung cho đối soát
// máy tính (OrderReconciliation.jsx) và điện thoại (Mobile.jsx) — một
// nguồn duy nhất, tránh hai bản sao chép lệch luật nhau (18/12/2026:
// máy tính hiện 35 đơn quá hạn, điện thoại chỉ 14 vì còn luật cũ).
//
// Mốc tính là thời điểm XÁC NHẬN đơn (lần đầu chuyển sang 56/57 trong
// order_histories, trang gọi phải nạp vào order.confirmed_at); thiếu
// lịch sử xác nhận mới dùng ngày tạo đơn (created_at).
//
// Luật theo giờ VN hiện tại, chỉ kênh Shopee (42) và TikTok (48):
// - Buổi sáng (giờ hiện tại < 12h): xác nhận trước hôm nay -> đỏ đứng yên.
// - Buổi chiều (giờ hiện tại >= 12h): xác nhận hôm nay trước 18h -> đỏ
//   đứng yên; xác nhận trước hôm nay -> đỏ NHẤP NHÁY.
// - Chủ nhật không tính: cả ngày chủ nhật không tô đỏ đơn nào; đơn xác
//   nhận chủ nhật sẽ đỏ vào sáng thứ 2 (luật sáng "trước hôm nay" bao
//   hết).
//
// Giờ VN = UTC + 7 bằng cộng tay, KHÔNG dùng Intl timezone (trình duyệt
// của Vinh báo 'Invalid time zone specified' rồi trắng trang nếu dùng).

export const toVnDate = (iso) => {
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  return isNaN(d.getTime()) ? null : d;
};

const warningBase = (order, now) => {
  const ch = String(order?.sale_channel);
  if (ch !== '42' && ch !== '48') return null;
  const confirmed = (order?.confirmed_at || order?.created_at)
    ? toVnDate(order.confirmed_at || order.created_at)
    : null;
  if (!confirmed) return null;
  const nowVn = toVnDate((now ? new Date(now) : new Date()).toISOString());
  if (!nowVn || nowVn.getUTCDay() === 0) return null;
  const startOfToday = Date.UTC(nowVn.getUTCFullYear(), nowVn.getUTCMonth(), nowVn.getUTCDate());
  const sameVnDate = confirmed.getUTCFullYear() === nowVn.getUTCFullYear()
    && confirmed.getUTCMonth() === nowVn.getUTCMonth()
    && confirmed.getUTCDate() === nowVn.getUTCDate();
  return { confirmed, nowVn, startOfToday, sameVnDate };
};

// Đỏ đứng yên: sáng = xác nhận trước hôm nay; chiều = xác nhận hôm nay
// trước 18h.
export const isHandoverWarning = (order, now) => {
  const base = warningBase(order, now);
  if (!base) return false;
  if (base.nowVn.getUTCHours() < 12) return base.confirmed < base.startOfToday;
  return base.sameVnDate && base.confirmed.getUTCHours() < 18;
};

// Đỏ nhấp nháy (chỉ buổi chiều): xác nhận trước hôm nay mà chưa bàn
// giao. Buổi sáng luôn false — lúc đó các đơn này đang đỏ đứng yên.
export const isHandoverWarningBlink = (order, now) => {
  const base = warningBase(order, now);
  if (!base || base.nowVn.getUTCHours() < 12) return false;
  return base.confirmed < base.startOfToday;
};

// Cần đi gấp: đỏ đứng yên HOẶC đỏ nhấp nháy. Dùng cho nút lọc + số đếm.
export const isHandoverWarningAny = (order, now) =>
  isHandoverWarning(order, now) || isHandoverWarningBlink(order, now);
