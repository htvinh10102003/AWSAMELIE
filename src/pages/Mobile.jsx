import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { Printer, AlertTriangle, MapPin, Search, ScanLine, Settings, ClipboardList, RefreshCw, Package, PackageCheck, Pencil, X, LogOut, Lock, Bell, FileSpreadsheet, User, Clock, Check, Palette, ShieldCheck, ScrollText, Wifi, LayoutGrid, Link2, Bot, Users, Database, Send, Sparkles, CalendarClock, ChevronRight } from 'lucide-react';
import { readBarcodesFromImageData, setZXingModuleOverrides } from 'zxing-wasm/reader';
import zxingReaderWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/supabase';
import { getUserRole, isAdminRole, roleLabel } from '../lib/roles';
import { getExtraGrants, hasPermission, isOwnerUser, PERMISSIONS, effectivePermissions } from '../lib/permissions';
import { sortOrdersByProduct } from '../lib/printSort';
import { sessionRevokedKey, isRevokedAfterLogin } from '../lib/session';
import { reportPresence, recordLoginHistory } from '../lib/presence';
import { getMaintenanceMode, setMaintenanceMode } from '../lib/maintenance';
import { clearPermCache } from '../lib/permCache';
import TetCountdown from '../components/TetCountdown';
import TetPetals from '../components/TetPetals';
import TetBanner from '../components/TetBanner';
import ChristmasSnow from '../components/ChristmasSnow';
import ChristmasBanner from '../components/ChristmasBanner';
import ChristmasCountdown from '../components/ChristmasCountdown';
import ChristmasHat from '../components/ChristmasHat';
import ChristmasMusic from '../components/ChristmasMusic';
import { TET_IMG_LANTERN, TET_IMG_SILK, TET_IMG_FRAME } from '../themes/tet-2027/tetImages';
import { TET_DEFAULTS } from '../lib/tetConfig';
import PackingOrders from './PackingOrders';
import ReportSettings from '../components/ReportSettings';
import { isHandoverWarning, isHandoverWarningBlink, isHandoverWarningAny } from '../lib/overdue';

// Giao diện điện thoại riêng, chỉ xem nhanh và thao tác gọn trên điện thoại.
// - Đơn in: thẻ đơn chỉ ID, sản phẩm, trạng thái (kèm mã vận đơn nhỏ nếu có
//   và tình trạng kho). Số lượng + ô tìm kiếm cố định ở đầu tab, kéo xuống
//   chỉ lướt phần danh sách đơn.
// - Vị trí: tra cứu theo tên/mã; admin trở lên bấm vào sản phẩm để cập nhật
//   vị trí, giống bản máy tính (Cập nhật sơ đồ kho): tên có dạng "Tên - S/M/L"
//   thì tick "size khác" sẽ cập nhật cả 3 size, còn không thì chỉ đúng sản phẩm đó.
// - Tìm đơn: KHÔNG load trước data, chỉ tìm khi người dùng nhập hoặc quét.
//   Người dùng chọn tìm theo Mã vận đơn (mặc định) hoặc ID đơn. Quét xong
//   lấy mã vận đơn đó tìm thẳng cột carrier_code trong bảng orders (toàn bộ
//   CSDL, không chỉ đơn có thể in). Kết quả gồm mã vận đơn/ID đơn, ngày tạo
//   đơn, sản phẩm, số lượng, trạng thái.
// - Đối soát (chỉ ngày hôm nay, đơn in trong ngày làm gốc, giống phiên đối
//   soát bản máy tính): 4 ô tổng quan — Tổng in; Tổng đóng gói = đơn Đã đóng
//   gói (40) + Đang chuyển (59) + Thành công (60); Tổng trả lại = Tổng đơn
//   hủy + Đơn chưa đóng gói (Đơn đang đóng gói 42 + Đã xác nhận 56); Tổng
//   đơn hủy (58/63/64). Danh sách bên dưới là các đơn cần trả lại, dùng
//   đúng logic máy tính (OrderReconciliation expectedCorrect: đơn in trong
//   ngày, loại trạng thái đã bàn giao/xong 40/43/59/60/61/71/72/74 và loại
//   đơn hủy 58/63/64). Nút lọc "chỉ đơn cần đi tránh quá hạn" hiện riêng
//   đơn viền đỏ (Shopee/TikTok theo thời điểm xác nhận, luật dùng chung
//   src/lib/overdue.js). Không còn mục Biên bản đối soát (từ PC) — đã bỏ theo yêu cầu, chỉ
//   hiện ngày hôm nay.
// - Cài đặt: tài khoản (xem thông tin, đổi mật khẩu, đăng xuất) cho mọi người;
//   quét Google Sheet cho admin/owner;
//   thông báo toàn hệ thống và khóa tính năng cho owner (đúng phân quyền bản máy tính).
const LOCAL_STATUS_NAMES = {
    '40': 'Đã đóng gói', '42': 'Đang đóng gói', '43': 'Chờ thu gom',
    '54': 'Đơn mới', '55': 'Đang xác nhận', '56': 'Đã xác nhận', '57': 'Chờ xác nhận',
    '58': 'Hãng vận chuyển hủy đơn', '59': 'Đang chuyển', '60': 'Thành công', '61': 'Thất bại',
    '63': 'Khách hủy', '64': 'Hệ thống hủy', '68': 'Hết hàng',
    '71': 'Đang chuyển hoàn', '72': 'Đã chuyển hoàn', '73': 'Đổi kho xuất hàng', '74': 'Xác nhận hoàn'
};
const CANCELED_STATUS = [58, 63, 64];
// Trạng thái đã bàn giao / đã xong, không còn nằm trong "Đơn cần trả" —
// giống logic máy tính (OrderReconciliation EXCLUDED_STATUS_CODES): 40 Đã
// đóng gói, 43 Chờ thu gom, 59 Đang chuyển, 60 Thành công, 61 Thất bại,
// 71 Đang chuyển hoàn, 72 Đã chuyển hoàn, 74 Xác nhận hoàn.
const HANDED_EXCLUDED_STATUS = [40, 43, 59, 60, 61, 71, 72, 74];
const CHANNEL_NAMES = {
    '1': 'Admin', '2': 'Website', '10': 'API', '20': 'Facebook', '21': 'Instagram',
    '41': 'Lazada', '42': 'Shopee', '43': 'Sendo', '45': 'Tiki', '48': 'Tiktok Shop',
    '49': 'Zalo OA', '50': 'Shopee chat', '51': 'Lazada chat', '52': 'Zalo cá nhân'
};
// Tên khách chỉ nằm trong raw_data (không có cột riêng): thử dạng envelope
// raw_data.data.shippingAddress trước, rồi dạng trần raw_data.shippingAddress.
// Không có tên thì trả về '' — giao diện bỏ hẳn hậu tố, không bịa tên.
const getCustomerName = (order) => {
    let raw = order?.raw_data;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { return ''; } }
    const name = raw?.data?.shippingAddress?.name || raw?.shippingAddress?.name;
    return typeof name === 'string' ? name.trim() : '';
};

// ID hiển thị trong đối soát (16/11/2026): đơn sàn TikTok (48) / Shopee (42)
// hiện mã đơn sàn (ecom_order_id) thay vì ID Nhanh; kênh khác hoặc đơn sàn
// không có mã thì vẫn hiện ID Nhanh để không bị trống.
const displayOrderId = (order) => {
    const ch = Number(order?.sale_channel);
    if ((ch === 42 || ch === 48) && order?.ecom_order_id) return String(order.ecom_order_id);
    return order?.id;
};

// Giờ VN = UTC + 7 bằng cộng tay, KHÔNG dùng Intl timezone (trình duyệt của
// Vinh báo 'Invalid time zone specified' rồi trắng trang nếu dùng).
const pad2 = (n) => String(n).padStart(2, '0');
const toVnDate = (iso) => {
    const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
    return isNaN(d.getTime()) ? null : d;
};
const fmtVnCreated = (iso) => {
    const d = iso ? toVnDate(iso) : null;
    if (!d) return '';
    return `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`;
};

// Cảnh báo viền đỏ quá hạn: dùng chung src/lib/overdue.js (luật máy tính).
// Đơn tồn lâu trong tab Đơn in (điện thoại): đơn tạo cách hôm nay trên 2
// ngày (tính theo ngày dương lịch giờ VN, tức tạo từ 3 hôm trước trở về
// trước), mọi kênh. Hàm thuần (module-level) để test Node trích xuất được.
const isStaleOver2Days = (order) => {
    const created = order?.created_at ? toVnDate(order.created_at) : null;
    if (!created) return false;
    const nowVn = toVnDate(new Date().toISOString());
    if (!nowVn) return false;
    const startOf = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    return (startOf(nowVn) - startOf(created)) / 86400000 > 2;
};
// Đếm lựa chọn cho ô lọc trạng thái/kênh bán từ danh sách đơn: [{code,
// count}], xếp theo số đơn giảm dần. Hàm thuần (module-level) để test
// Node trích xuất được.
const countByKey = (orders, key) => {
    const counts = new Map();
    (orders || []).forEach(o => { const k = String(o?.[key] ?? ''); counts.set(k, (counts.get(k) || 0) + 1); });
    return [...counts.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
};
// Áp bộ lọc tab Đơn in: tồn > 2 ngày, quá hạn, trạng thái, kênh bán.
// Hàm thuần (module-level) để test Node trích xuất được.
const applyPrintFilters = (orders, { stale, overdue, status, channel }) => (orders || []).filter(o =>
    (!stale || isStaleOver2Days(o)) &&
    (!overdue || isHandoverWarningAny(o)) &&
    (status === 'all' || String(o.status ?? '') === status) &&
    (channel === 'all' || String(o.sale_channel ?? '') === channel)
);
const TABS = [
    { id: 'print', label: 'Đơn in', icon: Printer, perm: 'page.print_orders.bao_cao_don' },
    // Tab Đóng gói chỉ hiện khi được tick quyền trang Đóng gói.
    { id: 'packing', label: 'Đóng gói', icon: PackageCheck, perm: 'page.packing.dong_goi_don_hang' },
    { id: 'location', label: 'Vị trí', icon: MapPin, perm: 'page.inventory_report.vi_tri_san_pham' },
    { id: 'search', label: 'Tìm đơn', icon: Search, perm: 'page.print_orders.bao_cao_dac_biet' },
    { id: 'reconcile', label: 'Đối soát', icon: ClipboardList, perm: 'page.standalone_doi_soat' },
    { id: 'settings', label: 'Cài đặt', icon: Settings },
];

// Đặt ngoài component chính để tránh remount làm mất focus khi gõ vào ô nhập trong Section.
const Section = ({ icon: Icon, title, desc, hidden, children }) => (
    <div className={`bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3 ${hidden ? 'hidden' : ''}`}>
        <div className="border-b border-slate-100 pb-2.5"><div className="font-bold text-slate-900 text-sm flex items-center gap-2"><span className="flex items-center justify-center w-7 h-7 rounded-lg bg-emerald-50 text-emerald-700 shrink-0"><Icon size={16} /></span> {title}</div>{desc && <div className="text-xs text-slate-500 mt-1 ml-9">{desc}</div>}</div>
        {children}
    </div>
);

const Toggle = ({ checked, onChange }) => (
    <button type="button" onClick={() => onChange(!checked)} className={`shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors ${checked ? 'bg-green-500' : 'bg-slate-300'}`}>
        <span className={`block w-5 h-5 bg-white rounded-full shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
    </button>
);

const NHANH_STEP_NAMES = {
    1: 'Tạo đơn hàng', 2: 'Xác nhận', 3: 'In đơn hàng', 4: 'Vận chuyển',
    6: 'Sửa đơn hàng', 7: 'Đổi trạng thái', 8: 'Gửi đơn sang HVC',
    9: 'Cập nhật tiền chuyển khoản', 10: 'Đổi kho hàng',
    11: 'Thêm đơn hàng vào biên bản', 12: 'Xóa đơn hàng khỏi biên bản',
    13: 'HVC cập nhật trạng thái', 14: 'Đổi hãng vận chuyển',
    15: 'Báo hãng vận chuyển hủy', 16: 'HVC trả về mã code',
    17: 'Xóa đơn hàng', 18: 'Trả về trạng thái và khối lượng',
    19: 'Thêm nội dung đơn hàng', 20: 'API cập nhật đơn hàng',
    21: 'HVC đã nhận hàng', 22: 'Gộp đơn hàng', 23: 'Gộp đơn hàng (lỗi)',
    25: 'Gửi đơn sang HVC (lỗi)', 26: 'Thay đổi mã vận đơn HVC',
    27: 'Lấy trạng thái từ HVC', 28: 'Đổi trạng thái từ biên bản bàn giao',
    29: 'Chuyển từ Tour sang biên bản', 30: 'Lỗi hủy đơn HVC',
    31: 'Lỗi lấy lịch trình từ HVC', 32: 'Vượt cân', 33: 'Đối soát lỗi',
    34: 'Import đơn hàng', 35: 'Import trạng thái đơn hàng',
    36: 'Đang đối soát', 37: 'Đã đối soát', 38: 'Tạo hóa đơn bán lẻ',
    39: 'Chuyển đơn hàng sang bán sỉ', 40: 'Đơn hàng chuyển kho',
    41: 'Copy đơn hàng', 42: 'Đóng gói', 43: 'Cập nhật nhân viên đóng gói',
    44: 'Tạo đơn giao hàng một phần', 45: 'Xóa đơn hàng khỏi tour',
    46: 'Tạo link thanh toán', 47: 'Tạo phiếu xuất kho',
    48: 'Tạo phiếu nhập kho', 49: 'Xóa phiếu xuất kho',
    50: 'Xóa phiếu nhập kho', 51: 'Gửi thông tin sang Vpage',
    52: 'Hủy ghép nối giao dịch chuyển khoản', 53: 'Nhập hoàn kho',
    54: 'Tách đơn hàng', 55: 'Gửi hàng đa điểm', 56: 'Sửa COD',
    57: 'Cập nhật nhân viên bán hàng', 58: 'Tạo hóa đơn điện tử',
};

// Chuẩn hoá log lịch sử Nhanh.vn (edge 'history') về dạng hiển thị:
// createdAt của Nhanh là giây unix -> ms; step tra tên từ NHANH_STEP_NAMES.
export const normalizeNhanhHistoryLogs = (logs) => {
    return (logs || []).map((l, i) => ({
        key: l.logId != null ? String(l.logId) : `nh-${i}`,
        timeMs: l.createdAt ? Number(l.createdAt) * 1000 : 0,
        stepLabel: NHANH_STEP_NAMES[l.step] || `Hành động ${l.step ?? '?'}`,
        oldStatus: l.status?.old ?? null,
        newStatus: l.status?.new ?? null,
        createdBy: l.createdBy || '',
        source: l.source || 'Nhanh',
    }));
};

export default function Mobile() {
    const [session, setSession] = useState(null);
    const [authLoading, setAuthLoading] = useState(true);
    // Giao diện Tết Hoàng Gia 2027 — bật/tắt bởi Owner trong Admin
    // (system_configs key 'tet_theme_enabled'). Mặc định tắt.
    // Ngày mùng 1 / năm / can chi đọc từ cài đặt Tết (tet_date,
    // tet_year_label, tet_can_chi); sang năm mới chỉ đổi 3 giá trị này.
    const [tetEnabled, setTetEnabled] = useState(false);
    const [tetConfig, setTetConfig] = useState(TET_DEFAULTS);
    // Giao diện Giáng sinh 2026: ưu tiên hơn Tết khi cả 2 cùng bật.
    const [christmasEnabled, setChristmasEnabled] = useState(false);
    const [tab, setTab] = useState('print');
    const [data, setData] = useState({ printable: [], holding: [], outOfStock: [] });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [statusDict, setStatusDict] = useState({});
    const [search, setSearch] = useState('');
    const [visibleCount, setVisibleCount] = useState(30);
    const [locQuery, setLocQuery] = useState('');
    const [locResults, setLocResults] = useState([]);
    const [locLoading, setLocLoading] = useState(false);
    const [locSearched, setLocSearched] = useState(false);
    const [locEdit, setLocEdit] = useState(null);
    const [locNew, setLocNew] = useState('');
    const [locAllSizes, setLocAllSizes] = useState(false);
    const [locSaving, setLocSaving] = useState(false);
    const [locMessage, setLocMessage] = useState('');
    // Chế độ trong tab Vị trí: 'search' tìm vị trí | 'noloc' có tồn chưa vị trí.
    const [locMode, setLocMode] = useState('search');
    const [voiceOn, setVoiceOn] = useState(false);
    const [voiceNote, setVoiceNote] = useState('');
    const [voiceCache, setVoiceCache] = useState('');
    const [voiceStatus, setVoiceStatus] = useState('');
    const [viMissing, setViMissing] = useState(false);
    const [voices, setVoices] = useState([]);
    const [voiceName, setVoiceName] = useState('');
    const [voiceVolume, setVoiceVolume] = useState(100);
    const voiceVolumeTouched = useRef(false);
    useEffect(() => {
        const sync = () => { try { setVoiceOn(!!window.WmsVoice?.isRunning?.());
            const info = window.WmsVoice?.getCacheInfo?.();
            if (info) { const [n, t] = String(info).split('|'); setVoiceCache(Number(n) > 0 ? `Đã tải ${Number(n).toLocaleString('vi-VN')} sản phẩm lúc ${new Date(Number(t)).toLocaleTimeString('vi-VN')}, tự làm mới mỗi 5 phút` : 'Đang tải dữ liệu vị trí...'); }
            const st = window.WmsVoice?.getStatus?.(); if (st) setVoiceStatus(String(st));
            try { setViMissing(!!window.WmsVoice?.isViVoiceMissing?.()); } catch {}
            try { if (!voiceVolumeTouched.current && window.WmsVoice?.getVolume) setVoiceVolume(Math.max(10, Math.min(100, Number(window.WmsVoice.getVolume()) || 100))); } catch {}
            try { const vs = JSON.parse(window.WmsVoice?.listVoices?.() || '[]'); if (Array.isArray(vs) && vs.length) { setVoices(vs); const sel = vs.find(v => v.selected); if (sel) setVoiceName(sel.name); } } catch {}
        } catch { /* browser */ } };
        sync(); const t = setInterval(sync, 2000); return () => clearInterval(t);
    }, []);
    const toggleVoice = () => {
        if (window.WmsVoice?.toggle) {
            try { setVoiceOn(!!window.WmsVoice.toggle()); setVoiceNote(''); } catch { setVoiceNote('Không gọi được tính năng nghe của app.'); }
            setTimeout(() => { try { setVoiceOn(!!window.WmsVoice.isRunning()); } catch {} }, 800);
        } else {
            setVoiceNote('Nghe liên tục tắt màn hình chỉ chạy trong app WMS Android. Mở app WMS trên điện thoại kho để dùng Voice chat.');
        }
    };
    const [noLocItems, setNoLocItems] = useState([]);
    const [noLocLoading, setNoLocLoading] = useState(false);
    const [noLocLoaded, setNoLocLoaded] = useState(false);
    const [noLocQuery, setNoLocQuery] = useState('');
    const [noLocVisible, setNoLocVisible] = useState(50);
    const [scanning, setScanning] = useState(false);
    const [scanError, setScanError] = useState('');
    const videoRef = useRef(null);
    const streamRef = useRef(null);
    const rafRef = useRef(null);
    const wasmAliveRef = useRef(false);
    const [reconData, setReconData] = useState([]);
    const [reconLoading, setReconLoading] = useState(false);
    const [reconError, setReconError] = useState('');
    const [reconVisible, setReconVisible] = useState(30);
    // Chỉ hiện đơn viền đỏ (cần đi gấp tránh quá hạn): Shopee/TikTok tạo
    // theo thời điểm xác nhận — luật dùng chung src/lib/overdue.js.
    const [reconOnlyWarning, setReconOnlyWarning] = useState(false);
    // Tab Đơn in: 2 nút lọc tick — đơn tồn > 2 ngày và đơn quá hạn.
    const [printOnlyStale, setPrintOnlyStale] = useState(false);
    const [printSortProduct, setPrintSortProduct] = useState(() => {
        try { return localStorage.getItem('wms_print_sort_product') === '1'; } catch (e) { return false; }
    });
    const [locationByName, setLocationByName] = useState({});
    // Tab Đơn in: 2 ô lọc dropdown — trạng thái và kênh bán.
    const [printStatusFilter, setPrintStatusFilter] = useState('all');
    const [printChannelFilter, setPrintChannelFilter] = useState('all');
    const [searchMode, setSearchMode] = useState('carrier');
    const [dbSearchResults, setDbSearchResults] = useState([]);
    const [dbSearching, setDbSearching] = useState(false);
    const [dbSearched, setDbSearched] = useState(false);
    const [dbSearchError, setDbSearchError] = useState('');
    const [pwCurrent, setPwCurrent] = useState('');
    const [pwNew, setPwNew] = useState('');
    const [pwConfirm, setPwConfirm] = useState('');
    const [pwMessage, setPwMessage] = useState('');
    const [pwSaving, setPwSaving] = useState(false);
    const [showPwForm, setShowPwForm] = useState(false);
    const [sheetDailyMsg, setSheetDailyMsg] = useState('');
    const [sheetPrintMsg, setSheetPrintMsg] = useState('');
    const [sheetDailyLoading, setSheetDailyLoading] = useState(false);
    const [sheetPrintLoading, setSheetPrintLoading] = useState(false);
    const [banner, setBanner] = useState({ enabled: false, type: 'info', content: '', speed: 15 });
    const [popupNotif, setPopupNotif] = useState({ enabled: false, type: 'info', title: '', content: '' });
    const [notifMessage, setNotifMessage] = useState('');
    const [notifSaving, setNotifSaving] = useState(false);
    const [settingsLoaded, setSettingsLoaded] = useState(false);
    const [maintenanceOn, setMaintenanceOn] = useState(false);
    const [maintenanceLoading, setMaintenanceLoading] = useState(false);
    const [maintenanceMsg, setMaintenanceMsg] = useState('');
    // Cài đặt mở rộng (12/12): đồng bộ nhanh, giao diện lễ, quyền của tôi,
    // nhật ký gần đây, kiểm tra kết nối.
    const [syncOrdersLoading, setSyncOrdersLoading] = useState(false);
    const [syncOrdersMsg, setSyncOrdersMsg] = useState('');
    const [syncReturnsLoading, setSyncReturnsLoading] = useState(false);
    const [syncReturnsMsg, setSyncReturnsMsg] = useState('');
    const [themeSaving, setThemeSaving] = useState(false);
    const [themeMsg, setThemeMsg] = useState('');
    const [showMyPerms, setShowMyPerms] = useState(false);
    const [mobileLogs, setMobileLogs] = useState(null);
    const [mobileLogsLoading, setMobileLogsLoading] = useState(false);
    const [mobileLogsMsg, setMobileLogsMsg] = useState('');
    const [connInfo, setConnInfo] = useState(null);
    const [connLoading, setConnLoading] = useState(false);
    // Cai dat mobile theo 7 nhom Admin desktop (19/12): nhom/muc khong co
    // quyen thi an han (khong hien khoa), dung luat mobile.
    const [settingsGroup, setSettingsGroup] = useState('overview');
    const [botSub, setBotSub] = useState('connect');
    const [botStatus, setBotStatus] = useState(null);
    const [botBusy, setBotBusy] = useState(false);
    const [botMsg, setBotMsg] = useState('');
    const [botToken, setBotToken] = useState('');
    const [geminiKey, setGeminiKey] = useState('');
    const [groqKey, setGroqKey] = useState('');
    const [newSheet, setNewSheet] = useState({ name: '', url: '', description: '' });
    const [dbSizeMb, setDbSizeMb] = useState(null);

    const user = session?.user || null;
    const role = getUserRole(user);
    const isOwner = isOwnerUser(user);
    const canToggleMaintenance = hasPermission(user, 'maintenance.toggle');
    const canPack = hasPermission(user, 'page.packing.dong_goi_don_hang');
    const visibleTabs = TABS.filter((t) => !t.perm || hasPermission(user, t.perm));
    const activeTab = visibleTabs.some((t) => t.id === tab) ? tab : (visibleTabs[0]?.id || 'settings');
    const canEditLocation = hasPermission(user, 'config.edit');
    const BOT_PERMS = ['bot.connect','bot.reset_owner','bot.ai_config','bot.ai_keys','bot.permissions','bot.data_sources','bot.reports','bot.reminders','bot.telegram'];
    const canViewBot = isOwner || hasPermission(user, 'admin.zalo_bot') || BOT_PERMS.some((x) => hasPermission(user, x));
    const botCfg = botStatus?.settings || null;
    const settingsGroups = [
        { id: 'overview', label: 'Tổng quan', desc: 'Trạng thái hệ thống', icon: LayoutGrid, show: true },
        { id: 'connect', label: 'Kết nối & Dữ liệu', desc: 'Sheet, cấu hình, đồng bộ', icon: Link2, show: hasPermission(user, 'sheets.scan') },
        { id: 'ops', label: 'Vận hành đơn', desc: 'Đơn, in, kho', icon: PackageCheck, show: hasPermission(user, 'sync.trigger') || hasPermission(user, 'returns.sync') },
        { id: 'bots', label: 'Bot & Tự động hoá', desc: 'Zalo, AI, báo cáo', icon: Bot, show: canViewBot },
        { id: 'notifications', label: 'Thông báo & Giao diện', desc: 'Banner, giao diện lễ', icon: Bell, show: hasPermission(user, 'admin.notifications') || hasPermission(user, 'admin.themes') },
        { id: 'users', label: 'Người dùng & Phân quyền', desc: 'Tài khoản, quyền của tôi', icon: Users, show: true },
        { id: 'monitor', label: 'Giám sát & Bảo trì', desc: 'Kết nối, nhật ký, bảo trì', icon: ShieldCheck, show: true },
    ].filter((g) => g.show);
    const activeSettingsGroup = settingsGroups.some((g) => g.id === settingsGroup) ? settingsGroup : 'overview';
    const botSubs = [
        { id: 'connect', label: 'Kết nối', show: isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.connect') || hasPermission(user, 'bot.reset_owner') },
        { id: 'ai', label: 'Trợ lý AI', show: isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.ai_config') || hasPermission(user, 'bot.ai_keys') },
        { id: 'members', label: 'Thành viên & Quyền bot', show: isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.permissions') },
        { id: 'data', label: 'Nguồn dữ liệu', show: isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.data_sources') },
        { id: 'reports', label: 'Lịch báo cáo & Nhắc việc', show: isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.reports') || hasPermission(user, 'bot.reminders') },
        { id: 'telegram', label: 'Telegram', show: isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.telegram') },
    ].filter((x) => x.show);
    const activeBotSub = botSubs.some((x) => x.id === botSub) ? botSub : (botSubs[0]?.id || 'connect');

    useEffect(() => {
        supabase.auth.getSession().then(({ data: { session: s } }) => { setSession(s); setAuthLoading(false); });
        const { data: { subscription } } = supabase.auth.onAuthStateChange((event, s) => {
            setSession(s); setAuthLoading(false);
            if (event === 'SIGNED_IN' && s) { recordLoginHistory(); reportPresence(); }
        });
        // Hien dien (5 phut/lan) + kiem tra bi kick (session_revoked)
        // de nut Kick cua Owner co tac dung ca tren mobile, nhu desktop.
        // Them snapshot role/quyen (app_metadata) kieu Layout desktop:
        // role hoac quyen le doi tren server thi dang xuat + tai lai.
        reportPresence();
        const presenceIntervalId = setInterval(() => { reportPresence(); }, 5 * 60 * 1000);
        const snapshotRef = { current: null };
        const checkRevoked = async () => {
            try {
                const { data: { user } } = await supabase.auth.getUser();
                if (!user) return;
                if (!snapshotRef.current) {
                    snapshotRef.current = { role: getUserRole(user), isOwner: isOwnerUser(user), perms: getExtraGrants(user).join(',') };
                } else {
                    const snap = snapshotRef.current;
                    if (getUserRole(user) !== snap.role || isOwnerUser(user) !== snap.isOwner || getExtraGrants(user).join(',') !== snap.perms) {
                        clearPermCache(user.id);
                        await supabase.auth.signOut();
                        setSession(null);
                        return;
                    }
                }
                const { data: revoked } = await supabase.from('system_configs').select('value').eq('key', sessionRevokedKey(user.id)).maybeSingle();
                if (revoked && isRevokedAfterLogin(revoked.value, user)) {
                    clearPermCache(user.id);
                    await supabase.auth.signOut();
                    setSession(null);
                }
            } catch { /* bo qua */ }
        };
        checkRevoked();
        const revokedIntervalId = setInterval(() => { checkRevoked(); }, 60000);
        const onFocus = () => { checkRevoked(); };
        window.addEventListener('focus', onFocus);
        // Giao diện Tết: đọc trạng thái bật/tắt + cài đặt ngày/năm/can chi,
        // nghe realtime để Owner đổi trong Admin thì mobile đổi ngay, không cần F5.
        const fetchTet = async () => {
            try {
                const { data } = await supabase.from('system_configs').select('key, value').in('key', ['tet_theme_enabled', 'tet_date', 'tet_year_label', 'tet_can_chi', 'christmas_theme_enabled']);
                (data || []).forEach((item) => {
                    if (item.key === 'tet_theme_enabled') setTetEnabled(item.value === 'true' || item.value === true);
                    else if (item.key === 'christmas_theme_enabled') setChristmasEnabled(item.value === 'true' || item.value === true);
                    else {
                        const field = { tet_date: 'date', tet_year_label: 'yearLabel', tet_can_chi: 'canChi' }[item.key];
                        const val = String(item.value || '').trim();
                        if (field && val) setTetConfig(prev => ({ ...prev, [field]: val }));
                    }
                });
            } catch { /* giữ tắt */ }
        };
        fetchTet();
        const tetChannel = supabase.channel('tet_theme_mobile')
            .on('postgres_changes', { event: '*', schema: 'public', table: 'system_configs' }, (payload) => {
                const key = payload.new?.key ?? payload.old?.key;
                if (key === 'tet_theme_enabled') setTetEnabled(payload.new ? (payload.new.value === 'true' || payload.new.value === true) : false);
                else if (key === 'christmas_theme_enabled') setChristmasEnabled(payload.new ? (payload.new.value === 'true' || payload.new.value === true) : false);
                else if (key === 'tet_date' || key === 'tet_year_label' || key === 'tet_can_chi') {
                    const field = { tet_date: 'date', tet_year_label: 'yearLabel', tet_can_chi: 'canChi' }[key];
                    const val = String(payload.new?.value || '').trim();
                    setTetConfig(prev => ({ ...prev, [field]: val || TET_DEFAULTS[field] }));
                }
            })
            .subscribe();
        return () => { subscription.unsubscribe(); clearInterval(presenceIntervalId); clearInterval(revokedIntervalId); window.removeEventListener('focus', onFocus); supabase.removeChannel(tetChannel); };
    }, []);

    useEffect(() => {
        if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(window.location.hostname)) {
            navigator.serviceWorker.register('/sw.js').catch(() => {});
        }
    }, []);

    const fetchAllocation = async () => {
        setLoading(true); setError('');
        try {
            const { data: stData } = await supabase.from('order_statuses').select('id,name');
            const dict = {}; stData?.forEach(s => dict[s.id] = s.name); setStatusDict(dict);
            const { data: alloc, error: allocErr } = await supabase.functions.invoke('wms-allocation');
            if (allocErr) throw allocErr;
            setData({ printable: alloc?.printable || [], holding: alloc?.holding || [], outOfStock: alloc?.outOfStock || [] });
        } catch (err) { setError(err.message || 'Không tải được dữ liệu.'); }
        finally { setLoading(false); }
    };

    useEffect(() => { fetchAllocation(); }, []);

    useEffect(() => {
        setSearch(''); setVisibleCount(30); setReconVisible(30); setDbSearched(false); setDbSearchResults([]); setDbSearchError('');
        if (tab === 'reconcile') { fetchRecon(); }
        if (tab === 'settings' && !settingsLoaded) loadSettings();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab]);

    useEffect(() => () => stopScanner(), []);

    const statusName = (code) => {
        if (String(code) === '57') return 'Chờ xác nhận';
        return statusDict[code] || LOCAL_STATUS_NAMES[String(code)] || String(code);
    };

    const matchesSearch = (order, q) => {
        if (!q.trim()) return true;
        const query = q.trim().toLowerCase();
        return String(order.id).toLowerCase().includes(query)
            || (order.ecom_order_id && String(order.ecom_order_id).toLowerCase().includes(query))
            || (order.carrier_code && String(order.carrier_code).toLowerCase().includes(query))
            || (order.order_products || []).some(p =>
                (p.product_name && p.product_name.toLowerCase().includes(query)) ||
                (p.product_code && p.product_code.toLowerCase().includes(query)));
    };

    const stockOf = (order) => {
        if (data.printable.some(o => o.id === order.id)) return { label: 'Đủ hàng', cls: 'bg-green-100 border border-green-200 text-green-700' };
        if (data.holding.some(o => o.id === order.id)) return { label: 'Tạm giữ', cls: 'bg-yellow-100 border border-yellow-200 text-yellow-700' };
        if (data.outOfStock.some(o => o.id === order.id)) return { label: 'Hết hàng', cls: 'bg-red-100 border border-red-200 text-red-700' };
        return null;
    };

    const printOrders = useMemo(() => data.printable.filter(o => matchesSearch(o, search)), [data, search]);

    // Tìm đơn trực tiếp trong bảng orders, không qua dữ liệu phân bổ đã load
    // cho tab Đơn in, nên tìm được cả đơn ngoài nhóm đơn có thể in.
    // Tìm theo mã vận đơn chậm vì trước đây chỉ dùng ilike (quét toàn bảng,
    // cột carrier_code chưa có index). Nay thử khớp chính xác trước (.eq dùng
    // được index btree khi đã chạy file supabase/20261102_orders_carrier_code_index.sql),
    // không khớp mới thử khớp không phân biệt hoa/thường như cũ.
    const handleDbSearch = async (termOverride, modeOverride) => {
        const term = (termOverride !== undefined ? termOverride : search).trim();
        const mode = modeOverride || searchMode;
        if (!term) return;
        setDbSearching(true); setDbSearched(true); setDbSearchError('');
        try {
            const searchCols = 'id, carrier_code, created_at, status, order_products (product_code, product_name, quantity)';
            let rows = null;
            if (mode === 'carrier') {
                const exact = await supabase.from('orders').select(searchCols)
                    .eq('carrier_code', term).order('created_at', { ascending: false }).limit(20);
                if (exact.error) throw exact.error;
                rows = exact.data;
                if (!rows || rows.length === 0) {
                    const ci = await supabase.from('orders').select(searchCols)
                        .ilike('carrier_code', term).order('created_at', { ascending: false }).limit(20);
                    if (ci.error) throw ci.error;
                    rows = ci.data;
                }
            } else {
                const byId = await supabase.from('orders').select(searchCols)
                    .eq('id', term).order('created_at', { ascending: false }).limit(20);
                if (byId.error) throw byId.error;
                rows = byId.data;
            }
            setDbSearchResults(rows || []);
        } catch (err) {
            setDbSearchResults([]);
            setDbSearchError(err.message || 'Không tìm được đơn.');
        } finally { setDbSearching(false); }
    };

    // Popup chi tiết đơn cho kết quả tìm: lấy nguyên dòng orders + lịch sử.
    const [detailOrder, setDetailOrder] = useState(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [detailError, setDetailError] = useState('');
    const [detailHistory, setDetailHistory] = useState([]);
    // Lịch sử Nhanh.vn cho popup chi tiết (mobile): kéo từ Nhanh.vn qua
    // edge 'history' (giống nút "Tải lịch sử Nhanh" ở popup desktop).
    // Nhanh lỗi / không có log thì rơi về lịch sử trong DB như trước.
    const [nhanhHistory, setNhanhHistory] = useState([]);
    const [nhanhHistoryLoaded, setNhanhHistoryLoaded] = useState(false);
    const [nhanhHistoryMsg, setNhanhHistoryMsg] = useState('');

    const parseOrderRaw = (order) => {
        if (!order) return null;
        for (const key of ['raw_data', 'raw', 'data', 'payload', 'nhanh_data', 'order_data']) {
            const v = order[key];
            if (!v) continue;
            try {
                const parsed = typeof v === 'string' ? JSON.parse(v) : v;
                if (parsed && typeof parsed === 'object') return parsed;
            } catch (e) {}
        }
        return null;
    };

    const openOrderDetail = async (order) => {
        setDetailOrder(order); setDetailLoading(true); setDetailError(''); setDetailHistory([]);
        setNhanhHistory([]); setNhanhHistoryLoaded(false); setNhanhHistoryMsg('');
        try {
            const { data, error } = await supabase.from('orders')
                .select('*, order_products (product_code, product_name, quantity)')
                .eq('id', order.id).single();
            if (error) throw error;
            setDetailOrder(data);
            const loadDbHistory = async () => {
                const { data: hist } = await supabase.from('order_histories')
                    .select('id, created_at, created_by_name, status_old, status_new')
                    .eq('order_id', order.id).order('created_at', { ascending: false }).limit(20);
                setDetailHistory(hist || []);
            };
            try {
                const { data: nh, error: nhErr } = await supabase.functions.invoke('nhanh-order-actions', {
                    body: { action: 'history', orderIds: [Number(order.id)] },
                });
                if (nhErr) throw nhErr;
                if (nh?.success && Array.isArray(nh.data)) {
                    setNhanhHistory(normalizeNhanhHistoryLogs(nh.data));
                    setNhanhHistoryLoaded(true);
                } else {
                    setNhanhHistoryMsg(nh?.message || 'Không tải được lịch sử từ Nhanh.');
                    await loadDbHistory();
                }
            } catch (e) {
                setNhanhHistoryMsg('Không tải được lịch sử từ Nhanh, hiện lịch sử trong DB.');
                await loadDbHistory();
            }
        } catch (err) {
            setDetailError(err.message || 'Không tải được chi tiết đơn.');
        } finally { setDetailLoading(false); }
    };

    const closeOrderDetail = () => { setDetailOrder(null); setDetailError(''); setDetailHistory([]); setNhanhHistory([]); setNhanhHistoryLoaded(false); setNhanhHistoryMsg(''); };

    const formatOrderDate = (value) => {
        if (!value) return '';
        try {
            return new Date(value).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        } catch (e) { return String(value); }
    };

    const handleLocationSearch = async () => {
        if (!locQuery.trim()) return;
        setLocLoading(true); setLocSearched(true); setLocMessage('');
        try {
            const term = locQuery.trim();
            const { data: rows, error: locErr } = await supabase
                .from('product_inventories')
                .select('product_id, product_name, product_code, location_code, on_hand')
                .ilike('product_name', `%${term}%`)
                .limit(50);
            if (locErr) throw locErr;
            setLocResults(rows || []);
        } catch (err) { setLocResults([]); }
        finally { setLocLoading(false); }
    };

    // Hàng có tồn nhưng chưa gán vị trí: tải hết (phân trang 1000/lượt),
    // tồn cao xếp trước. Chỉ tải lần đầu khi chuyển sang chế độ này.
    const fetchNoLoc = async () => {
        setNoLocLoading(true);
        try {
            const all = [];
            for (let from = 0; ; from += 1000) {
                const { data: rows, error: noLocErr } = await supabase
                    .from('product_inventories')
                    .select('product_id, product_name, product_code, location_code, on_hand, brand')
                    .gt('on_hand', 0)
                    .or('location_code.is.null,location_code.eq.')
                    .order('on_hand', { ascending: false })
                    .range(from, from + 999);
                if (noLocErr) throw noLocErr;
                all.push(...(rows || []));
                if (!rows || rows.length < 1000) break;
            }
            // Lọc thêm phía client cho chắc: bỏ vị trí chỉ toàn khoảng trắng.
            setNoLocItems(all.filter(p => !String(p.location_code || '').trim() && !/lunara/i.test(String(p.brand || '')) && !/lunara/i.test(String(p.product_name || '')) && !/-\s*[ML]$/i.test(String(p.product_name || '').trim())));
            setNoLocLoaded(true);
        } catch (err) { setNoLocItems([]); }
        finally { setNoLocLoading(false); }
    };

    const saveLocEdit = async (e) => {
        e.preventDefault();
        if (!locEdit) return;
        setLocSaving(true); setLocMessage('');
        const newLoc = locNew.trim();
        try {
            let query = supabase.from('product_inventories').update({ location_code: newLoc });
            let updated = null;
            if (locAllSizes) {
                const match = locEdit.product_name.match(/^(.*?)\s*-\s*([SML])$/i);
                if (match) {
                    const baseName = match[1];
                    const targetNames = [`${baseName} - S`, `${baseName} - M`, `${baseName} - L`];
                    const { data, error } = await query.in('product_name', targetNames).select('product_name');
                    if (error) throw error; updated = data;
                } else {
                    const { data, error } = await query.eq('product_id', locEdit.product_id).select('product_name');
                    if (error) throw error; updated = data;
                }
            } else {
                const { data, error } = await query.eq('product_id', locEdit.product_id).select('product_name');
                if (error) throw error; updated = data;
            }
            if (!updated || updated.length === 0) throw new Error('Database từ chối ghi dữ liệu.');
            setLocMessage(`Đã lưu vị trí "${newLoc}" cho ${updated.length} sản phẩm: ${updated.map(p => p.product_name).join(', ')}.`);
            setLocResults(prev => prev.map(p => {
                if (updated.some(u => u.product_name === p.product_name)) return { ...p, location_code: newLoc };
                return p;
            }));
            // Đã gán vị trí thì rời khỏi danh sách "Có tồn chưa vị trí".
            if (newLoc) setNoLocItems(prev => prev.filter(p => !updated.some(u => u.product_name === p.product_name)));
        } catch (err) { setLocMessage('Lỗi: ' + err.message); }
        finally { setLocSaving(false); }
    };

    // Mã quét được chính là mã vận đơn, dùng nguyên văn để tìm cột
    // carrier_code, không cắt thành dãy số (cắt số sẽ biến mã NVS... thành
    // ID đơn và tìm sai cột).
    const extractCarrierCode = (text) => {
        const t = (text || '').trim();
        if (!t) return '';
        if (/^https?:\/\//i.test(t)) {
            try {
                const url = new URL(t);
                const code = url.searchParams.get('code') || url.searchParams.get('carrier_code') || url.searchParams.get('tracking');
                if (code) return code;
                const parts = url.pathname.split('/').filter(Boolean);
                if (parts.length) return parts[parts.length - 1];
            } catch (e) {}
        }
        return t;
    };

    const stopScanner = () => {
        if (rafRef.current) cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
        if (streamRef.current) { streamRef.current.getTracks().forEach(tr => tr.stop()); streamRef.current = null; }
        if (videoRef.current) videoRef.current.srcObject = null;
        wasmAliveRef.current = false;
    };

    const startScanner = () => {
        setScanError(''); setScanning(true);
    };

    // Chạy sau khi modal camera đã render xong thì videoRef mới có phần tử để gắn luồng hình.
    useEffect(() => {
        if (!scanning) return;
        let cancelled = false;
        // Dự phòng cho iPhone: Safari iOS không có BarcodeDetector nên dùng
        // zxing-wasm (ZXing bản C++ biên dịch sang WASM, đọc mã vạch 1D khỏe
        // hơn hẳn bản JavaScript của html5-qrcode). Giải mã toàn khung hình
        // như Android, không còn khung nhỏ. Máy có BarcodeDetector
        // (Android) vẫn đi đường native bên dưới.
        if (!window.BarcodeDetector) {
            wasmAliveRef.current = true;
            (async () => {
                try {
                    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Thiết bị không có camera hoặc trình duyệt chặn camera.');
                    // Báo cho zxing-wasm biết file .wasm nằm ở đâu (Vite
                    // đóng gói thành asset, đường dẫn lấy qua ?url).
                    setZXingModuleOverrides({ locateFile: () => zxingReaderWasmUrl });
                    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
                    if (!wasmAliveRef.current) { stream.getTracks().forEach(tr => tr.stop()); return; }
                    streamRef.current = stream;
                    if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
                    const canvas = document.createElement('canvas');
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    if (!ctx) throw new Error('Không khởi tạo được bộ giải mã.');
                    let decoding = false;
                    const loop = async () => {
                        if (!wasmAliveRef.current) return;
                        const video = videoRef.current;
                        if (video && video.readyState >= 2 && !decoding) {
                            decoding = true;
                            try {
                                const vw = video.videoWidth, vh = video.videoHeight;
                                if (vw && vh) {
                                    if (canvas.width !== vw || canvas.height !== vh) { canvas.width = vw; canvas.height = vh; }
                                    ctx.drawImage(video, 0, 0, vw, vh);
                                    const imageData = ctx.getImageData(0, 0, vw, vh);
                                    const results = await readBarcodesFromImageData(imageData, {
                                        tryHarder: true,
                                        formats: ['QRCode', 'Code128', 'Code39', 'Code93', 'EAN13', 'EAN8', 'UPCA'],
                                        maxNumberOfSymbols: 1,
                                    });
                                    if (results?.length && wasmAliveRef.current) {
                                        const q = extractCarrierCode(results[0].text);
                                        stopScanner();
                                        setSearch(q); setSearchMode('carrier'); setScanning(false);
                                        handleDbSearch(q, 'carrier');
                                        return;
                                    }
                                }
                            } catch (e) {}
                            decoding = false;
                        }
                        rafRef.current = requestAnimationFrame(loop);
                    };
                    rafRef.current = requestAnimationFrame(loop);
                } catch (err) {
                    if (wasmAliveRef.current) setScanError(err.message || 'Không mở được camera.');
                }
            })();
            return () => { wasmAliveRef.current = false; stopScanner(); };
        }
        (async () => {
            try {
                if (!window.BarcodeDetector) throw new Error('Trình duyệt này chưa hỗ trợ quét trực tiếp, hãy nhập tay.');
                if (!navigator.mediaDevices?.getUserMedia) throw new Error('Thiết bị không có camera hoặc trình duyệt chặn camera.');
                let formats = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'code_93'];
                try {
                    const supported = await window.BarcodeDetector.getSupportedFormats();
                    if (supported?.length) formats = formats.filter(f => supported.includes(f));
                } catch (e) {}
                const detector = new window.BarcodeDetector({ formats });
                const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
                if (cancelled) { stream.getTracks().forEach(tr => tr.stop()); return; }
                streamRef.current = stream;
                if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
                const loop = async () => {
                    if (cancelled) return;
                    if (!videoRef.current || videoRef.current.readyState < 2) { rafRef.current = requestAnimationFrame(loop); return; }
                    try {
                        const codes = await detector.detect(videoRef.current);
                        if (codes?.length) {
                            const q = extractCarrierCode(codes[0].rawValue);
                            setSearch(q); setSearchMode('carrier'); setScanning(false);
                            handleDbSearch(q, 'carrier');
                            return;
                        }
                    } catch (e) {}
                    rafRef.current = requestAnimationFrame(loop);
                };
                rafRef.current = requestAnimationFrame(loop);
            } catch (err) {
                if (!cancelled) setScanError(err.message || 'Không mở được camera.');
            }
        })();
        return () => { cancelled = true; stopScanner(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [scanning]);

    const fetchRecon = async () => {
        setReconLoading(true); setReconError('');
        try {
            const start = new Date(); start.setHours(0, 0, 0, 0);
            const end = new Date(); end.setHours(23, 59, 59, 999);
            const { data: rows, error: reconErr } = await supabase
                .from('orders')
                .select('id, created_at, carrier_code, status, printed_at, packed_at, carrier_date, sale_channel, ecom_order_id, order_products (product_code, product_name, quantity)')
                .gte('printed_at', start.toISOString())
                .lte('printed_at', end.toISOString())
                .order('printed_at', { ascending: false })
                .range(0, 999);
            if (reconErr) throw reconErr;
            let mergedRecon = rows || [];
            // Chỉ kéo thêm raw_data cho đơn cần bàn giao lại (để lấy tên khách),
            // chia đợt 200 ID, không phình query chính.
            // Lỗi ở bước này không được làm hỏng cả danh sách đối soát.
            try {
                const handoverIds = mergedRecon.filter(o => [42, 56, 57].includes(Number(o.status))).map(o => o.id);
                if (handoverIds.length > 0) {
                    const rawMap = {};
                    for (let i = 0; i < handoverIds.length; i += 200) {
                        const chunk = handoverIds.slice(i, i + 200);
                        const { data: rawRows, error: rawErr } = await supabase
                            .from('orders')
                            .select('id, raw_data')
                            .in('id', chunk);
                        if (rawErr) throw rawErr;
                        (rawRows || []).forEach(o => { rawMap[String(o.id)] = o.raw_data; });
                    }
                    mergedRecon = mergedRecon.map(o => (Object.prototype.hasOwnProperty.call(rawMap, String(o.id)) ? { ...o, raw_data: rawMap[String(o.id)] } : o));
                }
            } catch (e) { console.error('Không kéo được raw_data cho đối soát:', e.message); }
            // Thời điểm xác nhận từ lịch sử chuyển trạng thái (56/57 lần
            // đầu), làm mốc tính quá hạn thay ngày tạo — giống bản máy
            // tính, chia đợt 200 ID. Lỗi ở bước này không làm hỏng danh sách.
            try {
                const reconIds = mergedRecon.map(o => o.id);
                if (reconIds.length > 0) {
                    const confMap = {};
                    for (let i = 0; i < reconIds.length; i += 200) {
                        const chunk = reconIds.slice(i, i + 200);
                        const { data: histRows, error: histErr } = await supabase
                            .from('order_histories')
                            .select('order_id, created_at')
                            .in('order_id', chunk)
                            .in('status_new', [56, 57])
                            .order('created_at', { ascending: true });
                        if (histErr) throw histErr;
                        (histRows || []).forEach(h => { if (!confMap[String(h.order_id)]) confMap[String(h.order_id)] = h.created_at; });
                    }
                    mergedRecon = mergedRecon.map(o => (confMap[String(o.id)] ? { ...o, confirmed_at: confMap[String(o.id)] } : o));
                }
            } catch (e) { console.error('Không kéo được thời điểm xác nhận:', e.message); }
            setReconData(mergedRecon);
        } catch (err) { setReconError(err.message || 'Không tải được đối soát.'); }
        finally { setReconLoading(false); }
    };

    const reconTotals = useMemo(() => {
        const totalPrint = reconData.length;
        // Tổng đóng gói = đơn Đã đóng gói (40) + Đang chuyển (59) + Thành
        // công (60).
        const totalPackedShipped = reconData.filter(o => [40, 59, 60].includes(Number(o.status))).length;
        // Tổng đơn hủy = đơn ở trạng thái hủy (58/63/64).
        const totalCanceled = reconData.filter(o => CANCELED_STATUS.includes(Number(o.status))).length;
        // Đơn chưa đóng gói = Đơn đang đóng gói (42) + Đã xác nhận (56).
        const notPacked = reconData.filter(o => [42, 56].includes(Number(o.status))).length;
        // Tổng trả lại = Tổng đơn hủy + Đơn chưa đóng gói.
        const totalReturned = totalCanceled + notPacked;
        // Đơn cần trả (danh sách bên dưới) — giống logic máy tính
        // (OrderReconciliation expectedCorrect): đơn in trong ngày, loại
        // trạng thái đã bàn giao/xong (40/43/59/60/61/71/72/74) và loại đơn
        // hủy (58/63/64).
        const needReturn = reconData.filter(o => !HANDED_EXCLUDED_STATUS.includes(Number(o.status)) && !CANCELED_STATUS.includes(Number(o.status)));
        return { totalPrint, totalPackedShipped, totalCanceled, totalReturned, needReturn };
    }, [reconData]);

    const loadSettings = async () => {
        setSettingsLoaded(true);
        try {
            if (canToggleMaintenance) setMaintenanceOn(await getMaintenanceMode());
            if (hasPermission(user, 'admin.notifications')) {
                const { data } = await supabase.from('system_configs').select('key, value').in('key', ['global_banner', 'global_notification']);
                data?.forEach(row => {
                    try {
                        const parsed = JSON.parse(row.value);
                        if (row.key === 'global_banner') setBanner({ enabled: !!parsed.enabled, type: parsed.type || 'info', content: parsed.content || '', speed: parsed.speed ?? 15 });
                        if (row.key === 'global_notification') setPopupNotif({ enabled: !!parsed.enabled, type: parsed.type || 'info', title: parsed.title || '', content: parsed.content || '' });
                    } catch (e) {}
                });
            }
        } catch (e) {}
    };

    // --- BAO TRI (404) tren mobile: chi Owner moi duoc bat/tat, dung chung
    // ham setMaintenanceMode voi Admin desktop (ghi system_configs).
    const handleToggleMaintenance = async () => {
        if (!canToggleMaintenance) return;
        const turningOn = !maintenanceOn;
        if (turningOn && !window.confirm('Bật chế độ bảo trì? Khi bật, tất cả mọi người trừ Owner sẽ chỉ thấy màn hình 404, kể cả trang đăng nhập. Owner vẫn vào được để tắt lại.')) return;
        setMaintenanceLoading(true);
        setMaintenanceMsg('');
        try {
            await setMaintenanceMode(turningOn);
            setMaintenanceOn(turningOn);
            setMaintenanceMsg(turningOn ? 'Đã bật bảo trì: mọi người khác đang thấy trang 404.' : 'Đã tắt bảo trì: web đã mở lại bình thường.');
        } catch (err) {
            setMaintenanceMsg('Lỗi: ' + (err.message || err));
        } finally {
            setMaintenanceLoading(false);
        }
    };

    const saveBanner = async () => {
        setNotifSaving(true); setNotifMessage('');
        try {
            const { error } = await supabase.from('system_configs').upsert([{ key: 'global_banner', value: JSON.stringify(banner) }], { onConflict: 'key' });
            if (error) throw error;
            setNotifMessage('Đã lưu dải thông báo chạy ngang.');
        } catch (err) { setNotifMessage('Lỗi: ' + err.message); }
        finally { setNotifSaving(false); }
    };

    const savePopupNotif = async () => {
        setNotifSaving(true); setNotifMessage('');
        try {
            const payload = { ...popupNotif, id: Date.now() };
            const { error } = await supabase.from('system_configs').upsert([{ key: 'global_notification', value: JSON.stringify(payload) }], { onConflict: 'key' });
            if (error) throw error;
            setPopupNotif(payload);
            setNotifMessage('Đã lưu và phát thông báo popup toàn hệ thống.');
        } catch (err) { setNotifMessage('Lỗi: ' + err.message); }
        finally { setNotifSaving(false); }
    };

    const handleSheetScan = async (type) => {
        const isDaily = type === 'daily';
        const setLoadingFn = isDaily ? setSheetDailyLoading : setSheetPrintLoading;
        const setMsg = isDaily ? setSheetDailyMsg : setSheetPrintMsg;
        setLoadingFn(true); setMsg('');
        try {
            const { data: { session: s } } = await supabase.auth.getSession();
            const headers = { 'Content-Type': 'application/json' };
            if (s?.access_token) headers['Authorization'] = `Bearer ${s.access_token}`;
            const projectUrl = import.meta.env.VITE_SUPABASE_URL || supabase.supabaseUrl;
            const res = await fetch(`${projectUrl}/functions/v1/sync-sheets`, { method: 'POST', headers, body: JSON.stringify({ type }) });
            const result = await res.json();
            if (!res.ok || !result.success) throw new Error(result.error || 'Lỗi server');
            const summary = result.debug?.[isDaily ? 'daily_sheet' : 'print_sheet'] || {};
            if (summary.error) setMsg('Thất bại: ' + summary.error);
            else if (summary.skipped) setMsg(summary.reason || 'Chưa cấu hình sheet này.');
            else {
                let msg = `Đã quét xong: ${summary.total_rows_parsed ?? 0} dòng, khớp ${summary.matched ?? 0} đơn, cập nhật ${summary.final_unique_updated ?? 0} đơn.`;
                if (!isDaily && Array.isArray(summary.missing)) msg += ` Thiếu ${summary.missing.length} mã (xem chi tiết trên bản máy tính).`;
                setMsg(msg);
            }
        } catch (err) { setMsg('Lỗi kết nối: ' + err.message); }
        setLoadingFn(false);
    };

    // --- Cài đặt mở rộng (12/12) ---
    const edgeHeaders = async () => {
        const { data: { session: s } } = await supabase.auth.getSession();
        return { 'Content-Type': 'application/json', 'Authorization': `Bearer ${s?.access_token || ''}`, 'apikey': SUPABASE_ANON_KEY };
    };

    const handleSyncOrdersMobile = async () => {
        setSyncOrdersLoading(true); setSyncOrdersMsg('Đang kéo đơn từ Nhanh (3 ngày gần nhất)...');
        try {
            const res = await fetch(`${SUPABASE_URL}/functions/v1/sync-nhanh`, { method: 'POST', headers: await edgeHeaders(), body: JSON.stringify({ daysToSync: 3 }) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.success) throw new Error(data.error || data.message || 'Lỗi máy chủ');
            setSyncOrdersMsg(`Đồng bộ xong ${data.totalSynced ?? 0} đơn hàng.`);
            fetchAllocation();
        } catch (err) { setSyncOrdersMsg('Lỗi: ' + err.message); }
        finally { setSyncOrdersLoading(false); }
    };

    const handleSyncReturnsMobile = async () => {
        setSyncReturnsLoading(true); setSyncReturnsMsg('Đang kéo đơn hoàn từ Nhanh (30 ngày gần nhất)...');
        try {
            const vnDateStr = (offsetDays) => {
                const d = new Date(Date.now() + 7 * 3600 * 1000 + offsetDays * 86400 * 1000);
                return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
            };
            const res = await fetch(`${SUPABASE_URL}/functions/v1/sync-ecom-returns`, { method: 'POST', headers: await edgeHeaders(), body: JSON.stringify({ fromDate: vnDateStr(-30), toDate: vnDateStr(0) }) });
            const data = await res.json().catch(() => ({}));
            const perPlatform = Array.isArray(data.platforms) ? data.platforms.map((p) => `${p.platformName}: ${p.synced || 0}`).join(', ') : '';
            if (!res.ok) throw new Error(`Kéo được ${data.syncedCount || 0} đơn nhưng gián đoạn${perPlatform ? ` (${perPlatform})` : ''}`);
            setSyncReturnsMsg(`Đồng bộ xong ${data.syncedCount || 0} đơn hoàn${perPlatform ? ` (${perPlatform})` : ''}.`);
        } catch (err) { setSyncReturnsMsg('Lỗi: ' + err.message); }
        finally { setSyncReturnsLoading(false); }
    };

    const handleToggleThemeMobile = async (key, next) => {
        setThemeSaving(true); setThemeMsg('');
        try {
            const { error } = await supabase.from('system_configs').upsert([{ key, value: String(next) }], { onConflict: 'key' });
            if (error) throw error;
            if (key === 'tet_theme_enabled') setTetEnabled(next);
            if (key === 'christmas_theme_enabled') setChristmasEnabled(next);
            setThemeMsg(next ? 'Đã bật giao diện lễ cho toàn hệ thống.' : 'Đã tắt giao diện lễ.');
        } catch (err) { setThemeMsg('Lỗi: ' + err.message); }
        finally { setThemeSaving(false); }
    };

    const loadMobileLogs = async () => {
        setMobileLogsLoading(true); setMobileLogsMsg('');
        try {
            const res = await fetch(`${SUPABASE_URL}/functions/v1/manage-users`, { method: 'POST', headers: await edgeHeaders(), body: JSON.stringify({ action: 'action_logs', logLimit: 15, logOffset: 0 }) });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || 'Lỗi máy chủ');
            setMobileLogs(data.logs || []);
        } catch (err) { setMobileLogsMsg('Lỗi: ' + err.message); }
        finally { setMobileLogsLoading(false); }
    };

    const checkConnection = async () => {
        setConnLoading(true);
        const started = Date.now();
        try {
            const { error } = await supabase.from('system_configs').select('key').limit(1);
            if (error) throw error;
            const pingMs = Date.now() - started;
            let lastOrder = '';
            const { data: latest } = await supabase.from('orders').select('created_at').order('created_at', { ascending: false }).limit(1);
            if (latest?.[0]?.created_at) lastOrder = fmtVnCreated(latest[0].created_at);
            setConnInfo({ ok: true, pingMs, lastOrder, checkedAt: new Date().toLocaleTimeString('vi-VN') });
        } catch (err) {
            setConnInfo({ ok: false, message: err.message, checkedAt: new Date().toLocaleTimeString('vi-VN') });
        } finally { setConnLoading(false); }
    };

    // --- Bot Zalo tren mobile: dung chung action/phan quyen voi Admin
    // desktop (zalo-notify tu gate theo bot.* o server). Muc nao khong co
    // quyen thi an han o giao dien.
    const loadBotStatus = async () => {
        try {
            const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'status' } });
            if (error) throw error;
            setBotStatus(data);
        } catch (e) { setBotMsg('Lỗi tải trạng thái bot: ' + (e.message || e)); }
    };
    useEffect(() => {
        if (activeTab === 'settings' && activeSettingsGroup === 'bots' && canViewBot && !botStatus) loadBotStatus();
        if (activeTab === 'settings' && hasPermission(user, 'admin.db_view') && dbSizeMb === null) {
            supabase.rpc('db_size_bytes').then(({ data }) => { if (data) setDbSizeMb(Math.round(Number(data) / 1048576)); }).catch(() => {});
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeTab, activeSettingsGroup]);
    const botCall = async (body, okMsg) => {
        setBotBusy(true); setBotMsg('');
        try {
            const { data, error } = await supabase.functions.invoke('zalo-notify', { body });
            if (error) throw error;
            if (data && data.success === false) throw new Error(data.message || 'Thao tác không thành công');
            setBotMsg(data?.message || okMsg || 'Đã xong.');
            await loadBotStatus();
            return data;
        } catch (e) { setBotMsg('Lỗi: ' + (e.message || e)); }
        finally { setBotBusy(false); }
    };
    const saveBotPatch = (patch, okMsg) => botCall({ action: 'save_bot_settings', settings: patch }, okMsg || 'Đã lưu cài đặt bot.');
    const toggleBotUserList = (field, id) => {
        const cur = (botCfg?.[field] || []).map(String);
        const next = cur.includes(String(id)) ? cur.filter((x) => x !== String(id)) : [...cur, String(id)];
        saveBotPatch({ [field]: next });
    };

    const handleChangePassword = async (e) => {
        e.preventDefault();
        setPwMessage('');
        if (pwNew.length < 6) { setPwMessage('Mật khẩu mới phải có ít nhất 6 ký tự.'); return; }
        if (pwNew !== pwConfirm) { setPwMessage('Mật khẩu mới nhập lại không khớp.'); return; }
        setPwSaving(true);
        try {
            const { error: verifyError } = await supabase.auth.signInWithPassword({ email: user.email, password: pwCurrent });
            if (verifyError) throw new Error('Mật khẩu hiện tại không chính xác!');
            const { error } = await supabase.auth.updateUser({ password: pwNew });
            if (error) throw error;
            setPwMessage('Đã đổi mật khẩu thành công.');
            setPwCurrent(''); setPwNew(''); setPwConfirm(''); setShowPwForm(false);
        } catch (err) { setPwMessage('Lỗi: ' + err.message); }
        finally { setPwSaving(false); }
    };

    const navigate = useNavigate();
    const handleLogout = async () => {
        // Đăng xuất kiểu cũ chỉ trông chờ vào Navigate có điều kiện khi session
        // đổi thành null, nên nếu signOut kẹt mạng thì màn hình cứ đứng yên.
        // Bản này: chờ signOut tối đa 3 giây rồi chuyển thẳng sang /login,
        // giống cách Layout bản máy tính làm (signOut xong navigate).
        try {
            clearPermCache(session?.user?.id);
            await Promise.race([
                supabase.auth.signOut(),
                new Promise(resolve => setTimeout(resolve, 3000)),
            ]);
        } catch (e) {}
        setSession(null);
        navigate('/login', { replace: true, state: { from: '/mobile' } });
    };

    const filteredPrintListForSort = applyPrintFilters(printOrders, { stale: printOnlyStale, overdue: false, status: printStatusFilter, channel: printChannelFilter });
    const canSortPrint = hasPermission(user, 'orders.print_sort_product');
    // Bật sắp xếp thì tải vị trí kệ theo tên sản phẩm để xếp theo kệ trước.
    useEffect(() => {
        if (!printSortProduct || !canSortPrint) return;
        const names = [...new Set(filteredPrintListForSort.flatMap((o) => (o.order_products || []).map((l) => l.product_name).filter(Boolean)))];
        const missing = names.filter((n) => !(n in locationByName));
        if (missing.length === 0) return;
        let cancelled = false;
        (async () => {
            const found = {};
            for (let i = 0; i < missing.length; i += 200) {
                const { data } = await supabase.from('product_inventories')
                    .select('product_name, location_code')
                    .in('product_name', missing.slice(i, i + 200));
                (data || []).forEach((r) => { if (r.location_code && !found[r.product_name]) found[r.product_name] = r.location_code; });
            }
            missing.forEach((n) => { if (!(n in found)) found[n] = ''; });
            if (!cancelled) setLocationByName((prev) => ({ ...prev, ...found }));
        })();
        return () => { cancelled = true; };
    }, [printSortProduct, canSortPrint, filteredPrintListForSort, locationByName]);
    if (authLoading) {
        return <div className="min-h-dvh flex items-center justify-center text-slate-500 font-semibold">Đang kiểm tra đăng nhập...</div>;
    }
    if (!session) return <Navigate to="/login" replace state={{ from: '/mobile' }} />;

    const printStaleCount = printOrders.filter(isStaleOver2Days).length;
    // Lựa chọn cho 2 ô lọc trạng thái + kênh bán: lấy từ trạng thái/kênh
    // thực tế có trong đơn in (data.printable, chưa lọc), kèm số đơn.
    // Tính thẳng mỗi lần render (vài trăm đơn, không đáng kể) để tên trạng
    // thái luôn mới nhất sau khi bảng trạng thái tải xong.
    const printStatusOptions = countByKey(data.printable, 'status').map(({ code, count }) => ({ code, label: statusName(code), count }));
    const printChannelOptions = countByKey(data.printable, 'sale_channel').map(({ code, count }) => ({ code, label: CHANNEL_NAMES[code] || `Kênh ${code}`, count }));
    // Tab Đơn in: 2 nút lọc tick + 2 ô lọc dropdown + ô tìm kiếm (đã lọc
    // trong printOrders). Bật nhiều lọc thì lấy giao nhau.
    const filteredPrintList = applyPrintFilters(printOrders, { stale: printOnlyStale, overdue: false, status: printStatusFilter, channel: printChannelFilter });
    const currentList = (printSortProduct && canSortPrint)
        ? sortOrdersByProduct(filteredPrintList.map((o) => ({
            ...o,
            order_products: (o.order_products || []).map((l) => ({ ...l, location_code: locationByName[l.product_name] || '' })),
        })))
        : filteredPrintList;
    const visibleList = currentList.slice(0, visibleCount);
    // Danh sách đơn cần trả, lọc chỉ viền đỏ khi bật nút lọc.
    const reconFilteredHandover = reconOnlyWarning
        ? reconTotals.needReturn.filter(o => isHandoverWarningAny(o))
        : reconTotals.needReturn;
    const reconVisibleList = reconFilteredHandover.slice(0, reconVisible);
    // Nhãn ngày hôm nay (giờ VN) cho tiêu đề tab Đối soát.
    const todayVnLabel = (() => { const d = toVnDate(new Date().toISOString()); return d ? `${pad2(d.getUTCDate())}/${pad2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}` : ''; })();

    const OrderCard = ({ order, showStock = true, showChannel = false, showCustomer = false, showCreated = false, warnHandover = false, showEcomId = false }) => {
        const stock = stockOf(order);
        const products = order.order_products || [];
        const customerName = showCustomer ? getCustomerName(order) : '';
        const createdLabel = showCreated ? fmtVnCreated(order.created_at) : '';
        // Tab Đối soát (showEcomId) hiện mã đơn sàn cho đơn TikTok/Shopee;
        // danh sách đơn chính vẫn hiện ID Nhanh.
        const displayId = showEcomId ? displayOrderId(order) : order.id;
        const warning = warnHandover && isHandoverWarning(order);
        const warningBlink = warnHandover && isHandoverWarningBlink(order);
        const shortItems = [...(data.holding || []), ...(data.outOfStock || [])]
            .find(o => o.id === order.id)?.debug_shortItems || [];
        const hasSecondaryPills = (showChannel && order.sale_channel) || (showStock && stock);
        return (
            <div className={`bg-white rounded-2xl border shadow-sm p-4 ${warning ? 'border-red-500 ring-1 ring-red-500' : warningBlink ? 'border-red-500 ring-1 ring-red-500 blink-red-border' : 'border-slate-200'}`}>
                <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-slate-900 text-lg leading-tight min-w-0">
                        {showCustomer ? (<>ID: <span className="font-mono">{displayId}</span>{customerName ? ` - [${customerName}]` : ''}</>) : (<span className="font-mono">{displayId}</span>)}
                    </div>
                    <span className="shrink-0 px-2.5 py-1 rounded-full text-xs font-bold bg-slate-100 border border-slate-200 text-slate-700">{statusName(order.status)}</span>
                </div>
                {order.carrier_code && (
                    <div className="mt-2 text-sm"><span className="text-slate-500">Mã vận đơn: </span><span className="font-mono font-bold text-slate-900 break-all">{order.carrier_code}</span></div>
                )}
                {createdLabel && <div className="text-sm text-slate-500 mt-1">Tạo: {createdLabel}</div>}
                <div className="mt-3 pt-3 border-t border-slate-100 space-y-1">
                    {products.length === 0 && <div className="text-sm text-slate-400">Chưa có sản phẩm</div>}
                    {products.map((p, i) => (
                        <div key={i} className="flex justify-between gap-2 text-sm">
                            <span className="text-slate-800 leading-tight">{p.product_name}</span>
                            <span className="shrink-0 font-bold text-slate-900">x{p.quantity}</span>
                        </div>
                    ))}
                </div>
                {hasSecondaryPills && (
                    <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap gap-1.5">
                        {showChannel && order.sale_channel && <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-blue-50 border border-blue-200 text-blue-700">{CHANNEL_NAMES[String(order.sale_channel)] || `Kênh ${order.sale_channel}`}</span>}
                        {showStock && stock && <span className={`px-2 py-0.5 rounded-full text-xs font-bold ${stock.cls}`}>{stock.label}</span>}
                    </div>
                )}
                {/* Chi tiết thiếu hàng (ghi rõ từng mã như báo cáo cũ): mã nào, cần bao nhiêu, đã giữ bao nhiêu, thiếu bao nhiêu, tồn còn bao nhiêu */}
                {showStock && shortItems.length > 0 && (
                    <div className="mt-2 space-y-1.5">
                        {shortItems.map((si, i) => {
                            const prod = products.find(p => p.product_name === si.name);
                            const code = prod?.product_code || '';
                            return (
                                <div key={i} className="bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5 text-xs">
                                    <div className="font-mono font-bold text-slate-900">{code || si.name}</div>
                                    {code ? <div className="text-slate-600 truncate">{si.name}</div> : null}
                                    <div className="text-red-600 font-medium mt-0.5">Cần {si.req} • Đã giữ {si.allocated} • Thiếu {si.missing} • Tồn {si.remaining}</div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className={`mx-auto max-w-[480px] min-h-dvh bg-slate-100 font-sans ${christmasEnabled ? 'christmas-2026' : tetEnabled ? 'tet-2027' : ''}`} style={{ paddingBottom: 'calc(76px + env(safe-area-inset-bottom))', ...(tetEnabled && !christmasEnabled ? { backgroundImage: `url(${TET_IMG_FRAME})`, backgroundSize: 'cover', backgroundPosition: 'center top' } : {}) }}>
            {christmasEnabled ? (<><ChristmasSnow /><ChristmasCountdown /><ChristmasMusic /></>) : tetEnabled && (<><TetPetals /><TetCountdown tetDate={tetConfig.date} tetCanChi={tetConfig.canChi} /></>)}
            <div className="sticky top-0 z-40">
                <header
                    className="bg-slate-900 text-white px-4 pb-3 flex items-center justify-between"
                    style={{ paddingTop: 'calc(8px + env(safe-area-inset-top))', ...(christmasEnabled ? { backgroundImage: 'linear-gradient(rgba(11,61,46,0.92), rgba(11,61,46,0.95))' } : tetEnabled ? { backgroundImage: `linear-gradient(rgba(82,13,23,0.82), rgba(82,13,23,0.88)), url(${TET_IMG_LANTERN})` } : {})}}
                >
                    <div className="relative flex items-center gap-2">
                        <img src="/wms-logo.png" alt="WMS by Vinhstudio" className="w-10 h-10 rounded-xl object-cover" />
                        <div>
                        <div className="font-extrabold text-lg leading-tight tracking-wide">WMS</div>
                        {christmasEnabled && (<ChristmasHat className="absolute -top-3 -left-2 w-7 h-5 -rotate-12 pointer-events-none" />)}
                        <div className="text-[10px] text-slate-400 leading-tight">Developed by Vinh Studio</div>
                        </div>
                    </div>
                    {tab !== 'packing' && (
                    <button onClick={activeTab === 'reconcile' ? () => { fetchRecon(); } : fetchAllocation} disabled={loading || reconLoading} className="p-3 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-50" aria-label="Làm mới">
                        <RefreshCw size={18} className={(loading || reconLoading) ? 'animate-spin' : ''} />
                    </button>
                    )}
                </header>
                {tetEnabled && (
                    <div
                        className="tet-couplet px-3 py-1.5 text-center"
                        style={{ backgroundImage: `linear-gradient(rgba(120,10,25,0.25), rgba(80,5,15,0.45)), url(${TET_IMG_SILK})` }}
                    >
                        <span className="text-[#FFE5A3] text-xs font-bold tracking-[0.14em]">✦ TÂN XUÂN ĐẠI CÁT · VẠN SỰ NHƯ Ý ✦</span>
                    </div>
                )}
                {christmasEnabled ? (<div className="px-3 pt-3"><ChristmasBanner /></div>) : tetEnabled && (<div className="px-3 pt-3"><TetBanner tetYearLabel={tetConfig.yearLabel} tetCanChi={tetConfig.canChi} /></div>)}
                {activeTab === 'print' && (
                    <div className="bg-slate-100 px-3 pt-2 pb-2 space-y-2 border-b border-slate-200">
                        <div className="flex items-baseline justify-between px-1">
                            <span className="font-bold text-slate-900 text-base">Đơn in</span>
                            <span className="text-xs font-bold text-slate-500">{data.printable.length} đơn đủ hàng</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                            <div className="christmas-snow-cap-sm tet-kpi-card bg-white rounded-2xl border border-slate-200 shadow-sm p-3 text-center">
                                <div className="text-xl font-bold text-green-700">{data.printable.length}</div>
                                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Đủ hàng</div>
                            </div>
                            <div className="christmas-snow-cap-sm tet-kpi-card bg-white rounded-2xl border border-slate-200 shadow-sm p-3 text-center">
                                <div className="text-xl font-bold text-yellow-700">{data.holding.length}</div>
                                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tạm giữ</div>
                            </div>
                            <div className="christmas-snow-cap-sm tet-kpi-card bg-white rounded-2xl border border-slate-200 shadow-sm p-3 text-center">
                                <div className="text-xl font-bold text-red-700">{data.outOfStock.length}</div>
                                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Hết hàng</div>
                            </div>
                        </div>
                        <div className="relative">
                            <input type="text" value={search} onChange={(e) => { setSearch(e.target.value); setVisibleCount(30); }} placeholder="Tìm đơn, sản phẩm..." className="w-full pl-10 pr-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                            <Search className="absolute left-3 top-3.5 text-slate-400" size={18} />
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            <button onClick={() => { setPrintOnlyStale(v => !v); setVisibleCount(30); }} className={`flex items-center gap-1 py-1.5 px-3 rounded-full text-xs font-bold border transition ${printOnlyStale ? 'bg-amber-600 border-amber-600 text-white shadow-sm' : 'bg-white border-amber-300 text-amber-700'}`}>
                                {printOnlyStale ? <Check size={13} /> : <Clock size={13} />} Tồn &gt; 2 ngày
                            </button>
                            {canSortPrint && (
                                <button onClick={() => { setPrintSortProduct(v => { try { localStorage.setItem('wms_print_sort_product', v ? '0' : '1'); } catch (e) { /* bỏ qua */ } return !v; }); setVisibleCount(30); }} className={`flex items-center gap-1 py-1.5 px-3 rounded-full text-xs font-bold border transition ${printSortProduct ? 'bg-emerald-600 border-emerald-600 text-white shadow-sm' : 'bg-white border-emerald-300 text-emerald-700'}`}>
                                    {printSortProduct ? <Check size={13} /> : null} Sắp xếp theo sản phẩm
                                </button>
                            )}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <select value={printStatusFilter} onChange={(e) => { setPrintStatusFilter(e.target.value); setVisibleCount(30); }} className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold bg-white outline-none focus:border-slate-700">
                                <option value="all">Tất cả trạng thái</option>
                                {printStatusOptions.map(opt => <option key={opt.code} value={opt.code}>{opt.label}</option>)}
                            </select>
                            <select value={printChannelFilter} onChange={(e) => { setPrintChannelFilter(e.target.value); setVisibleCount(30); }} className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm font-bold bg-white outline-none focus:border-slate-700">
                                <option value="all">Tất cả kênh</option>
                                {printChannelOptions.map(opt => <option key={opt.code} value={opt.code}>{opt.label}</option>)}
                            </select>
                        </div>
                    </div>
                )}
                {activeTab === 'location' && (
                    <div className="bg-slate-100 px-3 pt-2 pb-2 space-y-2 border-b border-slate-200">
                        <div className="grid grid-cols-3 gap-2 bg-slate-100 border border-slate-200 rounded-2xl p-1.5">
                            <button onClick={() => setLocMode('search')} className={`py-3 rounded-xl text-sm font-bold ${locMode === 'search' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 hover:bg-white'}`}>Tìm vị trí</button>
                            <button onClick={() => { setLocMode('noloc'); if (!noLocLoaded && !noLocLoading) fetchNoLoc(); }} className={`py-3 rounded-xl text-sm font-bold ${locMode === 'noloc' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 hover:bg-white'}`}>Có tồn chưa vị trí{noLocLoaded ? ` (${noLocItems.length})` : ''}</button>
                            <button onClick={() => setLocMode('voice')} className={`py-3 rounded-xl text-sm font-bold ${locMode === 'voice' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 hover:bg-white'}`}>Voice chat</button>
                        </div>
                        {locMode === 'voice' ? (
                            <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-3">
                                <div className="flex items-center justify-between gap-3">
                                    <div>
                                        <div className="font-bold text-slate-900">Voice chat</div>
                                        <div className={`text-sm font-bold ${voiceOn ? 'text-emerald-700' : 'text-slate-500'}`}>{voiceOn ? 'Đang nghe liên tục' : 'Đang tắt'}</div>
                                    </div>
                                    <button onClick={toggleVoice} className={`px-5 py-3 rounded-xl text-sm font-bold text-white ${voiceOn ? 'bg-red-600' : 'bg-emerald-600'}`}>{voiceOn ? 'Tắt nghe' : 'Bật nghe'}</button>
                                </div>
                                <div className="text-sm text-slate-600 space-y-1">
                                    <div>Nói: <b>“Vị trí mã 831”</b> để nghe vị trí sản phẩm.</div>
                                    <div>Nói: <b>“Tồn kho mã 831”</b> để nghe tồn kho.</div>
                                    <div>Chỉ phản hồi đúng hai lệnh trên, tắt màn hình vẫn nghe được trong app WMS Android.</div>
                                    {voiceCache && <div className="text-xs text-slate-500">{voiceCache}</div>}
                                    {voiceStatus && <div className="text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2">{voiceStatus}</div>}
                                </div>
                                {window.WmsVoice?.listVoices && voices.length > 0 && (
                                    <div className="space-y-2">
                                        <div className="text-sm font-bold text-slate-700">Giọng đọc</div>
                                        <select value={voiceName} onChange={(e) => { setVoiceName(e.target.value); try { window.WmsVoice.setVoice(e.target.value); } catch {} }} className="w-full px-3 py-2.5 border border-slate-300 rounded-xl text-sm bg-white outline-none">
                                            <option value="">Mặc định của máy</option>
                                            {voices.map(v => <option key={v.name} value={v.name}>{v.lang} ({v.locale}) - {v.name}</option>)}
                                        </select>
                                        <div className="text-xs text-slate-500">Chọn giọng là nghe thử ngay, app nhớ lựa chọn cho lần sau.</div>
                                    </div>
                                )}
                                {window.WmsVoice?.setVolume && (
                                    <div className="space-y-2">
                                        <div className="flex items-center justify-between">
                                            <div className="text-sm font-bold text-slate-700">Âm lượng đọc</div>
                                            <div className="text-sm font-bold text-emerald-700">{voiceVolume}%</div>
                                        </div>
                                        <input type="range" min="10" max="100" step="5" value={voiceVolume} onChange={(e) => { const v = Number(e.target.value); voiceVolumeTouched.current = true; setVoiceVolume(v); try { window.WmsVoice.setVolume(v); } catch {} }} className="w-full accent-emerald-600" />
                                        <div className="text-xs text-slate-500">Khi đọc, app nâng âm lượng máy lên mức này (100% là to nhất), đọc xong trả lại như cũ. App nhớ mức đã chọn.</div>
                                    </div>
                                )}
                                {window.WmsVoice?.addVoice && <button onClick={() => window.WmsVoice.addVoice()} className="w-full py-2.5 bg-white border border-slate-300 text-slate-700 rounded-xl text-sm font-bold">Thêm giọng</button>}
                                {window.WmsVoice?.speakTest && <button onClick={() => window.WmsVoice.speakTest()} className="w-full py-2.5 bg-white border border-slate-300 text-slate-700 rounded-xl text-sm font-bold">Nghe thử</button>}
                                {viMissing && <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3 space-y-2"><div>Máy chưa có giọng đọc tiếng Việt nên tiếng đọc sẽ không rõ. Cài dữ liệu giọng tiếng Việt cho Google TTS: mở cài đặt, chọn công cụ Google, tải giọng tiếng Việt, xong quay lại bật nghe.</div>{window.WmsVoice?.openTtsSettings && <button onClick={() => window.WmsVoice.openTtsSettings()} className="w-full py-2.5 bg-amber-600 text-white rounded-xl text-sm font-bold">Mở cài đặt giọng đọc, cài tiếng Việt</button>}</div>}
                                {window.WmsVoice?.requestBattery && <button onClick={() => window.WmsVoice.requestBattery()} className="w-full py-2.5 bg-white border border-slate-300 text-slate-700 rounded-xl text-sm font-bold">Cho phép chạy nền (tắt tối ưu pin)</button>}
                                <div className="text-xs text-slate-500 border-t border-slate-100 pt-2 space-y-0.5">
                                    <div>* Ví dụ: “Vị trí mã 831”, “Tồn kho mã 831”.</div>
                                    <div>* Tắt màn hình vẫn nghe được trong app WMS Android.</div>
                                    <div>* Dữ liệu vị trí/tồn tự tải lại mỗi 5 phút khi đang bật nghe.</div>
                                    <div>* Nhớ cho phép chạy nền (tắt tối ưu pin) để không bị máy tắt giữa chừng.</div>
                                </div>
                                {voiceNote && <div className="text-sm font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-xl p-3">{voiceNote}</div>}
                            </div>
                        ) : locMode === 'search' ? (
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <input type="text" value={locQuery} onChange={(e) => setLocQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleLocationSearch(); }} placeholder="Tìm theo tên sản phẩm..." className="w-full pl-10 pr-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                    <Package className="absolute left-3 top-3.5 text-slate-400" size={18} />
                                </div>
                                <button onClick={handleLocationSearch} disabled={locLoading} className="px-4 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Tìm</button>
                            </div>
                        ) : (
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <input type="text" value={noLocQuery} onChange={(e) => { setNoLocQuery(e.target.value); setNoLocVisible(50); }} placeholder="Lọc theo tên sản phẩm..." className="w-full pl-10 pr-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                    <Package className="absolute left-3 top-3.5 text-slate-400" size={18} />
                                </div>
                                <button onClick={fetchNoLoc} disabled={noLocLoading} className="px-4 py-3 bg-white border border-slate-300 text-slate-700 rounded-xl text-sm font-bold disabled:opacity-50 flex items-center gap-1.5"><RefreshCw size={16} /> Làm mới</button>
                            </div>
                        )}
                    </div>
                )}
                {activeTab === 'search' && (
                    <div className="bg-slate-100 px-3 pt-2 pb-2 space-y-2 border-b border-slate-200">
                        <div className="grid grid-cols-2 gap-2 bg-slate-100 border border-slate-200 rounded-2xl p-1.5">
                            <button onClick={() => { setSearchMode('carrier'); setDbSearched(false); setDbSearchResults([]); }} className={`py-3 rounded-xl text-sm font-bold ${searchMode === 'carrier' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 hover:bg-white'}`}>Mã vận đơn</button>
                            <button onClick={() => { setSearchMode('id'); setDbSearched(false); setDbSearchResults([]); }} className={`py-3 rounded-xl text-sm font-bold ${searchMode === 'id' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-500 hover:bg-white'}`}>ID đơn</button>
                        </div>
                        <form onSubmit={(e) => { e.preventDefault(); handleDbSearch(); }} className="space-y-2">
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={searchMode === 'carrier' ? 'Nhập mã vận đơn...' : 'Nhập ID đơn...'} className="w-full pl-10 pr-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                    <Search className="absolute left-3 top-3.5 text-slate-400" size={18} />
                                </div>
                                <button type="button" onClick={startScanner} className="px-4 py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold flex items-center gap-1.5"><ScanLine size={18} /> Quét</button>
                            </div>
                            <button type="submit" disabled={dbSearching || !search.trim()} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Tìm đơn</button>
                        </form>
                    </div>
                )}
            </div>

            <main className="px-3 py-3 space-y-3">
                {/* Giữ mounted khi chuyển tab để không mất tiến độ đóng gói dở */}
                {canPack && (
                    <div className={activeTab === 'packing' ? '' : 'hidden'}>
                        <PackingOrders embedded />
                    </div>
                )}

                {error && tab !== 'packing' && (
                    <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm font-medium text-red-700">
                        {error}
                        <button onClick={fetchAllocation} className="block mt-2 font-bold underline">Thử lại</button>
                    </div>
                )}

                {activeTab === 'print' && (
                    <>
                        {loading && <div className="text-center text-sm text-slate-500 font-medium py-10">Đang tải...</div>}
                        {!loading && visibleList.length === 0 && <div className="text-center text-sm text-slate-500 py-10">Không tìm thấy đơn nào.</div>}
                        {!loading && visibleList.map(order => <OrderCard key={order.id} order={order} />)}
                        {!loading && currentList.length > visibleCount && (
                            <button onClick={() => setVisibleCount(c => c + 30)} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700">
                                Tải thêm ({currentList.length - visibleCount} đơn còn lại)
                            </button>
                        )}
                    </>
                )}

                {activeTab === 'location' && locMode === 'noloc' && (() => {
                    const q = noLocQuery.trim().toLowerCase();
                    const filtered = q ? noLocItems.filter(p => String(p.product_name || '').toLowerCase().includes(q)) : noLocItems;
                    return (
                    <div className="space-y-3">
                        <div className="text-sm font-bold text-slate-700">Có tồn chưa vị trí: {filtered.length} sản phẩm{q ? ` (tổng ${noLocItems.length})` : ''}</div>
                        {noLocLoading && <div className="text-center text-sm text-slate-500 font-medium py-6">Đang tải...</div>}
                        {!noLocLoading && noLocLoaded && filtered.length === 0 && <div className="text-center text-sm text-slate-500 py-6">Không có sản phẩm nào.</div>}
                        {!noLocLoading && filtered.slice(0, noLocVisible).map((p, i) => (
                            <button key={p.product_id ?? i} type="button" onClick={() => { if (!canEditLocation) return; setLocEdit(p); setLocNew(''); setLocAllSizes(false); setLocMessage(''); }} className="w-full bg-white rounded-2xl border border-slate-200 shadow-sm p-3 flex items-center justify-between gap-3 text-left">
                                <div className="min-w-0">
                                    <div className="font-bold text-slate-900 text-sm leading-tight">{p.product_name}</div>
                                    <div className="text-xs text-slate-500 font-mono mt-0.5">{p.product_code}</div>
                                    <div className="text-xs font-bold mt-0.5 text-emerald-700">Tồn trong kho: {p.on_hand ?? '—'}</div>
                                </div>
                                <span className="flex items-center gap-1.5 shrink-0">
                                    {canEditLocation && <Pencil size={14} className="text-slate-400" />}
                                    <span className="px-3 py-1.5 rounded-lg text-sm font-bold bg-slate-100 text-slate-500">Chưa gán vị trí</span>
                                </span>
                            </button>
                        ))}
                        {!noLocLoading && filtered.length > noLocVisible && (
                            <button onClick={() => setNoLocVisible(c => c + 50)} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700">Tải thêm ({filtered.length - noLocVisible} sản phẩm còn lại)</button>
                        )}
                    </div>
                    );
                })()}

                {activeTab === 'location' && locMode === 'search' && (
                    <div className="space-y-3">
                        {locLoading && <div className="text-center text-sm text-slate-500 font-medium py-6">Đang tìm...</div>}
                        {!locLoading && locSearched && locResults.length === 0 && <div className="text-center text-sm text-slate-500 py-6">Không tìm thấy sản phẩm nào.</div>}
                        {!locLoading && locResults.map((p, i) => (
                            <button key={i} type="button" onClick={() => { if (!canEditLocation) return; setLocEdit(p); setLocNew(p.location_code || ''); setLocAllSizes(false); setLocMessage(''); }} className={`w-full bg-white rounded-2xl border border-slate-200 shadow-sm p-3 flex items-center justify-between gap-3 text-left `}>
                                <div className="min-w-0">
                                    <div className="font-bold text-slate-900 text-sm leading-tight">{p.product_name}</div>
                                    <div className="text-xs text-slate-500 font-mono mt-0.5">{p.product_code}</div>
                                    <div className={`text-xs font-bold mt-0.5 ${Number(p.on_hand) > 0 ? 'text-emerald-700' : 'text-red-500'}`}>Tồn trong kho: {p.on_hand ?? '—'}</div>
                                </div>
                                <span className="flex items-center gap-1.5 shrink-0">
                                    {canEditLocation && <Pencil size={14} className="text-slate-400" />}
                                    <span className={`px-3 py-1.5 rounded-lg text-sm font-bold ${p.location_code ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-500'}`}>
                                        {p.location_code || 'Chưa gán vị trí'}
                                    </span>
                                </span>
                            </button>
                        ))}
                    </div>
                )}

                {activeTab === 'search' && (
                    <div className="space-y-3">
                        {dbSearching && <div className="text-center text-sm text-slate-500 font-medium py-10">Đang tìm...</div>}
                        {!dbSearching && !dbSearched && <div className="text-center text-sm text-slate-500 py-10">Nhập {searchMode === 'carrier' ? 'mã vận đơn' : 'ID đơn'} rồi bấm Tìm đơn, hoặc bấm Quét để quét mã trên đơn.</div>}
                        {!dbSearching && dbSearchError && <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm font-medium text-red-700">{dbSearchError}</div>}
                        {!dbSearching && dbSearched && !dbSearchError && dbSearchResults.length === 0 && <div className="text-center text-sm text-slate-500 py-10">Không tìm thấy đơn nào.</div>}
                        {!dbSearching && dbSearchResults.map(order => (
                            <div key={order.id} onClick={() => openOrderDetail(order)} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 cursor-pointer">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="font-bold text-slate-900 text-base leading-tight">{order.id}</div>
                                    {order.carrier_code && (
                                        <span className="shrink-0 text-xs font-bold text-purple-700 bg-purple-50 border border-purple-200 px-2 py-0.5 rounded-full">{order.carrier_code}</span>
                                    )}
                                </div>
                                <div className="text-sm text-slate-500 mt-1">Ngày tạo: {formatOrderDate(order.created_at)}</div>
                                <div className="mt-2 space-y-1">
                                    {(order.order_products || []).length === 0 && <div className="text-sm text-slate-400">Chưa có sản phẩm</div>}
                                    {(order.order_products || []).map((p, i) => (
                                        <div key={i} className="flex justify-between gap-2 text-sm">
                                            <span className="text-slate-800 leading-tight">{p.product_name}</span>
                                            <span className="shrink-0 font-bold text-slate-900">x{p.quantity}</span>
                                        </div>
                                    ))}
                                </div>
                                <div className="mt-2 flex items-center justify-between">
                                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-slate-100 border border-slate-200 text-slate-700">{statusName(order.status)}</span>
                                    <span className="text-xs font-bold text-blue-700">Xem chi tiết</span>
                                </div>
                            </div>
                        ))}
                    </div>
                )}

                {activeTab === 'reconcile' && (
                    <div className="space-y-3">
                        <div className="flex items-baseline justify-between border-b border-slate-200 pb-2">
                            <div className="font-bold text-slate-900 text-base">Đối soát hôm nay</div>
                            <div className="text-xs font-bold text-slate-500">{todayVnLabel}</div>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div className="christmas-snow-cap-sm tet-kpi-card bg-white rounded-2xl border border-slate-200 shadow-sm p-3 text-center"><div className="text-xl font-bold text-slate-900">{reconTotals.totalPrint}</div><div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tổng in</div></div>
                            <div className="christmas-snow-cap-sm bg-emerald-50 rounded-2xl border border-emerald-200 shadow-sm p-3 text-center"><div className="text-xl font-bold text-green-700">{reconTotals.totalPackedShipped}</div><div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tổng đóng gói</div></div>
                            <div className="christmas-snow-cap-sm bg-red-50 rounded-2xl border border-red-200 shadow-sm p-3 text-center"><div className="text-xl font-bold text-red-700">{reconTotals.totalReturned}</div><div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tổng trả lại</div></div>
                            <div className="christmas-snow-cap-sm tet-kpi-card bg-white rounded-2xl border border-slate-200 shadow-sm p-3 text-center"><div className="text-xl font-bold text-red-700">{reconTotals.totalCanceled}</div><div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tổng đơn hủy</div></div>
                        </div>
                        {reconError && <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm font-medium text-red-700">{reconError}</div>}
                        <button
                            type="button"
                            onClick={() => { setReconOnlyWarning(v => !v); setReconVisible(30); }}
                            className={`w-full flex items-center justify-between gap-2 px-4 py-3 rounded-2xl border text-sm font-bold text-left ${reconOnlyWarning ? 'bg-red-600 border-red-600 text-white shadow-md' : 'bg-white border-red-300 text-red-700'}`}
                        >
                            <span>Hiển thị những đơn cần đi tránh quá hạn</span>
                            <span className={`shrink-0 px-2 py-0.5 rounded-full text-xs font-bold ${reconOnlyWarning ? 'bg-white/20 text-white' : 'bg-red-50 text-red-700'}`}>
                                {reconTotals.needReturn.filter(o => isHandoverWarningAny(o)).length} đơn
                            </span>
                        </button>
                        <div className="font-bold text-slate-900 text-base border-b border-slate-200 pb-2">
                            Cần bàn giao lại ({reconFilteredHandover.length}{reconOnlyWarning ? ` / ${reconTotals.needReturn.length}` : ''})
                        </div>
                        {reconLoading && <div className="text-center text-sm text-slate-500 font-medium py-10">Đang tải...</div>}
                        {!reconLoading && reconVisibleList.length === 0 && (
                            <div className="text-center text-sm text-slate-500 py-6">
                                {reconOnlyWarning ? 'Không có đơn nào cần đi gấp tránh quá hạn.' : 'Tất cả đơn in hôm nay đã được bàn giao.'}
                            </div>
                        )}
                        {!reconLoading && reconVisibleList.map(order => <OrderCard key={order.id} order={order} showStock={false} showChannel showCustomer showCreated warnHandover showEcomId />)}
                        {!reconLoading && reconFilteredHandover.length > reconVisible && (
                            <button onClick={() => setReconVisible(c => c + 30)} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700">
                                Tải thêm ({reconFilteredHandover.length - reconVisible} đơn còn lại)
                            </button>
                        )}
                    </div>
                )}

                {activeTab === 'settings' && (
                    <div className="space-y-3">
                        {/* 7 nhom giong Admin desktop; nhom khong co quyen an han */}
                        <div className="grid grid-cols-2 gap-2">
                            {settingsGroups.map(({ id, label, desc, icon: GIcon }) => (
                                <button key={id} onClick={() => setSettingsGroup(id)} className={`text-left px-3 py-2.5 rounded-2xl border transition-all ${activeSettingsGroup === id ? 'bg-slate-900 text-white border-slate-900 shadow' : 'bg-white text-slate-700 border-slate-200 active:border-slate-400'}`}>
                                    <span className="flex items-center gap-1.5 text-[13px] font-bold leading-tight"><GIcon size={15} className="shrink-0" />{label}</span>
                                    <span className="block text-[11px] opacity-70 mt-0.5">{desc}</span>
                                </button>
                            ))}
                        </div>

                        {activeSettingsGroup === 'overview' && (
                            <>
                                <Section icon={LayoutGrid} title="Tổng quan" desc="Trạng thái hệ thống và lối tắt tới từng nhóm cài đặt">
                                    <div className="text-sm"><span className="text-slate-500">Tài khoản: </span><span className="font-bold text-slate-900 break-all">{user.email}</span></div>
                                    <div className="text-sm"><span className="text-slate-500">Vai trò: </span><span className="font-bold text-slate-900">{roleLabel(role)}{isOwner ? ' (Owner)' : ''}</span><span className="text-slate-500"> · {effectivePermissions(user).length}/{PERMISSIONS.length} quyền</span></div>
                                    {hasPermission(user, 'admin.db_view') && dbSizeMb !== null && (
                                        <div className={`p-3 rounded-xl font-bold text-sm border ${dbSizeMb > 350 ? 'bg-red-50 border-red-200 text-red-700' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>Dung lượng database: {dbSizeMb}MB/500MB{dbSizeMb > 350 ? ' — vượt ngưỡng cảnh báo 350MB' : ''}</div>
                                    )}
                                    {canToggleMaintenance && (
                                        <div className={`p-3 rounded-xl font-bold text-sm border ${maintenanceOn ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>{maintenanceOn ? 'Đang bật bảo trì (404)' : 'Hệ thống đang mở bình thường'}</div>
                                    )}
                                </Section>
                                <div className="space-y-2">
                                    {settingsGroups.filter((g) => g.id !== 'overview').map(({ id, label, desc, icon: GIcon }) => (
                                        <button key={id} onClick={() => setSettingsGroup(id)} className="w-full flex items-center gap-3 text-left bg-white p-4 rounded-2xl border border-slate-200 shadow-sm active:border-slate-400">
                                            <span className="flex items-center justify-center w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 shrink-0"><GIcon size={18} /></span>
                                            <span className="flex-1 min-w-0"><span className="block font-bold text-slate-900 text-sm">{label}</span><span className="block text-xs text-slate-500 mt-0.5">{desc}</span></span>
                                            <ChevronRight size={18} className="text-slate-400 shrink-0" />
                                        </button>
                                    ))}
                                </div>
                            </>
                        )}

                        {activeSettingsGroup === 'bots' && canViewBot && (
                            <Section icon={Bot} title="Bot & Tự động hoá" desc="Bot Zalo, trợ lý AI, lịch báo cáo và nhắc việc">
                                <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
                                    {botSubs.map(({ id, label }) => (
                                        <button key={id} onClick={() => setBotSub(id)} className={`px-3 py-2 rounded-xl text-[13px] font-bold whitespace-nowrap border ${activeBotSub === id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}>{label}</button>
                                    ))}
                                </div>
                                {botMsg && <div className={`p-3 rounded-xl font-bold text-sm border ${botMsg.startsWith('Lỗi') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>{botMsg}</div>}
                                {!botStatus && <div className="text-sm text-slate-500 py-4 text-center">Đang tải trạng thái bot...</div>}

                                {botStatus && activeBotSub === 'connect' && (
                                    <div className="space-y-3">
                                        <div className="flex flex-wrap gap-2">
                                            <span className={`px-3 py-1.5 rounded-lg text-xs font-bold ${botStatus.tokenConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>{botStatus.tokenConfigured ? 'Đã cài mã bot' : 'Chưa cài mã bot'}</span>
                                            <span className={`px-3 py-1.5 rounded-lg text-xs font-bold ${botStatus.groupConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>{botStatus.groupConfigured ? 'Đã ghi mã nhóm' : 'Chưa ghi mã nhóm'}</span>
                                            <button onClick={loadBotStatus} className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg">Kiểm tra lại</button>
                                        </div>
                                        {hasPermission(user, 'bot.connect') && (
                                            <>
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-sm font-medium text-slate-800">Bot đang hoạt động</span>
                                                    <Toggle checked={!!botCfg?.enabled} onChange={(c) => !botBusy && saveBotPatch({ enabled: c }, c ? 'Đã bật bot.' : 'Đã tắt bot.')} />
                                                </div>
                                                <input type="password" value={botToken} onChange={(e) => setBotToken(e.target.value)} placeholder="Dán mã bot Zalo để cài / thay" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                                <button disabled={botBusy || !botToken.trim()} onClick={async () => { const d = await botCall({ action: 'save_token', token: botToken.trim() }); if (d) setBotToken(''); }} className="w-full py-3 bg-slate-900 text-white rounded-xl text-sm font-bold disabled:opacity-50">Lưu mã bot</button>
                                                <button disabled={botBusy} onClick={() => botCall({ action: 'test' }, 'Đã gửi tin thử vào nhóm.')} className="w-full py-3 bg-emerald-600 text-white rounded-xl text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2"><Send size={16} /> Gửi tin thử vào nhóm</button>
                                                <button disabled={botBusy} onClick={() => { if (window.confirm('Đổi nhóm thông báo? Nhắc bot trong nhóm mới để đặt làm nhóm nhận báo cáo.')) botCall({ action: 'reset_group' }, 'Đã mở đổi nhóm: nhắc bot trong nhóm mới.'); }} className="w-full py-3 bg-white border border-slate-300 text-slate-700 rounded-xl text-sm font-bold disabled:opacity-50">Đổi nhóm thông báo</button>
                                            </>
                                        )}
                                        {hasPermission(user, 'bot.reset_owner') && (
                                            <button disabled={botBusy} onClick={() => { if (window.confirm('Đặt lại chủ bot? Chủ mới gõ toilachu trong nhóm để ghi nhận.')) botCall({ action: 'reset_owner' }, 'Đã đặt lại chủ bot: gõ toilachu trong nhóm.'); }} className="w-full py-3 bg-white border border-red-200 text-red-700 rounded-xl text-sm font-bold disabled:opacity-50">Đặt lại chủ bot</button>
                                        )}
                                    </div>
                                )}

                                {botStatus && activeBotSub === 'ai' && (
                                    <div className="space-y-3">
                                        <div className="flex flex-wrap gap-2">
                                            <span className={`px-3 py-1.5 rounded-lg text-xs font-bold ${botStatus.geminiConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>Gemini: {botStatus.geminiConfigured ? 'đã cài khóa' : 'chưa cài khóa'}</span>
                                            <span className={`px-3 py-1.5 rounded-lg text-xs font-bold ${botStatus.groqConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>Groq: {botStatus.groqConfigured ? 'đã cài khóa' : 'chưa cài khóa'}</span>
                                        </div>
                                        <div className="text-sm text-slate-600">Thứ tự model: <span className="font-bold text-slate-900">{(botCfg?.modelOrder || []).join(' → ') || '—'}</span></div>
                                        {hasPermission(user, 'bot.ai_config') && (
                                            <>
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-sm font-medium text-slate-800">Trợ lý AI trả lời trong nhóm</span>
                                                    <Toggle checked={!!botCfg?.aiEnabled} onChange={(c) => !botBusy && saveBotPatch({ aiEnabled: c }, c ? 'Đã bật trợ lý AI.' : 'Đã tắt trợ lý AI.')} />
                                                </div>
                                                <div>
                                                    <div className="text-sm font-medium text-slate-800 mb-1.5">Chế độ chửi</div>
                                                    <div className="flex gap-1.5">
                                                        {[['off', 'Tắt'], ['vui', 'Chửi vui'], ['matday', 'Chửi mất dạy']].map(([mode, label]) => (
                                                            <button key={mode} disabled={botBusy} onClick={() => botCall({ action: 'save_swearing', mode }, 'Đã đặt chế độ chửi: ' + label)} className={`flex-1 py-2.5 text-sm font-bold rounded-xl border disabled:opacity-50 ${(botStatus.swearing || 'off') === mode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300'}`}>{label}</button>
                                                        ))}
                                                    </div>
                                                </div>
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-sm font-medium text-slate-800">Trả lời ngoài chủ đề kho</span>
                                                    <Toggle checked={botStatus.offTopic === 'on'} onChange={(c) => !botBusy && botCall({ action: 'save_offtopic', mode: c ? 'on' : 'off' }, c ? 'Đã bật trả lời ngoài chủ đề.' : 'Đã tắt trả lời ngoài chủ đề.')} />
                                                </div>
                                            </>
                                        )}
                                        {hasPermission(user, 'bot.ai_keys') && (
                                            <>
                                                <input type="password" value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} placeholder={botStatus.geminiConfigured ? 'Đã cài khóa Gemini, dán để thay' : 'Dán khóa Gemini API'} className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                                <input type="password" value={groqKey} onChange={(e) => setGroqKey(e.target.value)} placeholder={botStatus.groqConfigured ? 'Đã cài khóa Groq, dán để thay' : 'Dán khóa Groq API dự phòng'} className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                                <button disabled={botBusy || (!geminiKey.trim() && !groqKey.trim())} onClick={async () => { const d = await botCall({ action: 'save_ai_keys', geminiKey: geminiKey.trim(), groqKey: groqKey.trim() }, 'Đã lưu khóa AI.'); if (d) { setGeminiKey(''); setGroqKey(''); } }} className="w-full py-3 bg-slate-900 text-white rounded-xl text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2"><Sparkles size={16} /> Lưu khóa AI</button>
                                            </>
                                        )}
                                    </div>
                                )}

                                {botStatus && activeBotSub === 'members' && (
                                    <div className="space-y-3">
                                        <div className="text-sm text-slate-600">Đã có <span className="font-bold text-slate-900">{(botStatus.users || []).length}</span> người tương tác với bot.</div>
                                        {hasPermission(user, 'bot.permissions') && (
                                            <>
                                                {[['permReadDb', 'AI được đọc dữ liệu kho'], ['permNhanhEdit', 'Bot được sửa đơn trên Nhanh'], ['permSendOrder', 'Bot được gửi đơn sang hãng']].map(([k, label]) => (
                                                    <div key={k} className="flex items-center justify-between gap-2">
                                                        <span className="text-sm font-medium text-slate-800">{label}</span>
                                                        <Toggle checked={!!botCfg?.[k]} onChange={(c) => !botBusy && saveBotPatch({ [k]: c })} />
                                                    </div>
                                                ))}
                                                <div>
                                                    <div className="text-sm font-bold text-slate-900 mb-1">Người được cấp quyền dùng lệnh sửa / in / hủy</div>
                                                    <div className="text-xs text-slate-500 mb-2">Tick người được phép ra lệnh quan trọng cho bot trong nhóm.</div>
                                                    {(botStatus.users || []).length === 0 && <div className="text-sm text-slate-500">Chưa có ai tương tác với bot.</div>}
                                                    <div className="space-y-1.5 max-h-72 overflow-y-auto">
                                                        {(botStatus.users || []).map((u) => (
                                                            <label key={u.id} className="flex items-center gap-2.5 border border-slate-100 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-800">
                                                                <input type="checkbox" disabled={botBusy} checked={(botCfg?.allowedUsers || []).map(String).includes(String(u.id))} onChange={() => toggleBotUserList('allowedUsers', u.id)} className="w-4 h-4 shrink-0" />
                                                                <span className="break-all">{u.name}</span>
                                                            </label>
                                                        ))}
                                                    </div>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                )}

                                {botStatus && activeBotSub === 'data' && (
                                    <div className="space-y-3">
                                        <div className="text-sm text-slate-600">Bot đang tra cứu <span className="font-bold text-slate-900">{(botCfg?.sheets || []).length}</span> Google Sheet.</div>
                                        {(botCfg?.sheets || []).map((sh, i) => (
                                            <div key={i} className="border border-slate-100 rounded-xl px-3 py-2.5 space-y-1">
                                                <div className="flex items-start justify-between gap-2">
                                                    <span className="text-sm font-bold text-slate-900 break-all">{sh.name || 'Sheet chưa đặt tên'}</span>
                                                    {hasPermission(user, 'bot.data_sources') && (
                                                        <button disabled={botBusy} onClick={() => { if (window.confirm(`Xóa sheet "${sh.name}" khỏi nguồn dữ liệu bot?`)) saveBotPatch({ sheets: (botCfg.sheets || []).filter((_, j) => j !== i) }, 'Đã xóa sheet.'); }} className="shrink-0 px-2.5 py-1 text-xs font-bold text-red-700 bg-red-50 border border-red-200 rounded-lg disabled:opacity-50">Xóa</button>
                                                    )}
                                                </div>
                                                {sh.description && <div className="text-xs text-slate-500">{sh.description}</div>}
                                            </div>
                                        ))}
                                        {hasPermission(user, 'bot.data_sources') && (
                                            <>
                                                <input value={newSheet.name} onChange={(e) => setNewSheet({ ...newSheet, name: e.target.value })} placeholder="Tên sheet, vd Báo cáo KCS" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                                <input value={newSheet.url} onChange={(e) => setNewSheet({ ...newSheet, url: e.target.value })} placeholder="Đường dẫn Google Sheet" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                                <input value={newSheet.description} onChange={(e) => setNewSheet({ ...newSheet, description: e.target.value })} placeholder="Mô tả dữ liệu, tra cứu gì ở đây" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                                <button disabled={botBusy || !newSheet.name.trim() || !newSheet.url.trim()} onClick={async () => { const d = await saveBotPatch({ sheets: [...(botCfg?.sheets || []), { name: newSheet.name.trim(), url: newSheet.url.trim(), description: newSheet.description.trim() }] }, 'Đã thêm sheet.'); if (d) setNewSheet({ name: '', url: '', description: '' }); }} className="w-full py-3 bg-slate-900 text-white rounded-xl text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2"><Database size={16} /> Thêm sheet</button>
                                            </>
                                        )}
                                    </div>
                                )}

                                {botStatus && activeBotSub === 'reports' && (
                                    <div className="space-y-3">
                                        {hasPermission(user, 'bot.reminders') && (
                                            <div>
                                                <div className="text-sm font-bold text-slate-900 mb-1 flex items-center gap-1.5"><CalendarClock size={15} /> Người được nhắc riêng</div>
                                                <div className="text-xs text-slate-500 mb-2">Tick người được bot nhắn riêng nhắc việc khi được tag kèm bot trong nhóm.</div>
                                                {(botStatus.users || []).length === 0 && <div className="text-sm text-slate-500">Chưa có ai tương tác với bot.</div>}
                                                <div className="space-y-1.5 max-h-72 overflow-y-auto">
                                                    {(botStatus.users || []).map((u) => (
                                                        <label key={u.id} className="flex items-center gap-2.5 border border-slate-100 rounded-xl px-3 py-2.5 text-sm font-medium text-slate-800">
                                                            <input type="checkbox" disabled={botBusy} checked={(botCfg?.reminderUsers || []).map(String).includes(String(u.id))} onChange={() => toggleBotUserList('reminderUsers', u.id)} className="w-4 h-4 shrink-0" />
                                                            <span className="break-all">{u.name}</span>
                                                        </label>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                        {(isOwner || hasPermission(user, 'admin.zalo_bot') || hasPermission(user, 'bot.reports')) && (
                                            <div className="-mx-4 overflow-x-auto"><ReportSettings /></div>
                                        )}
                                    </div>
                                )}

                                {botStatus && activeBotSub === 'telegram' && (
                                    <div className="space-y-3">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-sm font-medium text-slate-800">Bot Telegram</span>
                                            <span className={`px-3 py-1.5 rounded-lg text-xs font-bold ${botStatus.telegramEnabled !== false ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-600 border border-slate-200'}`}>{botStatus.telegramEnabled !== false ? 'Đang bật' : 'Đang tắt'}</span>
                                        </div>
                                        {hasPermission(user, 'bot.telegram') && (
                                            <button disabled={botBusy} onClick={() => botCall({ action: 'save_telegram_enabled', enabled: !(botStatus.telegramEnabled !== false) }, botStatus.telegramEnabled !== false ? 'Đã tắt bot Telegram.' : 'Đã bật bot Telegram.')} className="w-full py-3 bg-slate-900 text-white rounded-xl text-sm font-bold disabled:opacity-50">{botStatus.telegramEnabled !== false ? 'Tắt bot Telegram' : 'Bật bot Telegram'}</button>
                                        )}
                                    </div>
                                )}
                            </Section>
                        )}
                        <Section hidden={activeSettingsGroup !== 'users'} icon={User} title="Tài khoản" desc="Hồ sơ, mật khẩu và đăng xuất của bạn">
                            <div className="text-sm"><span className="text-slate-500">Email: </span><span className="font-bold text-slate-900 break-all">{user.email}</span></div>
                            <div className="text-sm"><span className="text-slate-500">Vai trò: </span><span className="font-bold text-slate-900">{roleLabel(role)}{isOwner ? ' (Owner)' : ''}</span></div>
                            <button onClick={() => setShowPwForm(v => !v)} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700 flex items-center justify-center gap-2"><Lock size={16} /> Đổi mật khẩu</button>
                            {showPwForm && (
                                <form onSubmit={handleChangePassword} className="space-y-2">
                                    <input type="password" value={pwCurrent} onChange={(e) => setPwCurrent(e.target.value)} placeholder="Mật khẩu hiện tại" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" required />
                                    <input type="password" value={pwNew} onChange={(e) => setPwNew(e.target.value)} placeholder="Mật khẩu mới (từ 6 ký tự)" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" required />
                                    <input type="password" value={pwConfirm} onChange={(e) => setPwConfirm(e.target.value)} placeholder="Nhập lại mật khẩu mới" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" required />
                                    <button type="submit" disabled={pwSaving} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Lưu mật khẩu mới</button>
                                </form>
                            )}
                            {pwMessage && <div className={`text-sm font-medium ${pwMessage.startsWith('Đã') ? 'text-green-700' : 'text-red-700'}`}>{pwMessage}</div>}
                            <button onClick={handleLogout} className="w-full py-3 bg-red-50 border border-red-200 rounded-xl text-sm font-bold text-red-700 flex items-center justify-center gap-2"><LogOut size={16} /> Đăng xuất</button>
                        </Section>

                        {canToggleMaintenance && (
                            <Section hidden={activeSettingsGroup !== 'monitor'} icon={AlertTriangle} title="Bảo trì (404)" desc="Bật là mọi người trừ Owner chỉ thấy trang 404">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm font-medium text-slate-800">Trạng thái</span>
                                    <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${maintenanceOn ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>
                                        {maintenanceOn ? 'Đang bật bảo trì' : 'Đang tắt bảo trì'}
                                    </span>
                                </div>
                                <button onClick={handleToggleMaintenance} disabled={maintenanceLoading} className={`w-full py-3 rounded-xl text-sm font-bold disabled:opacity-50 ${maintenanceOn ? 'bg-slate-900 text-white' : 'bg-red-600 text-white'}`}>
                                    {maintenanceLoading ? 'Đang xử lý...' : maintenanceOn ? 'Tắt bảo trì' : 'Bật bảo trì (hiện 404)'}
                                </button>
                                {maintenanceMsg && <div className="text-sm font-medium text-slate-700">{maintenanceMsg}</div>}
                                <p className="text-xs text-slate-500">Lưu ý: đang bật bảo trì thì đừng đăng xuất, nếu không sẽ không đăng nhập lại được bằng web (phải tắt bằng SQL Editor).</p>
                            </Section>
                        )}

                        {/* Batch 4: nut quet sheet doi quyen sheets.scan
                            (goi admin co tu Batch 4; tap hop bang
                            isAdminOrOwner cu: admin/super_admin/manager/
                            owner). Nut bao tri ben tren VAN giu isOwner —
                            setMaintenanceMode ghi thang system_configs
                            (khong qua edge, RLS tat) nen mo cho Quan ly
                            bang hasPermission se la leo thang quyen moi;
                            muon mo thi phai gate phia server truoc. */}
                        {hasPermission(user, 'sheets.scan') && (
                        <Section hidden={activeSettingsGroup !== 'connect'} icon={FileSpreadsheet} title="Quét Google Sheet" desc="Kéo dữ liệu đơn từ Google Sheet vào hệ thống">
                            {hasPermission(user, 'sheets.scan') && (
                                <button onClick={() => handleSheetScan('daily')} disabled={sheetDailyLoading} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Quét đơn đi</button>
                            )}
                            {sheetDailyMsg && <div className="text-sm font-medium text-slate-700">{sheetDailyMsg}</div>}
                            {hasPermission(user, 'sheets.scan') && (
                                <button onClick={() => handleSheetScan('print')} disabled={sheetPrintLoading} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700 disabled:opacity-50">Quét đơn in</button>
                            )}
                            {sheetPrintMsg && <div className="text-sm font-medium text-slate-700">{sheetPrintMsg}</div>}
                        </Section>
                        )}

                        {(hasPermission(user, 'sync.trigger') || hasPermission(user, 'returns.sync')) && (
                        <Section hidden={activeSettingsGroup !== 'ops'} icon={RefreshCw} title="Đồng bộ nhanh" desc="Kéo đơn và đơn hoàn mới nhất từ Nhanh">
                            {hasPermission(user, 'sync.trigger') && (
                                <button onClick={handleSyncOrdersMobile} disabled={syncOrdersLoading} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">{syncOrdersLoading ? 'Đang kéo đơn...' : 'Kéo đơn Nhanh (3 ngày)'}</button>
                            )}
                            {syncOrdersMsg && <div className="text-sm font-medium text-slate-700">{syncOrdersMsg}</div>}
                            {(hasPermission(user, 'returns.sync') || hasPermission(user, 'sync.trigger')) && (
                                <button onClick={handleSyncReturnsMobile} disabled={syncReturnsLoading} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700 disabled:opacity-50">{syncReturnsLoading ? 'Đang kéo đơn hoàn...' : 'Kéo đơn hoàn (30 ngày)'}</button>
                            )}
                            {syncReturnsMsg && <div className="text-sm font-medium text-slate-700">{syncReturnsMsg}</div>}
                        </Section>
                        )}

                        {hasPermission(user, 'admin.themes') && (
                        <Section hidden={activeSettingsGroup !== 'notifications'} icon={Palette} title="Giao diện Tết / Giáng sinh" desc="Bật giao diện lễ cho toàn hệ thống">
                            {hasPermission(user, 'admin.themes') && (
                                <>
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-sm font-medium text-slate-800">Giao diện Giáng sinh</span>
                                        <Toggle checked={christmasEnabled} onChange={(c) => !themeSaving && handleToggleThemeMobile('christmas_theme_enabled', c)} />
                                    </div>
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-sm font-medium text-slate-800">Giao diện Tết</span>
                                        <Toggle checked={tetEnabled} onChange={(c) => !themeSaving && handleToggleThemeMobile('tet_theme_enabled', c)} />
                                    </div>
                                    {themeMsg && <div className="text-sm font-medium text-slate-700">{themeMsg}</div>}
                                </>
                            )}
                        </Section>
                        )}

                        <Section hidden={activeSettingsGroup !== 'users'} icon={ShieldCheck} title="Quyền của tôi" desc="Vai trò và các quyền tài khoản đang có">
                            <div className="text-sm text-slate-700">Vai trò <span className="font-bold text-slate-900">{roleLabel(role)}{isOwner ? ' (Owner)' : ''}</span> · đang có <span className="font-bold text-slate-900">{effectivePermissions(user).length}/{PERMISSIONS.length}</span> quyền</div>
                            <button onClick={() => setShowMyPerms(v => !v)} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700">{showMyPerms ? 'Ẩn danh sách quyền' : 'Xem danh sách quyền'}</button>
                            {showMyPerms && (
                                <div className="space-y-1 max-h-72 overflow-y-auto">
                                    {PERMISSIONS.filter(p => effectivePermissions(user).includes(p.id)).map(p => (
                                        <div key={p.id} className="flex items-center gap-2 text-sm text-slate-800"><Check size={15} className="text-emerald-600 shrink-0" />{p.label}</div>
                                    ))}
                                </div>
                            )}
                        </Section>

                        {hasPermission(user, 'admin.action_logs') && (
                        <Section hidden={activeSettingsGroup !== 'monitor'} icon={ScrollText} title="Nhật ký thao tác gần đây" desc="15 thao tác gửi, sửa, hủy, in, đóng gói mới nhất">
                            {hasPermission(user, 'admin.action_logs') && (
                                <>
                                    <button onClick={loadMobileLogs} disabled={mobileLogsLoading} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700 disabled:opacity-50">{mobileLogsLoading ? 'Đang tải...' : mobileLogs ? 'Tải lại nhật ký' : 'Xem 15 thao tác gần nhất'}</button>
                                    {mobileLogsMsg && <div className="text-sm font-medium text-red-700">{mobileLogsMsg}</div>}
                                    {mobileLogs && (mobileLogs.length === 0
                                        ? <div className="text-sm text-slate-500">Chưa có nhật ký nào.</div>
                                        : <div className="space-y-2">{mobileLogs.map(l => (
                                            <div key={l.id} className="border border-slate-100 rounded-xl px-3 py-2">
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="text-sm font-bold text-slate-900">{{ send: 'Gửi đơn', ecom_send: 'Gửi đơn sàn', edit: 'Sửa đơn', cancel: 'Hủy đơn', print: 'In đơn', pack: 'Đóng gói' }[l.action] || l.action}{l.target_id ? ` · #${l.target_id}` : ''}</span>
                                                    <span className={`px-2 py-0.5 rounded text-xs font-bold ${l.result === 'failed' ? 'bg-red-100 text-red-700' : l.result === 'partial' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>{l.result === 'failed' ? 'Thất bại' : l.result === 'partial' ? 'Một phần' : 'Thành công'}</span>
                                                </div>
                                                <div className="text-xs text-slate-500 mt-0.5">{l.user_email || '—'} · {l.created_at ? new Date(l.created_at).toLocaleString('vi-VN') : ''}</div>
                                            </div>
                                        ))}</div>)}
                                </>
                            )}
                        </Section>
                        )}

                        <Section hidden={activeSettingsGroup !== 'monitor'} icon={Wifi} title="Kiểm tra kết nối" desc="Máy chủ có đang nối tốt không, đơn mới nhất lúc nào">
                            <button onClick={checkConnection} disabled={connLoading} className="w-full py-3 bg-white border border-slate-300 hover:bg-slate-50 rounded-xl text-sm font-bold text-slate-700 disabled:opacity-50">{connLoading ? 'Đang kiểm tra...' : 'Kiểm tra máy chủ'}</button>
                            {connInfo && (connInfo.ok ? (
                                <div className="text-sm text-slate-700 space-y-1">
                                    <div>Máy chủ: <span className="font-bold text-emerald-700">Đang kết nối tốt</span> ({connInfo.pingMs} ms)</div>
                                    {connInfo.lastOrder && <div>Đơn mới nhất trong hệ thống: <span className="font-bold text-slate-900">{connInfo.lastOrder}</span></div>}
                                    <div className="text-xs text-slate-500">Kiểm tra lúc {connInfo.checkedAt}</div>
                                </div>
                            ) : (
                                <div className="text-sm font-medium text-red-700">Không nối được máy chủ: {connInfo.message} (kiểm tra lúc {connInfo.checkedAt})</div>
                            ))}
                        </Section>

                        {hasPermission(user, 'admin.notifications') && (
                            <>
                                <Section hidden={activeSettingsGroup !== 'notifications'} icon={Bell} title="Dải thông báo chạy ngang" desc="Dải chữ chạy trên cùng màn hình cho toàn kho">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-sm font-medium text-slate-800">Bật dải chữ chạy</span>
                                        <Toggle checked={banner.enabled} onChange={(c) => setBanner({ ...banner, enabled: c })} />
                                    </div>
                                    <select value={banner.type} onChange={(e) => setBanner({ ...banner, type: e.target.value })} className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white">
                                        <option value="info">Thông tin chung</option>
                                        <option value="alert">Báo động khẩn</option>
                                        <option value="warning">Cảnh báo</option>
                                    </select>
                                    <input type="text" value={banner.content} onChange={(e) => setBanner({ ...banner, content: e.target.value })} placeholder="Nội dung chữ chạy" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm text-slate-500 shrink-0">Tốc độ (giây)</span>
                                        <input type="number" min={5} max={60} value={banner.speed} onChange={(e) => setBanner({ ...banner, speed: Number(e.target.value) })} className="flex-1 px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                    </div>
                                    <button onClick={saveBanner} disabled={notifSaving} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Lưu dải thông báo</button>
                                </Section>

                                <Section hidden={activeSettingsGroup !== 'notifications'} icon={Bell} title="Thông báo popup toàn hệ thống" desc="Phát popup tới mọi nhân viên đang dùng hệ thống">
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-sm font-medium text-slate-800">Bật thông báo</span>
                                        <Toggle checked={popupNotif.enabled} onChange={(c) => setPopupNotif({ ...popupNotif, enabled: c })} />
                                    </div>
                                    <select value={popupNotif.type} onChange={(e) => setPopupNotif({ ...popupNotif, type: e.target.value })} className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white">
                                        <option value="info">Thông báo chung</option>
                                        <option value="update">Cập nhật tính năng</option>
                                    </select>
                                    <input type="text" value={popupNotif.title} onChange={(e) => setPopupNotif({ ...popupNotif, title: e.target.value })} placeholder="Tiêu đề" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                                    <textarea rows={3} value={popupNotif.content} onChange={(e) => setPopupNotif({ ...popupNotif, content: e.target.value })} placeholder="Nội dung chi tiết" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white resize-none" />
                                    <button onClick={savePopupNotif} disabled={notifSaving} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Phát thông báo</button>
                                    {notifMessage && <div className="text-sm font-medium text-slate-700">{notifMessage}</div>}
                                </Section>
                            </>
                        )}
                    </div>
                )}
            </main>

            {/* Thanh tab dưới — phương án C (Vinh chốt 12/12): chỉ icon,
                tab đang chọn mới hiện chữ trong viên thuốc xanh, hết díu
                khi full quyền 6 tab. Badge đỏ = số đơn cần chú ý. */}
            <nav className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 backdrop-blur border-t border-slate-200 shadow-[0_-4px_16px_rgba(15,23,42,0.06)]" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
                <div className="mx-auto max-w-[480px] flex items-stretch gap-1 px-2 py-2">
                    {visibleTabs.map(({ id, label, icon: Icon }) => {
                        const active = activeTab === id;
                        const badge = id === 'reconcile' ? reconTotals.needReturn.filter(o => isHandoverWarningAny(o)).length
                            : 0;
                        return (
                            <button
                                key={id}
                                onClick={() => setTab(id)}
                                aria-current={active ? 'page' : undefined}
                                aria-label={label}
                                title={label}
                                className={`relative flex items-center justify-center gap-1.5 min-h-[48px] rounded-full transition-all duration-300 ${active ? 'flex-[2.2] bg-emerald-600 text-white shadow-md shadow-emerald-600/25 px-3' : 'flex-1 text-slate-500 active:bg-slate-100'}`}
                            >
                                <span className="relative shrink-0">
                                    <Icon size={22} strokeWidth={active ? 2.5 : 2} />
                                    {badge > 0 && (
                                        <span className={`absolute -top-2 -right-2.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] font-extrabold flex items-center justify-center ${active ? 'bg-white text-red-600' : 'bg-red-500 text-white'}`}>
                                            {badge > 99 ? '99+' : badge}
                                        </span>
                                    )}
                                </span>
                                {active && <span className="whitespace-nowrap text-sm font-extrabold leading-none">{label}</span>}
                            </button>
                        );
                    })}
                </div>
            </nav>

            {locEdit && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-end justify-center" onClick={() => setLocEdit(null)}>
                    <div className="w-full max-w-[480px] bg-white rounded-t-2xl p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                            <div className="font-bold text-slate-900 text-sm leading-tight pr-2">{locEdit.product_name}</div>
                            <button onClick={() => setLocEdit(null)} className="p-2 text-slate-400"><X size={20} /></button>
                        </div>
                        <div className="text-xs text-slate-500 font-mono">{locEdit.product_code}</div>
                        <form onSubmit={saveLocEdit} className="space-y-3">
                            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Mã vị trí mới</div>
                            <input type="text" value={locNew} onChange={(e) => setLocNew(e.target.value)} placeholder="Nhập mã vị trí, ví dụ A1-01" className="w-full px-3 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white" />
                            <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
                                <input type="checkbox" checked={locAllSizes} onChange={(e) => setLocAllSizes(e.target.checked)} className="w-4 h-4" />
                                Áp dụng cho các size khác (S/M/L)
                            </label>
                            {locMessage && <div className="text-sm font-medium text-slate-700">{locMessage}</div>}
                            <div className="border-t border-slate-100 pt-3">
                                <button type="submit" disabled={locSaving} className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-50">Lưu vị trí</button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {scanning && (
                <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center gap-4 p-4">
                    <div className="text-white font-bold text-sm">Đưa barcode/QR trên đơn vào khung hình</div>
                    {window.BarcodeDetector ? (
                        <video ref={videoRef} playsInline muted className="w-full max-w-[480px] rounded-xl bg-black" />
                    ) : (
                        <div className="relative w-full max-w-[480px]">
                            <video ref={videoRef} playsInline muted className="w-full rounded-xl bg-black" />
                            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                                <div className="w-[90%] h-1/2 rounded-lg border-2 border-white/80" />
                            </div>
                        </div>
                    )}
                    {scanError && <div className="text-red-300 text-sm font-medium text-center">{scanError}</div>}
                    <button onClick={() => { stopScanner(); setScanning(false); }} className="px-6 py-3 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-xl text-sm font-bold">Đóng</button>
                </div>
            )}

            {detailOrder && (
                <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-end justify-center" onClick={closeOrderDetail}>
                    <div className="w-full max-w-[480px] bg-white rounded-t-2xl p-4 space-y-3 max-h-[85vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                            <div className="font-bold text-slate-900 text-base leading-tight">Đơn #{detailOrder.id}</div>
                            <button onClick={closeOrderDetail} className="p-2 text-slate-400"><X size={20} /></button>
                        </div>
                        {detailLoading && <div className="text-center text-sm text-slate-500 py-6">Đang tải chi tiết...</div>}
                        {detailError && <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm font-medium text-red-700">{detailError}</div>}
                        {!detailLoading && (
                            <div className="space-y-3">
                                <div className="flex flex-wrap gap-2">
                                    <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-slate-100 border border-slate-200 text-slate-700">{statusName(detailOrder.status)}</span>
                                    {detailOrder.sale_channel && <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-blue-50 border border-blue-200 text-blue-700">{CHANNEL_NAMES[String(detailOrder.sale_channel)] || `Kênh ${detailOrder.sale_channel}`}</span>}
                                </div>
                                <div className="text-sm space-y-1 border-b border-slate-100 pb-3">
                                    <div><span className="text-slate-500">Mã vận đơn: </span><span className="font-bold text-slate-900 break-all">{detailOrder.carrier_code || 'Chưa có'}</span></div>
                                    {detailOrder.carrier_name && <div><span className="text-slate-500">Hãng vận chuyển: </span><span className="font-bold text-slate-900">{detailOrder.carrier_name}</span></div>}
                                    {detailOrder.ecom_order_id && <div><span className="text-slate-500">Mã sàn: </span><span className="font-bold text-slate-900 break-all">{detailOrder.ecom_order_id}</span></div>}
                                    {detailOrder.created_by_name && <div><span className="text-slate-500">Người tạo: </span><span className="font-bold text-slate-900">{detailOrder.created_by_name}</span></div>}
                                    <div><span className="text-slate-500">Ngày tạo: </span><span className="font-bold text-slate-900">{formatOrderDate(detailOrder.created_at)}</span></div>
                                    <div><span className="text-slate-500">Ngày in: </span><span className="font-bold text-slate-900">{detailOrder.printed_at ? formatOrderDate(detailOrder.printed_at) : '—'}</span></div>
                                    <div><span className="text-slate-500">Ngày đóng: </span><span className="font-bold text-slate-900">{detailOrder.packed_at ? formatOrderDate(detailOrder.packed_at) : '—'}</span></div>
                                    <div><span className="text-slate-500">Ngày bàn giao: </span><span className="font-bold text-slate-900">{detailOrder.carrier_date ? formatOrderDate(detailOrder.carrier_date) : '—'}</span></div>
                                </div>
                                <div className="border-b border-slate-100 pb-3">
                                    <div className="font-bold text-sm text-slate-900 border-b border-slate-100 pb-1.5">Sản phẩm</div>
                                    {(detailOrder.order_products || []).length === 0 && <div className="text-sm text-slate-400 mt-1">Chưa có sản phẩm</div>}
                                    {(detailOrder.order_products || []).map((p, i) => (
                                        <div key={i} className="flex justify-between gap-2 text-sm py-1 border-b border-slate-100">
                                            <span className="text-slate-800 leading-tight">{p.product_name}{p.product_code ? <span className="text-slate-400"> ({p.product_code})</span> : null}</span>
                                            <span className="shrink-0 font-bold text-slate-900">x{p.quantity}</span>
                                        </div>
                                    ))}
                                </div>
                                {(() => {
                                    const raw = parseOrderRaw(detailOrder);
                                    const ship = raw?.shippingAddress;
                                    if (!ship) return null;
                                    return (
                                        <div className="border-b border-slate-100 pb-3">
                                            <div className="font-bold text-sm text-slate-900 border-b border-slate-100 pb-1.5">Khách hàng</div>
                                            <div className="text-sm space-y-1 mt-1">
                                                {ship.name && <div><span className="text-slate-500">Tên: </span><span className="font-bold text-slate-900">{ship.name}</span></div>}
                                                {ship.mobile && <div><span className="text-slate-500">SĐT: </span><span className="font-bold text-slate-900">{ship.mobile}</span></div>}
                                                {ship.address && <div><span className="text-slate-500">Địa chỉ: </span><span className="font-bold text-slate-900">{ship.address}</span></div>}
                                            </div>
                                        </div>
                                    );
                                })()}
                                {(detailOrder.description || detailOrder.private_description) && (
                                    <div className="border-b border-slate-100 pb-3">
                                        <div className="font-bold text-sm text-slate-900 border-b border-slate-100 pb-1.5">Ghi chú</div>
                                        {detailOrder.description && <div className="text-sm text-slate-800 mt-1">{detailOrder.description}</div>}
                                        {detailOrder.private_description && <div className="text-sm text-slate-500 mt-1">Nội bộ: {detailOrder.private_description}</div>}
                                    </div>
                                )}
                                <div>
                                    <div className="font-bold text-sm text-slate-900 border-b border-slate-100 pb-1.5">Lịch sử đơn hàng {nhanhHistoryLoaded ? '(Nhanh.vn)' : '(trong DB)'}</div>
                                    {nhanhHistoryMsg && <div className="text-xs font-medium text-amber-600 mt-1">{nhanhHistoryMsg}</div>}
                                    {nhanhHistoryLoaded ? (
                                        nhanhHistory.length === 0 ? (
                                            <div className="text-sm text-slate-400 mt-1">Không có lịch sử nào từ Nhanh cho đơn này.</div>
                                        ) : (
                                            nhanhHistory.map(h => (
                                                <div key={h.key} className="text-sm py-1 border-b border-slate-100">
                                                    <div>
                                                        <span className="text-slate-500">{formatOrderDate(h.timeMs)} · </span>
                                                        <span className="text-slate-800 font-bold">{h.stepLabel}</span>
                                                        <span className="text-slate-500"> · {h.source}</span>
                                                    </div>
                                                    <div className="text-xs text-slate-500">
                                                        {h.oldStatus !== null && h.oldStatus !== undefined ? `${statusName(h.oldStatus)} → ` : ''}{h.newStatus !== null && h.newStatus !== undefined ? statusName(h.newStatus) : 'Không đổi trạng thái'}{h.createdBy ? ` · ${h.createdBy}` : ''}
                                                    </div>
                                                </div>
                                            ))
                                        )
                                    ) : (
                                        <>
                                            {detailHistory.length === 0 && <div className="text-sm text-slate-400 mt-1">Chưa có lịch sử.</div>}
                                            {detailHistory.map(h => (
                                                <div key={h.id} className="text-sm py-1 border-b border-slate-100">
                                                    <span className="text-slate-500">{formatOrderDate(h.created_at)} · </span>
                                                    <span className="text-slate-800">{h.status_old ? statusName(h.status_old) : 'Tạo đơn'} → {h.status_new ? statusName(h.status_new) : '—'}</span>
                                                    {h.created_by_name && <span className="text-slate-500"> ({h.created_by_name})</span>}
                                                </div>
                                            ))}
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
