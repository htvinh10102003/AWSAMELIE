// ============================================================================
// BANG GIA NETPOST — BANG GIA CHUYEN PHAT NHANH TRONG NUOC
// Ap dung tai Ha Noi tu ngay 10/10/2026, chua bao gom phu phi nhien lieu
// 28% va VAT 8%. Nguon: ~/workspace/user/files/
//   B_ng_gi__NETPOST_H__N_I_2026_10-10.pdf (6 trang, da doi chieu tung o).
// File bang 2024 cung thu muc da CU — khong dung gia trong do.
//
// Quy tac chung (trang 6, "Luu y chung"):
//   Tong cuoc = {[(Cuoc chinh + Phu phi vung sau vung xa neu co)
//                x (1 + PPNL)] + DV gia tang + DV dac thu + Thu khac}
//               x (1 + VAT)
//   Phu phi vung sau, vung xa: 30% cuoc chinh.
//   Trong luong quy doi theo loai hinh dich vu.
//
// Lam tron khoi luong (ghi trong bang):
//   - CPN / Express / Hoa toc: tu nac 2kg tro len, phan le lam tron
//     thanh 0,5kg de tinh cuoc.
//   - Tiet kiem / Duong bo: tu nac 2kg tro len, phan le lam tron
//     thanh 1kg de tinh cuoc.
//   - Sieu toc trong ngay: phan le lam tron thanh 0,5kg.
// ============================================================================

export const NETPOST_TABLE_LABEL = 'Bảng giá 10/10/2026';
export const NETPOST_TABLE_APPLY_NOTE = 'Áp dụng tại Hà Nội từ 10/10/2026';
export const NETPOST_FUEL_RATE = 0.28; // Phu phi nhien lieu hien tai
export const NETPOST_VAT_RATE = 0.08; // VAT (API Netpost tra ve 8%)
export const NETPOST_REMOTE_SURCHARGE_RATE = 0.3; // Vung sau/vung xa: 30% cuoc chinh

// Uoc luong theo so luong san pham: can nang trung binh 1 san pham,
// cai trong Admin (system_configs key ben duoi), mac dinh 0,7 kg.
// Trang tra cuu: can nang = so luong x can TB; chi tinh CAN NANG THUC —
// khoi quy doi van tinh theo kich thuoc da nhap, trong luong tinh cuoc
// = max(can thuc, khoi quy doi) nhu cu.
export const NETPOST_AVG_PRODUCT_WEIGHT_KEY = 'netpost_avg_product_weight_kg';
export const NETPOST_DEFAULT_AVG_PRODUCT_WEIGHT_KG = 0.7;

// Can nang thuc (kg) tu so luong san pham, lam tron 2 chu so thap phan.
export function weightFromQuantity(quantity, avgKg) {
  const q = Math.floor(Number(quantity) || 0);
  const avg = parseAvgProductWeight(avgKg);
  if (q <= 0) return 0;
  return Math.round(q * avg * 100) / 100;
}

// Chuan hoa gia tri cai dat can TB 1 san pham: so > 0 moi nhan,
// con lai (thieu / 0 / am / chu) tra ve mac dinh 0,7 kg.
export function parseAvgProductWeight(value) {
  const n = parseFloat(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : NETPOST_DEFAULT_AVG_PRODUCT_WEIGHT_KG;
}

export const NETPOST_ORIGIN = 'Hà Nội';

// ---------------------------------------------------------------------------
// 8 COT VUNG — danh sach tinh moi cot theo dung bang gia.
// Sau sap nhap 2025, bang van dung ten tinh CU; ten moi duoc map qua
// PROVINCE_ALIASES ben duoi. Luu y cac truong hop nhap tinh khac vung:
//   Thai Nguyen (moi) = Thai Nguyen (vung 3) + Bac Kan (vung 4)
//   Hung Yen (moi) = Hung Yen (vung 2) + Thai Binh (vung 3)
//   Lam Dong (moi) = Lam Dong + Dak Nong (vung 8) + Binh Thuan (vung 7)
//   TP. Ho Chi Minh (moi) = HCM (vung 6) + Binh Duong + Ba Ria-Vung Tau (vung 7)
// Khi dia chi ghi ten tinh MOI thi lay vung cua ten do; khi ghi ten tinh CU
// (vd "Bac Kan", "Binh Duong", "Vung Tau") thi lay dung vung cua ten cu.
// ---------------------------------------------------------------------------
export const NETPOST_ZONES = [
  { id: 1, name: 'Nội tỉnh', provinces: ['Hà Nội'] },
  { id: 2, name: 'Hải Phòng, Hải Dương, Hưng Yên', provinces: ['Hải Phòng', 'Hải Dương', 'Hưng Yên'] },
  {
    id: 3, name: 'Bắc Bộ gần',
    provinces: ['Bắc Ninh', 'Bắc Giang', 'Hà Nam', 'Nam Định', 'Ninh Bình', 'Vĩnh Phúc', 'Thái Nguyên', 'Phú Thọ', 'Hòa Bình', 'Thanh Hóa', 'Quảng Ninh', 'Thái Bình'],
  },
  {
    id: 4, name: 'Bắc Bộ xa',
    provinces: ['Cao Bằng', 'Lào Cai', 'Sơn La', 'Điện Biên', 'Lai Châu', 'Hà Giang', 'Lạng Sơn', 'Yên Bái', 'Bắc Kạn', 'Tuyên Quang', 'Nghệ An', 'Hà Tĩnh'],
  },
  { id: 5, name: 'Bắc Trung Bộ', provinces: ['Quảng Bình', 'Quảng Trị', 'Huế', 'Đà Nẵng', 'Quảng Nam'] },
  { id: 6, name: 'Hồ Chí Minh', provinces: ['Hồ Chí Minh'] },
  {
    id: 7, name: 'Nam Bộ',
    provinces: ['Cà Mau', 'Trà Vinh', 'Sóc Trăng', 'Bạc Liêu', 'Vĩnh Long', 'Đồng Tháp', 'An Giang', 'Kiên Giang', 'Hậu Giang', 'Cần Thơ', 'Bình Thuận', 'Bình Phước', 'Long An', 'Tiền Giang', 'Tây Ninh', 'Bến Tre', 'Vũng Tàu', 'Bình Dương', 'Đồng Nai'],
  },
  {
    id: 8, name: 'Tây Nguyên & Nam Trung Bộ',
    provinces: ['Đắk Lắk', 'Khánh Hòa', 'Lâm Đồng', 'Ninh Thuận', 'Đắk Nông', 'Quảng Ngãi', 'Bình Định', 'Phú Yên', 'Kon Tum', 'Gia Lai'],
  },
];

// Alias ten tinh sau sap nhap 2025 / cach goi khac -> ten goc trong bang.
// Khoa da chuan hoa (khong dau, viet thuong); xem normalizeText.
const PROVINCE_ALIASES = {
  'ba ria - vung tau': 'Vũng Tàu',
  'ba ria': 'Vũng Tàu',
  'thanh pho hue': 'Huế',
  'thanh pho ho chi minh': 'Hồ Chí Minh',
  'tp ho chi minh': 'Hồ Chí Minh',
  'tp hcm': 'Hồ Chí Minh',
  'tphcm': 'Hồ Chí Minh',
  'sai gon': 'Hồ Chí Minh',
  'thanh pho ha noi': 'Hà Nội',
  'tp ha noi': 'Hà Nội',
  'thanh pho da nang': 'Đà Nẵng',
  'thanh pho can tho': 'Cần Thơ',
  'thanh pho hai phong': 'Hải Phòng',
};

// ---------------------------------------------------------------------------
// DICH VU — moi hang gia co dung 8 gia tri, theo thu tu 8 cot vung.
// kind 'bracket': nac theo gram + phu them moi 500g khi vuot nac cuoi.
// kind 'tier': gia 1kg dau / 2kg dau + gia moi kg tiep theo theo nac tong.
// kind 'sameday': gia 500g dau + moi 500g tiep; DA BAO GOM PPNL.
// ---------------------------------------------------------------------------
export const NETPOST_SERVICES = [
  {
    id: 'cpn', name: 'Chuyển phát nhanh', shortName: 'CPN', kind: 'bracket',
    divisor: 6000, roundStep: 0.5, roundFromKg: 2,
    brackets: [
      { maxGrams: 50, prices: [8500, 10500, 11000, 11700, 11700, 11700, 12800, 12800] },
      { maxGrams: 100, prices: [10700, 11600, 12800, 13900, 14900, 15000, 17000, 19200] },
      { maxGrams: 250, prices: [13800, 16000, 18000, 19200, 20300, 21400, 24500, 26700] },
      { maxGrams: 500, prices: [17000, 26500, 27500, 28800, 30000, 31000, 34000, 42500] },
      { maxGrams: 1000, prices: [20000, 33000, 37000, 42800, 43500, 45000, 46000, 53500] },
      { maxGrams: 1500, prices: [22000, 42500, 48000, 51000, 53500, 56700, 60000, 67500] },
      { maxGrams: 2000, prices: [25500, 48000, 55500, 60000, 63000, 66300, 70500, 73500] },
    ],
    extraPer500g: [1900, 3600, 4800, 7900, 9600, 10500, 12800, 13900],
    times: ['8h-24h', '18h-24h', '18h-24h', '24h-36h', '24h-48h', '24h-36h', '36h-48h', '36h-48h'],
    remoteTimeExtra: '+24h-48h',
  },
  {
    id: 'express', name: 'Express 16H+', shortName: 'Express', kind: 'bracket',
    divisor: 6000, roundStep: 0.5, roundFromKg: 2,
    brackets: [
      { maxGrams: 2000, prices: [50000, 90000, 100000, 106000, 109000, 112000, 116000, 119000] },
    ],
    extraPer500g: [2700, 4200, 5800, 9000, 10700, 13900, 14400, 15000],
    times: ['Phát sáng 8h-24h', 'Phát sáng N+1 (24h)', 'Phát sáng N+1 (24h)', 'Phát sáng N+1 (24h)', 'Phát N+1 (24h)', 'Phát sáng N+1 (24h)', 'Phát N+1 (24h)', 'Phát sáng N+2 (36h)'],
    remoteTimeExtra: '+24h-48h',
  },
  {
    id: 'hoa-toc', name: 'Phát hẹn giờ, Hỏa tốc', shortName: 'Hỏa tốc', kind: 'bracket',
    divisor: 6000, roundStep: 0.5, roundFromKg: 2,
    brackets: [
      { maxGrams: 50, prices: [37400, 85500, 96300, 117500, 139000, 144000, 149500, 155000] },
      { maxGrams: 100, prices: [42800, 87500, 98400, 128400, 149500, 149500, 155000, 160000] },
      { maxGrams: 250, prices: [44900, 90000, 100500, 139000, 155000, 155000, 160000, 165500] },
      { maxGrams: 500, prices: [47000, 92000, 102700, 144000, 160000, 160000, 165500, 171000] },
      { maxGrams: 1000, prices: [49000, 94000, 104500, 149500, 165500, 165500, 171000, 176500] },
      { maxGrams: 1500, prices: [51000, 95000, 105900, 155000, 171000, 171000, 176500, 181500] },
      { maxGrams: 2000, prices: [53500, 96300, 107000, 160500, 176500, 176500, 181500, 187000] },
    ],
    extraPer500g: [4000, 5500, 7000, 10000, 11500, 14500, 15000, 15500],
    timePickup: 'Từ 8h-17h',
    timeDelivery: ['Thỏa thuận', 'Trước 9h hôm sau', 'Trước 9h hôm sau', 'Trước 10h hôm sau', '18h-24h', 'Trước 9h hôm sau', '24h', '36h'],
    remoteTimeExtra: '+24h-48h',
  },
  {
    id: 'tiet-kiem', name: 'Tiết kiệm 48H+', shortName: 'Tiết kiệm', kind: 'tier',
    divisor: 5000, roundStep: 1, roundFromKg: 2,
    firstKg: [19500, 32500, 32500, 39000, 39000, 39000, 39000, 39000],
    secondKg: [26000, 45500, 45500, 52000, 58500, 58500, 58500, 58500],
    tiers: [
      { maxKg: 20, perKg: [3000, 6300, 7200, 8400, 10000, 12300, 13400, 14700] },
      { maxKg: 50, perKg: [2800, 5500, 6700, 8000, 8700, 11700, 12700, 14400] },
      { maxKg: 200, perKg: [2600, 4300, 5500, 7300, 8300, 11000, 12300, 13700] },
      { maxKg: 1000, perKg: [2400, 4000, 5200, 6500, 8000, 10500, 12100, 12400] },
      { maxKg: Infinity, perKg: [2000, 3500, 4600, 6200, 7600, 10000, 10900, 11600] },
    ],
    times: ['24h-36h', '36h-48h', '36h-48h', '36h-48h', '36h-48h', '36h-48h', '48h-60h', '48h-60h'],
    remoteTimeExtra: '+24h-48h',
  },
  {
    id: 'duong-bo', name: 'Chuyển phát thường - Đường bộ', shortName: 'Đường bộ', kind: 'tier',
    divisor: 3000, roundStep: 1, roundFromKg: 2,
    firstKg: [16000, 26500, 26500, 26500, 32000, 32000, 32000, 32000],
    secondKg: [21400, 31800, 31800, 37400, 43000, 43000, 43000, 43000],
    tiers: [
      { maxKg: 50, perKg: [2600, 3700, 4400, 5200, 5900, 5700, 7000, 7400] },
      { maxKg: 200, perKg: [2400, 3300, 4200, 4800, 5700, 5500, 6300, 7000] },
      { maxKg: 1000, perKg: [2000, 2300, 3000, 3800, 4800, 4400, 5200, 6300] },
      { maxKg: 5000, perKg: [1400, 2000, 2500, 3300, 4200, 3300, 4400, 5500] },
      { maxKg: Infinity, perKg: [900, 1600, 2300, 2500, 3400, 2700, 3800, 4800] },
    ],
    times: ['1,5-2 ngày', '2-3 ngày', '2-3 ngày', '2-3 ngày', '3-4 ngày', '4-5 ngày', '4-5 ngày', '4-5 ngày'],
    remoteTimeExtra: '+48h-60h',
  },
  {
    id: 'sieu-toc', name: 'Siêu tốc trong ngày', shortName: 'Siêu tốc', kind: 'sameday',
    divisor: 6000, roundStep: 0.5, roundFromKg: 0,
    docFirst500g: 200000,
    goodsFirst500g: 250000,
    extraPer500g: 30000,
    fuelIncluded: true, // Bang ghi: "Da bao gom phu phi nhien lieu, chua bao gom VAT"
    onlyZoneId: 6, // Chi HN <-> HCM, giao tan noi noi thanh
    timeHnToHcm: 'Nhận trước 11h30, giao trước 16h cùng ngày',
    timeHcmToHn: 'Nhận trước 11h00, giao trước 16h cùng ngày',
    remoteTimeExtra: null, // Chi ap dung noi thanh — dia chi vung xa thi an
  },
];

// Thu tu hien thi ket qua (khi map tu API ve cung giu thu tu nay).
export const NETPOST_SERVICE_ORDER = ['cpn', 'express', 'hoa-toc', 'tiet-kiem', 'duong-bo', 'sieu-toc'];

export function getNetpostService(serviceId) {
  return NETPOST_SERVICES.find((s) => s.id === serviceId) || null;
}

// Doan ten dich vu TOS do API Netpost tra ve -> serviceId trong bang.
// API tra vd: "Chuyển phát nhanh", "Express". Dich vu nao khong map duoc
// thi tra null — trang van hien dong do voi ten goc, thoi gian '—'.
export function matchApiService(tos) {
  if (!tos) return null;
  const t = normalizeText(String(tos));
  if (t.includes('sieu toc')) return 'sieu-toc';
  if (t.includes('hoa toc') || t.includes('hen gio')) return 'hoa-toc';
  if (t.includes('express')) return 'express';
  if (t.includes('tiet kiem')) return 'tiet-kiem';
  if (t.includes('duong bo') || t.includes('chuyen phat thuong')) return 'duong-bo';
  if (t.includes('chuyen phat nhanh')) return 'cpn';
  return null;
}

// ---------------------------------------------------------------------------
// Chuan hoa chuoi: bo dau, viet thuong, gon khoang trang.
// ---------------------------------------------------------------------------
export function normalizeText(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Khop cum tu dung ranh gioi tu (trach "an" khop trong "lan").
// Tra ve vi tri khop dau tien, -1 neu khong co.
function phraseIndex(normalized, phrase) {
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`).exec(normalized);
  return m ? m.index + m[1].length : -1;
}

function wordMatch(normalized, phrase) {
  return phraseIndex(normalized, phrase) >= 0;
}

// ---------------------------------------------------------------------------
// Nhan tinh tu dia chi tu do. Khop ten tinh DAI NHAT truoc (vd "Bac Kan"
// truoc "Bac", "Quang Ngai" truoc "Quang") de tranh khop nham.
// Tra ve ten tinh co dau (vd "Hồ Chí Minh") hoac null.
// ---------------------------------------------------------------------------
export function parseProvinceFromAddress(address) {
  const norm = normalizeText(address);
  if (!norm) return null;
  const candidates = [];
  for (const zone of NETPOST_ZONES) {
    for (const p of zone.provinces) candidates.push({ norm: normalizeText(p), canonical: p });
  }
  for (const [alias, canonical] of Object.entries(PROVINCE_ALIASES)) {
    candidates.push({ norm: alias, canonical });
  }
  candidates.sort((a, b) => b.norm.length - a.norm.length);
  for (const c of candidates) {
    if (wordMatch(norm, c.norm)) return c.canonical;
  }
  return null;
}

export function getZone(province) {
  if (!province) return null;
  for (const zone of NETPOST_ZONES) {
    if (zone.provinces.includes(province)) return zone.id;
  }
  return null;
}

export function getZoneById(zoneId) {
  return NETPOST_ZONES.find((z) => z.id === zoneId) || null;
}

// ---------------------------------------------------------------------------
// Nhan dien dia chi co phai huyen/xa (vung xa) hay khong.
//   'Xã', 'Huyện', 'Thị trấn', 'Thị xã', 'hải đảo' -> true (vung xa).
//   'Phường', 'Quận', 'Thành phố' -> false (trung tam).
//   Khong nhan ra -> null (mac dinh trung tam, nguoi dung sua tay).
// Thu tu uu tien: dau hieu vung xa truoc — vd "Xa A, Huyen B, TP. Ho Chi
// Minh" (xa thuoc TP.HCM moi sau sap nhap) van la vung xa.
// Luu y: "Xa lo" (duong Xa lo Ha Noi) khong phai "Xa" — loai truoc khi
// khop; "Dao" dung mot minh chi tinh khi dung dau cum dia chi
// (vd "Dao Co To") — tranh "Dao Tan" (ten duong) o giua cum.
// ---------------------------------------------------------------------------
export function detectRemoteFromAddress(address) {
  const raw = normalizeText(address);
  if (!raw) return null;
  const norm = raw.replace(/(^|[^a-z0-9])xa lo([^a-z0-9]|$)/g, ' ');
  const REMOTE_MARKERS = ['xa', 'huyen', 'thi tran', 'thi xa', 'hai dao'];
  for (const m of REMOTE_MARKERS) {
    if (wordMatch(norm, m)) return true;
  }
  // Hai dao: 'Dao' dung mot minh chi tinh khi no dung DAU mot cum dia chi
  // (vd "Dao Co To, Quang Ninh") — tranh "Dao Tan" (ten duong) o giua cum.
  for (const seg of norm.split(',')) {
    const s = seg.trim();
    if (s === 'dao' || s.startsWith('dao ')) return true;
  }
  const CENTER_MARKERS = ['phuong', 'quan', 'thanh pho'];
  for (const m of CENTER_MARKERS) {
    if (wordMatch(norm, m)) return false;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Trong luong tinh cuoc = max(can thuc, dai x rong x cao / he so), roi
// lam tron theo quy tac cua dich vu.
// dims: { length, width, height } don vi cm (tuy chon).
// Tra ve { actualKg, volumetricKg, chargeableKg }.
// ---------------------------------------------------------------------------
export function chargeableWeight(serviceId, actualKg, dims) {
  const service = getNetpostService(serviceId);
  const actual = Number(actualKg) || 0;
  let volumetric = 0;
  if (dims && Number(dims.length) > 0 && Number(dims.width) > 0 && Number(dims.height) > 0) {
    volumetric = (Number(dims.length) * Number(dims.width) * Number(dims.height)) / (service ? service.divisor : 6000);
  }
  let chargeable = Math.max(actual, volumetric);
  if (service && service.roundStep > 0 && chargeable > service.roundFromKg) {
    chargeable = Math.ceil(chargeable / service.roundStep - 1e-9) * service.roundStep;
  }
  // Lam tron so thuc tranh 2.5000000001
  chargeable = Math.round(chargeable * 1000) / 1000;
  return { actualKg: actual, volumetricKg: Math.round(volumetric * 1000) / 1000, chargeableKg: chargeable };
}

function basePrice(service, zoneIdx, kg, opts = {}) {
  const zi = zoneIdx - 1;
  if (service.kind === 'bracket') {
    const grams = kg * 1000;
    const hit = service.brackets.find((b) => grams <= b.maxGrams);
    if (hit) return hit.prices[zi];
    const last = service.brackets[service.brackets.length - 1];
    const steps = Math.round((kg - last.maxGrams / 1000) / 0.5);
    return last.prices[zi] + steps * service.extraPer500g[zi];
  }
  if (service.kind === 'tier') {
    if (kg <= 1) return service.firstKg[zi];
    if (kg <= 2) return service.secondKg[zi];
    const tier = service.tiers.find((t) => kg <= t.maxKg) || service.tiers[service.tiers.length - 1];
    return service.secondKg[zi] + (kg - 2) * tier.perKg[zi];
  }
  // sameday
  const first = opts.sameDayType === 'doc' ? service.docFirst500g : service.goodsFirst500g;
  if (kg <= 0.5) return first;
  return first + Math.round((kg - 0.5) / 0.5) * service.extraPer500g;
}

function serviceTimeText(service, zoneId, originZoneId = 10) {
  if (service.kind === 'sameday') {
    return originZoneId === 6 ? service.timeHcmToHn : service.timeHnToHcm;
  }
  if (service.id === 'hoa-toc') {
    return `Nhận ${service.timePickup} · Giao ${service.timeDelivery[zoneId - 1]}`;
  }
  return service.times ? service.times[zoneId - 1] : '';
}

// ---------------------------------------------------------------------------
// Tinh cuoc 1 dich vu theo bang.
// addons: tong phi DV gia tang (COD + khai gia...) — chua VAT, cong vao
// TRUOC khi nhan VAT theo cong thuc tong.
// Tra ve { serviceId, serviceName, chargeableKg, volumetricKg, base,
//   remoteFee, fuel, vat, addons, total, timeText, timeExtra,
//   source: 'table', fuelIncluded }.
// Kiem chung: HN->HN 1kg CPN: base 20000, fuel 5600, vat 2048, total 27648.
//   Tick vung xa: base 20000 + remote 6000, fuel 7280, vat 2662, total 35942.
// ---------------------------------------------------------------------------
export function quoteByTable(serviceId, zoneId, weightKg, dims, isRemote, addons = 0, opts = {}) {
  const service = getNetpostService(serviceId);
  if (!service || !zoneId || zoneId < 1 || zoneId > 8) return null;
  if (service.onlyZoneId && zoneId !== service.onlyZoneId) return null;
  if (service.onlyZoneId && isRemote) return null; // Sieu toc chi noi thanh
  const { chargeableKg, volumetricKg } = chargeableWeight(serviceId, weightKg, dims);
  const base = basePrice(service, zoneId, chargeableKg, opts);
  const remoteFee = isRemote ? Math.round(base * NETPOST_REMOTE_SURCHARGE_RATE) : 0;
  const fuel = service.fuelIncluded ? 0 : Math.round((base + remoteFee) * NETPOST_FUEL_RATE);
  const addonsAmount = Math.round(Number(addons) || 0);
  const vat = Math.round((base + remoteFee + fuel + addonsAmount) * NETPOST_VAT_RATE);
  const total = base + remoteFee + fuel + addonsAmount + vat;
  const timeExtra = isRemote && service.remoteTimeExtra ? service.remoteTimeExtra : '';
  return {
    serviceId: service.id,
    serviceName: service.name,
    chargeableKg,
    volumetricKg,
    base,
    remoteFee,
    fuel,
    vat,
    addons: addonsAmount,
    total,
    timeText: serviceTimeText(service, zoneId, opts.originZoneId || 10),
    timeExtra,
    source: 'table',
    fuelIncluded: !!service.fuelIncluded,
  };
}

// Tinh cuoc TAT CA dich vu theo bang. Sieu toc chi xuat hien khi dich
// den la HCM (vung 6) va khong phai vung xa.
export function quoteAllByTable(zoneId, weightKg, dims, isRemote, addons = 0, opts = {}) {
  const out = [];
  for (const service of NETPOST_SERVICES) {
    const q = quoteByTable(service.id, zoneId, weightKg, dims, isRemote, addons, opts);
    if (q) out.push(q);
  }
  return out;
}

// ---------------------------------------------------------------------------
// DV gia tang theo muc 7 bang gia (trang 5).
//   COD / Thanh toan dau nhan: 1,3% so tien thu ho, toi thieu 20.000d/bill.
//   Khai gia: 1,5% gia tri khai gia, phi toi thieu 100.000d/bill,
//     gia tri khai toi da 100.000.000d/bill.
// ---------------------------------------------------------------------------
export function codFee(amount) {
  const v = Number(amount) || 0;
  if (v <= 0) return 0;
  return Math.max(Math.round(v * 0.013), 20000);
}

export function declaredValueFee(amount) {
  const v = Number(amount) || 0;
  if (v <= 0) return 0;
  return Math.max(Math.round(v * 0.015), 100000);
}

export function formatVnd(n) {
  return `${Math.round(Number(n) || 0).toLocaleString('vi-VN')}đ`;
}

export function formatKg(kg) {
  const v = Number(kg) || 0;
  return `${v.toLocaleString('vi-VN', { maximumFractionDigits: 2 })} kg`;
}
