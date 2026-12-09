// Parser "nhap nhanh" tao don hang: dan 1 cuc text chot don (dang tin
// nhan chat) vao -> tach san pham / ship / tong / hinh thuc thanh toan /
// thong tin khach. Khong goi Supabase/Nhanh o day nen test duoc bang Node.
//
// Dinh dang du kien (vi du that cua Vinh):
//   - 1 Astra S:749k
//   - 1 Somin S:799k
//   -Ship:0
//   -Tổng:3116k
//   -Hình thức tt: cod
//   Thông tin khách hàng:
//   - Tên: Quỳnh
//   - Sdt:0966949818
//   - D/C :C28, duong d11, khu dân cư Việt Sing, An Phú, Thành Phố Thuận An, Tỉnh Bình Dương
//
// Quy tac:
// - Chi tach, khong doan: dong nao khong hieu thi dua vao warnings, de
//   nguoi dung sua tay o form ben duoi.
// - Gia "749k" = 749.000d; "749.000"/"749,000"/"749000" = 749.000d.
// - Tong trong text chi de doi chieu (bao lech neu sai), khong dung de
//   tao don — don tao theo gia tung san pham + ship that.

import { nameContainsPhrase, sizeOfProductName, SLIP_SIZES } from './inventoryReceipt.js';

const stripDiacritics = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const normKey = (s) => stripDiacritics(s).toLowerCase().replace(/\s+/g, ' ').trim();

// "749k" -> 749000; "749.000" / "749,000" / "749000" -> 749000; "0" -> 0.
export function parseMoney(raw) {
  const s = String(raw || '').trim().replace(/\s+/g, '');
  if (!s) return null;
  const kMatch = s.match(/^([\d.,]+)[kK]$/);
  if (kMatch) {
    // "1.250k" = 1.250 nghin = 1.250.000d (dau . la phan cach nghin,
    // dau , moi la thap phan: "1,5k" = 1.500d).
    const n = parseFloat(kMatch[1].replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) ? Math.round(n * 1000) : null;
  }
  const n = parseInt(s.replace(/[.,]/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}

// Tach 1 cuc text chot don thanh du lieu co cau truc.
export function parseQuickOrder(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const products = [];
  const warnings = [];
  let shipFee = null;
  let expectedTotal = null;
  let paymentMethod = null;
  let customerName = '';
  let customerMobile = '';
  let customerAddress = '';

  const labelOf = (line) => {
    const idx = line.indexOf(':');
    if (idx === -1) return { label: null, value: '' };
    return { label: normKey(line.slice(0, idx)), value: line.slice(idx + 1).trim() };
  };
  const isCustomerLabel = (label) => /^(ten|ho va ten|ten khach|ten khach hang)$/.test(label || '');
  const isMobileLabel = (label) => /^(sdt|sđt|so dien thoai|dien thoai|phone|mobile)$/.test(label || '');
  const isAddressLabel = (label) => /^(d\/c|dia chi|địa chỉ|dia chi nhan hang)$/.test(label || '');
  const isShipLabel = (label) => /^ship( fee| phi)?$/.test(label || '');
  const isTotalLabel = (label) => /^(tong|tong tien|tong cong|thanh tien)$/.test(label || '');
  const isPaymentLabel = (label) => /^(hinh thuc tt|hinh thuc thanh toan|httt|thanh toan|pttt)$/.test(label || '');
  const isHeaderLine = (line) => /thong tin khach hang/i.test(line) || /thong tin nguoi nhan/i.test(line);

  let inCustomerSection = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/^[-•*]\s*/, '');
    if (isHeaderLine(line)) { inCustomerSection = true; continue; }
    const { label, value } = labelOf(line);

    if (isShipLabel(label)) {
      const v = parseMoney(value);
      if (v === null) warnings.push(`Không đọc được phí ship: "${raw}"`);
      else shipFee = v;
      continue;
    }
    if (isTotalLabel(label)) {
      const v = parseMoney(value);
      if (v === null) warnings.push(`Không đọc được tổng tiền: "${raw}"`);
      else expectedTotal = v;
      continue;
    }
    if (isPaymentLabel(label)) {
      const v = normKey(value);
      if (/cod|thu ho|khi nhan hang/.test(v)) paymentMethod = 'cod';
      else if (/chuyen khoan|ck|bank|transfer/.test(v)) paymentMethod = 'transfer';
      else warnings.push(`Hình thức thanh toán chưa rõ: "${value}" (mặc định COD)`);
      continue;
    }
    if (isCustomerLabel(label)) { customerName = value; inCustomerSection = true; continue; }
    if (isMobileLabel(label)) {
      customerMobile = value.replace(/[^\d]/g, '');
      inCustomerSection = true;
      continue;
    }
    if (isAddressLabel(label)) {
      customerAddress = value;
      // Dia chi co the xuong dong: gom cac dong tiep theo khong phai
      // nhan da biet va khong phai dong san pham.
      while (i + 1 < lines.length) {
        const next = lines[i + 1].replace(/^[-•*]\s*/, '');
        const nextLabel = labelOf(next).label;
        if (isShipLabel(nextLabel) || isTotalLabel(nextLabel) || isPaymentLabel(nextLabel)
          || isCustomerLabel(nextLabel) || isMobileLabel(nextLabel) || isAddressLabel(nextLabel)
          || isHeaderLine(next) || /^\d+\s+\S+\s*:/.test(next)) break;
        customerAddress += `, ${lines[i + 1].replace(/^[-•*]\s*/, '')}`;
        i++;
      }
      inCustomerSection = true;
      continue;
    }

    // Dong san pham: "- 1 Astra S:749k" (co dau hai cham) hoac
    // "- 1 Brenna S 756k" (khong dau hai cham, gia o cuoi dong).
    // Dang khong dau hai cham chi nhan gia co hau to "k" hoac co phan
    // cach nghin (749.000) — so tran nhu "342" khong duoc tinh la gia
    // (de khong an nham ma so trong ten SP nhu "CHRISTA 342").
    const m = line.match(/^(\d+)\s+(.+?)\s*:\s*([\d.,]+\s*[kK]?)\s*$/)
      || line.match(/^(\d+)\s+(.+?)\s+([\d.,]+\s*[kK]|[\d]{1,3}(?:[.,]\d{3})+)\s*$/);
    if (m) {
      const qty = parseInt(m[1], 10);
      const price = parseMoney(m[3]);
      if (!qty || qty <= 0 || price === null) {
        warnings.push(`Không đọc được dòng sản phẩm: "${raw}"`);
      } else {
        products.push({ qty, name: m[2].trim(), price });
      }
      continue;
    }
    // Dong co dau "-" nhung khong phai san pham/khach/ship/tong: bo qua
    // (vd dong mo dau "Amelie xin phép chốt đơn cho bạn ạ:").
    if (!inCustomerSection && /^[-•*]/.test(raw)) warnings.push(`Bỏ qua dòng chưa hiểu: "${raw}"`);
  }

  const productsTotal = products.reduce((s, p) => s + p.qty * p.price, 0);
  const computedTotal = productsTotal + (shipFee ?? 0);
  if (expectedTotal !== null && computedTotal !== expectedTotal) {
    warnings.push(`Tổng trong text (${expectedTotal.toLocaleString('vi-VN')}đ) lệch với tổng tính được (${computedTotal.toLocaleString('vi-VN')}đ) — kiểm tra lại giá từng sản phẩm.`);
  }
  return {
    products, shipFee, expectedTotal, paymentMethod: paymentMethod || 'cod',
    customer: { name: customerName, mobile: customerMobile, address: customerAddress },
    productsTotal, computedTotal, warnings,
  };
}

// Tu khoa tim SP: bo hau to size cuoi ten ("Brenna S" -> "Brenna") vi
// ten luu trong Nhanh chen ma so + mau o giua ("BRENNA 774 - Xanh mint - S"),
// tim ca cum "Brenna S" se khong trung gi. Chi bo khi dung la size.
const SIZE_SUFFIX_RE = new RegExp(`\\s+(${SLIP_SIZES.join('|')})$`, 'i');
export function productSearchTerm(name) {
  const t = String(name || '').trim();
  return t.replace(SIZE_SUFFIX_RE, '').trim() || t;
}

// Khop ten san pham da tach voi danh sach SP Nhanh (product_inventories).
// Tra ve { product } neu khop dung 1, { candidates } neu khop nhieu,
// { product: null } neu khong khop — khong tu doan.
export function resolveQuickProduct(name, products) {
  const list = Array.isArray(products) ? products : [];
  const needle = String(name || '').trim();
  if (!needle) return { product: null, candidates: [] };
  let candidates = list.filter((p) => nameContainsPhrase(p.product_name, needle));
  if (candidates.length === 0) {
    // "Astra S": thu tach size cuoi ten, khop phan ten goc + size.
    const parts = needle.split(/\s+/);
    const tail = parts[parts.length - 1] || '';
    if (parts.length > 1 && /^[A-Za-z]{1,4}$/.test(tail)) {
      const base = parts.slice(0, -1).join(' ');
      candidates = list.filter((p) => nameContainsPhrase(p.product_name, base)
        && sizeOfProductName(p.product_name) === tail.toUpperCase());
    }
  }
  if (candidates.length === 1) return { product: candidates[0], candidates };
  return { product: null, candidates };
}

// Tach dia chi text thanh { street, provinceName, districtName, wardName }.
// Lay 3 doan cuoi lam phuong/xa, quan/huyen, tinh/thanh pho; phan con
// lai la dia chi duong/pho.
export function splitAddress(address) {
  const segs = String(address || '').split(',').map((s) => s.trim()).filter(Boolean);
  const stripPrefix = (s, prefixes) => {
    let out = s;
    for (const p of prefixes) {
      const re = new RegExp(`^${p}\\s+`, 'i');
      if (re.test(out)) { out = out.replace(re, '').trim(); break; }
    }
    return out;
  };
  const out = { street: '', provinceName: '', districtName: '', wardName: '', raw: String(address || '').trim() };
  if (segs.length === 0) return out;
  if (segs.length >= 1) out.provinceName = stripPrefix(segs[segs.length - 1], ['tỉnh', 'thanh pho', 'thành phố', 'tp']);
  if (segs.length >= 2) out.districtName = stripPrefix(segs[segs.length - 2], ['thanh pho', 'thành phố', 'quan', 'quận', 'huyen', 'huyện', 'thi xa', 'thị xã', 'tp']);
  if (segs.length >= 3) out.wardName = stripPrefix(segs[segs.length - 3], ['phuong', 'phường', 'xa', 'xã', 'thi tran', 'thị trấn', 'p.', 'p', 'x.']);
  out.street = segs.slice(0, Math.max(0, segs.length - 3)).join(', ');
  return out;
}

// Khoa so sanh dia chi: bo dau, viet thuong, dau cham/phay thanh khoang
// trang ("TP.HCM" -> "tp hcm", "Q.1" -> "q1").
const normAddrKey = (s) => normKey(s).replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();

// Ten viet tat hay gap trong tin chat: HCM -> Ho Chi Minh, q1 -> Quan 1.
const expandLocationAlias = (s) => {
  const k = normAddrKey(s || '');
  if (k === 'hcm' || k === 'tp hcm' || k === 'tphcm' || k === 'tp ho chi minh' || k === 'sai gon' || k === 'sg') return 'ho chi minh';
  if (k === 'hn' || k === 'tp ha noi') return 'ha noi';
  const qm = k.match(/^q\s?(\d+)$/);
  if (qm) return `quan ${qm[1]}`;
  return k;
};

// Cac cach viet tat cua 1 ten hanh chinh trong danh sach Nhanh (de quet
// dia chi tho khong co dau phay). Chi them cai chac chan, khong them cai
// mo ho (vd "BD" vua Binh Duong vua Binh Dinh thi khong them).
const cityAliasKeys = (name) => {
  const k = normAddrKey(name);
  if (k === 'ho chi minh') return ['hcm', 'tp hcm', 'tphcm', 'tp ho chi minh', 'sai gon', 'sg'];
  if (k === 'ha noi') return ['hn', 'tp ha noi'];
  return [];
};
const districtAliasKeys = (name) => {
  const k = normAddrKey(name);
  const out = [];
  const qm = k.match(/^quan (\d+)$/);
  if (qm) out.push(`q${qm[1]}`, `q ${qm[1]}`);
  if (k === 'thanh pho thu duc') out.push('thu duc', 'tp thu duc');
  return out;
};
const wardAliasKeys = (name) => {
  const k = normAddrKey(name);
  const out = [];
  const pm = k.match(/^phuong (\d+)$/);
  if (pm) out.push(`p${pm[1]}`, `p ${pm[1]}`);
  const xm = k.match(/^xa (.+)$/);
  if (xm) out.push(`x ${xm[1]}`);
  const base = k.replace(/^(phuong|xa|thi tran)\s+/, '');
  if (base && base !== k) out.push(base);
  return out;
};

// Chuoi `needle` co xuat hien nhu 1 cum tu doc lap trong `haystack`
// khong? (ranh gioi tu Unicode — "quan 1" khong dinh vao "quan 10").
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const containsToken = (haystack, needle) => {
  const h = normAddrKey(haystack);
  const n = normAddrKey(needle);
  if (!h || !n) return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}])${escRe(n)}($|[^\\p{L}\\p{N}])`, 'iu').test(h);
};

// Doi ten hanh chinh thanh ID Nhanh (v1, 3 cap) qua ham fetchLocations
// do giao dien truyen vao: fetchLocations(type, parentId?) -> [{id, name}].
// Khop khong dau + khong phan biet hoa/thuong; cap nao khong khop thi
// de null va ghi vao unmatched — khong chan tao don, dia chi text van giu.
export async function resolveAddressIds(split, fetchLocations) {
  const findByName = (list, want) => {
    const w = expandLocationAlias(want || '');
    if (!w) return null;
    const arr = Array.isArray(list) ? list : [];
    return arr.find((x) => normKey(x.name) === w)
      || arr.find((x) => normKey(x.name).includes(w) || w.includes(normKey(x.name)))
      || null;
  };
  // Quet dia chi tho (khong dau phay / viet tat): tim ten hanh chinh
  // trong toan bo dia chi goc. Tinh/thanh pho phai nam o cuoi dia chi;
  // quan/huyen, phuong/xa chi can xuat hien nhu 1 cum tu doc lap.
  // Neu nhieu cai trung thi lay ten dai nhat.
  const scanRawForCity = (list, raw) => {
    const rawKey = normAddrKey(raw);
    if (!rawKey) return null;
    let best = null;
    for (const x of (Array.isArray(list) ? list : [])) {
      const keys = [normAddrKey(x.name), ...cityAliasKeys(x.name)];
      for (const k of keys) {
        if (k && (rawKey === k || rawKey.endsWith(` ${k}`))) {
          if (!best || k.length > best.k.length) best = { item: x, k };
        }
      }
    }
    return best?.item || null;
  };
  const scanRawForChild = (list, raw, aliasFn) => {
    let best = null;
    for (const x of (Array.isArray(list) ? list : [])) {
      const keys = [normAddrKey(x.name), ...aliasFn(x.name)];
      for (const k of keys) {
        if (k && containsToken(raw, k)) {
          if (!best || k.length > best.k.length) best = { item: x, k };
        }
      }
    }
    return best?.item || null;
  };
  const result = { cityId: null, districtId: null, wardId: null, matched: {}, unmatched: [] };
  const raw = split.raw || '';
  const cities = await fetchLocations('CITY');
  let city = findByName(cities, split.provinceName);
  if (!city) city = scanRawForCity(cities, raw);
  if (city) {
    result.cityId = city.id;
    result.matched.province = city.name;
  } else if (split.provinceName) {
    result.unmatched.push(`tỉnh/thành phố "${split.provinceName}"`);
  }
  if (result.cityId) {
    const districts = await fetchLocations('DISTRICT', result.cityId);
    let d = findByName(districts, split.districtName);
    if (!d) d = scanRawForChild(districts, raw, districtAliasKeys);
    if (d) {
      result.districtId = d.id;
      result.matched.district = d.name;
    } else if (split.districtName) {
      result.unmatched.push(`quận/huyện "${split.districtName}"`);
    }
  }
  if (result.districtId) {
    const wards = await fetchLocations('WARD', result.districtId);
    let w = findByName(wards, split.wardName);
    if (!w) w = scanRawForChild(wards, raw, wardAliasKeys);
    if (w) {
      result.wardId = w.id;
      result.matched.ward = w.name;
    } else if (split.wardName) {
      result.unmatched.push(`phường/xã "${split.wardName}"`);
    }
  }
  return result;
}
