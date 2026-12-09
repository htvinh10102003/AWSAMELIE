// ============================================================================
// TRANG TRA CUU CUOC NETPOST — TRANG CONG KHAI, KHONG CAN DANG NHAP.
//   Route: /tra-cuu-cuoc (ngoai Layout, ngoai moi guard dang nhap).
//   Link rut gon dung ten mien cua kho: wms.vinhstudio.io.vn/tra-cuu-cuoc
//
// Luong tinh:
//   1. Nhap dia chi nhan tu do -> tu nhan tinh (parseProvinceFromAddress)
//      va tu nhan dien huyen/xa (detectRemoteFromAddress) de bat/tat o tick
//      vung xa — nguoi dung van sua tay duoc.
//   2. Goi API Netpost qua edge netpost-quote de lay gia live (khong can
//      key). API tra gia theo tung dich vu NHUNG khong tra thoi gian —
//      thoi gian lay theo bang gia 10/10/2026.
//   3. API loi / chua co ma vung cua tinh dich -> tu fallback tinh theo
//      bang tai frontend (src/lib/netpostRates.js).
//   4. Uoc luong theo so luong san pham: can TB 1 san pham lay qua edge
//      (action get-config, mac dinh 0,7 kg, cai trong Admin); nhap so
//      luong thi can nang = so luong x can TB (chi tinh CAN NANG THUC,
//      khoi quy doi van theo kich thuoc); sua tay can nang thi xoa so luong.
//
// Chu y: khi tick vung xa, API TU cong 30% vao cuoc chinh roi moi tinh
//   PPNL 28% + VAT 8% — hien dung so API tra ve, khong cong them gi.
//   Duong fallback theo bang thi tu cong 30% truoc khi nhan PPNL va VAT.
// ============================================================================
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import {
  NETPOST_ORIGIN,
  NETPOST_TABLE_LABEL,
  NETPOST_FUEL_RATE,
  NETPOST_VAT_RATE,
  NETPOST_DEFAULT_AVG_PRODUCT_WEIGHT_KG,
  NETPOST_ZONES,
  NETPOST_SERVICE_ORDER,
  getNetpostService,
  parseProvinceFromAddress,
  getZone,
  detectRemoteFromAddress,
  quoteAllByTable,
  quoteByTable,
  matchApiService,
  codFee,
  declaredValueFee,
  weightFromQuantity,
  parseAvgProductWeight,
  formatVnd,
  formatKg,
} from '../lib/netpostRates';
import { NETPOST_ORIGIN_ZONE, getNetpostZoneId } from '../lib/netpostZones';

const ALL_PROVINCES = NETPOST_ZONES.flatMap((z) => z.provinces.map((p) => ({ zoneId: z.id, name: p })));

function parseNumberInput(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = parseFloat(String(v).replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

function parseWeightInput(v) {
  if (v === '' || v === null || v === undefined) return 0;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

export default function NetpostLookup() {
  const [address, setAddress] = useState('');
  const [province, setProvince] = useState(null); // tinh tu nhan dien tu dia chi
  const [manualProvince, setManualProvince] = useState('');
  const [showManualSelect, setShowManualSelect] = useState(false);
  const [weight, setWeight] = useState(String(NETPOST_DEFAULT_AVG_PRODUCT_WEIGHT_KG));
  const weightTouchedRef = useRef(false); // nguoi dung da sua tay can nang / so luong chua
  const [productQuantity, setProductQuantity] = useState('');
  const [avgProductWeight, setAvgProductWeight] = useState(NETPOST_DEFAULT_AVG_PRODUCT_WEIGHT_KG);
  const [dims, setDims] = useState({ length: '', width: '', height: '' });
  const [isRemote, setIsRemote] = useState(false);
  const [remoteSource, setRemoteSource] = useState(null); // 'auto' | 'manual' | null
  const [codAmount, setCodAmount] = useState('');
  const [declaredAmount, setDeclaredAmount] = useState('');
  const [sameDayType, setSameDayType] = useState('goods'); // 'goods' | 'doc'
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState(null); // { rows, source, note }
  const [formError, setFormError] = useState('');

  useEffect(() => {
    document.title = 'Tra cứu cước Netpost';
  }, []);

  // Lay can nang trung binh 1 san pham (cai trong Admin) de uoc luong
  // can nang tu so luong san pham. Edge chua deploy / loi thi giu 0,7 kg.
  // O can nang mac dinh theo con so nay (1 san pham); chi cap nhat khi
  // nguoi dung chua sua tay can nang / so luong.
  useEffect(() => {
    (async () => {
      try {
        const { data, error } = await supabase.functions.invoke('netpost-quote', {
          body: { action: 'get-config' },
        });
        if (!error && data && Number.isFinite(Number(data.avgProductWeightKg))) {
          const avg = parseAvgProductWeight(data.avgProductWeightKg);
          setAvgProductWeight(avg);
          if (!weightTouchedRef.current) setWeight(String(avg));
        }
      } catch {
        // Giu mac dinh 0,7 kg/san pham.
      }
    })();
  }, []);

  const destProvince = province || manualProvince || null;
  const destZoneId = destProvince ? getZone(destProvince) : null;
  const destZoneName = destZoneId ? NETPOST_ZONES.find((z) => z.id === destZoneId)?.name : '';

  const addons = useMemo(
    () => codFee(codAmount) + declaredValueFee(declaredAmount),
    [codAmount, declaredAmount],
  );

  // Nhan dien lai moi khi dia chi thay doi: tinh + huyen/xa.
  function handleAddressChange(v) {
    setAddress(v);
    const p = parseProvinceFromAddress(v);
    setProvince(p);
    if (!p) setShowManualSelect(true);
    const remote = detectRemoteFromAddress(v);
    if (remote !== null) {
      setIsRemote(remote);
      setRemoteSource('auto');
    } else if (remoteSource !== 'manual') {
      // Khong nhan ra nua (vd xoa chu Xa/Huyen khoi dia chi): neu truoc
      // do la tu dong thi reset ve trung tam, tranh tick cu dinh lai.
      // Nguoi dung da sua tay thi giu nguyen lua chon tay cua ho.
      setIsRemote(false);
      setRemoteSource(null);
    }
  }

  function handleRemoteToggle(v) {
    setIsRemote(v);
    setRemoteSource('manual');
  }

  // Nhap so luong san pham -> tu tinh can nang = so luong x can TB
  // (chi tinh CAN NANG THUC; khoi quy doi van theo kich thuoc da nhap).
  function handleQuantityChange(v) {
    weightTouchedRef.current = true;
    const digits = String(v).replace(/[^0-9]/g, '');
    setProductQuantity(digits);
    const q = parseInt(digits, 10);
    if (Number.isFinite(q) && q >= 1) {
      setWeight(String(weightFromQuantity(q, avgProductWeight)));
    }
  }

  // Sua tay o can nang -> xoa o so luong (tranh mau thuan 2 chieu).
  function handleWeightChange(v) {
    weightTouchedRef.current = true;
    setWeight(v);
    setProductQuantity('');
  }

  // Map 1 dong API -> dong ket qua hien thi (thoi gian lay theo bang).
  function mapApiRow(item, tableByService) {
    const serviceId = matchApiService(item.TOS);
    const table = serviceId ? tableByService[serviceId] : null;
    const chargeableRaw = parseFloat(String(item.TRONG_LUONG_QUY_DOI || '').replace(',', '.'));
    const base = Math.round(Number(item.AMOUNT) || 0);
    const fuel = Math.round(Number(item.FUEL_CHARGE) || 0);
    let vat = Math.round(Number(item.VAT) || 0);
    let total = Math.round(Number(item.VIETNAMESE_NET_AMT) || 0);
    // API khong tinh DV gia tang (COD/khai gia): cong them theo cong thuc
    // tong — phi DV gia tang chiu VAT 8%.
    if (addons > 0) {
      vat += Math.round(addons * NETPOST_VAT_RATE);
      total += addons + Math.round(addons * NETPOST_VAT_RATE);
    }
    return {
      serviceId: serviceId || `api-${String(item.TOS || '').slice(0, 20)}`,
      serviceName: item.TOS || 'Dịch vụ Netpost',
      chargeableKg: Number.isFinite(chargeableRaw) && chargeableRaw > 0
        ? chargeableRaw
        : (table ? table.chargeableKg : 0),
      base,
      remoteFee: null, // API da gom 30% vung xa trong cuoc chinh (khong tach rieng)
      fuel,
      vat,
      addons,
      total,
      timeText: table ? table.timeText : '—',
      timeExtra: table ? table.timeExtra : '',
      source: 'api',
      fuelIncluded: table ? table.fuelIncluded : false,
    };
  }

  async function handleLookup(e) {
    e?.preventDefault();
    setFormError('');
    setResults(null);
    const weightKg = parseWeightInput(weight);
    if (!destProvince || !destZoneId) {
      setFormError('Chưa nhận ra tỉnh/thành trong địa chỉ. Hãy chọn tỉnh nhận bên dưới.');
      setShowManualSelect(true);
      return;
    }
    if (!(weightKg > 0)) {
      setFormError('Hãy nhập cân nặng lớn hơn 0.');
      return;
    }
    const dimObj = {
      length: parseNumberInput(dims.length),
      width: parseNumberInput(dims.width),
      height: parseNumberInput(dims.height),
    };
    const hasDims = dimObj.length > 0 && dimObj.width > 0 && dimObj.height > 0;

    // Bang tinh san truoc — dung lam fallback, va lay thoi gian cho dong API.
    const tableQuotes = quoteAllByTable(destZoneId, weightKg, hasDims ? dimObj : null, isRemote, addons, {
      sameDayType,
      originZoneId: NETPOST_ORIGIN_ZONE,
    });
    const tableByService = {};
    for (const q of tableQuotes) tableByService[q.serviceId] = q;

    setLoading(true);
    const destZoneNetpost = getNetpostZoneId(destProvince);
    if (destZoneNetpost !== null) {
      try {
        const { data, error } = await supabase.functions.invoke('netpost-quote', {
          body: {
            originZone: NETPOST_ORIGIN_ZONE,
            destZone: destZoneNetpost,
            weight: weightKg,
            pieces: 1,
            dimensions: hasDims ? [dimObj] : [],
            isRemote,
          },
        });
        if (!error && data && data.Error === false && Array.isArray(data.Object) && data.Object.length > 0) {
          const rows = data.Object
            .map((item) => mapApiRow(item, tableByService))
            .sort((a, b) => {
              const ai = NETPOST_SERVICE_ORDER.indexOf(a.serviceId);
              const bi = NETPOST_SERVICE_ORDER.indexOf(b.serviceId);
              return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
            });
          // Luoi an toan: API tra toan 0d (vd gui sai dinh dang can nang)
          // thi coi nhu API loi, roi ve tinh theo bang chu khong hien 0d.
          if (rows.some((r) => r.total > 0)) {
            setResults({
              rows,
              source: 'api',
              note: `Giá live từ Netpost (${destProvince} · ${formatKg(weightKg)}). Thời gian theo ${NETPOST_TABLE_LABEL}.`,
            });
            setLoading(false);
            return;
          }
        }
      } catch (err) {
        // Roi xuong fallback bang ben duoi.
        console.warn('netpost-quote loi, fallback bang:', err?.message || err);
      }
    }

    // Fallback: tinh theo bang tai frontend.
    setResults({
      rows: tableQuotes,
      source: 'table',
      note: destZoneNetpost === null
        ? `Chưa có mã vùng Netpost cho ${destProvince} nên tính theo ${NETPOST_TABLE_LABEL}.`
        : `Không lấy được giá live từ Netpost, đang tính theo ${NETPOST_TABLE_LABEL}.`,
    });
    setLoading(false);
  }

  const codFeeValue = codFee(codAmount);
  const declaredFeeValue = declaredValueFee(declaredAmount);
  const quantityNum = parseInt(productQuantity, 10);
  const quantityWeight = Number.isFinite(quantityNum) && quantityNum >= 1
    ? weightFromQuantity(quantityNum, avgProductWeight)
    : null;
  const avgWeightText = avgProductWeight.toLocaleString('vi-VN', { maximumFractionDigits: 2 });

  // Dich vu re nhat (tinh theo tong cuoc da gom phi gia tang neu co).
  const cheapestTotal = results && results.rows.length > 0
    ? Math.min(...results.rows.map((r) => r.total))
    : null;

  return (
    <div className="min-h-screen bg-slate-100 font-sans text-slate-800">
      <div className="max-w-3xl mx-auto px-4 py-6 sm:py-10">
        {/* Header */}
        <div className="text-center mb-6">
          <div className="inline-flex items-center gap-2">
            <span className="text-2xl font-black tracking-tight text-red-600">NETPOST</span>
            <span className="text-xs font-bold bg-red-600 text-white px-2 py-0.5 rounded-full">TRA CƯỚC</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold mt-2">Tra cứu cước Netpost</h1>
          <p className="text-sm text-slate-500 mt-1">
            Nhập địa chỉ nhận — tự nhận tỉnh, tính cước + thời gian giao hàng.
            Không cần đăng nhập.
          </p>
          <Link to="/" className="inline-block mt-2 text-sm font-semibold text-slate-500 hover:text-slate-800 underline">
            ← Về trang quản lý kho
          </Link>
        </div>

        {/* Form */}
        <form onSubmit={handleLookup} className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 sm:p-6 space-y-4">
          <div>
            <label className="block text-sm font-bold mb-1">Địa chỉ nhận *</label>
            <input
              type="text"
              value={address}
              onChange={(e) => handleAddressChange(e.target.value)}
              placeholder="ABC, Phường ABC, Quận BCD, Hồ Chí Minh"
              className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
            />
            {province ? (
              <p className="text-sm mt-1.5">
                Tỉnh nhận: <b>{province}</b>
                <span className="text-slate-500"> · Vùng {destZoneId} ({destZoneName})</span>
                {' '}
                <button
                  type="button"
                  onClick={() => setShowManualSelect(true)}
                  className="text-red-600 font-semibold underline ml-1"
                >
                  Chọn tỉnh khác
                </button>
              </p>
            ) : (
              <p className="text-sm text-amber-600 mt-1.5 font-semibold">
                Chưa nhận ra tỉnh/thành trong địa chỉ — hãy chọn tỉnh nhận bên dưới.
              </p>
            )}
          </div>

          {showManualSelect && (
            <div>
              <label className="block text-sm font-bold mb-1">Tỉnh nhận (chọn tay)</label>
              <select
                value={manualProvince}
                onChange={(e) => { setManualProvince(e.target.value); setProvince(null); }}
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500 bg-white"
              >
                <option value="">— Chọn tỉnh/thành —</option>
                {NETPOST_ZONES.map((z) => (
                  <optgroup key={z.id} label={`Vùng ${z.id} — ${z.name}`}>
                    {z.provinces.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-bold mb-1">Gửi từ</label>
              <input
                type="text"
                value={NETPOST_ORIGIN}
                disabled
                className="w-full px-3 py-2.5 border border-slate-200 bg-slate-50 rounded-xl text-sm text-slate-500"
              />
              <p className="text-xs text-slate-400 mt-1">Bảng giá áp dụng tại Hà Nội.</p>
            </div>
            <div>
              <label className="block text-sm font-bold mb-1">Cân nặng (kg) *</label>
              <input
                type="text"
                inputMode="decimal"
                value={weight}
                onChange={(e) => handleWeightChange(e.target.value)}
                placeholder="VD: 1,5"
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-sm font-bold mb-1">Số lượng sản phẩm (ước lượng cân nặng)</label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                inputMode="numeric"
                value={productQuantity}
                onChange={(e) => handleQuantityChange(e.target.value)}
                placeholder="VD: 10"
                className="w-32 px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
              />
              {quantityWeight !== null && (
                <p className="text-sm font-semibold text-red-600">
                  {quantityNum} sản phẩm × {avgWeightText} kg = {formatKg(quantityWeight)}
                </p>
              )}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Cân TB: {avgWeightText} kg/sản phẩm (cài trong Admin). Nhập số lượng để tự tính cân nặng; sửa tay cân nặng sẽ xóa số lượng.
            </p>
          </div>

          <div>
            <label className="block text-sm font-bold mb-1">Kích thước (tùy chọn — để tính khối quy đổi)</label>
            <div className="grid grid-cols-3 gap-3">
              {[
                { key: 'length', label: 'Dài (cm)' },
                { key: 'width', label: 'Rộng (cm)' },
                { key: 'height', label: 'Cao (cm)' },
              ].map((f) => (
                <input
                  key={f.key}
                  type="text"
                  inputMode="decimal"
                  value={dims[f.key]}
                  onChange={(e) => setDims((d) => ({ ...d, [f.key]: e.target.value }))}
                  placeholder={f.label}
                  className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
                />
              ))}
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Khối quy đổi = Dài × Rộng × Cao / 6000 (CPN/Express/Hỏa tốc/Siêu tốc), / 5000 (Tiết kiệm), / 3000 (Đường bộ). Tính theo khối lớn hơn.
            </p>
          </div>

          <label className="flex items-start gap-2.5 cursor-pointer bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5">
            <input
              type="checkbox"
              checked={isRemote}
              onChange={(e) => handleRemoteToggle(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-red-600"
            />
            <span className="text-sm">
              <span className="flex flex-wrap items-center gap-2">
                <b>Huyện/xã, vùng sâu vùng xa, hải đảo (+30% cước)</b>
                {remoteSource === 'auto' && isRemote && (
                  <span className="text-[11px] font-bold bg-amber-100 text-amber-800 px-2 py-0.5 rounded-full whitespace-nowrap">
                    Đã tự nhận: Huyện/xã (+30%)
                  </span>
                )}
                {remoteSource === 'auto' && !isRemote && (
                  <span className="text-[11px] font-bold bg-emerald-100 text-emerald-700 px-2 py-0.5 rounded-full whitespace-nowrap">
                    Đã tự nhận: Trung tâm (không +30%)
                  </span>
                )}
                {remoteSource === 'manual' && (
                  <span className="text-[11px] font-bold bg-slate-200 text-slate-600 px-2 py-0.5 rounded-full whitespace-nowrap">
                    Đã sửa tay
                  </span>
                )}
              </span>
              <span className="block text-xs text-slate-500">
                {remoteSource === 'auto'
                  ? 'Tự nhận từ địa chỉ — bấm để sửa nếu sai.'
                  : remoteSource === 'manual'
                    ? 'Bạn đã sửa tay.'
                    : 'Chưa nhận ra — tick nếu ở huyện/xã, vùng sâu vùng xa, hải đảo.'}
                {' '}Khi tick: cước chính +30%, thời gian +24h-48h (Đường bộ +48h-60h).
              </span>
            </span>
          </label>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-bold mb-1">Tiền thu hộ COD (đ, tùy chọn)</label>
              <input
                type="text"
                inputMode="numeric"
                value={codAmount}
                onChange={(e) => setCodAmount(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="VD: 1000000"
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
              />
              <p className="text-xs text-slate-400 mt-1">
                Phí COD 1,3% số tiền thu hộ, tối thiểu 20.000đ.
                {codFeeValue > 0 && <> Phí: <b className="text-slate-600">{formatVnd(codFeeValue)}</b>.</>}
              </p>
            </div>
            <div>
              <label className="block text-sm font-bold mb-1">Giá trị khai giá (đ, tùy chọn)</label>
              <input
                type="text"
                inputMode="numeric"
                value={declaredAmount}
                onChange={(e) => setDeclaredAmount(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="VD: 10000000"
                className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-red-500"
              />
              <p className="text-xs text-slate-400 mt-1">
                Phí khai giá 1,5% giá trị khai, tối thiểu 100.000đ.
                {declaredFeeValue > 0 && <> Phí: <b className="text-slate-600">{formatVnd(declaredFeeValue)}</b>.</>}
              </p>
            </div>
          </div>

          {destZoneId === 6 && !isRemote && (
            <div>
              <label className="block text-sm font-bold mb-1">Siêu tốc trong ngày — tính theo</label>
              <div className="flex gap-4 text-sm">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="radio" name="sameday" checked={sameDayType === 'goods'} onChange={() => setSameDayType('goods')} className="accent-red-600" />
                  Hàng hóa (250.000đ/500g đầu)
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="radio" name="sameday" checked={sameDayType === 'doc'} onChange={() => setSameDayType('doc')} className="accent-red-600" />
                  Tài liệu (200.000đ/500g đầu)
                </label>
              </div>
              <p className="text-xs text-slate-400 mt-1">Chỉ áp dụng HN ↔ HCM, nhận trước 11h30, giao trước 16h cùng ngày, đã gồm phụ phí nhiên liệu.</p>
            </div>
          )}

          {formError && (
            <p className="text-sm font-semibold text-red-600 bg-red-50 border border-red-200 rounded-xl px-3 py-2">{formError}</p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700 disabled:opacity-50 text-sm sm:text-base"
          >
            {loading ? 'Đang lấy giá từ Netpost...' : 'Tra cứu cước'}
          </button>
        </form>

        {/* Ket qua */}
        {results && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 sm:p-6 mt-6">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <h2 className="text-base font-bold">Kết quả tra cứu</h2>
              <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${results.source === 'api' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                {results.source === 'api' ? 'Giá live từ Netpost' : `Tính theo ${NETPOST_TABLE_LABEL}`}
              </span>
            </div>
            <p className="text-sm text-slate-500 mb-4">
              {destProvince} · Gửi từ {NETPOST_ORIGIN} · {formatKg(parseWeightInput(weight))}
              {isRemote && ' · Huyện/xã, vùng sâu vùng xa (+30% cước)'}
              <br />{results.note}
            </p>

            {/* Bang desktop — header nen dam, vien ro, xen ke mau hang, tong cuoc noi bat */}
            <div className="hidden sm:block overflow-x-auto rounded-xl border border-slate-300">
              <table className="w-full text-sm min-w-[680px] border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-white text-left">
                    <th className="px-3 py-3 font-bold">Dịch vụ</th>
                    <th className="px-3 py-3 font-bold text-right">KL tính cước</th>
                    <th className="px-3 py-3 font-bold text-right">Cước chính</th>
                    <th className="px-3 py-3 font-bold text-right">PPNL {Math.round(NETPOST_FUEL_RATE * 100)}%</th>
                    <th className="px-3 py-3 font-bold text-right">VAT {Math.round(NETPOST_VAT_RATE * 100)}%</th>
                    <th className="px-3 py-3 font-bold text-right">Tổng cước</th>
                    <th className="px-3 py-3 font-bold">Thời gian dự kiến</th>
                  </tr>
                </thead>
                <tbody>
                  {results.rows.map((r, idx) => (
                    <tr key={r.serviceId} className={`align-top border-t border-slate-200 ${idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'}`}>
                      <td className="px-3 py-3 font-semibold">
                        {r.serviceName}
                        {r.total === cheapestTotal && (
                          <span className="ml-1.5 align-middle text-[11px] font-bold bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full whitespace-nowrap">Rẻ nhất</span>
                        )}
                        {r.fuelIncluded && <span className="block text-xs font-normal text-slate-400">Đã gồm PPNL</span>}
                      </td>
                      <td className="px-3 py-3 text-right">{r.chargeableKg ? formatKg(r.chargeableKg) : '—'}</td>
                      <td className="px-3 py-3 text-right">
                        {formatVnd(r.base)}
                        {isRemote && r.source === 'table' && r.remoteFee > 0 && (
                          <span className="block text-xs text-amber-600">+30% vùng xa: {formatVnd(r.remoteFee)}</span>
                        )}
                        {isRemote && r.source === 'api' && (
                          <span className="block text-xs text-amber-600">Đã gồm +30% vùng xa</span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-right">{r.fuelIncluded ? '—' : formatVnd(r.fuel)}</td>
                      <td className="px-3 py-3 text-right">{formatVnd(r.vat)}</td>
                      <td className="px-3 py-3 text-right font-extrabold text-base text-red-600 bg-red-50">{formatVnd(r.total)}</td>
                      <td className="px-3 py-3">
                        {r.timeText}
                        {r.timeExtra && <span className="block text-xs text-amber-600">Vùng xa: {r.timeExtra}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* The mobile — moi dich vu 1 the rieng */}
            <div className="sm:hidden space-y-3">
              {results.rows.map((r) => (
                <div key={r.serviceId} className="border border-slate-200 rounded-xl p-4 bg-white shadow-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-sm">
                        {r.serviceName}
                        {r.total === cheapestTotal && (
                          <span className="ml-1.5 align-middle text-[11px] font-bold bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full whitespace-nowrap">Rẻ nhất</span>
                        )}
                      </p>
                      {r.fuelIncluded && <p className="text-xs text-slate-400 mt-0.5">Đã gồm PPNL</p>}
                    </div>
                    <p className="font-extrabold text-lg text-red-600 whitespace-nowrap">{formatVnd(r.total)}</p>
                  </div>
                  <dl className="mt-3 space-y-1 text-sm">
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">KL tính cước</dt>
                      <dd className="font-semibold">{r.chargeableKg ? formatKg(r.chargeableKg) : '—'}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Cước chính</dt>
                      <dd className="font-semibold text-right">{formatVnd(r.base)}</dd>
                    </div>
                    {isRemote && r.source === 'table' && r.remoteFee > 0 && (
                      <div className="flex justify-between gap-2">
                        <dt className="text-amber-600 text-xs">+30% vùng xa</dt>
                        <dd className="font-semibold text-xs text-amber-600">{formatVnd(r.remoteFee)}</dd>
                      </div>
                    )}
                    {isRemote && r.source === 'api' && (
                      <p className="text-xs text-amber-600">Đã gồm +30% vùng xa trong cước chính.</p>
                    )}
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">PPNL {Math.round(NETPOST_FUEL_RATE * 100)}%</dt>
                      <dd className="font-semibold">{r.fuelIncluded ? '—' : formatVnd(r.fuel)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">VAT {Math.round(NETPOST_VAT_RATE * 100)}%</dt>
                      <dd className="font-semibold">{formatVnd(r.vat)}</dd>
                    </div>
                    <div className="flex justify-between gap-2">
                      <dt className="text-slate-500">Thời gian dự kiến</dt>
                      <dd className="font-semibold text-right">
                        {r.timeText}
                        {r.timeExtra && <span className="block text-xs text-amber-600">Vùng xa: {r.timeExtra}</span>}
                      </dd>
                    </div>
                  </dl>
                </div>
              ))}
            </div>

            {addons > 0 && (
              <p className="text-xs text-slate-500 mt-3">
                Đã gồm phí dịch vụ gia tăng {formatVnd(addons)}
                {codFeeValue > 0 && ` (COD ${formatVnd(codFeeValue)})`}
                {declaredFeeValue > 0 && ` (khai giá ${formatVnd(declaredFeeValue)})`} — phí này chịu VAT 8%.
              </p>
            )}
            <p className="text-xs text-slate-400 mt-2">
              Giá theo {NETPOST_TABLE_LABEL} (PPNL {Math.round(NETPOST_FUEL_RATE * 100)}%, tổng cước đã gồm VAT {Math.round(NETPOST_VAT_RATE * 100)}%).
              Thời gian tính đến trung tâm tỉnh/thành. Hotline: 1900 3351 · netpost.vn
            </p>
          </div>
        )}

        <p className="text-center text-xs text-slate-400 mt-6">
          Trang tra cứu công khai — ai có link cũng tra được, không cần đăng nhập.
        </p>
      </div>
    </div>
  );
}
