// Cài đặt Tết — đọc từ system_configs, chỉnh trong Admin (chỉ Owner).
// Mùng 1 Tết (tet_date, YYYY-MM-DD) quyết định mốc đếm ngược; năm +
// can chi chỉ là nhãn hiển thị. Sang năm mới Owner chỉ đổi 3 giá trị
// này trong Admin, không cần sửa giao diện hay code nữa.
// Mặc định: Tết Đinh Mùi 2027, mùng 1 thứ Bảy 6/2/2027.
export const TET_DEFAULTS = { date: '2027-02-06', yearLabel: '2027', canChi: 'Đinh Mùi' };

const VI_WEEKDAYS = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];

function parseTetDate(tetDate) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(tetDate || '').trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y, mo, d };
}

// Mốc đếm ngược: 00:00 giờ VN ngày mùng 1 = 17:00 UTC ngày hôm trước.
// Tính bằng UTC để không phụ thuộc múi giờ máy (app cấm Intl timeZone).
export function tetTargetMs(tetDate) {
  const p = parseTetDate(tetDate) || parseTetDate(TET_DEFAULTS.date);
  return Date.UTC(p.y, p.mo - 1, p.d - 1, 17, 0, 0);
}

// Thứ của ngày mùng 1 ở giờ VN: 00:00 UTC = 07:00 VN cùng ngày nên
// cùng thứ với ngày mùng 1.
export function tetWeekdayLabel(tetDate) {
  const p = parseTetDate(tetDate) || parseTetDate(TET_DEFAULTS.date);
  return VI_WEEKDAYS[new Date(Date.UTC(p.y, p.mo - 1, p.d)).getUTCDay()];
}

// 'Mùng 1 Tết Đinh Mùi · Thứ Bảy 6/2/2027'
export function tetDateLabel(tetDate, canChi) {
  const p = parseTetDate(tetDate) || parseTetDate(TET_DEFAULTS.date);
  const cc = String(canChi || '').trim() || TET_DEFAULTS.canChi;
  return `Mùng 1 Tết ${cc} · ${tetWeekdayLabel(tetDate)} ${p.d}/${p.mo}/${p.y}`;
}

// Chuẩn hoá giá trị đọc từ DB: thiếu/sai thì về mặc định từng trường.
export function normalizeTetConfig(values) {
  const v = values || {};
  const date = parseTetDate(v.date) ? String(v.date).trim() : TET_DEFAULTS.date;
  const yearLabel = String(v.yearLabel || '').trim() || TET_DEFAULTS.yearLabel;
  const canChi = String(v.canChi || '').trim() || TET_DEFAULTS.canChi;
  return { date, yearLabel, canChi };
}
