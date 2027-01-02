import { useEffect, useState, useRef } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { dropStaleDoneIds, filterPendingQueue, isPdfPrintRequest, markPrintRequestDoneLocal, printQueueCounts, readDonePrintRequestIds, toPrintRequestView } from '../utils/printQueue';
import UserAvatar from './UserAvatar';
import { getUserRole, isAdminRole, isSuperAdminRole, roleLabel } from '../lib/roles';
import { getExtraGrants, isOwnerUser, isApprovedAccount, canAccessRoute, effectivePermissions, getRevokedPermissions } from '../lib/permissions';
import { sessionRevokedKey, isRevokedAfterLogin } from '../lib/session';
import { readPermCache, writePermCache, writeGateCache, updatePermCache, clearPermCache, clearAllPermCaches, markBrowserSessionStarted, FOCUS_REVALIDATE_MS } from '../lib/permCache';
import BootSplash from './BootSplash';
import NotificationBell from './NotificationBell';
import { reportPresence, recordLoginHistory } from '../lib/presence';
import TetCountdown from './TetCountdown';
import TetPetals from './TetPetals';
import TetBanner from './TetBanner';
import ChristmasSnow from './ChristmasSnow';
import ChristmasBanner from './ChristmasBanner';
import ChristmasCountdown from './ChristmasCountdown';
import ChristmasHat from './ChristmasHat';
import ChristmasMusic from './ChristmasMusic';
import { TET_IMG_LANTERN, TET_IMG_SILK, TET_IMG_MAI, TET_IMG_FRAME } from '../themes/tet-2027/tetImages';
import { TET_DEFAULTS } from '../lib/tetConfig';
import { appAlert, appConfirm } from './AppDialog';
import { confirmPrintCustomerAlerts } from '../lib/printCustomerAlertsApi';
import { createNhanhPrintLinks } from '../lib/nhanhPrintLabel';
import { 
  TrendingUp, Printer, Timer, Settings, PackageSearch, LogOut, Undo2, ScanLine, 
  Boxes, AlertTriangle, X, Wrench, ChevronDown, ChevronRight, UserCog, CalendarDays, 
  BarChart3, User, Pin, PinOff, ClipboardCheck, PackageMinus, CheckCircle2, 
  LayoutDashboard, Target, Box, ListChecks, MapPin, BarChart2,
  Filter, FileEdit, LayoutGrid, Webhook, History, ShieldAlert, Settings2, Info,
  AlignLeft, AlignRight, AlignVerticalSpaceAround, Settings as SettingsIcon,
  Megaphone, Bell, Sparkles, Gift, Rocket, Flame, Star, Zap,
  MessageSquareWarning, Video, UploadCloud, ArrowLeftRight, Truck
} from 'lucide-react';

// === MAP URL VỚI TÍNH NĂNG ===
const ROUTE_TO_FEATURE_MAP = {
  '/': { parent: 'dashboard', sub: 'don_di_hang_ngay' },
  '/dashboard-returns': { parent: 'dashboard', sub: 'dashboard_don_hoan' },
  '/dashboard-kpi': { parent: 'dashboard', sub: 'dashboard_kpi' },
  '/status-transitions': { parent: 'dashboard', sub: 'tra_cuu_luan_chuyen' },
  
  '/order-report': { parent: 'print_orders', sub: 'bao_cao_don' },
  '/order-report-special': { parent: 'print_orders', sub: 'bao_cao_dac_biet' },
  '/check-don': { parent: 'print_orders', sub: 'check_don' },
  '/check-hang-giuc-ve': { parent: 'print_orders', sub: 'check_hang_giuc_ve' },
  '/printed-today': { parent: 'print_orders', sub: 'don_da_in' },
  '/filter-by-zone': { parent: 'print_orders', sub: 'loc_don_day_ke' },
  '/awb-locations': { parent: 'print_orders', sub: 'chen_vi_tri_awb' },
  '/print-spx-orders': { parent: 'print_orders', sub: 'in_don_spx' },
  '/in-bill': { parent: 'print_orders', sub: 'in_bill' },

  '/packing-orders': { parent: 'packing', sub: 'dong_goi_don_hang' },
  '/packing-speed': { parent: 'packing', sub: 'toc_do_dong_goi_chung' },
  '/packing-speed-by-staff': { parent: 'packing', sub: 'toc_do_dong_goi_nhan_su' },

  '/returns-summary': { parent: 'return_orders', sub: 'bao_cao_hoan_tong_hop' },
  '/process-returns': { parent: 'return_orders', sub: 'ban_hang_hoan' },
  '/check-returns': { parent: 'return_orders', sub: 'kiem_tra_don_hoan' },
  '/returns-refunds': { parent: 'return_orders', sub: 'tra_hang_hoan_tien' },
  '/unreceived-returns': { parent: 'return_orders', sub: 'bao_cao_hoan_chua_nhan' },

  '/inventory-count-stats': { parent: 'inventory_check', sub: 'thong_ke_kiem_ke' },
  '/inventory-count-list': { parent: 'inventory_check', sub: 'danh_sach_kiem_ke' },

  '/stock-reconciliation': { parent: 'standalone_doi_soat', sub: null },

  '/inventory-report': { parent: 'inventory_report', sub: 'bao_cao_ton_kho' },
  '/nhap-xuat-kho': { parent: 'inventory_report', sub: 'nhap_xuat_kho' },
  '/product-locations': { parent: 'inventory_report', sub: 'vi_tri_san_pham' },

  '/complaints': { parent: 'complaints', sub: 'tong_hop_khieu_nai' },
  '/complaint-videos': { parent: 'complaints', sub: 'video_khieu_nai' },

  '/undeclared-fee-orders': { parent: 'standalone_khai_gia', sub: null },
  '/admin': { parent: 'admin_sys', sub: null },

  '/kpi-management': { parent: 'kpi', sub: 'quan_ly_kpi' },
  '/kpi-data-entry': { parent: 'kpi', sub: 'nhap_lieu_kpi' },

  '/update-packers': { parent: 'system_adjust', sub: 'cap_nhat_nguoi_dong_goi' },
  '/update-work-schedule': { parent: 'system_adjust', sub: 'cap_nhat_lich_lam_viec' },
  '/update-products': { parent: 'system_adjust', sub: 'cap_nhat_san_pham' },
  '/update-warehouse-map': { parent: 'system_adjust', sub: 'cap_nhat_so_do_kho' },
  '/update-shelf-zones': { parent: 'system_adjust', sub: 'cap_nhat_day_ke' },
  '/webhook-retry': { parent: 'system_adjust', sub: 'cap_nhat_webhook' },
  '/upload-return-videos': { parent: 'system_adjust', sub: 'upload_video_hoan' }
};

export default function Layout() {
  const location = useLocation();
  const navigate = useNavigate();
  const [user, setUser] = useState(null);
  const userRef = useRef(null);
  const sessionSnapshotRef = useRef(null);
  const kickingRef = useRef(false);
  // Ham revalidate nen, gan lai moi lan render de onFocus dang ky 1 lan
  // van goi duoc ban moi nhat.
  const refreshPermsRef = useRef(null);

  // Da nguoi dung ra man hinh dang nhap voi thong bao het phien (chi goi 1 lan).
  const kickSession = async (reason) => {
    if (kickingRef.current) return;
    kickingRef.current = true;
    clearPermCache(userRef.current?.id);
    try { await supabase.auth.signOut({ scope: 'local' }); } catch (e) {}
    navigate(reason === 'not_approved' ? '/login?auth_error=not_approved' : '/login?session_expired=1', { replace: true });
  };

  // Kiem tra phien con hop le khong: tai khoan bi xoa, hoac role/quyen
  // (app_metadata) bi doi, hoac co dong thu hoi moi hon lan dang nhap.
  const checkSessionValid = async (currentUser) => {
    const me = currentUser || userRef.current;
    if (!me) return;
    const { data: { user: fresh }, error } = await supabase.auth.getUser();
    if (error || !fresh) { await kickSession(); return; }
    if (!isApprovedAccount(fresh)) { await kickSession('not_approved'); return; }
    // Dong bo user moi tu server vao state: neu metadata doi o server
    // (vd Owner doi avatar cho tai khoan nay), header lay ngay ma khong
    // phai doi toi lan dang nhap sau. Ham nay chay moi 60s + khi quay lai
    // tab nen tu chua duoc avatar cu.
    setUser(fresh);
    userRef.current = fresh;
    // Dong bo cache quyen bang user tuoi (gioi han cu toi da 60s neu
    // revalidation o gate bi lo): ghi de quyen, giu lai ban do khoa.
    writeGateCache(fresh.id, fresh, {});
    const snap = sessionSnapshotRef.current;
    if (snap && (getUserRole(fresh) !== snap.role || isOwnerUser(fresh) !== snap.isOwner || getExtraGrants(fresh).join(',') !== snap.perms)) {
      await kickSession(); return;
    }
    const { data: revoked } = await supabase.from('system_configs').select('value').eq('key', sessionRevokedKey(fresh.id)).maybeSingle();
    if (revoked && isRevokedAfterLogin(revoked.value, fresh)) { await kickSession(); }
  };
  const [isInitializing, setIsInitializing] = useState(true);
  const [showLogoutModal, setShowLogoutModal] = useState(false);
  
  // Thông báo Global System
  const [globalNotif, setGlobalNotif] = useState(null);
  // Hàng đợi in đơn sàn từ xa (bảng print_requests): chỉ hiện file của
  // email tài khoản đang đăng nhập, file cũ nhất trước. Popup chỉ tắt
  // khi người dùng bấm In (hoặc Đóng khi link đã hết hạn); load lại
  // trang mà chưa in thì popup hiện lại file cũ nhất còn chờ.
  const [printQueue, setPrintQueue] = useState([]);
  const printRequest = printQueue.length > 0 ? printQueue[0] : null;
  const queueCounts = printQueueCounts(printQueue);
  const printRequestIsPdf = isPdfPrintRequest(printRequest);
  const [isPrintClosing, setIsPrintClosing] = useState(false);
  const [isPrintMerging, setIsPrintMerging] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [isNotifClosing, setIsNotifClosing] = useState(false);
  const [bannerNotif, setBannerNotif] = useState(null);

  // Giao diện Tết Hoàng Gia 2027 — bật/tắt bởi Owner trong Admin
  // (system_configs key 'tet_theme_enabled'). Mặc định tắt.
  // Ngày mùng 1 / năm / can chi đọc từ cài đặt Tết (tet_date,
  // tet_year_label, tet_can_chi); sang năm mới chỉ đổi 3 giá trị này.
  const [tetEnabled, setTetEnabled] = useState(false);
  const [tetConfig, setTetConfig] = useState(TET_DEFAULTS);
  // Giao diện Giáng sinh 2026 (system_configs key 'christmas_theme_enabled').
  // Mặc định tắt; bật thì ưu tiên hơn Tết khi cả 2 cùng bật.
  const [christmasEnabled, setChristmasEnabled] = useState(false);

  const [layoutPrefs, setLayoutPrefs] = useState(() => {
    try {
      const cached = localStorage.getItem('amelie_layout_prefs');
      if (cached) return JSON.parse(cached);
    } catch (e) {}
    return { pinned: true, position: 'left' }; 
  });
  const [showLayoutSettings, setShowLayoutSettings] = useState(false);

  // Popup don hoan can giua vung noi dung con lai: sidebar co dinh
  // (pinned, 300px) thi overlay khong phu sidebar va popup toi da
  // 1100px/anh 280x360; sidebar thu gon (72px) hoac layout top moi
  // duoc rong/to hon. CSS vars de portal ngoai Layout doc duoc.
  useEffect(() => {
    const root = document.documentElement;
    const expanded = !!layoutPrefs.pinned && layoutPrefs.position !== 'top';
    const sideWidth = layoutPrefs.position === 'top' ? 0 : (layoutPrefs.pinned ? 300 : 72);
    root.style.setProperty('--wms-content-left', layoutPrefs.position === 'left' ? `${sideWidth}px` : '0px');
    root.style.setProperty('--wms-content-right', layoutPrefs.position === 'right' ? `${sideWidth}px` : '0px');
    root.style.setProperty('--wms-content-top', layoutPrefs.position === 'top' ? '64px' : '0px');
    root.style.setProperty('--wms-return-popup-max', expanded ? '1100px' : '1280px');
    root.style.setProperty('--wms-return-image-w', expanded ? '280px' : '320px');
    root.style.setProperty('--wms-return-image-h', expanded ? '360px' : '400px');
    return () => {
      ['--wms-content-left','--wms-content-right','--wms-content-top','--wms-return-popup-max','--wms-return-image-w','--wms-return-image-h']
        .forEach((key) => root.style.removeProperty(key));
    };
  }, [layoutPrefs.pinned, layoutPrefs.position]);
  const layoutSettingsRef = useRef(null);

  const [menuStates, setMenuStates] = useState({
    dashboard: false, print_orders: false, packing: false, 
    return_orders: false, inventory_check: false, inventory_report: false, 
    complaints: false, kpi: false, system_adjust: false
  });

  const [activeTooltip, setActiveTooltip] = useState(null);

  useEffect(() => {
    const handleClickOutside = (event) => {
      if (layoutSettingsRef.current && !layoutSettingsRef.current.contains(event.target)) {
        setShowLayoutSettings(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);


  useEffect(() => {
    const p = location.pathname;
    setMenuStates(prev => ({
      ...prev,
      // Dashboard chi tu xo khi dang o trang con Dashboard. Vao Welcome
      // (trang mac dinh sau dang nhap, ke ca qua '/') thi thu gon lai;
      // nguoi dung van bam mo thu cong duoc vi effect chi chay khi doi route.
      // Khong dung '/' lam mau khop: moi pathname deu chua '/' nen truoc
      // day Dashboard tu xo o moi trang.
      dashboard: ['/dashboard', '/dashboard-returns', '/dashboard-kpi', '/status-transitions'].includes(p)
        ? true
        : (p === '/welcome' || p === '/' ? false : prev.dashboard),
      print_orders: prev.print_orders || ['/order-report', '/order-report-special', '/printed-today', '/filter-by-zone', '/awb-locations', '/print-spx-orders'].some(m => p.includes(m)),
      packing: prev.packing || ['/packing-'].some(m => p.includes(m)),
      return_orders: prev.return_orders || ['/returns-summary', '/check-returns', '/process-returns', '/returns-refunds', '/unreceived-returns'].some(m => p.includes(m)),
      inventory_check: prev.inventory_check || ['/inventory-count-stats', '/inventory-count-list'].some(m => p.includes(m)),
      inventory_report: prev.inventory_report || ['/inventory-report', '/nhap-xuat-kho', '/product-locations'].some(m => p.includes(m)),
      complaints: prev.complaints || ['/complaints', '/complaint-videos'].some(m => p.includes(m)),
      kpi: prev.kpi || ['/kpi-management', '/kpi-data-entry'].some(m => p.includes(m)),
      system_adjust: prev.system_adjust || ['/update-', '/webhook-retry', '/upload-return-videos'].some(m => p.includes(m))
    }));
  }, [location.pathname]);

  // Tai lai quyen tuoi tu server, khong doi isInitializing: dung cho
  // revalidate nen (sau khi ve menu tu cache) va khi quay lai tab (chi khi
  // cache cu hon 5 phut). That bai thi giu cache cu, khong crash giao dien.
  const refreshPermsFromServer = async () => {
    const me = userRef.current;
    if (!me) return;
    try {
      const { data: maint } = await supabase.from('system_configs').select('value').eq('key', 'maintenance_mode').maybeSingle();
      const maintenanceOn = maint?.value === 'true' || maint?.value === true;
      updatePermCache(me.id, {
        role: getUserRole(me),
        isOwner: isOwnerUser(me),
        isAdmin: isAdminRole(getUserRole(me)),
        isSuperAdmin: isSuperAdminRole(getUserRole(me)),
        maintenance: maintenanceOn,
      });
    } catch (e) { /* giu cache cu */ }
  };
  refreshPermsRef.current = refreshPermsFromServer;

  // Tải hàng đợi in đang chờ của email đang đăng nhập (file cũ nhất
  // trước). RLS trên bảng print_requests đã giới hạn chỉ trả file của
  // chính user này; so sánh email không phân biệt hoa/thường ở đây
  // để không lỡ file khi email lúc tạo yêu cầu khác hoa/thường.
  const loadPrintQueue = async () => {
    const me = userRef.current;
    const myEmail = String(me?.email || '').trim().toLowerCase();
    if (!myEmail) { setPrintQueue([]); return; }
    try {
      const { data, error } = await supabase
        .from('print_requests')
        .select('*')
        .eq('status', 'pending')
        .order('created_at', { ascending: true });
      if (error || !Array.isArray(data)) return;
      const mine = data.filter((r) => String(r.target_email || '').trim().toLowerCase() === myEmail);
      // Bot vừa gửi lại 1 file đã in (status về pending) thì gỡ ID
      // đó khỏi danh sách đã-in local để popup hiện lại được.
      dropStaleDoneIds(mine);
      setPrintQueue(filterPendingQueue(mine.map(toPrintRequestView), readDonePrintRequestIds()));
    } catch { /* Giữ queue cũ, không crash giao diện */ }
  };

  useEffect(() => {
    const fetchUserAndConfigs = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (user && !isApprovedAccount(user)) { await kickSession('not_approved'); return; }
      setUser(user);
      userRef.current = user;
      if (user) {
        sessionSnapshotRef.current = { role: getUserRole(user), isOwner: isOwnerUser(user), perms: getExtraGrants(user).join(',') };
        // Neu tai khoan da bi thu hoi truoc khi vao trang (va chua dang nhap lai sau do) thi da ra ngay.
        const { data: revoked } = await supabase.from('system_configs').select('value').eq('key', sessionRevokedKey(user.id)).maybeSingle();
        if (revoked && isRevokedAfterLogin(revoked.value, user)) { await kickSession(); return; }
      }
      
      // Cache quyen hien thi (DISPLAY-ONLY, chi de ve menu): co cache cua
      // dung user nay thi hien menu ngay tu cache, tat splash luon, roi moi
      // tai lai tuoi o duoi. Khong co cache (hoac doi user) thi giu splash
      // cho toi khi tai xong.
      if (user) {
        const cachedPerms = readPermCache(user.id);
        if (cachedPerms) {
          setIsInitializing(false);
        }
      }

      if (user) {
        const userConfigKey = `layout_pref_${user.id}`;
        const keys = ['global_notification', 'global_banner', 'maintenance_mode', 'tet_theme_enabled', 'tet_date', 'tet_year_label', 'tet_can_chi', 'christmas_theme_enabled', userConfigKey];

        // CÁCH FETCH AN TOÀN ĐỂ KHÔNG BAO GIỜ BỊ CRASH GIAO DIỆN
        const { data: normalConfigs } = await supabase.from('system_configs').select('key, value').in('key', keys);

        const data = [...(normalConfigs || [])];

        let maintenanceOn = false;
        if (data.length > 0) {
          data.forEach(item => {
            try {
              if (item.key === userConfigKey) {
                const parsedPrefs = JSON.parse(item.value);
                setLayoutPrefs(parsedPrefs);
                localStorage.setItem('amelie_layout_prefs', JSON.stringify(parsedPrefs));
              }
              else if (item.key === 'global_notification') {
                const notifData = JSON.parse(item.value);
                const dismissedId = localStorage.getItem('dismissed_notif_id');
                if (notifData && notifData.enabled && String(notifData.id) !== dismissedId) {
                  setGlobalNotif(notifData);
                }
              }
              else if (item.key === 'global_banner') {
                setBannerNotif(JSON.parse(item.value));
              }
              else if (item.key === 'maintenance_mode') {
                maintenanceOn = item.value === 'true' || item.value === true;
              }
              else if (item.key === 'tet_theme_enabled') {
                setTetEnabled(item.value === 'true' || item.value === true);
              }
              else if (item.key === 'christmas_theme_enabled') {
                setChristmasEnabled(item.value === 'true' || item.value === true);
              }
              else if (item.key === 'tet_date' || item.key === 'tet_year_label' || item.key === 'tet_can_chi') {
                const field = { tet_date: 'date', tet_year_label: 'yearLabel', tet_can_chi: 'canChi' }[item.key];
                const val = String(item.value || '').trim();
                if (val) setTetConfig(prev => ({ ...prev, [field]: val }));
              }
            } catch(e) {
              console.error("Lỗi parse config:", item.key, e);
            }
          });
        }
        // Hàng đợi in: tải 1 lần lúc đăng nhập, realtime cập nhật sau.
        loadPrintQueue();
        // Luu cache quyen hien thi + gate cho lan load sau (key theo user id).
        writePermCache(user.id, {
          role: getUserRole(user),
          isOwner: isOwnerUser(user),
          isAdmin: isAdminRole(getUserRole(user)),
          isSuperAdmin: isSuperAdminRole(getUserRole(user)),
          permissions: effectivePermissions(user),
          grants: getExtraGrants(user),
          revoked: getRevokedPermissions(user),
          maintenance: maintenanceOn,
        });
      }
      setIsInitializing(false);
    };

    fetchUserAndConfigs();

    // Hien dien: ghi nhan dang mo app ngay khi vao + moi 5 phut, de
    // Owner xem duoc ai dang online o tab Quan ly Users.
    reportPresence();
    const presenceIntervalId = setInterval(() => { reportPresence(); }, 5 * 60 * 1000);

    // Kiem tra dinh ky + khi quay lai tab, de tai khoan bi xoa/doi quyen bi da ra trong vong ~1 phut
    // ngay ca khi realtime khong toi (vi du dang o tab khac).
    const intervalId = setInterval(() => { checkSessionValid(); }, 60000);
    const onFocus = () => {
      checkSessionValid();
      // Safety net: quay lai tab ma cache quyen da cu hon 5 phut thi tai
      // lai ngam; moi hon thi giu nguyen, tranh spam server.
      const me = userRef.current;
      if (me) {
        const cached = readPermCache(me.id);
        if (!cached || Date.now() - (cached.cachedAt || 0) > FOCUS_REVALIDATE_MS) {
          refreshPermsRef.current?.();
        }
      }
    };
    window.addEventListener('focus', onFocus);

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!session) { clearAllPermCaches(); navigate('/login'); }
      else {
        // INITIAL_SESSION mang user tu phien luu san (snapshot metadata luc
        // cap token) nen co the cu hon user moi tu server (vd avatar vua
        // duoc doi). Bo qua no khi da co user — user luc mount lay bang
        // getUser() tu server, luon moi. Chi nhan session khi chua co user.
        if (event !== 'INITIAL_SESSION' || !userRef.current) {
          setUser(session.user); userRef.current = session.user;
        }
        if (!sessionSnapshotRef.current) sessionSnapshotRef.current = { role: getUserRole(session.user), isOwner: isOwnerUser(session.user), perms: getExtraGrants(session.user).join(',') };
        // Chi ghi khi dang nhap that (SIGNED_IN), khong ghi khi load lai
        // trang (INITIAL_SESSION) hay refresh token (TOKEN_REFRESHED).
        if (event === 'SIGNED_IN') {
          recordLoginHistory(); reportPresence();
          // Dang nhap that: tai cung quyen vao cache (ghi de cache cu).
          supabase.auth.getUser().then(({ data: { user: u } }) => {
            if (u) { writeGateCache(u.id, u, {}); markBrowserSessionStarted(); }
          }).catch(() => {});
        }
      }
    });

    const channel = supabase.channel('system_configs_listener')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'system_configs' },
        (payload) => {
          try {
            // payload.new null khi row bi xoa: lay key tu payload.old.
            const changedKey = payload.new?.key ?? payload.old?.key;
            if (changedKey && changedKey.startsWith('session_revoked_')) {
              const me = userRef.current;
              if (me && changedKey === sessionRevokedKey(me.id) && payload.new && isRevokedAfterLogin(payload.new.value, me)) {
                kickSession();
              }
              return;
            }
            // Row bi xoa -> reset cac cai dat giao dien ve mac dinh.
            if (!payload.new) {
              if (changedKey === 'tet_theme_enabled') setTetEnabled(false);
              if (changedKey === 'christmas_theme_enabled') setChristmasEnabled(false);
              if (changedKey === 'tet_date' || changedKey === 'tet_year_label' || changedKey === 'tet_can_chi') {
                const field = { tet_date: 'date', tet_year_label: 'yearLabel', tet_can_chi: 'canChi' }[changedKey];
                setTetConfig(prev => ({ ...prev, [field]: TET_DEFAULTS[field] }));
              }
              return;
            }
            if (payload.new.key === 'global_banner') {
              setBannerNotif(JSON.parse(payload.new.value));
            }
            else if (payload.new.key === 'global_notification') {
              const notifData = JSON.parse(payload.new.value);
              const dismissedId = localStorage.getItem('dismissed_notif_id');
              if (notifData && notifData.enabled && String(notifData.id) !== dismissedId) {
                setGlobalNotif(notifData);
                setIsNotifClosing(false);
              } else {
                setGlobalNotif(null);
              }
            }
            // REALTIME BAO TRI: chi dong bo vao cache hien thi; viec chan
            // that van do MaintenanceGate phu trach (kenh rieng cua no).
            else if (payload.new.key === 'maintenance_mode') {
              const me = userRef.current;
              if (me) {
                updatePermCache(me.id, {
                  maintenance: payload.new.value === 'true' || payload.new.value === true,
                });
              }
            }
            // REALTIME GIAO DIEN TET: Owner bat/tat trong Admin thi doi ngay, khong can F5.
            else if (payload.new.key === 'tet_theme_enabled') {
              setTetEnabled(payload.new.value === 'true' || payload.new.value === true);
            }
            else if (payload.new.key === 'christmas_theme_enabled') {
              setChristmasEnabled(payload.new.value === 'true' || payload.new.value === true);
            }
            // REALTIME CAI DAT TET: doi ngay/nam/can chi thi doi ngay, khong can F5.
            else if (payload.new.key === 'tet_date' || payload.new.key === 'tet_year_label' || payload.new.key === 'tet_can_chi') {
              const field = { tet_date: 'date', tet_year_label: 'yearLabel', tet_can_chi: 'canChi' }[payload.new.key];
              const val = String(payload.new.value || '').trim();
              setTetConfig(prev => ({ ...prev, [field]: val || TET_DEFAULTS[field] }));
            }
          } catch (e) { }
        }
      ).subscribe();

    // REALTIME HÀNG ĐỢI IN: có file mới / file đổi trạng thái thì tải
    // lại queue (kênh riêng cho bảng print_requests; RLS chỉ đẩy
    // thay đổi của file thuộc email user này).
    const printChannel = supabase.channel('print_requests_listener')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'print_requests' },
        () => { loadPrintQueue(); })
      .subscribe();

    return () => {
      clearInterval(intervalId);
      clearInterval(presenceIntervalId);
      window.removeEventListener('focus', onFocus);
      subscription.unsubscribe();
      supabase.removeChannel(channel);
      supabase.removeChannel(printChannel);
    };
  }, [navigate]);

  const updateLayoutPrefs = async (newPrefs) => {
    setLayoutPrefs(newPrefs);
    localStorage.setItem('amelie_layout_prefs', JSON.stringify(newPrefs)); 
    
    if (user) {
      await supabase.from('system_configs').upsert({
        key: `layout_pref_${user.id}`,
        value: JSON.stringify(newPrefs),
        description: `User Layout Preferences - ${user.email}`
      }, { onConflict: 'key' });
    }
  };

  const togglePin = () => updateLayoutPrefs({ ...layoutPrefs, pinned: !layoutPrefs.pinned });
  const changePosition = (pos) => {
    updateLayoutPrefs({ ...layoutPrefs, position: pos });
    setShowLayoutSettings(false);
  };

  const handleLogout = async () => {
    clearPermCache(user?.id);
    await supabase.auth.signOut({ scope: 'local' });
    navigate('/login');
  };

  const handleCloseGlobalNotif = () => {
    setIsNotifClosing(true);
    setTimeout(() => {
      if (dontShowAgain && globalNotif) {
        localStorage.setItem('dismissed_notif_id', String(globalNotif.id));
      }
      setGlobalNotif(null);
      setIsNotifClosing(false);
    }, 300);
  };

  // Popup in chỉ tắt khi người dùng bấm In (hoặc Đóng khi link đã hết
  // hạn). Không có nút "Để sau": load lại trang mà chưa in thì popup
  // hiện lại file cũ nhất còn chờ. In xong 1 file thì popup chuyển
  // sang file tiếp theo trong hàng đợi; hết file thì popup mới tắt.
  const markPrintRequestsDone = async (ids) => {
    const doneIds = [...new Set((ids || []).map(String).filter(Boolean))];
    if (!doneIds.length) return;
    // localStorage là dự phòng để load lại trang không hiện lại các
    // file này nếu cập nhật DB lỗi.
    doneIds.forEach((id) => markPrintRequestDoneLocal(id));
    // Đánh dấu 'printed' trên DB để các file rời khỏi hàng đợi
    // (best-effort: lỗi thì localStorage vẫn ẩn các file này).
    try {
      await supabase.from('print_requests').update({ status: 'printed' }).in('id', doneIds);
    } catch { /* bỏ qua, đã có localStorage */ }
    // Chi bo dung cac yeu cau da in trong luot nay: yeu cau moi den
    // trong luc dang in/gop van o lai hang doi cho luot sau.
    setPrintQueue((prev) => prev.filter((r) => !doneIds.includes(String(r.id))));
  };

  const markPrintRequestDone = async () => {
    if (!printRequest) return;
    await markPrintRequestsDone([printRequest.id]);
  };

  const printUrlsOf = (r) => (Array.isArray(r?.printUrls) && r.printUrls.length > 0
    ? r.printUrls
    : (r?.printUrl ? [r.printUrl] : []));
  const isPdfUrl = (u) => /\.pdf(\?|#|$)/i.test(String(u || ''));

  const handleClosePrintRequest = () => {
    // Chỉ dùng cho trạng thái link hết hạn (không in được nữa).
    setIsPrintClosing(true);
    setTimeout(async () => {
      await markPrintRequestDone();
      setIsPrintClosing(false);
    }, 300);
  };

  // Bam In ngay: gop TAT CA file PDF dang cho cua tai khoan in nay
  // (chot danh sach tai thoi diem bam) thanh 1 file duy nhat roi mo
  // in 1 luot. Yeu cau moi den trong luc gop/in khong bi gom theo,
  // cho luot sau. Gop loi (tai file loi, PDF hong...) thi mo tung
  // file nhu cu, khong mat yeu cau nao. Yeu cau khong phai PDF
  // (vd link trang in Nhanh don admin) khong gom vao file gop, van
  // o lai hang doi.
  const handlePrintNow = async () => {
    if (!printRequest || isPrintMerging) return;
    const snapshot = printQueue.filter((r) => !r.expired);
    // Đầu hàng đợi không phải PDF thì chỉ in đúng yêu cầu đó, không
    // nhảy cóc gộp các file PDF phía sau.
    const pdfRequests = isPdfPrintRequest(printRequest)
      ? snapshot.filter((r) => printUrlsOf(r).some(isPdfUrl))
      : [];
    const pdfUrls = pdfRequests.flatMap((r) => printUrlsOf(r).filter(isPdfUrl));
    const alertOrderIds = [...new Set((pdfUrls.length ? pdfRequests : [printRequest])
      .flatMap((r) => r.orderIds || []))];
    const preOpenedTab = window.open('', '_blank');
    if (!(await confirmPrintCustomerAlerts(alertOrderIds))) {
      if (preOpenedTab) { try { preOpenedTab.close(); } catch (e) { /* bỏ qua */ } }
      return;
    }
    if (pdfUrls.length === 0) {
      // Khong co PDF (vd don admin): giu cach cu, chi file dang hien.
      const urls = printUrlsOf(printRequest);
      if (preOpenedTab && urls[0]) preOpenedTab.location.href = urls[0];
      else if (preOpenedTab) preOpenedTab.close();
      urls.slice(preOpenedTab ? 1 : 0).forEach((u) => window.open(u, '_blank'));
      setIsPrintClosing(true);
      setTimeout(async () => {
        await markPrintRequestDone();
        setIsPrintClosing(false);
      }, 300);
      return;
    }
    if (pdfUrls.length === 1) {
      if (preOpenedTab) preOpenedTab.location.href = pdfUrls[0];
      else window.open(pdfUrls[0], '_blank');
      setIsPrintClosing(true);
      setTimeout(async () => {
        await markPrintRequestsDone(pdfRequests.map((r) => r.id));
        setIsPrintClosing(false);
      }, 300);
      return;
    }
    // Tab trang da mo san tu dau cu bam; gop xong dua file gop vao do.
    const printWindow = preOpenedTab;
    setIsPrintMerging(true);
    try {
      const { PDFDocument } = await import('pdf-lib');
      const merged = await PDFDocument.create();
      for (const url of pdfUrls) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`Tai file in loi ${res.status}`);
        const src = await PDFDocument.load(await res.arrayBuffer(), { ignoreEncryption: true });
        const pages = await merged.copyPages(src, src.getPageIndices());
        pages.forEach((page) => merged.addPage(page));
      }
      const bytes = await merged.save();
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      if (printWindow) printWindow.location.href = blobUrl;
      else window.open(blobUrl, '_blank');
      setTimeout(() => URL.revokeObjectURL(blobUrl), 10 * 60 * 1000);
    } catch (e) {
      // Gop loi: mo tung file nhu cu (file dau vao tab da mo san).
      if (printWindow) printWindow.location.href = pdfUrls[0];
      else window.open(pdfUrls[0], '_blank');
      pdfUrls.slice(1).forEach((u) => window.open(u, '_blank'));
    } finally {
      setIsPrintMerging(false);
    }
    setIsPrintClosing(true);
    setTimeout(async () => {
      await markPrintRequestsDone(pdfRequests.map((r) => r.id));
      setIsPrintClosing(false);
    }, 300);
  };

  // In qua API printlabel moi cua Nhanh: Edge tao link PDF han 24h,
  // chia lo 100 don. Chi danh dau da in cac yeu cau co don tao link
  // thanh cong; don loi van o hang doi de xu ly lai.
  const handlePrintViaNhanh = async (printSize) => {
    if (!printRequest || isPrintMerging) return;
    const snapshot = printQueue.filter((r) => !r.expired && r.channel !== 'admin');
    const targets = snapshot.length ? snapshot : [printRequest];
    const orderIds = [...new Set(targets.flatMap((r) => r.orderIds || []))];
    if (!orderIds.length) { appAlert('Không có mã đơn trong file in này.'); return; }
    const printTab = window.open('', '_blank');
    if (!(await confirmPrintCustomerAlerts(orderIds))) {
      if (printTab) { try { printTab.close(); } catch (e) { /* bỏ qua */ } }
      return;
    }
    let result;
    try {
      result = await createNhanhPrintLinks(orderIds, printSize);
    } catch (e) {
      if (printTab) { try { printTab.close(); } catch (_) { /* bỏ qua */ } }
      appAlert(e?.message || 'Không tạo được link in qua Nhanh.');
      return;
    }
    if (printTab) printTab.location.href = result.printUrls[0];
    else window.open(result.printUrls[0], '_blank');
    result.printUrls.slice(1).forEach((url) => window.open(url, '_blank'));
    const printedSet = new Set((result.orderIds || []).map(String));
    const doneTargets = targets.filter((r) => (r.orderIds || []).length > 0
      && (r.orderIds || []).every((id) => printedSet.has(String(id))));
    if (result.failed?.length) {
      appAlert(`Đã tạo link in ${result.orderIds.length} đơn. ${result.failed.length} đơn chưa in được, vẫn giữ trong hàng đợi.`);
    }
    if (!doneTargets.length) return;
    setIsPrintClosing(true);
    setTimeout(async () => {
      await markPrintRequestsDone(doneTargets.map((r) => r.id));
      setIsPrintClosing(false);
    }, 300);
  };

  const userEmail = user?.email || '';
  const displayName = user?.user_metadata?.full_name || userEmail.split('@')[0] || '...';
  const avatarUrl = user?.user_metadata?.avatar_url || null;
  const userRole = getUserRole(user);
  const isAdmin = isAdminRole(userRole);
  const isSuperAdmin = isSuperAdminRole(userRole);
  const isOwner = isOwnerUser(user);
  
  const adminRoutes = ['/admin', '/kpi-management', '/kpi-data-entry', '/update-packers', '/update-work-schedule', '/update-products', '/update-warehouse-map', '/update-shelf-zones', '/webhook-retry', '/upload-return-videos'];

  let hasAccess = true;
  if (adminRoutes.some(route => location.pathname.startsWith(route))) hasAccess = isAdmin || isOwner;

  const getThemeVars = () => {
    // Giáng sinh 2026: sidebar xanh lá đậm, nút đỏ, icon/chữ vàng kim.
    // Ưu tiên hơn Tết khi cả 2 cùng bật.
    if (christmasEnabled) {
      return {
        sidebar: 'bg-[#0B3D2E] border-[#14532d] shadow-sm',
        textPrimary: 'text-[#FFF8EA]', textMuted: 'text-[#F0C75E]',
        activeBg: 'bg-[#C1272D]', activeText: 'text-white font-bold', activeBorder: 'shadow-[inset_4px_0_0_0_#F0C75E]',
        hoverBg: 'hover:bg-white/10', iconColor: 'text-[#F0C75E] group-hover:text-white', iconActive: 'text-white',
        activeBar: 'shadow-[inset_4px_0_0_0_#F0C75E]', sectionLabel: 'text-[#F0C75E]',
        logoBg: 'bg-[#C1272D] border border-[#F0C75E]', logoIcon: 'text-white', headerBorder: 'border-[#14532d]'
      };
    }
    // Tết Hoàng Gia 2027: sidebar đỏ rượu vang, icon/chữ vàng kim.
    if (tetEnabled) {
      return {
        sidebar: 'bg-[#520D17] border-[#7a2430] shadow-sm',
        textPrimary: 'text-[#FFF8EA]', textMuted: 'text-[#C9A86A]',
        activeBg: 'bg-[#8F1420]', activeText: 'text-[#FFE5A3] font-bold', activeBorder: 'shadow-[inset_4px_0_0_0_#E7BD68]',
        hoverBg: 'hover:bg-white/10', iconColor: 'text-[#C9A86A] group-hover:text-[#FFE5A3]', iconActive: 'text-[#FFE5A3]',
        activeBar: 'shadow-[inset_4px_0_0_0_#E7BD68]', sectionLabel: 'text-[#C9A86A]',
        logoBg: 'bg-[#8F1420] border border-[#E7BD68]', logoIcon: 'text-[#FFE5A3]', headerBorder: 'border-[#7a2430]'
      };
    }
    return {
      sidebar: 'bg-white border-slate-200 shadow-sm',
      textPrimary: 'text-slate-700', textMuted: 'text-slate-400',
      activeBg: 'bg-slate-900', activeText: 'text-white font-bold', activeBorder: 'shadow-[inset_4px_0_0_0_#059669]',
      hoverBg: 'hover:bg-slate-100', iconColor: 'text-slate-400 group-hover:text-blue-600', iconActive: 'text-white',
      activeBar: 'shadow-[inset_4px_0_0_0_#059669]', sectionLabel: 'text-slate-500',
      logoBg: 'bg-blue-600', logoIcon: 'text-white', headerBorder: 'border-slate-100'
    };
  };

  const themeVars = getThemeVars();
  const isTopLayout = layoutPrefs.position === 'top';
  const sidebarExpanded = layoutPrefs.pinned;

  const MENU_CONFIG = [
    {
      groupLabel: 'Báo cáo & Vận hành',
      items: [
        { id: 'welcome', label: 'Xin chào', path: '/welcome', icon: Sparkles },
        {
          id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard,
          matchRoutes: ['/dashboard', '/dashboard-', '/status-transitions'],
          subItems: [
            { path: '/dashboard', label: 'Đơn đi hàng ngày', icon: TrendingUp },
            { path: '/dashboard-returns', label: 'SL Đơn hoàn theo ngày', icon: BarChart2 },
            { path: '/dashboard-kpi', label: 'Tổng quan KPI tháng', icon: Target },
            { path: '/status-transitions', label: 'Tra cứu luân chuyển', icon: History }
          ]
        },
        {
          id: 'print_orders', label: 'Đơn in', icon: Printer,
          matchRoutes: ['/order-report', '/order-report-special', '/check-don', '/check-hang-giuc-ve', '/printed-today', '/filter-by-zone', '/awb-locations', '/print-spx-orders'],
          subItems: [
            { path: '/order-report', label: 'Đơn có thể in', icon: Printer },
            { path: '/order-report-special', label: 'Đơn hàng', icon: Printer },
            { path: '/check-don', label: 'Check đơn', icon: ClipboardCheck },
            { path: '/check-hang-giuc-ve', label: 'Check hàng giục về', icon: PackageSearch },
            { path: '/printed-today', label: 'Đơn đã in hôm nay', icon: CheckCircle2 },
            { path: '/filter-by-zone', label: 'Lọc đơn chia theo dãy kệ', icon: Filter },
            { path: '/awb-locations', label: 'Chèn vị trí SP vào AWB', icon: FileEdit },
            { path: '/print-spx-orders', label: 'In Đơn SPX Tự Động', icon: Printer, highlight: true },
            { path: '/tra-cuu-cuoc', label: 'Tra cứu cước Netpost', icon: Truck }
          ]
        },
        {
          id: 'packing', label: 'Đóng gói', icon: Timer,
          matchRoutes: ['/packing-'],
          subItems: [
            { path: '/packing-orders', label: 'Đóng gói đơn hàng', subtitle: 'Tab dành cho NVĐG', icon: Box },
            { path: '/packing-speed', label: 'Đóng gói chung', icon: BarChart3 },
            { path: '/packing-speed-by-staff', label: 'Theo nhân sự', icon: User }
          ]
        },
        {
          id: 'return_orders', label: 'Báo cáo đơn hoàn', icon: Undo2,
          matchRoutes: ['/returns-summary', '/check-returns', '/process-returns', '/returns-refunds', '/unreceived-returns'],
          subItems: [
            { path: '/returns-summary', label: 'Tổng hợp đơn hoàn', icon: BarChart3 },
            { path: '/process-returns', label: 'Xử lý đơn hoàn', icon: PackageMinus },
            { path: '/check-returns', label: 'Kiểm tra & Chốt SL', icon: ScanLine },
            { path: '/returns-refunds', label: 'Trả hàng hoàn tiền', icon: Undo2 },
            { path: '/unreceived-returns', label: 'Đơn hoàn chưa nhận', icon: PackageSearch },
          ]
        },
        {
          id: 'inventory_check', label: 'Báo cáo kiểm kê', icon: ClipboardCheck,
          matchRoutes: ['/inventory-count-stats', '/inventory-count-list'],
          subItems: [
            { path: '/inventory-count-stats', label: 'Báo cáo chung', icon: BarChart3 },
            { path: '/inventory-count-list', label: 'Danh sách cần kiểm kê', icon: ListChecks }
          ]
        },
        { id: 'standalone_doi_soat', label: 'Đối soát đơn cuối ngày', path: '/stock-reconciliation', icon: ScanLine },
        {
          id: 'inventory_report', label: 'Báo cáo tồn kho', icon: Boxes,
          matchRoutes: ['/inventory-report', '/nhap-xuat-kho', '/product-locations'],
          subItems: [
            { path: '/inventory-report', label: 'Tồn kho thực tế', icon: Boxes },
            { path: '/nhap-xuat-kho', label: 'Nhập / Xuất kho', icon: ArrowLeftRight },
            { path: '/product-locations', label: 'Vị trí sản phẩm', icon: MapPin }
          ]
        },
        {
          id: 'complaints', label: 'Khiếu nại', icon: MessageSquareWarning,
          matchRoutes: ['/complaints', '/complaint-videos'],
          subItems: [
            { path: '/complaints', label: 'Tổng hợp đơn khiếu nại', icon: BarChart3 },
            { path: '/complaint-videos', label: 'Video khiếu nại', icon: Video }
          ]
        },
        { id: 'standalone_khai_gia', label: 'Đơn không khai giá', path: '/undeclared-fee-orders', icon: AlertTriangle }
      ]
    },
    ...(isAdmin || isOwner ? [{
      groupLabel: 'Hệ thống Quản trị',
      items: [
        { id: 'admin_sys', label: 'Quản trị Hệ thống', path: '/admin', icon: Settings },
        {
          id: 'kpi', label: 'Quản lý KPI & Lỗi', icon: Target,
          matchRoutes: ['/kpi-management', '/kpi-data-entry'],
          subItems: [
            { path: '/kpi-management', label: 'Cấu hình KPI', icon: Settings2 },
            { path: '/kpi-data-entry', label: 'Nhập liệu hàng ngày', icon: FileEdit }
          ]
        },
        {
          id: 'system_adjust', label: 'Cập nhật & Hiệu chỉnh', icon: Wrench,
          matchRoutes: ['/update-', '/webhook-retry', '/upload-return-videos'],
          subItems: [
            { path: '/update-packers', label: 'Người đóng gói', icon: UserCog },
            { path: '/update-work-schedule', label: 'Lịch làm việc', icon: CalendarDays },
            { path: '/update-products', label: 'Hiệu chỉnh sản phẩm', icon: PackageSearch },
            { path: '/update-warehouse-map', label: 'Sơ đồ Kho hàng', icon: MapPin },
            { path: '/update-shelf-zones', label: 'Quy ước dãy kệ', icon: LayoutGrid },
            { path: '/webhook-retry', label: 'Chạy lại Webhook', icon: Webhook },
            { path: '/upload-return-videos', label: 'Upload video hàng hoàn', icon: UploadCloud }
          ]
        }
      ]
    }] : [])
  ];

  // An khoi menu muc ma user khong co quyen mo — phai KHOP voi gate o
  // App.jsx (FeatureGuard / ProtectedRoute). Tra ve danh sach quyen chap
  // nhan (bat ky 1 la du); null = duong dan khong map quyen -> hien nhu
  // cu (fail-open). Chi an UI, khong thay the gate o route: user mo link
  // truc tiep van bi gate chan.
  const routePagePermissions = (path) => {
    // /order-report mo duoc khi co 1 trong 2 quyen bao cao (giong gate).
    if (path === '/order-report') return ['page.print_orders.bao_cao_don', 'page.print_orders.bao_cao_dac_biet'];
    // /admin gate theo page.admin.view, khong phai page.admin_sys (chi la
    // parent nhom menu).
    if (path === '/admin') return ['page.admin.view'];
    const mapping = ROUTE_TO_FEATURE_MAP[path];
    if (!mapping) return null;
    return [mapping.sub ? `page.${mapping.parent}.${mapping.sub}` : `page.${mapping.parent}`];
  };
  const isMenuPathAllowed = (path) => {
    if (!user) return true; // chua co user thi khong an gi (gate o route se chan)
    const perms = routePagePermissions(path);
    if (!perms) return true;
    return canAccessRoute(user, null, perms);
  };
  const visibleMenuConfig = isOwner ? MENU_CONFIG : MENU_CONFIG.map(group => ({
    ...group,
    items: group.items.map(item => {
      if (item.subItems) {
        const visibleSubs = item.subItems.filter(sub => isMenuPathAllowed(sub.path));
        return visibleSubs.length ? { ...item, subItems: visibleSubs } : null;
      }
      return (!isMenuPathAllowed(item.path)) ? null : item;
    }).filter(Boolean)
  })).filter(group => group.items.length > 0);

  const toggleSubmenu = (id) => setMenuStates(prev => ({ ...prev, [id]: !prev[id] }));

  const handleMouseEnter = (e, label) => {
    if (sidebarExpanded || isTopLayout) return; 
    const rect = e.currentTarget.getBoundingClientRect();
    setActiveTooltip({
      label,
      top: rect.top + rect.height / 2,
      left: layoutPrefs.position === 'left' ? rect.right + 12 : undefined,
      right: layoutPrefs.position === 'right' ? window.innerWidth - rect.left + 12 : undefined
    });
  };

  const handleMouseLeave = () => setActiveTooltip(null);

  const getBannerStyle = (type) => {
    switch (type) {
      case 'alert':
        return {
          gradient: 'bg-gradient-to-r from-rose-600 via-red-600 to-red-500',
          icon: Flame,
          badgeText: ' CẢNH BÁO',
          shadow: 'shadow-[0_4px_20px_rgba(225,29,72,0.45)]'
        };
      case 'warning':
        return {
          gradient: 'bg-gradient-to-r from-amber-500 via-orange-500 to-orange-400',
          icon: Zap,
          badgeText: ' LƯU Ý',
          shadow: 'shadow-[0_4px_20px_rgba(245,158,11,0.4)]'
        };
      default:
        return {
          gradient: 'bg-gradient-to-r from-blue-600 via-cyan-600 to-sky-500',
          icon: Megaphone,
          badgeText: ' THÔNG BÁO',
          shadow: 'shadow-[0_4px_20px_rgba(59,130,246,0.4)]'
        };
    }
  };

  const bannerStyle = bannerNotif ? getBannerStyle(bannerNotif.type) : null;

  // Splash khoi dong toan man hinh: chi hien khi chua co cache quyen cua
  // user nay va dang cho phien + cau hinh goc tai ve. Co cache thi menu da
  // ve tu cache nen khong hien splash; khong co delay gia tao. Thay cho
  // spinner "Đang tải phân quyền..." trong trang truoc day.
  if (isInitializing) {
    return <BootSplash />;
  }

  return (
    <>
      <style>{`
        @keyframes marquee {
          0% { transform: translateX(100%); }
          100% { transform: translateX(-100%); }
        }
        .animate-marquee {
          animation: marquee ${bannerNotif?.speed || 18}s linear infinite;
        }
        .marquee-unselectable {
          user-select: none;
          -webkit-user-select: none;
          -moz-user-select: none;
          -ms-user-select: none;
          pointer-events: none;
        }

        @keyframes notifIn {
          from { opacity: 0; transform: scale(0.9) translateY(20px); }
          to { opacity: 1; transform: scale(1) translateY(0); }
        }
        .animate-notif-in {
          animation: notifIn 0.35s cubic-bezier(0.34, 1.56, 0.64, 1) forwards;
        }
        
        @keyframes notifOut {
          from { opacity: 1; transform: scale(1) translateY(0); }
          to { opacity: 0; transform: scale(0.9) translateY(20px); }
        }
        .animate-notif-out {
          animation: notifOut 0.3s ease-in forwards;
        }

        @keyframes iconBounce {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-6px); }
        }
        .animate-icon-bounce {
          animation: iconBounce 1.5s ease-in-out infinite;
        }
      `}</style>

      {bannerNotif?.enabled && bannerStyle && (
        <div className={`no-print absolute top-0 left-0 w-full h-10 z-[500] overflow-hidden ${bannerStyle.gradient} ${bannerStyle.shadow}`}>
          <div className="absolute left-2 top-1/2 -translate-y-1/2 z-20 flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/20 backdrop-blur-sm border border-white/30 shadow-inner pointer-events-none">
            <span className="text-xs font-bold tracking-wider text-white drop-shadow-sm">
              {bannerStyle.badgeText}
            </span>
            <bannerStyle.icon size={14} className="text-white animate-icon-bounce" strokeWidth={2.5} />
          </div>

          <div className="flex-1 h-full flex items-center pl-24 pr-8 min-w-0">
            <span className="text-sm font-bold text-white tracking-wide drop-shadow-[0_1px_2px_rgba(0,0,0,0.25)] truncate">
              {bannerNotif.content || bannerNotif.text}
            </span>
          </div>

          <div className="absolute bottom-0 left-0 w-full h-[2px] bg-gradient-to-r from-transparent via-white/50 to-transparent pointer-events-none" />
        </div>
      )}

      <div className={`layout-root flex h-screen font-sans antialiased overflow-hidden relative bg-slate-50 
        ${isTopLayout ? 'flex-col' : layoutPrefs.position === 'right' ? 'flex-row-reverse' : 'flex-row'}
        ${bannerNotif?.enabled ? 'pt-10' : ''}
        ${christmasEnabled ? 'christmas-2026' : tetEnabled ? 'tet-2027' : ''}`}
        style={tetEnabled && !christmasEnabled ? { backgroundImage: `url(${TET_IMG_FRAME})`, backgroundSize: 'cover', backgroundPosition: 'center top' } : undefined}
      >
        {christmasEnabled ? (<><ChristmasSnow /><ChristmasCountdown /><ChristmasMusic /></>) : tetEnabled && (<><TetPetals /><TetCountdown tetDate={tetConfig.date} tetCanChi={tetConfig.canChi} /></>)}
        {activeTooltip && (
          <div 
            className="fixed z-[99999] px-3 py-1.5 bg-slate-800 text-white text-xs font-semibold rounded-lg whitespace-nowrap shadow-xl pointer-events-none animate-in fade-in zoom-in-95 duration-150"
            style={{
              top: activeTooltip.top,
              transform: 'translateY(-50%)',
              ...(activeTooltip.left ? { left: activeTooltip.left } : {}),
              ...(activeTooltip.right ? { right: activeTooltip.right } : {})
            }}
          >
            {activeTooltip.label}
            <div className={`absolute top-1/2 -translate-y-1/2 border-[5px] border-transparent 
              ${layoutPrefs.position === 'left' ? 'right-full border-r-slate-800' : 'left-full border-l-slate-800'}
            `} />
          </div>
        )}

        <div
          className={`no-print flex-shrink-0 z-40 flex transition-all duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)] relative ${themeVars.sidebar} ${tetEnabled && !isTopLayout ? 'tet-sidebar' : ''}
            ${isTopLayout
              ? `w-full h-16 flex-row items-center px-4 border-b ${themeVars.headerBorder}`
              : `flex-col h-full ${layoutPrefs.position === 'left' ? 'border-r' : 'border-l'} ${sidebarExpanded ? 'w-[300px]' : 'w-[72px]'}`}
        `}
          style={tetEnabled && !isTopLayout ? { backgroundImage: `linear-gradient(rgba(82,13,23,0.9), rgba(82,13,23,0.92)), url(${TET_IMG_LANTERN})` } : undefined}
        >
          <div className={`${isTopLayout ? 'w-auto pr-8' : `h-[68px] flex items-center justify-between px-4 sticky top-0 z-20 border-b ${themeVars.headerBorder}`}`}>
            <div className="flex items-center gap-3 overflow-hidden">
              <div className={`w-10 h-10 rounded-xl shrink-0 flex items-center justify-center shadow-md ${themeVars.logoBg}`}>
                <PackageSearch className={themeVars.logoIcon} size={24} strokeWidth={2.5}/>
              </div>
              <div className={`transition-opacity duration-300 ${sidebarExpanded || isTopLayout ? 'opacity-100' : 'opacity-0 hidden'}`}>
                <h1 className={`text-lg font-bold tracking-tight flex items-center gap-1.5 leading-none whitespace-nowrap ${themeVars.textPrimary}`}>
                  WMS
                </h1>
              </div>
            </div>
            
            {!isTopLayout && (
              <button onClick={togglePin} className={`p-1.5 rounded-lg hover:bg-slate-100/20 transition-colors shrink-0 ${themeVars.textMuted} hover:${themeVars.textPrimary} ${!sidebarExpanded ? 'absolute right-[16px]' : ''}`}>
                {sidebarExpanded ? <PinOff size={18} /> : <Pin size={18} />}
              </button>
            )}
          </div>

          {tetEnabled && !isTopLayout && sidebarExpanded && (
            <div
              className="tet-couplet mx-3 mt-3 px-3 py-2.5 text-center shrink-0 rounded-lg"
              style={{ backgroundImage: `linear-gradient(rgba(120,10,25,0.25), rgba(80,5,15,0.45)), url(${TET_IMG_SILK})` }}
            >
              <div className="text-[#FFE5A3] text-xs font-bold tracking-[0.18em]">✦ TÂN XUÂN ĐẠI CÁT ✦</div>
              <div className="text-[#FFE5A3] text-xs font-bold tracking-[0.18em] mt-1">VẠN SỰ NHƯ Ý</div>
              <div className="text-[#E7BD68] text-[11px] font-semibold mt-1">{tetConfig.canChi} {tetConfig.yearLabel}</div>
            </div>
          )}

          {tetEnabled && !isTopLayout && sidebarExpanded && (
            <img src={TET_IMG_MAI} alt="" aria-hidden="true" className="tet-mai-corner absolute bottom-0 right-0 w-36 h-auto z-0" />
          )}

          <div className={`${isTopLayout ? 'flex-1 flex items-center h-full px-2' : 'flex-1 overflow-y-auto overflow-x-hidden py-5 scrollbar-thin'}`}>
            
            {isTopLayout && (
              <div className="flex h-full items-center gap-2 relative">
                {visibleMenuConfig.map((group, gIdx) => {
                  const isAdminGroup = group.groupLabel === 'Hệ thống Quản trị';
                  const groupIsActive = group.items.some((it) => it.subItems
                    ? (it.matchRoutes?.some((route) => location.pathname.includes(route)) || (location.pathname === '/' && it.id === 'dashboard'))
                    : location.pathname === it.path);
                  return (
                    <div key={gIdx} className="h-full flex items-center group/mainnav">
                      <button className={`h-10 px-4 flex items-center gap-2 rounded-xl text-sm font-bold transition-all
                        ${isAdminGroup
                          ? (groupIsActive ? 'text-white bg-red-700 hover:bg-red-800' : 'text-red-700 bg-red-50 hover:bg-red-100')
                          : (groupIsActive ? 'text-white bg-slate-900 shadow-[inset_4px_0_0_0_#059669]' : `${themeVars.textPrimary} hover:bg-slate-100`)}
                      `}>
                        {group.groupLabel}
                        <ChevronDown size={16} className={groupIsActive ? (isAdminGroup ? 'text-red-200' : 'text-white') : (isAdminGroup ? 'text-red-500' : themeVars.textMuted)} />
                      </button>

                      <div className="absolute top-full left-0 mt-1 w-64 bg-white rounded-2xl shadow-[0_10px_40px_-10px_rgba(0,0,0,0.15)] border border-slate-100 z-[100] py-2 opacity-0 invisible group-hover/mainnav:opacity-100 group-hover/mainnav:visible transition-all duration-200">
                        {group.items.map((item) => {
                          const hasSubItems = !!item.subItems;
                          const isActive = hasSubItems 
                            ? item.matchRoutes.some(route => location.pathname.includes(route)) || (location.pathname === '/' && item.id === 'dashboard')
                            : location.pathname === item.path;

                          return (
                            <div key={item.id} className="relative group/subnav">
                              {hasSubItems ? (
                                <button className={`w-full flex items-center justify-between px-4 py-3 transition-colors ${isActive ? 'bg-slate-900 text-white shadow-[inset_4px_0_0_0_#059669]' : 'text-slate-700 hover:bg-slate-100'}`}>
                                  <div className="flex items-center gap-3">
                                    <item.icon size={20} strokeWidth={isActive ? 2.5 : 2} className={isActive ? 'text-white' : 'text-slate-400'} />
                                    <span className={`text-sm ${isActive ? 'font-bold' : 'font-medium'}`}>{item.label}</span>
                                  </div>
                                  <ChevronRight size={16} className={isActive ? 'text-white' : 'text-slate-400'} />
                                </button>
                              ) : (
                                <Link to={item.path} className={`w-full flex items-center px-4 py-3 transition-colors ${isActive ? 'bg-slate-900 text-white shadow-[inset_4px_0_0_0_#059669]' : 'text-slate-700 hover:bg-slate-100'}`}>
                                  <div className="flex items-center gap-3">
                                    <item.icon size={20} strokeWidth={isActive ? 2.5 : 2} className={isActive ? 'text-white' : 'text-slate-400'} />
                                    <span className={`text-sm ${isActive ? 'font-bold' : 'font-medium'}`}>{item.label}</span>
                                  </div>
                                </Link>
                              )}

                              {hasSubItems && (
                                <div className="absolute top-0 left-full -ml-1 pl-1">
                                  <div className="w-64 bg-white rounded-2xl shadow-[0_10px_40px_-10px_rgba(0,0,0,0.15)] border border-slate-100 z-[101] py-2 opacity-0 invisible group-hover/subnav:opacity-100 group-hover/subnav:visible transition-all duration-200">
                                    {item.subItems.map((sub, sIdx) => {
                                      const isSubActive = location.pathname === sub.path;
                                      return (
                                        <Link key={sIdx} to={sub.path} className={`flex items-start gap-3 px-4 py-2.5 transition-colors ${isSubActive ? 'bg-slate-900 text-white shadow-[inset_4px_0_0_0_#059669]' : 'text-slate-700 hover:bg-slate-100'}`}>
                                          <sub.icon size={18} strokeWidth={isSubActive ? 2.5 : 2} className={`mt-0.5 shrink-0 ${isSubActive ? 'text-white' : (sub.highlight ? 'text-rose-500' : 'text-slate-400')}`} />
                                          <div className="flex flex-col flex-1">
                                            <span className={`text-sm leading-tight ${isSubActive ? 'font-bold text-white' : `font-medium ${sub.highlight ? 'text-rose-600 font-bold' : ''}`}`}>{sub.label}</span>
                                            {sub.subtitle && <span className={`text-xs mt-1 ${isSubActive ? 'text-slate-300' : 'text-slate-500'}`}>{sub.subtitle}</span>}
                                          </div>
                                        </Link>
                                      )
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {!isTopLayout && visibleMenuConfig.map((group, gIdx) => {
              const isAdminGroup = group.groupLabel === 'Hệ thống Quản trị';
              
              return (
                <div key={gIdx} className="mb-8">
                  {gIdx > 0 && (sidebarExpanded || !isAdminGroup) && (
                    <div aria-hidden="true" className="mx-5 mb-6 border-t border-slate-200" />
                  )}
                  {!sidebarExpanded && isAdminGroup && (
                    <hr className="border-t-2 border-dashed border-slate-200 mx-4 my-4" />
                  )}
                  
                  <div className={`
                    ${!sidebarExpanded && isAdminGroup ? 'border-[1.5px] border-red-400 rounded-2xl mx-1.5 py-1.5 bg-red-50/20 shadow-inner' : ''}
                  `}>
                    <div className={`px-5 mb-3 flex items-center gap-3 transition-opacity duration-300 whitespace-nowrap ${sidebarExpanded ? 'opacity-100' : 'hidden'}`}>
                      <span className={`ui-section-title ${themeVars.sectionLabel}`}>{group.groupLabel}</span>
                      <span aria-hidden="true" className="h-px flex-1 bg-slate-200" />
                    </div>
                    
                    <nav className={`${sidebarExpanded ? 'space-y-1.5 px-3' : 'space-y-1.5'}`}>
                      {group.items.map(item => {
                        const hasSubItems = !!item.subItems;
                        const isActive = hasSubItems 
                          ? item.matchRoutes.some(route => location.pathname.includes(route)) || (location.pathname === '/' && item.id === 'dashboard')
                          : location.pathname === item.path;
                        const isOpen = menuStates[item.id];

                        if (hasSubItems) {
                          return (
                            <div key={item.id} className={`relative group ${sidebarExpanded ? '' : 'px-1'}`}>
                              <button 
                                onClick={() => toggleSubmenu(item.id)} 
                                onMouseEnter={(e) => handleMouseEnter(e, item.label)}
                                onMouseLeave={handleMouseLeave}
                                className={`w-full flex items-center rounded-xl cursor-pointer transition-all ${sidebarExpanded ? 'px-3 py-3' : 'p-3 justify-center'} ${isActive ? `${themeVars.activeBg} ${themeVars.activeBar}` : themeVars.hoverBg}`}
                              >
                                <div className={`shrink-0 flex items-center justify-center w-8`}>
                                  <item.icon size={24} strokeWidth={isActive ? 2.5 : 2} className={`transition-colors ${isActive ? themeVars.iconActive : themeVars.iconColor}`} />
                                </div>
                                <div className={`flex items-center justify-between flex-1 transition-all duration-300 overflow-hidden ${sidebarExpanded ? 'opacity-100' : 'opacity-0 w-0'}`}>
                                  <span className={`text-sm tracking-wide leading-snug whitespace-nowrap ${isActive ? themeVars.activeText : `font-medium ${themeVars.textPrimary}`}`}>{item.label}</span>
                                  {sidebarExpanded && (
                                    <div className="shrink-0 ml-2">
                                      {isOpen ? <ChevronDown size={16} className={themeVars.textMuted}/> : <ChevronRight size={16} className={themeVars.textMuted}/>}
                                    </div>
                                  )}
                                </div>
                              </button>
                              
                              <div className={`grid transition-all duration-300 ease-in-out ${isOpen ? 'grid-rows-[1fr] opacity-100 mt-1 mb-2' : 'grid-rows-[0fr] opacity-0'}`}>
                                <div className="overflow-hidden">
                                  <div className={`flex flex-col gap-1 ${sidebarExpanded ? 'ml-7 pl-3 border-l-2 border-slate-200/50' : 'items-center bg-slate-100/60 mx-1 py-1.5 rounded-xl shadow-inner'}`}>
                                    {item.subItems.map((sub, sIdx) => {
                                      const isSubActive = location.pathname === sub.path;
                                      return (
                                        <Link 
                                          key={sIdx} 
                                          to={sub.path} 
                                          onMouseEnter={(e) => handleMouseEnter(e, sub.label)}
                                          onMouseLeave={handleMouseLeave}
                                          className={`relative group flex items-start rounded-xl transition-all ${sidebarExpanded ? 'px-3 py-2.5 gap-3 w-full' : 'p-2 justify-center w-10 h-10'} ${isSubActive ? themeVars.activeBg + ' ' + (sidebarExpanded ? themeVars.activeBorder : 'shadow-sm') : themeVars.hoverBg}`}
                                        >
                                          <sub.icon size={sidebarExpanded ? 16 : 18} strokeWidth={isSubActive ? 2.5 : 2} className={`${sidebarExpanded ? 'mt-0.5' : ''} shrink-0 ${isSubActive ? themeVars.iconActive : (sub.highlight ? 'text-rose-500' : themeVars.textMuted)}`} />
                                          
                                          {sidebarExpanded && (
                                            <div className="flex flex-col flex-1">
                                              <span className={`text-sm whitespace-normal leading-snug break-words ${isSubActive ? themeVars.activeText : `font-medium ${themeVars.textPrimary} ${sub.highlight ? 'text-rose-600 font-bold' : ''}`}`}>{sub.label}</span>
                                              {sub.subtitle && <span className={`text-xs mt-0.5 whitespace-normal leading-tight ${themeVars.textMuted}`}>{sub.subtitle}</span>}
                                            </div>
                                          )}
                                        </Link>
                                      )
                                    })}
                                  </div>
                                </div>
                              </div>
                            </div>
                          )
                        }

                        return (
                          <div key={item.path} className={`relative group ${sidebarExpanded ? 'w-full' : 'px-1'}`}>
                            <Link 
                              to={item.path} 
                              onMouseEnter={(e) => handleMouseEnter(e, item.label)}
                              onMouseLeave={handleMouseLeave}
                              className={`flex items-center rounded-xl transition-all ${sidebarExpanded ? 'px-3 py-3 w-full' : 'p-3 justify-center'} ${isActive ? `${themeVars.activeBg} ${themeVars.activeBar}` : themeVars.hoverBg}`}
                            >
                              <div className={`shrink-0 flex items-center justify-center w-8`}>
                                <item.icon size={24} strokeWidth={isActive ? 2.5 : 2} className={`transition-colors ${isActive ? themeVars.iconActive : themeVars.iconColor}`} />
                              </div>
                              <div className={`flex items-center flex-1 transition-all duration-300 overflow-hidden ${sidebarExpanded ? 'opacity-100' : 'opacity-0 w-0'}`}>
                                <span className={`text-sm tracking-wide leading-snug whitespace-nowrap ${isActive ? themeVars.activeText : `font-medium ${themeVars.textPrimary}`}`}>{item.label}</span>
                              </div>
                            </Link>
                          </div>
                        )
                      })}
                    </nav>
                  </div>
                </div>
              )
            })}
          </div>

          <div className={`relative ${isTopLayout ? 'flex items-center pl-4 border-l' : 'p-5 border-t'} ${themeVars.headerBorder} flex items-center justify-between transition-all duration-300 ${!sidebarExpanded && !isTopLayout ? 'flex-col gap-3 py-4' : ''}`}>
            <div className={`flex items-center gap-3 ${christmasEnabled ? 'overflow-visible' : 'overflow-hidden'} ${!sidebarExpanded && !isTopLayout ? 'justify-center' : ''}`}>
              <span className="relative shrink-0 inline-block">
                <UserAvatar avatarUrl={avatarUrl} name={displayName} email={userEmail} size={36} className="shadow-sm" />
                {christmasEnabled && (<ChristmasHat className="absolute -top-3.5 -left-2 w-9 h-7 -rotate-12 pointer-events-none z-10" />)}
              </span>
              <div className={`flex flex-col transition-all duration-300 overflow-hidden ${sidebarExpanded || isTopLayout ? 'opacity-100 w-auto' : 'opacity-0 w-0 hidden'}`}>
                <span className={`text-sm font-bold truncate leading-tight whitespace-nowrap max-w-[120px] ${themeVars.textPrimary}`}>{displayName}</span>
                <span className={`text-xs font-bold uppercase tracking-widest mt-0.5 ${themeVars.textMuted}`}>
  {roleLabel(userRole)}
</span>
              </div>
            </div>
            
            <div className={`flex items-center gap-1 ${!sidebarExpanded && !isTopLayout ? 'flex-col' : ''}`}>
              <NotificationBell
                variant="sidebar"
                buttonClassName={themeVars.textMuted}
                panelClassName={isTopLayout
                  ? 'fixed right-5 top-[72px]'
                  : layoutPrefs.position === 'left'
                    ? `fixed bottom-5 ${sidebarExpanded ? 'left-[312px]' : 'left-[84px]'}`
                    : `fixed bottom-5 ${sidebarExpanded ? 'right-[312px]' : 'right-[84px]'}`}
              />
              <div className="relative" ref={layoutSettingsRef}>
                <button onClick={() => setShowLayoutSettings(!showLayoutSettings)} title="Cài đặt giao diện" className={`p-2 rounded-lg transition-colors ${themeVars.textMuted} hover:${themeVars.textPrimary} hover:bg-slate-100/50`}>
                  <SettingsIcon size={18} />
                </button>
                
                {showLayoutSettings && (
                  <div className={`absolute z-50 mt-2 bg-white border border-slate-200 rounded-2xl shadow-xl w-40 p-1 
                    ${isTopLayout ? 'right-0 top-full' : layoutPrefs.position === 'left' ? 'left-full ml-2 bottom-0' : 'right-full mr-2 bottom-0'}`}>
                    <div className="px-3 py-2 ui-section-title text-slate-500 border-b border-slate-200 mb-1">Vị trí Menu</div>
                    <button onClick={() => changePosition('left')} className={`w-full flex items-center gap-2 px-3 py-2 text-sm rounded-lg transition-colors ${layoutPrefs.position === 'left' ? 'text-white font-bold bg-slate-900 shadow-[inset_4px_0_0_0_#059669]' : 'text-slate-600 hover:bg-slate-100'}`}>
                      <AlignLeft size={16} /> Lề trái
                    </button>
                    <button onClick={() => changePosition('right')} className={`w-full flex items-center gap-2 px-3 py-2 text-sm rounded-lg transition-colors ${layoutPrefs.position === 'right' ? 'text-white font-bold bg-slate-900 shadow-[inset_4px_0_0_0_#059669]' : 'text-slate-600 hover:bg-slate-100'}`}>
                      <AlignRight size={16} /> Lề phải
                    </button>
                    <button onClick={() => changePosition('top')} className={`w-full flex items-center gap-2 px-3 py-2 text-sm rounded-lg transition-colors ${layoutPrefs.position === 'top' ? 'text-white font-bold bg-slate-900 shadow-[inset_4px_0_0_0_#059669]' : 'text-slate-600 hover:bg-slate-100'}`}>
                      <AlignVerticalSpaceAround size={16} /> Bên trên
                    </button>
                  </div>
                )}
              </div>
              
              <button onClick={() => setShowLogoutModal(true)} title="Đăng xuất" className={`p-2 rounded-lg transition-colors shrink-0 ${themeVars.textMuted} hover:text-red-500 hover:bg-red-50/20`}>
                <LogOut size={18} />
              </button>
            </div>
          </div>
        </div>

        <div className="layout-main-col flex-1 overflow-y-auto overflow-x-hidden relative h-full z-10 flex flex-col">
          <div className="layout-page-wrap relative p-6 sm:p-8 flex-1 flex flex-col">
            {christmasEnabled ? (<ChristmasBanner />) : tetEnabled && (<TetBanner tetYearLabel={tetConfig.yearLabel} tetCanChi={tetConfig.canChi} />)}
            {!hasAccess ? (
               <div className="flex flex-col items-center justify-center m-auto text-center animate-in fade-in zoom-in-95 duration-500 max-w-md w-full">
                 <div className="w-24 h-24 bg-white/80 rounded-full flex items-center justify-center mb-6 border-[8px] border-white/40 shadow-inner">
                   <ShieldAlert size={40} className="text-red-600" />
                 </div>
                 <h2 className="text-2xl font-bold text-slate-800 mb-2 uppercase tracking-tight bg-white/90 backdrop-blur-md px-4 py-1.5 rounded-xl shadow-sm">Truy cập bị từ chối</h2>
                 <p className="text-slate-800 mb-8 text-sm leading-relaxed font-bold bg-white/90 backdrop-blur-md px-5 py-3 rounded-xl shadow-sm">Bạn không có quyền truy cập trang này. Vui lòng liên hệ Quản trị viên để được cấp quyền.</p>
                 <button onClick={() => navigate('/')} className="px-6 py-3 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 shadow-md transition-all flex items-center gap-2">
                   <Undo2 size={18} /> Quay lại trang chủ
                 </button>
               </div>
            ) : (
              <>
                <Outlet />
              </>
            )}
          </div>
        </div>
        
        {showLogoutModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-sm p-6 sm:p-8 animate-in zoom-in-95 duration-200">
              <div className="flex items-center gap-4 mb-6">
                <div className="p-3 bg-red-50 rounded-2xl">
                  <LogOut size={24} className="text-red-600" />
                </div>
                <div>
                  <h3 className="text-lg font-bold text-slate-800 leading-tight">Đăng xuất</h3>
                  <p className="text-sm text-slate-500 font-medium">Kết thúc phiên làm việc</p>
                </div>
              </div>
              <p className="text-slate-600 text-sm mb-8 font-medium">Bạn có chắc chắn muốn đăng xuất khỏi hệ thống không?</p>
              <div className="flex justify-end gap-3">
                <button onClick={() => setShowLogoutModal(false)} className="px-5 py-2.5 rounded-xl bg-white border border-slate-300 text-slate-700 font-bold hover:bg-slate-50 transition-colors">
                  Hủy
                </button>
                <button onClick={handleLogout} className="px-6 py-2.5 rounded-xl bg-red-600 text-white font-bold hover:bg-red-700 shadow-md transition-colors">
                  Đăng xuất
                </button>
              </div>
            </div>
          </div>
        )}

        {globalNotif && (
          <div className={`fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-300 ${isNotifClosing ? 'pointer-events-none' : ''}`}>
            <div className={`bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden ${isNotifClosing ? 'animate-notif-out' : 'animate-notif-in'}`}>
              <div className={`px-8 py-6 flex items-start justify-between border-b relative overflow-hidden
                ${globalNotif.type === 'update' ? 'bg-gradient-to-r from-blue-50 to-indigo-50 border-blue-100' :
                  'bg-gradient-to-r from-slate-50 to-slate-50 border-slate-200'}`}>

                <div className={`absolute -right-4 -top-4 w-24 h-24 rounded-full opacity-10 blur-xl
                  ${globalNotif.type === 'update' ? 'bg-blue-400' : 'bg-slate-400'}`} />

                <div className="flex items-center gap-4 relative z-10">
                  <div className={`w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg shrink-0
                    ${globalNotif.type === 'update' ? 'bg-gradient-to-br from-blue-500 to-blue-600 text-white' :
                      'bg-gradient-to-br from-slate-600 to-slate-700 text-white'}`}>
                    {globalNotif.type === 'update' ? (
                      <Settings size={26} className="animate-icon-bounce" strokeWidth={2} />
                    ) : (
                      <Info size={26} strokeWidth={2} />
                    )}
                  </div>
                  <div>
                    <span className={`text-xs font-bold uppercase tracking-[0.2em] block mb-1
                      ${globalNotif.type === 'update' ? 'text-blue-500' : 'text-slate-400'}`}>
                      {globalNotif.type === 'update' ? 'Cập nhật hệ thống' : 'Thông báo'}
                    </span>
                    <h3 className="text-2xl font-bold text-slate-800 leading-tight">
                      {globalNotif.title || 'Thông báo mới'}
                    </h3>
                  </div>
                </div>
                
                <button 
                  onClick={() => setGlobalNotif(null)} 
                  className="p-2 text-slate-400 hover:text-slate-700 hover:bg-white/80 rounded-lg transition-colors shrink-0 relative z-10 active:scale-90 duration-150"
                >
                  <X size={22} strokeWidth={2.5} />
                </button>
              </div>

              <div className="p-8">
                <div className="text-slate-600 text-[15px] font-medium leading-relaxed whitespace-pre-wrap mb-8">
                  {globalNotif.content}
                </div>
                
                <div className="border-t border-slate-100 pt-6">
                  <div className="flex flex-col sm:flex-row items-center justify-between gap-5">
                    <label className="flex items-center gap-3 text-sm text-slate-500 font-medium cursor-pointer group select-none hover:text-slate-700 transition">
                      <div className="relative">
                        <input 
                          type="checkbox" 
                          className="sr-only peer" 
                          checked={dontShowAgain} 
                          onChange={(e) => setDontShowAgain(e.target.checked)} 
                        />
                        <div className={`w-11 h-6 rounded-full transition-colors duration-300 
                          ${dontShowAgain ? 'bg-slate-700' : 'bg-slate-200'} 
                          after:content-[''] after:absolute after:top-[2px] after:left-[2px] 
                          after:w-5 after:h-5 after:rounded-full after:bg-white after:shadow-md 
                          after:transition-transform after:duration-300 
                          ${dontShowAgain ? 'after:translate-x-5' : 'after:translate-x-0'}`} 
                        />
                      </div>
                      <span className="group-hover:text-slate-800 transition-colors">
                        Không hiển thị lại thông báo này
                      </span>
                    </label>
                    
                    <button
                      onClick={handleCloseGlobalNotif}
                      className="w-full sm:w-auto px-8 py-3.5 text-white font-bold rounded-2xl shadow-lg transition-all duration-300 hover:shadow-xl active:scale-95 bg-gradient-to-r from-slate-700 to-slate-800 hover:from-slate-800 hover:to-slate-900"
                    >
                      Đã hiểu
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {printRequest && (
          <div className={`fixed inset-0 z-[200] flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-300 ${isPrintClosing ? 'pointer-events-none' : ''}`}>
            <div className={`bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden ${isPrintClosing ? 'animate-notif-out' : 'animate-notif-in'}`}>
              <div className="px-8 py-6 flex items-start justify-between border-b relative overflow-hidden bg-gradient-to-r from-slate-50 to-slate-50 border-slate-200">
                <div className="absolute -right-4 -top-4 w-24 h-24 rounded-full opacity-10 blur-xl bg-slate-400" />

                <div className="flex items-center gap-4 relative z-10">
                  <div className="w-14 h-14 rounded-2xl flex items-center justify-center shadow-lg shrink-0 bg-gradient-to-br from-slate-600 to-slate-700 text-white">
                    <Printer size={26} strokeWidth={2} />
                  </div>
                  <div>
                    <span className="text-xs font-bold uppercase tracking-[0.2em] block mb-1 text-slate-400">
                      Yêu cầu in đơn
                    </span>
                    <h3 className="text-2xl font-bold text-slate-800 leading-tight">
                      In đơn sàn đủ hàng
                    </h3>
                  </div>
                </div>
              </div>

              <div className="p-8">
                {printRequest.expired ? (
                  <div className="text-slate-600 text-[15px] font-medium leading-relaxed mb-8">
                    Liên kết in đã hết hạn. Nhờ người tạo yêu cầu in lại.
                  </div>
                ) : (
                  <>
                    <div className="text-slate-600 text-[15px] font-medium leading-relaxed mb-6">
                      {printRequest.channel === 'admin' && !printRequestIsPdf
                        ? `Có ${printRequest.count} đơn admin — bấm In ngay để mở trang in Nhanh.vn khổ K80 và in.`
                        : `Có ${queueCounts.pdfTotal} đơn đã sẵn sàng in${queueCounts.pdfFiles > 1 ? ` trong ${queueCounts.pdfFiles} file PDF chờ in — bấm In ngay để gộp tất cả thành 1 file và in 1 lượt` : ' — bấm In ngay để mở file và in'}.`}
                    </div>

                    {printRequest.channel === 'admin' && !printRequestIsPdf ? (
                      <div className="flex gap-3 mb-8">
                        <div className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                          <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Loại in</div>
                          <div className="text-2xl font-bold text-slate-800">Nhanh K80</div>
                        </div>
                        <div className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                          <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Đơn</div>
                          <div className="text-2xl font-bold text-slate-800">{printRequest.count} đơn</div>
                        </div>
                      </div>
                    ) : (
                      <div className="flex gap-3 mb-8">
                        <div className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                          <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Shopee</div>
                          <div className="text-2xl font-bold text-slate-800">{queueCounts.shopee} đơn</div>
                        </div>
                        <div className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                          <div className="text-xs font-bold uppercase tracking-wider text-slate-400">TikTok</div>
                          <div className="text-2xl font-bold text-slate-800">{queueCounts.tiktok} đơn</div>
                        </div>
                        {queueCounts.lazada > 0 && (
                          <div className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                            <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Lazada</div>
                            <div className="text-2xl font-bold text-slate-800">{queueCounts.lazada} đơn</div>
                          </div>
                        )}
                        {queueCounts.admin > 0 && (
                          <div className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
                            <div className="text-xs font-bold uppercase tracking-wider text-slate-400">Admin</div>
                            <div className="text-2xl font-bold text-slate-800">{queueCounts.admin} đơn</div>
                          </div>
                        )}
                      </div>
                    )}
                    {queueCounts.pdfFiles > 1 && (
                      <div className="text-xs text-slate-400 font-medium -mt-4 mb-6">
                        {queueCounts.pdfFiles} file PDF chờ in sẽ được gộp thành 1 file, in 1 lượt
                      </div>
                    )}
                  </>
                )}

                <div className="border-t border-slate-100 pt-6 flex flex-col sm:flex-row items-center justify-end gap-3">
                  {printRequest.expired ? (
                    <button
                      onClick={handleClosePrintRequest}
                      className="w-full sm:w-auto px-8 py-3.5 text-white font-bold rounded-2xl shadow-lg transition-all duration-300 hover:shadow-xl active:scale-95 bg-gradient-to-r from-slate-700 to-slate-800 hover:from-slate-800 hover:to-slate-900"
                    >
                      Đóng
                    </button>
                  ) : (
                    <>
                      {printQueue.some((r) => !r.expired && r.channel !== 'admin') && (
                        <>
                          <button
                            disabled={isPrintMerging}
                            onClick={() => handlePrintViaNhanh('K80')}
                            className="w-full sm:w-auto px-6 py-3.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-2xl shadow-sm transition-all hover:bg-slate-50 active:scale-95 flex items-center justify-center gap-2"
                          >
                            <Printer size={18} /> In qua Nhanh K80
                          </button>
                          <button
                            disabled={isPrintMerging}
                            onClick={() => handlePrintViaNhanh('A6')}
                            className="w-full sm:w-auto px-6 py-3.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-2xl shadow-sm transition-all hover:bg-slate-50 active:scale-95 flex items-center justify-center gap-2"
                          >
                            <Printer size={18} /> In qua Nhanh A6
                          </button>
                        </>
                      )}
                      <button
                        disabled={isPrintMerging}
                        onClick={handlePrintNow}
                        className="w-full sm:w-auto px-8 py-3.5 text-white font-bold rounded-2xl shadow-lg transition-all duration-300 hover:shadow-xl active:scale-95 bg-gradient-to-r from-slate-700 to-slate-800 hover:from-slate-800 hover:to-slate-900"
                      >
                        {isPrintMerging ? 'Đang gộp file...' : 'In ngay'}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}