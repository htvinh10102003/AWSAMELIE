// ============================================================================
// MA VUNG (ZONE) CUA NETPOST — dung cho API POST /Home/TinhGia.
//   DEST_ZONE / ORIGIN_ZONE la ma so tinh cua Netpost (khong phai ma
//   hanh chinh Viet Nam).
//
// XAC MINH: moi ma duoi day deu do API TinhGia tra ve truc tiep qua truong
//   DEST_ZONE_NAME (goi POST voi DEST_ZONE = ma, doc ten tinh API echo lai).
//   Da xac minh 63/63 tinh ngay 2026-12-08 (quet 10-72, roi 1-9 va 73-130).
//   CHU Y: thu tu hien thi trong dropdown cua trang netpost.vn KHONG phai
//   thu tu ma — doan ma theo thu tu dropdown la SAI (vd 11 la Vinh Phuc,
//   khong phai Ho Chi Minh). Khi chua co ma vung cua tinh dich thi trang
//   bo qua API va tinh theo bang gia trong src/lib/netpostRates.js.
//   Ngoai ra API con co ma 'HX' (huyen/xa): 101 = Ha Noi HX, 111 =
//   Vinh Phuc HX — hien KHONG dung vi co isDiHuyenxa da ap +30%.
//
// CHINH TA: key dung ten CHUAN trong NETPOST_ZONES (vd 'Bac Kan',
//   'Thanh Hoa', 'Hue'); API Netpost viet khac ('Bac Can', 'Thanh Hoá',
//   'Thua Thien - Hue') nhung cung mot tinh.
// ============================================================================

export const NETPOST_ZONE_IDS = {
  'Hà Nội': 10,
  'Vĩnh Phúc': 11,
  'Hòa Bình': 13,
  'Bắc Ninh': 16,
  'Bắc Kạn': 17,
  'Lào Cai': 19,
  'Lạng Sơn': 20,
  'Bắc Giang': 21,
  'Cao Bằng': 22,
  'Thái Nguyên': 23,
  'Phú Thọ': 24,
  'Tuyên Quang': 25,
  'Yên Bái': 26,
  'Sơn La': 27,
  'Lai Châu': 28,
  'Hà Giang': 29,
  'Hà Nam': 30,
  'Nam Định': 32,
  'Thái Bình': 33,
  'Hải Dương': 34,
  'Hải Phòng': 35,
  'Quảng Ninh': 36,
  'Điện Biên': 38,
  'Hưng Yên': 39,
  'Ninh Bình': 40,
  'Thanh Hóa': 41,
  'Nghệ An': 42,
  'Hà Tĩnh': 43,
  'Quảng Bình': 45,
  'Quảng Trị': 46,
  'Huế': 47,
  'Quảng Nam': 51,
  'Quảng Ngãi': 52,
  'Bình Định': 53,
  'Gia Lai': 54,
  'Đắk Lắk': 55,
  'Phú Yên': 56,
  'Khánh Hòa': 57,
  'Kon Tum': 58,
  'Đà Nẵng': 59,
  'Lâm Đồng': 61,
  'Bình Thuận': 62,
  'Ninh Thuận': 63,
  'Hồ Chí Minh': 70,
  'Đồng Nai': 71,
  'Bình Dương': 72,
  'Tây Ninh': 73,
  'Vũng Tàu': 74,
  'Bình Phước': 77,
  'Long An': 81,
  'Tiền Giang': 82,
  'Bến Tre': 83,
  'Đắk Nông': 84,
  'Trà Vinh': 90,
  'Vĩnh Long': 91,
  'Cần Thơ': 92,
  'Đồng Tháp': 93,
  'An Giang': 94,
  'Kiên Giang': 95,
  'Cà Mau': 96,
  'Sóc Trăng': 97,
  'Hậu Giang': 98,
  'Bạc Liêu': 99,
};

export const NETPOST_ORIGIN_ZONE = 10;

export function getNetpostZoneId(province) {
  if (!province) return null;
  const id = NETPOST_ZONE_IDS[province];
  return typeof id === 'number' ? id : null;
}
