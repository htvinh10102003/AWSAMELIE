import { useState, useEffect, useMemo } from 'react';
import { supabase } from '../lib/supabase';
import { Search, Download, Copy, Loader2, PackageSearch, RefreshCw, PackageX, X } from 'lucide-react';

// Trang Check hàng giục về: đơn tạo hơn N ngày mà vẫn chưa đủ hàng
// (nhóm holding — đang giữ hàng do thiếu 1 SP nào đó — hoặc outOfStock
// — hết hàng — của wms-allocation). Tổng hợp theo sản phẩm thành 1 bảng
// thật (kiểu bảng Đơn in): tổng SL CÒN THIẾU của từng SP (số hàng phải
// giục về); bấm vào 1 dòng SP thì mở POPUP danh sách đơn của SP đó,
// trong popup có copy ID đơn + xuất Excel.
// N (số ngày) chỉnh trong Admin (system_configs key 'urge_back_days').
export const URGE_BACK_DAYS_DEFAULT = 7;
export const URGE_BACK_DAYS_KEY = 'urge_back_days';

const CHANNEL_NAMES = {
    '1': 'Admin', '2': 'Website', '10': 'API', '20': 'Facebook', '21': 'Instagram',
    '41': 'Lazada', '42': 'Shopee', '43': 'Sendo', '45': 'Tiki', '48': 'Tiktok Shop',
    '49': 'Zalo OA', '50': 'Shopee chat', '51': 'Lazada chat', '52': 'Zalo cá nhân'
};

const PAGE_SIZE_OPTIONS = [20, 50];

const fmtDateTime = (s) => {
    if (!s) return 'Chưa có';
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleString('vi-VN');
};

// Ngày ISO yyyy-mm-dd (từ sheet Hàng đặt chưa về) -> dd/mm/yyyy,
// không qua Date để tránh lệch múi giờ.
export const fmtIsoDate = (iso) => {
    if (!iso) return '—';
    const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso);
};

// Chuẩn hoá tên SP để gộp nhóm (cùng SP viết hoa/thường/khoảng trắng khác nhau).
export const normalizeProductKey = (name) => {
    return String(name || '').normalize('NFC').toLowerCase().trim().replace(/\s+/g, ' ');
};

export const parseUrgeDays = (value) => {
    const n = Number.parseInt(String(value ?? '').trim(), 10);
    return Number.isFinite(n) && n >= 1 ? n : URGE_BACK_DAYS_DEFAULT;
};

// Đơn đạt điều kiện: tạo cách đây ĐÚNG HƠN N ngày (so bằng mili-giây,
// không làm tròn ngày). created_at lỗi thì loại (không chứng minh được tuổi đơn).
export const filterEligibleOrders = (orders, days, nowMs) => {
    const n = parseUrgeDays(days);
    const cutoffMs = (nowMs ?? Date.now()) - n * 86400000;
    return (orders || []).filter((o) => {
        const t = new Date(o?.created_at).getTime();
        return Number.isFinite(t) && t < cutoffMs;
    });
};

export const applyUrgeFilters = (orders, { channel, creator }) => {
    return (orders || []).filter((o) => {
        if (channel && String(o?.sale_channel ?? '') !== String(channel)) return false;
        if (creator && (o?.created_by_name || 'Hệ thống') !== creator) return false;
        return true;
    });
};

// Mã SKU của 1 item thiếu trong 1 đơn: khớp theo tên SP với
// order_products của đơn (product_code ở đây là mã SKU thật, code-first).
export const resolveSkuForShortItem = (order, shortName) => {
    const rows = Array.isArray(order?.order_products) ? order.order_products : [];
    const key = normalizeProductKey(shortName);
    const hit = rows.find((p) => normalizeProductKey(p?.product_name) === key && String(p?.product_code || '').trim());
    return hit ? String(hit.product_code).trim().toUpperCase() : '';
};

// Tổng hợp theo SP từ debug_shortItems của wms-allocation (chỉ những
// item còn thiếu: allocated < req). totalMissing = tổng SL còn thiếu
// (số hàng phải giục về); orderCount = số đơn có SP đó đang thiếu.
// Gộp theo mã SKU (tra từ order_products); SP nào không tra được SKU
// thì gộp theo tên, sku = '' (không đối chiếu được với sheet đặt hàng).
export const buildUrgeSummary = (orders) => {
    const map = new Map();
    (orders || []).forEach((o) => {
        const shorts = Array.isArray(o?.debug_shortItems) ? o.debug_shortItems : [];
        const seenInOrder = new Set();
        shorts.forEach((it) => {
            const missing = Number(it?.missing || 0);
            if (!(missing > 0)) return;
            const name = String(it?.name || '').trim();
            if (!name) return;
            const sku = resolveSkuForShortItem(o, name);
            const key = sku ? `sku:${sku}` : `name:${normalizeProductKey(name)}`;
            if (!map.has(key)) {
                map.set(key, { key, sku, name, totalMissing: 0, orderCount: 0, orderIds: [] });
            }
            const row = map.get(key);
            row.totalMissing += missing;
            if (!seenInOrder.has(key)) {
                seenInOrder.add(key);
                row.orderCount += 1;
                row.orderIds.push(String(o.id));
            }
        });
    });
    return [...map.values()].sort((a, b) => (b.totalMissing - a.totalMissing) || a.name.localeCompare(b.name));
};

// SP chỉ thuộc 1 trong 2 kho (AMELIE hoặc LUNARA, không trùng nhau)
// nên chỉ 1 trong 2 sheet có thông tin đặt hàng của nó — lấy bên nào có.
export const pickOrderedInfo = (row) => {
    return row?.orderedAmelie || row?.orderedLunara || null;
};

// Gắn thông tin đặt hàng từ 2 sheet Hàng đặt chưa về (kho AMELIE +
// kho LUNARA) vào từng dòng SP (khớp theo mã SKU). Không có trong sheet
// của kho nào -> orderedAmelie / orderedLunara = null (chưa đặt ở kho đó).
// CHÚ Ý: edge trả về camelCase (latestDate/totalNotArrived/orderCount)
// — đọc đúng tên key, nếu đọc snake_case thì SL chưa về luôn ra 0.
export const mergeOrderedInfo = (rows, ordered) => {
    return (rows || []).map((r) => {
        const pick = (map) => {
            const info = r.sku ? (map?.[r.sku] || null) : null;
            return info ? {
                latestDate: info.latestDate || '',
                totalNotArrived: Number(info.totalNotArrived || 0),
                orderCount: Number(info.orderCount || 0),
            } : null;
        };
        return { ...r, orderedAmelie: pick(ordered?.amelie), orderedLunara: pick(ordered?.lunara) };
    });
};

export const filterSummaryByName = (rows, query) => {
    const q = normalizeProductKey(query);
    if (!q) return rows || [];
    return (rows || []).filter((r) => normalizeProductKey(r.name).includes(q));
};

// Item thiếu của 1 SP trong 1 đơn: { req, missing } (null nếu đơn không thiếu SP đó).
export const shortItemForOrder = (order, productKey) => {
    const shorts = Array.isArray(order?.debug_shortItems) ? order.debug_shortItems : [];
    const it = shorts.find((x) => normalizeProductKey(x?.name) === productKey && Number(x?.missing || 0) > 0);
    if (!it) return null;
    return { req: Number(it.req || 0), missing: Number(it.missing || 0) };
};

// Danh sách đơn của 1 SP (đơn cũ nhất lên trước — giục đơn cũ trước).
export const ordersForProduct = (orders, productKey) => {
    return (orders || [])
        .map((o) => ({ order: o, item: shortItemForOrder(o, productKey) }))
        .filter((x) => x.item)
        .sort((a, b) => new Date(a.order.created_at).getTime() - new Date(b.order.created_at).getTime())
        .map(({ order, item }) => ({ order, reqQty: item.req, missingQty: item.missing }));
};

// Dòng Excel: 1 dòng / 1 đơn của SP đang mở.
export const buildUrgeExportRows = (orderRows, statusName, channelName) => {
    return (orderRows || []).map(({ order, reqQty, missingQty }) => ({
        'ID đơn': String(order.id ?? ''),
        'Mã vận đơn': order.carrier_code || '',
        'Trạng thái': statusName(order.status),
        'Kênh bán': channelName(order.sale_channel),
        'Người tạo': order.created_by_name || 'Hệ thống',
        'Ngày tạo': order.created_at ? fmtDateTime(order.created_at) : '',
        'SL đặt': reqQty,
        'SL thiếu': missingQty,
    }));
};

// Lọc SP chưa đặt hàng: không có trong cả 2 sheet Hàng đặt chưa về
// (orderedAmelie và orderedLunara đều null). SP không tra được mã SKU
// cũng rơi vào nhóm này vì không đối chiếu được với sheet.
export const filterNotOrdered = (rows, only) => {
    if (!only) return rows || [];
    return (rows || []).filter((r) => !r.orderedAmelie && !r.orderedLunara);
};

// SL đang về (cả 2 kho) = tổng "SL chưa về" của AMELIE + LUNARA.
// Sheet nào chưa đọc được thì tính là 0 (bảng hiện "—" để nhận biết).
export const totalOnWay = (row) => {
    return (row?.orderedAmelie?.totalNotArrived || 0) + (row?.orderedLunara?.totalNotArrived || 0);
};

// Lọc SP cần đặt thêm: SL cần (tổng SL còn thiếu) lớn hơn SL đang về.
export const filterNeedMore = (rows, only) => {
    if (!only) return rows || [];
    return (rows || []).filter((r) => (r.totalMissing || 0) > totalOnWay(r));
};

// Dòng Excel tổng hợp: 1 dòng / 1 SP (toàn bộ bảng sau khi lọc/tìm).
// 2 cột đặt hàng ghi chung (không tách kho vì SP chỉ thuộc 1 kho):
// có thông tin -> ngày + SL; cả 2 sheet đã đọc mà không có -> 'Chưa đặt';
// còn sheet chưa đọc được -> '—' (chưa xác định được).
export const buildUrgeSummaryExportRows = (rows, ordered) => {
    const bothLoaded = ordered?.amelie?.loaded && ordered?.lunara?.loaded;
    return (rows || []).map((r, i) => {
        const info = pickOrderedInfo(r);
        return {
            'STT': i + 1,
            'Sản phẩm': r.name || '',
            'Mã SKU': r.sku || '',
            'SL thiếu': r.totalMissing || 0,
            'Số đơn': r.orderCount || 0,
            'Ngày đặt gần nhất': info ? fmtIsoDate(info.latestDate) : (bothLoaded ? 'Chưa đặt' : '—'),
            'Hàng đặt chưa về': info ? info.totalNotArrived : (bothLoaded ? 'Chưa đặt' : '—'),
        };
    });
};

export default function CheckHangGiucVe() {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [days, setDays] = useState(URGE_BACK_DAYS_DEFAULT);
    const [orders, setOrders] = useState([]);
    const [statusDict, setStatusDict] = useState({});
    const [channelFilter, setChannelFilter] = useState('');
    const [creatorFilter, setCreatorFilter] = useState('');
    const [productQuery, setProductQuery] = useState('');
    const [onlyNotOrdered, setOnlyNotOrdered] = useState(false);
    const [onlyNeedMore, setOnlyNeedMore] = useState(false);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(20);
    const [popupRow, setPopupRow] = useState(null);
    const [copyMsg, setCopyMsg] = useState('');
    const [exportMsg, setExportMsg] = useState('');
    const [exporting, setExporting] = useState(false);
    const [exportAllMsg, setExportAllMsg] = useState('');
    const [exportingAll, setExportingAll] = useState(false);
    // Sheet Hàng đặt chưa về (2 kho): mỗi kho { loaded, bySku }.
    // loaded = false khi sheet chưa cấu hình / đọc lỗi -> cột hiện "—"
    // (không phải "Chưa đặt") để không nhầm với SP chưa đặt hàng thật.
    const [orderedData, setOrderedData] = useState({
        amelie: { loaded: false, bySku: {} },
        lunara: { loaded: false, bySku: {} },
    });
    const [orderedNote, setOrderedNote] = useState('');

    const loadAll = async () => {
        setLoading(true);
        setError('');
        setPopupRow(null);
        try {
            const [{ data: cfg }, { data: statuses }, alloc, orderedRes] = await Promise.all([
                supabase.from('system_configs').select('value').eq('key', URGE_BACK_DAYS_KEY).maybeSingle(),
                supabase.from('order_statuses').select('id,name'),
                supabase.functions.invoke('wms-allocation'),
                // 2 sheet Hàng đặt chưa về (AMELIE + LUNARA): đọc lỗi thì
                // chỉ mất 2 dòng ngày đặt/SL chưa về, trang vẫn chạy.
                supabase.functions.invoke('sync-sheets', { body: { type: 'ordered' } }),
            ]);
            if (alloc.error) throw alloc.error;
            const debug = orderedRes?.data?.debug || {};
            const readOrdered = (sheet) => {
                if (!sheet) return { loaded: false, bySku: {}, problem: 'Edge chưa trả dữ liệu sheet.' };
                if (sheet.error) return { loaded: false, bySku: {}, problem: sheet.error };
                if (sheet.skipped) return { loaded: false, bySku: {}, problem: 'Chưa cấu hình link sheet trong Admin.' };
                const map = {};
                (sheet.skus || []).forEach((s) => { if (s?.sku) map[String(s.sku).toUpperCase()] = s; });
                return { loaded: true, bySku: map, problem: '' };
            };
            const am = readOrdered(debug.ordered_sheet);
            const lu = readOrdered(debug.ordered_sheet_lunara);
            setOrderedData({ amelie: am, lunara: lu });
            const problems = [];
            if (am.problem) problems.push(`AMELIE: ${am.problem}`);
            if (lu.problem) problems.push(`LUNARA: ${lu.problem}`);
            setOrderedNote(problems.join(' '));
            const dict = {};
            statuses?.forEach((s) => { dict[s.id] = s.name; });
            setStatusDict(dict);
            setDays(parseUrgeDays(cfg?.value));
            const data = alloc.data || { printable: [], holding: [], outOfStock: [] };
            setOrders([...(data.holding || []), ...(data.outOfStock || [])]);
        } catch (e) {
            setError(e.message || 'Không tải được dữ liệu, thử lại sau.');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => { loadAll(); }, []);

    const eligibleOrders = useMemo(() => filterEligibleOrders(orders, days, Date.now()), [orders, days]);
    const filteredOrders = useMemo(
        () => applyUrgeFilters(eligibleOrders, { channel: channelFilter, creator: creatorFilter }),
        [eligibleOrders, channelFilter, creatorFilter]
    );
    const summary = useMemo(
        () => mergeOrderedInfo(buildUrgeSummary(filteredOrders), { amelie: orderedData.amelie.bySku, lunara: orderedData.lunara.bySku }),
        [filteredOrders, orderedData]
    );
    const searchedSummary = useMemo(
        () => filterNeedMore(filterNotOrdered(filterSummaryByName(summary, productQuery), onlyNotOrdered), onlyNeedMore),
        [summary, productQuery, onlyNotOrdered, onlyNeedMore]
    );
    const notOrderedCount = useMemo(() => filterNotOrdered(summary, true).length, [summary]);
    const needMoreCount = useMemo(() => filterNeedMore(summary, true).length, [summary]);
    const totalPages = Math.max(1, Math.ceil(searchedSummary.length / pageSize));
    const safePage = Math.min(page, totalPages);
    const pageRows = searchedSummary.slice((safePage - 1) * pageSize, safePage * pageSize);

    const creatorOptions = useMemo(() => {
        const set = new Set(eligibleOrders.map((o) => o?.created_by_name || 'Hệ thống'));
        return [...set].sort((a, b) => a.localeCompare(b));
    }, [eligibleOrders]);
    const channelOptions = useMemo(() => {
        const set = new Set(eligibleOrders.map((o) => String(o?.sale_channel ?? '')).filter(Boolean));
        return [...set].sort();
    }, [eligibleOrders]);

    // Danh sách đơn của SP đang mở popup: khớp theo TÊN SP (chuẩn hoá),
    // vì debug_shortItems chỉ mang tên chứ không mang mã SKU — không
    // dùng row.key ('sku:...'/'name:...') vì nó không khớp tên nào cả.
    const popupOrders = useMemo(() => {
        if (!popupRow) return [];
        return ordersForProduct(filteredOrders, normalizeProductKey(popupRow.name));
    }, [popupRow, filteredOrders]);

    const resetFilters = () => {
        setChannelFilter('');
        setCreatorFilter('');
        setProductQuery('');
        setOnlyNotOrdered(false);
        setOnlyNeedMore(false);
        setPage(1);
        setPopupRow(null);
    };

    const openPopup = (row) => {
        setPopupRow(row);
        setCopyMsg('');
        setExportMsg('');
    };
    const closePopup = () => setPopupRow(null);

    const handleCopyIds = async () => {
        if (popupOrders.length === 0) return;
        const text = popupOrders.map(({ order }) => String(order.id)).join('\n');
        try {
            await navigator.clipboard.writeText(text);
            setCopyMsg(`Đã copy ${popupOrders.length} ID đơn.`);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); setCopyMsg(`Đã copy ${popupOrders.length} ID đơn.`); }
            catch { setCopyMsg('Không copy được — thử chọn tay trong bảng.'); }
            document.body.removeChild(ta);
        }
        setTimeout(() => setCopyMsg(''), 4000);
    };

    const handleExportExcel = async () => {
        if (popupOrders.length === 0) return;
        setExporting(true);
        setExportMsg(`Đang xuất file Excel cho ${popupOrders.length} đơn...`);
        try {
            const XLSX = await import('xlsx');
            const rows = buildUrgeExportRows(
                popupOrders,
                (code) => statusDict[code] || `Mã ${code}`,
                (ch) => CHANNEL_NAMES[String(ch)] || String(ch ?? '')
            );
            const worksheet = XLSX.utils.json_to_sheet(rows);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'GiucVe');
            const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
            XLSX.writeFile(workbook, `check-hang-giuc-ve_${stamp}.xlsx`);
            setExportMsg('Đã xuất file Excel thành công.');
        } catch (e) {
            setExportMsg(`Lỗi xuất Excel: ${e.message || 'không rõ nguyên nhân'}`);
        } finally {
            setExporting(false);
            setTimeout(() => setExportMsg(''), 4000);
        }
    };

    const handleExportAllExcel = async () => {
        if (searchedSummary.length === 0) return;
        setExportingAll(true);
        setExportAllMsg(`Đang xuất file Excel cho ${searchedSummary.length} sản phẩm...`);
        try {
            const XLSX = await import('xlsx');
            const rows = buildUrgeSummaryExportRows(searchedSummary, orderedData);
            const worksheet = XLSX.utils.json_to_sheet(rows);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'TongHop');
            const stamp = new Date().toISOString().slice(0, 10).replaceAll('-', '');
            XLSX.writeFile(workbook, `check-hang-giuc-ve_tong-hop_${stamp}.xlsx`);
            setExportAllMsg('Đã xuất file Excel toàn bộ thành công.');
        } catch (e) {
            setExportAllMsg(`Lỗi xuất Excel: ${e.message || 'không rõ nguyên nhân'}`);
        } finally {
            setExportingAll(false);
            setTimeout(() => setExportAllMsg(''), 4000);
        }
    };

    // Ô "Hàng đặt chưa về" đã gộp 2 kho (không ghi tên kho vì SP chỉ
    // thuộc 1 kho): 2 dòng "Ngày đặt gần nhất" + "Hàng đặt chưa về".
    // Không có trong sheet nào mà cả 2 sheet đã đọc -> "Chưa đặt";
    // còn sheet chưa đọc được -> "—" (chưa xác định được).
    const orderedCell = (row) => {
        const bothLoaded = orderedData.amelie.loaded && orderedData.lunara.loaded;
        const info = pickOrderedInfo(row);
        if (!info) {
            return bothLoaded
                ? <span className="font-bold text-amber-600">Chưa đặt</span>
                : <span className="text-slate-400">—</span>;
        }
        return (
            <span>
                <span className="block text-xs font-medium text-slate-700">Ngày đặt gần nhất: <span className="font-bold text-slate-800">{fmtIsoDate(info.latestDate)}</span></span>
                <span className="block text-xs font-medium text-slate-700 mt-0.5">Hàng đặt chưa về: <span className="font-bold text-slate-900">{info.totalNotArrived}</span></span>
            </span>
        );
    };

    return (
        <div className="space-y-5">
            <div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">Check hàng giục về</h1>
            </div>

            <div className="border border-slate-200 rounded-2xl p-5 space-y-4 bg-white shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex flex-wrap items-center gap-3 flex-1">
                        <div className="relative min-w-[240px] flex-1">
                            <input
                                type="text" value={productQuery}
                                onChange={(e) => { setProductQuery(e.target.value); setPage(1); setPopupRow(null); }}
                                placeholder="Tìm tên/mã SP..."
                                className="w-full pl-10 pr-3 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-500 bg-white transition-colors"
                            />
                            <Search className="absolute left-3 top-2.5 text-slate-400" size={16} />
                        </div>
                        <div className="w-[150px]">
                            <select value={channelFilter} onChange={(e) => { setChannelFilter(e.target.value); setPage(1); setPopupRow(null); }} className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-500 bg-white transition-colors">
                                <option value="">Tất cả sàn</option>
                                {channelOptions.map((ch) => (
                                    <option key={ch} value={ch}>{CHANNEL_NAMES[ch] || `Kênh ${ch}`}</option>
                                ))}
                            </select>
                        </div>
                        <div className="w-[250px]">
                            <select value={creatorFilter} onChange={(e) => { setCreatorFilter(e.target.value); setPage(1); setPopupRow(null); }} className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-xl outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-500 bg-white transition-colors">
                                <option value="">Tất cả người tạo</option>
                                {creatorOptions.map((c) => (
                                    <option key={c} value={c}>{c}</option>
                                ))}
                            </select>
                        </div>
                        <button onClick={() => { setOnlyNotOrdered((v) => !v); setPage(1); setPopupRow(null); }} className={`px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 shadow-sm border transition-colors ${onlyNotOrdered ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                            Chưa đặt ({notOrderedCount})
                        </button>
                        <button onClick={() => { setOnlyNeedMore((v) => !v); setPage(1); setPopupRow(null); }} className={`px-4 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 shadow-sm border transition-colors ${onlyNeedMore ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                            Cần đặt thêm ({needMoreCount})
                        </button>
                    </div>
                    <div className="flex items-center gap-2">
                        <button onClick={loadAll} disabled={loading} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl hover:bg-slate-50 disabled:opacity-50 flex items-center gap-2 shadow-sm">
                            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Tải lại
                        </button>
                        {(channelFilter || creatorFilter || productQuery || onlyNotOrdered || onlyNeedMore) && (
                            <button onClick={resetFilters} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl hover:bg-slate-50 flex items-center gap-2 shadow-sm">
                                Xóa lọc
                            </button>
                        )}
                    </div>
                </div>
                <p className="text-xs text-slate-400 font-medium">
                    Số ngày N = {days} (đổi trong Admin → Cài đặt báo cáo Check hàng giục về). Lọc sàn / người tạo áp cho cả bảng tổng hợp lẫn danh sách đơn; lọc Chưa đặt / Cần đặt thêm chỉ lọc bảng tổng hợp.
                </p>
                {orderedNote && (
                    <p className="text-xs text-amber-600 font-medium">Sheet Hàng đặt chưa về: {orderedNote}</p>
                )}
                {error && (
                    <p className="text-sm font-medium text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>
                )}
            </div>

            {loading ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center shadow-sm">
                    <Loader2 size={28} className="mx-auto text-slate-300 animate-spin mb-2" />
                    <p className="text-sm font-medium text-slate-500">Đang tính tồn kho các đơn chưa đủ hàng...</p>
                </div>
            ) : searchedSummary.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-2xl p-6 text-center shadow-sm">
                    <PackageX size={28} className="mx-auto text-slate-300 mb-2" />
                    <p className="text-sm font-medium text-slate-500">Không có sản phẩm nào thiếu hàng trong các đơn tạo hơn {days} ngày.</p>
                </div>
            ) : (
                <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-base font-bold text-slate-900">
                            {searchedSummary.length} sản phẩm thiếu hàng · {filteredOrders.length} đơn chưa đủ hàng
                        </h2>
                        <div className="flex flex-wrap items-center gap-2">
                            <button onClick={handleExportAllExcel} disabled={exportingAll || searchedSummary.length === 0} className="px-4 py-2.5 bg-green-600 text-white text-sm font-bold rounded-xl hover:bg-green-700 disabled:opacity-50 flex items-center gap-2 shadow-sm">
                                {exportingAll ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                                {exportingAll ? 'Đang xuất...' : 'Xuất Excel toàn bộ'}
                            </button>
                            <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
                                Hiển thị
                                <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }} className="px-2 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold bg-white focus:outline-none">
                                    {PAGE_SIZE_OPTIONS.map((n) => (<option key={n} value={n}>{n} / trang</option>))}
                                </select>
                            </label>
                        </div>
                    </div>
                    {exportAllMsg && (
                        <p className="text-sm font-medium text-slate-600">{exportAllMsg}</p>
                    )}

                    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm min-w-[1020px]">
                                <thead>
                                    <tr className="text-left text-xs text-slate-500 border-b border-slate-200 bg-slate-50">
                                        <th className="px-4 py-3 font-bold w-12">STT</th>
                                        <th className="px-4 py-3 font-bold">Sản phẩm</th>
                                        <th className="px-3 py-3 font-bold text-right">SL thiếu</th>
                                        <th className="px-3 py-3 font-bold text-right">Số đơn</th>
                                        <th className="px-3 py-3 font-bold">Hàng đặt chưa về</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pageRows.map((row, idx) => (
                                        <tr key={row.key} onClick={() => openPopup(row)} className="border-b border-slate-100 last:border-0 hover:bg-slate-50 cursor-pointer">
                                            <td className="px-4 py-3 font-bold text-slate-500">{(safePage - 1) * pageSize + idx + 1}</td>
                                            <td className="px-4 py-3">
                                                <span className="block font-bold text-slate-900">{row.name}</span>
                                                <span className="block text-xs font-mono text-slate-500 mt-0.5">{row.sku || 'Không tra được mã SKU'}</span>
                                            </td>
                                            <td className="px-3 py-3 text-right font-bold text-red-600 text-base">{row.totalMissing}</td>
                                            <td className="px-3 py-3 text-right font-bold text-slate-800">{row.orderCount}</td>
                                            <td className="px-3 py-3">{orderedCell(row)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>

                    {totalPages > 1 && (
                        <div className="flex items-center justify-center gap-3">
                            <button onClick={() => { setPage((p) => Math.max(1, p - 1)); setPopupRow(null); }} disabled={safePage <= 1} className="px-4 py-2 bg-white border border-slate-300 text-sm font-bold rounded-xl disabled:opacity-40">← Trước</button>
                            <span className="text-sm font-bold text-slate-700">Trang {safePage}/{totalPages}</span>
                            <button onClick={() => { setPage((p) => Math.min(totalPages, p + 1)); setPopupRow(null); }} disabled={safePage >= totalPages} className="px-4 py-2 bg-white border border-slate-300 text-sm font-bold rounded-xl disabled:opacity-40">Sau →</button>
                        </div>
                    )}
                </div>
            )}

            {popupRow && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                    <div className="absolute inset-0 bg-slate-900/50" onClick={closePopup} />
                    <div className="relative bg-white rounded-2xl shadow-xl w-full max-w-4xl max-h-[85vh] flex flex-col overflow-hidden">
                        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-slate-200">
                            <div className="min-w-0">
                                <h3 className="text-base font-bold text-slate-900 truncate">{popupRow.name}</h3>
                                <p className="text-xs font-medium text-slate-500 mt-0.5">
                                    {popupRow.sku ? <span className="font-mono">{popupRow.sku}</span> : 'Không tra được mã SKU'}
                                    {' · '}thiếu {popupRow.totalMissing} sản phẩm · {popupRow.orderCount} đơn
                                </p>
                            </div>
                            <button onClick={closePopup} className="p-2 rounded-lg hover:bg-slate-100 text-slate-500 shrink-0" aria-label="Đóng">
                                <X size={18} />
                            </button>
                        </div>
                        <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center gap-2">
                            <button onClick={handleCopyIds} className="px-4 py-2 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 flex items-center gap-2 shadow-sm">
                                <Copy size={15} /> Copy ID đơn ({popupOrders.length})
                            </button>
                            <button onClick={handleExportExcel} disabled={exporting} className="px-4 py-2.5 bg-green-600 text-white text-sm font-bold rounded-xl hover:bg-green-700 disabled:opacity-50 flex items-center gap-2 shadow-sm">
                                {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
                                {exporting ? 'Đang xuất...' : 'Xuất Excel'}
                            </button>
                            {(copyMsg || exportMsg) && (
                                <span className="text-sm font-medium text-slate-600">{copyMsg || exportMsg}</span>
                            )}
                        </div>
                        <div className="overflow-auto px-5 py-4">
                            {popupOrders.length === 0 ? (
                                <p className="text-sm font-medium text-slate-500">Không còn đơn nào của sản phẩm này sau khi lọc.</p>
                            ) : (
                                <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
                                    <table className="w-full text-sm min-w-[760px]">
                                        <thead>
                                            <tr className="text-left text-xs text-slate-500 border-b border-slate-200 bg-slate-50">
                                                <th className="px-4 py-2 font-bold">ID đơn</th>
                                                <th className="px-3 py-2 font-bold">Mã vận đơn</th>
                                                <th className="px-3 py-2 font-bold">Trạng thái</th>
                                                <th className="px-3 py-2 font-bold">Kênh</th>
                                                <th className="px-3 py-2 font-bold">Người tạo</th>
                                                <th className="px-3 py-2 font-bold">Ngày tạo</th>
                                                <th className="px-3 py-2 font-bold text-right">SL đặt</th>
                                                <th className="px-4 py-2 font-bold text-right">SL thiếu</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {popupOrders.map(({ order, reqQty, missingQty }) => (
                                                <tr key={String(order.id)} className="border-b border-slate-100 last:border-0">
                                                    <td className="px-4 py-2 font-mono font-bold text-slate-900">#{order.id}</td>
                                                    <td className="px-3 py-2 font-mono text-slate-700">{order.carrier_code || 'Chưa có'}</td>
                                                    <td className="px-3 py-2"><span className="px-2 py-0.5 rounded-md text-xs font-bold bg-slate-200 text-slate-700">{statusDict[order.status] || `Mã ${order.status}`}</span></td>
                                                    <td className="px-3 py-2 font-bold text-slate-800">{CHANNEL_NAMES[String(order.sale_channel)] || order.sale_channel || 'Khác'}</td>
                                                    <td className="px-3 py-2 text-slate-700">{order.created_by_name || 'Hệ thống'}</td>
                                                    <td className="px-3 py-2 text-slate-700">{fmtDateTime(order.created_at)}</td>
                                                    <td className="px-3 py-2 text-right font-bold text-slate-800">{reqQty}</td>
                                                    <td className="px-4 py-2 text-right font-bold text-red-600">{missingQty}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
