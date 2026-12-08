// ============================================================================
// MA VUNG (ZONE) CUA NETPOST — dung cho API POST /Home/TinhGia.
//   DEST_ZONE / ORIGIN_ZONE la ma so tinh cua Netpost (khong phai ma
//   hanh chinh Viet Nam). Da biet: Ha Noi = 10 — lay tu trang tra cuu
//   netpost.vn (o input an cboTinhDi_VI co value="10").
//
// TODO: dien du ma vung cac tinh khac sau khi doc danh sach tinh tren
//   trang tra cuu Netpost bang trinh duyet (dang cho ket qua). KHONG BIA
//   ma vung — khi chua co ma vung cua tinh dich thi trang se bo qua API
//   va tinh theo bang gia trong src/lib/netpostRates.js.
// ============================================================================

export const NETPOST_ZONE_IDS = {
  'Hà Nội': 10,
};

export const NETPOST_ORIGIN_ZONE = 10;

export function getNetpostZoneId(province) {
  if (!province) return null;
  const id = NETPOST_ZONE_IDS[province];
  return typeof id === 'number' ? id : null;
}
