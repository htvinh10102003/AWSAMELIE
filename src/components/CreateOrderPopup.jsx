// Popup tao don hang moi tren Nhanh (bao cao dac biet).
// - O "Nhap nhanh" (tuy chon): dan cuc text chot don -> tu dien san pham,
//   ship, tong, thanh toan, khach hang (xem src/lib/quickOrderParse.js).
// - Form ben duoi tao tay day du, luc nao cung tao duoc binh thuong.
// - San pham khop theo ten voi product_inventories; dong nao khong khop
//   dung 1 thi bao do de chon tay — khong tu doan.
// - Dia chi doi ten tinh/quan/phuong thanh ID Nhanh (v1, 3 cap); cap nao
//   khong khop thi de trong ID, giu nguyen dia chi text (khong chan tao don).
import { useEffect, useMemo, useRef, useState } from 'react';
import { XCircle, Plus, Trash2, Search, Wand2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { parseQuickOrder, resolveQuickProduct, splitAddress, resolveAddressIds, productSearchTerm } from '../lib/quickOrderParse';

const DEPOTS = [
  { id: '180540', label: 'AMELIE' },
  { id: '225005', label: 'LUNARA' },
];

const escapeLike = (s) => String(s || '').replace(/[\\%_]/g, (c) => `\\${c}`);
const searchProducts = async (term) => {
  const t = String(term || '').trim();
  if (t.length < 2) return [];
  // Tim theo ten goc (bo hau to size): "Brenna S" -> "Brenna", vi ten
  // luu trong Nhanh chen ma so + mau o giua ("BRENNA 774 - Xanh mint - S").
  const q = productSearchTerm(t);
  const { data, error } = await supabase
    .from('product_inventories')
    .select('product_id, product_code, product_name')
    .or(`product_name.ilike.%${escapeLike(q)}%,product_code.ilike.%${escapeLike(q)}%`)
    .limit(20);
  if (error) return [];
  return data || [];
};
const fmtMoney = (n) => `${Number(n || 0).toLocaleString('vi-VN')}đ`;
const newLineKey = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export default function CreateOrderPopup({ onClose, onCreated, callNhanhActionRaw }) {
  const [quickText, setQuickText] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickMsg, setQuickMsg] = useState('');
  const [expectedTotal, setExpectedTotal] = useState(null);

  const [depotId, setDepotId] = useState('180540');
  const [lines, setLines] = useState([]);
  const [customerName, setCustomerName] = useState('');
  const [customerMobile, setCustomerMobile] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [cityId, setCityId] = useState('');
  const [districtId, setDistrictId] = useState('');
  const [wardId, setWardId] = useState('');
  const [cities, setCities] = useState([]);
  const [districts, setDistricts] = useState([]);
  const [wards, setWards] = useState([]);
  const [addrMsg, setAddrMsg] = useState('');
  const [shipFee, setShipFee] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState('cod');
  const [transferAmount, setTransferAmount] = useState('');
  const [transferAccountId, setTransferAccountId] = useState('');
  const [description, setDescription] = useState('');
  const [creating, setCreating] = useState(false);
  const [formMsg, setFormMsg] = useState('');
  const [createdId, setCreatedId] = useState(null);

  const locCache = useRef(new Map());
  const fetchLocations = async (type, parentId) => {
    const key = `${type}:${parentId || ''}`;
    if (locCache.current.has(key)) return locCache.current.get(key);
    const r = await callNhanhActionRaw('locations', parentId ? { type, parentId } : { type });
    const list = r?.success ? (r.data || []) : [];
    locCache.current.set(key, list);
    return list;
  };

  useEffect(() => {
    fetchLocations('CITY').then(setCities).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const productsTotal = useMemo(
    () => lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.price) || 0), 0),
    [lines],
  );
  const computedTotal = productsTotal + (Number(shipFee) || 0);
  const unresolvedLines = lines.filter((l) => !l.product_id);

  const loadDistricts = async (cid) => {
    setDistrictId('');
    setWardId('');
    setDistricts([]);
    setWards([]);
    if (!cid) return;
    const list = await fetchLocations('DISTRICT', cid);
    setDistricts(list);
  };
  const loadWards = async (did) => {
    setWardId('');
    setWards([]);
    if (!did) return;
    const list = await fetchLocations('WARD', did);
    setWards(list);
  };

  const applyAddressIds = async (addressText) => {
    setAddrMsg('');
    const split = splitAddress(addressText);
    if (!split.provinceName) return;
    try {
      const ids = await resolveAddressIds(split, fetchLocations);
      if (ids.cityId) {
        setCityId(String(ids.cityId));
        const ds = await fetchLocations('DISTRICT', ids.cityId);
        setDistricts(ds);
      }
      if (ids.districtId) {
        setDistrictId(String(ids.districtId));
        const ws = await fetchLocations('WARD', ids.districtId);
        setWards(ws);
      }
      if (ids.wardId) setWardId(String(ids.wardId));
      if (ids.unmatched.length > 0) {
        setAddrMsg(`Không khớp được ${ids.unmatched.join(', ')} — đã giữ nguyên địa chỉ text, vẫn tạo đơn được.`);
      }
    } catch {
      setAddrMsg('Không tải được danh sách địa chỉ Nhanh — đã giữ nguyên địa chỉ text, vẫn tạo đơn được.');
    }
  };

  const handleQuickFill = async () => {
    const parsed = parseQuickOrder(quickText);
    if (parsed.products.length === 0 && !parsed.customer.name && !parsed.customer.mobile) {
      setQuickMsg('Không tách được gì từ cục text này — kiểm tra lại định dạng hoặc nhập tay bên dưới.');
      return;
    }
    setQuickBusy(true);
    setQuickMsg('');
    try {
      const nextLines = [];
      for (const p of parsed.products) {
        const found = await searchProducts(p.name);
        const { product, candidates } = resolveQuickProduct(p.name, found);
        nextLines.push({
          key: newLineKey(),
          qty: p.qty,
          name: p.name,
          price: p.price,
          product_id: product?.product_id || '',
          product_code: product?.product_code || '',
          product_name: product?.product_name || '',
          candidates: product ? [] : candidates,
          searchTerm: product ? '' : p.name,
        });
      }
      setLines(nextLines);
      setCustomerName(parsed.customer.name);
      setCustomerMobile(parsed.customer.mobile);
      setCustomerAddress(parsed.customer.address);
      setShipFee(parsed.shipFee ?? 0);
      setPaymentMethod(parsed.paymentMethod);
      setExpectedTotal(parsed.expectedTotal);
      if (parsed.paymentMethod === 'transfer') setTransferAmount('');
      if (parsed.customer.address) await applyAddressIds(parsed.customer.address);
      const notes = [...parsed.warnings];
      const unresolved = nextLines.filter((l) => !l.product_id).length;
      if (unresolved > 0) notes.push(`${unresolved} dòng sản phẩm chưa khớp được — chọn tay ở cột sản phẩm.`);
      setQuickMsg(notes.length > 0 ? notes.join(' ') : 'Đã điền xong — kiểm tra lại rồi bấm Tạo đơn.');
    } finally {
      setQuickBusy(false);
    }
  };

  const updateLine = (key, patch) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };
  const removeLine = (key) => setLines((prev) => prev.filter((l) => l.key !== key));
  const addLine = () => setLines((prev) => [...prev, {
    key: newLineKey(), qty: 1, name: '', price: '', product_id: '', product_code: '', product_name: '', candidates: [], searchTerm: '',
  }]);

  const handleCreate = async () => {
    setFormMsg('');
    if (lines.length === 0) { setFormMsg('Chưa có sản phẩm nào.'); return; }
    if (unresolvedLines.length > 0) {
      setFormMsg(`Còn ${unresolvedLines.length} dòng sản phẩm chưa chọn được mã Nhanh (${unresolvedLines.map((l) => l.name || 'chưa nhập tên').join(', ')}).`);
      return;
    }
    if (lines.some((l) => !Number(l.quantity) || Number(l.quantity) <= 0 || Number(l.price) === '' || Number(l.price) < 0 || Number.isNaN(Number(l.price)))) {
      setFormMsg('Có dòng sản phẩm chưa đủ số lượng / giá.');
      return;
    }
    if (!customerName.trim() || !customerMobile.trim()) { setFormMsg('Thiếu tên hoặc số điện thoại người nhận.'); return; }
    if (!/^0\d{9}$/.test(customerMobile.replace(/[^\d]/g, ''))) { setFormMsg('Số điện thoại phải đủ 10 số, bắt đầu bằng 0.'); return; }
    if (!customerAddress.trim()) { setFormMsg('Thiếu địa chỉ người nhận.'); return; }
    setCreating(true);
    try {
      const body = {
        depotId: Number(depotId),
        products: lines.map((l) => ({ id: Number(l.product_id), quantity: Number(l.quantity), price: Number(l.price) })),
        customerName: customerName.trim(),
        customerMobile: customerMobile.replace(/[^\d]/g, ''),
        customerAddress: customerAddress.trim(),
        customerShipFee: Number(shipFee) || 0,
        paymentMethod,
        description: description.trim() || undefined,
      };
      if (cityId) body.cityId = Number(cityId);
      if (districtId) body.districtId = Number(districtId);
      if (wardId) body.wardId = Number(wardId);
      if (paymentMethod === 'transfer') {
        if (transferAmount !== '' && Number(transferAmount) > 0) body.transferAmount = Number(transferAmount);
        if (transferAccountId !== '' && Number(transferAccountId) > 0) body.transferAccountId = Number(transferAccountId);
      }
      const result = await callNhanhActionRaw('create', body);
      if (!result?.success) throw new Error(result?.message || 'Nhanh.vn từ chối tạo đơn.');
      const newId = result.data?.id;
      setCreatedId(newId || null);
      // Dong bo don moi ve DB de hien ngay trong bao cao (best-effort).
      if (newId) {
        try {
          await supabase.functions.invoke('sync-orders-by-ids', { body: { orderIds: [String(newId)] } });
        } catch { /* Don da tao tren Nhanh roi, dong bo se chay o lan keo sau */ }
      }
      if (onCreated) onCreated(newId);
    } catch (e) {
      setFormMsg('Lỗi tạo đơn: ' + (e.message || e));
    } finally {
      setCreating(false);
    }
  };

  if (createdId) {
    return (
      <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/50" onClick={onClose}>
        <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 text-center" onClick={(e) => e.stopPropagation()}>
          <h3 className="text-lg font-bold text-slate-900">Đã tạo đơn #{createdId} trên Nhanh</h3>
          <p className="text-sm text-slate-600 mt-2">Đơn đã đồng bộ về báo cáo. Tiếp tục gửi đơn sang hãng như đơn thường.</p>
          <button onClick={onClose} className="mt-5 px-5 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700">Đóng</button>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/50" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[92vh]" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-slate-900 flex justify-between items-center bg-slate-900">
          <div>
            <h3 className="font-bold text-white">Tạo đơn hàng</h3>
            <p className="text-xs text-slate-300 mt-1">Tạo đơn mới trên Nhanh.vn — chưa gắn hãng vận chuyển, gửi sang hãng sau như đơn thường.</p>
          </div>
          <button onClick={onClose} className="text-slate-300 hover:text-white"><XCircle size={20} /></button>
        </div>

        <div className="p-5 overflow-y-auto space-y-5">
          {/* Nhap nhanh (tuy chon) */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-600">Nhập nhanh (tùy chọn) — dán cục text chốt đơn vào đây</label>
            <textarea
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              rows={5}
              placeholder={'- 1 Tên sản phẩm S:100k\n- Ship:0\n- Tổng:100k\n- Hình thức tt: cod\n- Tên: VinhStudio\n- Sdt:0999999999\n- D/C: example, phường abc, quận abc, Hà Nội'}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700"
            />
            <div className="flex items-center gap-2">
              <button onClick={handleQuickFill} disabled={quickBusy || !quickText.trim()} className="px-3 py-2 bg-slate-800 text-white text-sm font-bold rounded-xl hover:bg-slate-900 disabled:opacity-50 flex items-center gap-1.5">
                <Wand2 size={14} /> {quickBusy ? 'Đang điền...' : 'Điền tự động'}
              </button>
              {quickMsg && <p className="text-xs text-slate-600">{quickMsg}</p>}
            </div>
          </div>

          {/* Kho */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-600">Kho xuất hàng</label>
            <select value={depotId} onChange={(e) => setDepotId(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700">
              {DEPOTS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </div>

          {/* San pham */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-xs font-bold text-slate-600">Sản phẩm</label>
              <button onClick={addLine} className="px-2 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-50 rounded-lg flex items-center gap-1"><Plus size={13} /> Thêm dòng</button>
            </div>
            {lines.length === 0 && <p className="text-xs text-slate-500">Chưa có sản phẩm — bấm Thêm dòng hoặc dùng Nhập nhanh ở trên.</p>}
            {lines.map((l) => (
              <ProductLineRow key={l.key} line={l} onChange={(patch) => updateLine(l.key, patch)} onRemove={() => removeLine(l.key)} />
            ))}
            <div className="flex justify-between text-sm pt-1">
              <span className="text-slate-600">Tiền hàng: <b className="text-slate-900">{fmtMoney(productsTotal)}</b></span>
              <span className="text-slate-600">Ship: <b className="text-slate-900">{fmtMoney(shipFee)}</b></span>
              <span className="text-slate-600">Tổng: <b className="text-slate-900">{fmtMoney(computedTotal)}</b></span>
            </div>
            {expectedTotal !== null && expectedTotal !== computedTotal && (
              <p className="text-xs text-amber-700">Tổng trong text ({fmtMoney(expectedTotal)}) lệch với tổng tính được ({fmtMoney(computedTotal)}) — kiểm tra lại giá từng sản phẩm.</p>
            )}
          </div>

          {/* Nguoi nhan */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-600">Người nhận</label>
            <div className="grid grid-cols-2 gap-2">
              <input value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Tên người nhận *" className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700" />
              <input value={customerMobile} onChange={(e) => setCustomerMobile(e.target.value)} placeholder="Số điện thoại *" inputMode="tel" className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700" />
            </div>
            <textarea
              value={customerAddress}
              onChange={(e) => { setCustomerAddress(e.target.value); }}
              onBlur={() => { if (customerAddress.trim()) applyAddressIds(customerAddress); }}
              rows={2}
              placeholder="Địa chỉ (số nhà, đường, khu dân cư...) *"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700"
            />
            <div className="grid grid-cols-3 gap-2">
              <select value={cityId} onChange={(e) => { setCityId(e.target.value); loadDistricts(e.target.value); }} className="px-2 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700">
                <option value="">Tỉnh / Thành phố</option>
                {cities.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
              <select value={districtId} onChange={(e) => { setDistrictId(e.target.value); loadWards(e.target.value); }} disabled={!cityId} className="px-2 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700 disabled:opacity-50">
                <option value="">Quận / Huyện</option>
                {districts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <select value={wardId} onChange={(e) => setWardId(e.target.value)} disabled={!districtId} className="px-2 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700 disabled:opacity-50">
                <option value="">Phường / Xã</option>
                {wards.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
            </div>
            {addrMsg && <p className="text-xs text-amber-700">{addrMsg}</p>}
          </div>

          {/* Thanh toan + van chuyen */}
          <div className="space-y-2">
            <label className="block text-xs font-bold text-slate-600">Thanh toán &amp; vận chuyển</label>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex items-center gap-1 text-xs font-medium text-slate-600">
                Phí ship báo khách
                <input type="number" min="0" value={shipFee} onChange={(e) => setShipFee(e.target.value === '' ? '' : Number(e.target.value))} className="flex-1 px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700" />
              </label>
              <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700">
                <option value="cod">COD (thu hộ khi giao)</option>
                <option value="transfer">Chuyển khoản</option>
              </select>
            </div>
            {paymentMethod === 'transfer' && (
              <div className="grid grid-cols-2 gap-2">
                <input type="number" min="0" value={transferAmount} onChange={(e) => setTransferAmount(e.target.value)} placeholder="Tiền đã chuyển khoản" className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700" />
                <input type="number" min="0" value={transferAccountId} onChange={(e) => setTransferAccountId(e.target.value)} placeholder="ID tài khoản nhận (Nhanh, tùy chọn)" className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700" />
              </div>
            )}
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} placeholder="Ghi chú đơn (tùy chọn)" className="w-full px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700" />
          </div>

          {formMsg && <p className="text-sm text-red-600">{formMsg}</p>}
        </div>

        <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-2 bg-slate-50">
          <button onClick={onClose} disabled={creating} className="px-4 py-2.5 text-sm font-bold text-slate-600 hover:bg-slate-100 rounded-xl disabled:opacity-50">Hủy</button>
          <button onClick={handleCreate} disabled={creating || lines.length === 0} className="px-5 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-50">
            {creating ? 'Đang tạo đơn...' : `Tạo đơn (${fmtMoney(computedTotal)})`}
          </button>
        </div>
      </div>
    </div>
  );
}

// 1 dong san pham: tim SP theo ten (goi y tu product_inventories),
// chon dung 1 thi khoa lai; chua khop thi bao do + goi y de chon tay.
function ProductLineRow({ line, onChange, onRemove }) {
  const [suggests, setSuggests] = useState([]);
  const [searching, setSearching] = useState(false);
  const [showSuggests, setShowSuggests] = useState(false);
  const timer = useRef(null);

  const runSearch = (term) => {
    onChange({ searchTerm: term, product_id: '', product_name: '', product_code: '', candidates: [] });
    if (timer.current) clearTimeout(timer.current);
    if (term.trim().length < 2) { setSuggests([]); return; }
    setSearching(true);
    timer.current = setTimeout(async () => {
      const list = await searchProducts(term);
      setSuggests(list);
      setSearching(false);
      setShowSuggests(true);
    }, 300);
  };

  const pick = (p) => {
    onChange({
      product_id: String(p.product_id), product_code: p.product_code || '', product_name: p.product_name,
      name: p.product_name, searchTerm: '', candidates: [],
    });
    setSuggests([]);
    setShowSuggests(false);
  };

  const unresolved = !line.product_id;
  return (
    <div className={`border rounded-xl p-2 space-y-2 ${unresolved ? 'border-red-300 bg-red-50/50' : 'border-slate-200'}`}>
      <div className="flex items-center gap-2">
        {line.product_id ? (
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-slate-900 truncate" title={line.product_name}>{line.product_name}</p>
            <p className="text-xs text-slate-500">Mã Nhanh: {line.product_id}{line.product_code ? ` · ${line.product_code}` : ''}</p>
          </div>
        ) : (
          <div className="flex-1 min-w-0 relative">
            <div className="flex items-center gap-1 border border-slate-300 rounded-lg bg-white px-2">
              <Search size={14} className="text-slate-400 shrink-0" />
              <input
                value={line.searchTerm ?? line.name ?? ''}
                onChange={(e) => runSearch(e.target.value)}
                onFocus={() => { if (suggests.length > 0) setShowSuggests(true); }}
                onBlur={() => setTimeout(() => setShowSuggests(false), 200)}
                placeholder="Gõ tên sản phẩm để tìm..."
                className="flex-1 min-w-0 py-2 text-sm outline-none"
              />
              {searching && <span className="text-xs text-slate-400">...</span>}
            </div>
            {showSuggests && suggests.length > 0 && (
              <div className="absolute z-10 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-lg shadow-lg max-h-48 overflow-y-auto">
                {suggests.map((p) => (
                  <button key={p.product_id} type="button" onMouseDown={() => pick(p)} className="w-full text-left px-3 py-2 text-sm hover:bg-slate-100">
                    <span className="font-medium">{p.product_name}</span>
                    <span className="text-xs text-slate-500"> · {p.product_code || p.product_id}</span>
                  </button>
                ))}
              </div>
            )}
            {line.candidates?.length > 0 && (
              <div className="mt-1 space-y-1">
                <p className="text-xs text-amber-700">Tên này khớp {line.candidates.length} sản phẩm — chọn 1:</p>
                {line.candidates.map((p) => (
                  <button key={p.product_id} type="button" onClick={() => pick(p)} className="block w-full text-left px-2 py-1 text-xs bg-white border border-slate-200 rounded-lg hover:border-slate-700">
                    {p.product_name} · {p.product_code || p.product_id}
                  </button>
                ))}
              </div>
            )}
            {!line.product_id && line.name && (
              <p className="text-xs text-red-600 mt-1">Chưa khớp được “{line.name}” — gõ tên để tìm và chọn đúng sản phẩm.</p>
            )}
          </div>
        )}
        <input
          type="number" min="1" value={line.qty}
          onChange={(e) => onChange({ qty: e.target.value === '' ? '' : Number(e.target.value) })}
          className="w-16 px-2 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700 text-center"
          title="Số lượng"
        />
        <input
          type="number" min="0" value={line.price}
          onChange={(e) => onChange({ price: e.target.value === '' ? '' : Number(e.target.value) })}
          className="w-28 px-2 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-slate-700 text-right"
          title="Giá 1 sản phẩm (đ)"
        />
        <button type="button" onClick={onRemove} className="text-slate-400 hover:text-red-600 shrink-0" title="Xóa dòng"><Trash2 size={16} /></button>
      </div>
      {line.product_id && (
        <button type="button" onClick={() => onChange({ product_id: '', product_name: '', product_code: '', searchTerm: line.product_name || line.name || '' })} className="text-xs text-slate-500 hover:text-slate-800">
          Đổi sản phẩm khác
        </button>
      )}
    </div>
  );
}
