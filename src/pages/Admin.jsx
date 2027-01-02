import { useState, useEffect, useRef } from 'react';
import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/supabase';
import { getUserRole, isAdminRole, isSuperAdminRole, roleLabel } from '../lib/roles';
import { isOwnerUser, hasPermission, getExtraGrants, getRevokedPermissions, effectivePermissions, PERMISSIONS, ROLE_PACKAGES } from '../lib/permissions';
import { sessionRevokedKey } from '../lib/session';
import { getMaintenanceMode, setMaintenanceMode } from '../lib/maintenance';
import {
  Settings, DownloadCloud, Loader2, CheckCircle2, AlertCircle, PackageSearch,
  Users, UserPlus, UserX, Eye, EyeOff, KeyRound, Pencil, X, Zap, Lock, RefreshCcw, User, ShieldAlert,
  Database, HardDrive, Trash2, AlertTriangle, Info, Copy, Check, ExternalLink,
  BellRing, Megaphone, MonitorPlay, Ban, History, LogOut, Printer, PartyPopper, TreePine,
  Truck, Webhook, ChevronDown, ChevronRight
} from 'lucide-react';
import { shortDeviceName } from '../lib/presence';
import { LockedButton } from '../components/ui';
import { TET_DEFAULTS } from '../lib/tetConfig';
import { CHRISTMAS_MUSIC_KEY, CHRISTMAS_MUSIC_EVENT, CHRISTMAS_MUSIC_CREDIT } from '../lib/christmasConfig';
import PrintSettings from '../components/PrintSettings';
import PrintOrderSettings from '../components/PrintOrderSettings';
import ReportSettings from '../components/ReportSettings';
import ScheduledCommands from '../components/ScheduledCommands';
import { QueueCard, QaLogCard } from '../components/BotOpsCards';
import { blockedIdSet, botInvoke } from '../lib/botOps';
import UnpackedReasonCatalogSettings from '../components/UnpackedReasonCatalogSettings';
import ProfileAvatarSection from '../components/ProfileAvatarSection';
import UserAvatar from '../components/UserAvatar';
import AvatarUploader from '../components/AvatarUploader';
import QRCode from 'qrcode';
import { appAlert, appConfirm, appDanger, appToast } from '../components/AppDialog';
import { ADMIN_GROUPS, normalizeAdminLocation } from '../lib/adminTaxonomy';
import { SUPABASE_LIMIT_KEYS, parseSupabaseLimits, describeDbUsage } from '../lib/supabaseLimits';
import { actorRoleRank, canPerformUserManageAction, USER_ROLE_RANK } from '../lib/userHierarchy';
import { NHANH_OAUTH_CALLBACK_URL, buildNhanhAuthLink } from '../lib/nhanhOAuth';

// --- UTILS ---
const formatBytes = (bytes, decimals = 2) => {
  if (!+bytes) return '0 Bytes';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
};

// Link cấp quyền Nhanh.vn kiểu mới (docs developers.nhanh.group):
// https://pos.nhanh.vn/oauth?appId={appId}&service=pos&verifyCode={verifyCode}&returnLink={returnLink}
// - verifyCode: random 12-64 ký tự [a-zA-Z0-9], tạo ở Admin, gắn vào link
//   rồi gửi kèm lúc đổi access code lấy token (chống CSRF, giống OAuth state).
// - returnLink: callback riêng của WMS. Redirect URL của app trên
//   open.nhanh.vn PHẢI khớp chính xác NHANH_OAUTH_CALLBACK_URL; nếu app
//   còn đăng ký root cũ, Nhanh sẽ từ chối link callback. Callback hiện
//   popup Access Code + nút copy/lưu, không redirect qua login/order.
const makeVerifyCode = (len = 32) => {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  const arr = new Uint32Array(len);
  window.crypto.getRandomValues(arr);
  for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
  return out;
};
const loadStoredVerifyCode = () => {
  try {
    const saved = localStorage.getItem('nhanh_verify_code') || '';
    if (/^[A-Za-z0-9]{12,64}$/.test(saved)) return saved;
    const fresh = makeVerifyCode();
    localStorage.setItem('nhanh_verify_code', fresh);
    return fresh;
  } catch (e) {
    return makeVerifyCode();
  }
};


const PERM_SECTIONS = [
  ['Dashboard', (p) => p.id.startsWith('page.dashboard')],
  ['Đơn in', (p) => p.id.startsWith('page.print_orders') || p.id.startsWith('orders.') || p.id === 'page.standalone_khai_gia'],
  ['Đóng gói', (p) => p.id.startsWith('page.packing')],
  ['Báo cáo đơn hoàn', (p) => p.id.startsWith('page.return_orders') || p.id.startsWith('returns.')],
  ['Báo cáo kiểm kê', (p) => p.id.startsWith('page.inventory_check')],
  ['Đối soát đơn cuối ngày', (p) => p.id === 'page.standalone_doi_soat'],
  ['Báo cáo tồn kho', (p) => p.id.startsWith('page.inventory_report') || p.id.startsWith('inventory.') || p.id === 'products.view_cost'],
  ['Khiếu nại', (p) => p.id.startsWith('page.complaints') || p.id === 'complaints.video_upload'],
  ['Quản lý KPI & Lỗi', (p) => p.id.startsWith('page.kpi') || p.id.startsWith('kpi.')],
  ['Cập nhật & Hiệu chỉnh', (p) => p.id.startsWith('page.system_adjust')],
  ['Quản trị hệ thống', (p) => true],
];

export default function Admin() {
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [adminLocation, setAdminLocation] = useState(() => { const q=new URLSearchParams(window.location.search); return normalizeAdminLocation(q.get('tab'), q.get('sub')); });
  const activeTab = adminLocation.tab;
  const activeSub = adminLocation.sub;
  const setActiveTab=(t,sub)=>{ const next=normalizeAdminLocation(t, sub); setAdminLocation(next); const u=new URL(window.location); u.searchParams.set('tab',next.tab); if(next.sub) u.searchParams.set('sub',next.sub); else u.searchParams.delete('sub'); window.history.replaceState(null,'',u); };
  const [currentUserMeta, setCurrentUserMeta] = useState({});
  // app_metadata cua user hien tai (role + quyen le) — moi quyet dinh
  // quyen trong trang nay doc tu day (xem src/lib/permissions.js), khong
  // doc user_metadata (user tu sua duoc). currentUserMeta chi giu ten
  // hien thi (full_name).
  const [currentUserAppMeta, setCurrentUserAppMeta] = useState({});
  const [currentUserEmail, setCurrentUserEmail] = useState('');
  const [currentUserId, setCurrentUserId] = useState('');
  
  // --- CUSTOM DIALOG STATE ---

  // --- PROFILE ---
  const [profileName, setProfileName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [profilePassword, setProfilePassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');

  // --- USERS ---
  const [users, setUsers] = useState([]);
  const [userForm, setUserForm] = useState({ email: '', fullName: '', role: 'user' });
  const [actionLoadingId, setActionLoadingId] = useState(null);
  const [userMessage, setUserMessage] = useState('');
  // Chi tiet user (Owner only) + nhat ky thao tac chung (Owner only).
  const [detailUser, setDetailUser] = useState(null);
  const [detailData, setDetailData] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailMsg, setDetailMsg] = useState('');
  const [logs, setLogs] = useState([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsLoading, setLogsLoading] = useState(false);
  const [webhookData, setWebhookData] = useState(null);
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [logFilterUser, setLogFilterUser] = useState('');
  const [logFilterAction, setLogFilterAction] = useState('');
  const [logFilterOrder, setLogFilterOrder] = useState('');
  const [logPage, setLogPage] = useState(1);
  const [loading, setLoading] = useState(false); 
  const [editingUser, setEditingUser] = useState(null); 
  const [editForm, setEditForm] = useState({ fullName: '', role: 'user' });
  const [editAvatarUrl, setEditAvatarUrl] = useState(null);
  const [editAvatarBlob, setEditAvatarBlob] = useState(null);
  const [editAvatarRemoved, setEditAvatarRemoved] = useState(false);
  // --- PHAN QUYEN TAI KHOAN (chi Owner, muc moi) ---
  const [permTargetId, setPermTargetId] = useState('');
  const [permRole, setPermRole] = useState('user');
  const [permGrants, setPermGrants] = useState([]);
  const [permRevoked, setPermRevoked] = useState([]);
  const [permSaving, setPermSaving] = useState(false);
  const [permMsg, setPermMsg] = useState('');
  const [copySrcId, setCopySrcId] = useState('');
  const [copyDstId, setCopyDstId] = useState('');
  const [copySaving, setCopySaving] = useState(false);
  const [copyMsg, setCopyMsg] = useState('');

  // Cấp bậc quản lý tài khoản: UI khóa nút theo cùng logic backend.
  // Tự sửa hồ sơ được; quản trị người khác chỉ khi có quyền tương ứng và
  // target cấp thấp hơn. Super Owner không bị tài khoản khác thao tác.
  const currentActor = { id: currentUserId, email: currentUserEmail, app_metadata: currentUserAppMeta };
  const canEditUserTarget = (target) => Boolean(target) && (
    target.id === currentUserId ||
    (hasPermission(currentActor, 'users.manage_accounts') && canPerformUserManageAction(currentActor, target, 'update_info'))
  );
  const canAdministerUserTarget = (target) => Boolean(target) &&
    hasPermission(currentActor, 'users.manage_accounts') &&
    canPerformUserManageAction(currentActor, target, 'delete');
  const canViewUserDetail = (target) => Boolean(target) && (
    target.id === currentUserId ||
    (hasPermission(currentActor, 'users.manage_accounts') && canPerformUserManageAction(currentActor, target, 'detail'))
  );
  const canResendUserInvite = (target) => Boolean(target) &&
    hasPermission(currentActor, 'users.create') &&
    canPerformUserManageAction(currentActor, target, 'resend_invite');
  const createRoleOptions = [
    ['user', 'Staff'],
    ['admin', 'Admin'],
    ['super_admin', 'Super Admin (Admin + Nhanh / Sheet / Giao diện)'],
    ['manager', 'Manager (Gần full, trừ 3 việc chỉ Owner)'],
  ].filter(([role]) => USER_ROLE_RANK[role] < actorRoleRank(currentActor));
  const hierarchyLockTitle = 'Chỉ quản lý được tài khoản cấp thấp hơn mình';

  // --- CONFIGS API ---
  const [apiConfigs, setApiConfigs] = useState(() => ({ nhanh_app_id: '', nhanh_business_id: '', nhanh_access_code: '', nhanh_verify_code: loadStoredVerifyCode() }));
  const [authLinkCopied, setAuthLinkCopied] = useState(false);
  const [apiLoading, setApiLoading] = useState(false);
  const [apiMessage, setApiMessage] = useState('');
  const [nhanhDaysLeft, setNhanhDaysLeft] = useState(null);
  const [nhanhTokenUpdatedAt, setNhanhTokenUpdatedAt] = useState(null);
  const hasWarnedNhanh = useRef(false);

  // --- SECRET NHANH + MA VERIFY WEBHOOK (2026-12-08: sua tren web) ---
  // Bang system_secrets (RLS chi Owner, migration 20261208). Frontend
  // KHONG BAO GIO doc cot value — chi select('key') de biet "da cai /
  // chua cai". Gia tri moi chi di 1 chieu: o password -> upsert.
  // Edge doc value bang service role; chua co trong bang thi dung Edge
  // Secret cu lam du phong.
  const [secretInstalled, setSecretInstalled] = useState({ nhanh_secret_key: false, nhanh_webhook_verify_token: false });
  const [secretMigrationMissing, setSecretMigrationMissing] = useState(false);
  const [secretInputs, setSecretInputs] = useState({ nhanh_secret_key: '', nhanh_webhook_verify_token: '' });
  const [secretMsgs, setSecretMsgs] = useState({ nhanh_secret_key: '', nhanh_webhook_verify_token: '' });
  const [secretSaving, setSecretSaving] = useState({ nhanh_secret_key: false, nhanh_webhook_verify_token: false });

  const SECRET_LABELS = { nhanh_secret_key: 'Secret Key', nhanh_webhook_verify_token: 'Mã verify webhook' };

  const loadSecretStatus = async () => {
    try {
      const { data, error } = await supabase.from('system_secrets').select('key');
      if (error) throw error;
      const installed = { nhanh_secret_key: false, nhanh_webhook_verify_token: false };
      (data || []).forEach((r) => { if (r.key in installed) installed[r.key] = true; });
      setSecretInstalled(installed);
      setSecretMigrationMissing(false);
    } catch (e) {
      // Bang chua ton tai (chua chay migration 20261208) -> coi nhu chua cai.
      setSecretInstalled({ nhanh_secret_key: false, nhanh_webhook_verify_token: false });
      setSecretMigrationMissing(true);
    }
  };

  const handleSaveSecret = async (key) => {
    const value = (secretInputs[key] || '').trim();
    setSecretMsgs((m) => ({ ...m, [key]: '' }));
    if (!value) { setSecretMsgs((m) => ({ ...m, [key]: 'Chưa nhập giá trị mới.' })); return; }
    setSecretSaving((s) => ({ ...s, [key]: true }));
    try {
      const { error } = await supabase.from('system_secrets').upsert(
        { key, value, updated_at: new Date().toISOString() },
        { onConflict: 'key' }
      );
      if (error) throw error;
      setSecretInputs((v) => ({ ...v, [key]: '' }));
      setSecretMsgs((m) => ({ ...m, [key]: `Đã lưu ${SECRET_LABELS[key]} mới — có hiệu lực ngay lần dùng sau.` }));
      await loadSecretStatus();
    } catch (e) {
      setSecretMsgs((m) => ({ ...m, [key]: 'Lỗi: ' + (e.message || e) }));
    } finally {
      setSecretSaving((s) => ({ ...s, [key]: false }));
    }
  };


  // --- KET NOI LAI GOOGLE DRIVE (chi Owner) ---
  // Frontend chi nhan trang thai + link dang nhap Google; refresh token
  // duoc Edge luu trong system_secrets, khong bao gio tra ve trinh duyet.
  const [driveStatus, setDriveStatus] = useState(null);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveMessage, setDriveMessage] = useState(() => {
    const result = new URLSearchParams(window.location.search).get('drive');
    if (result === 'connected') return 'Đã kết nối lại Google Drive thành công.';
    if (result === 'error') return 'Chưa kết nối được Google Drive, hãy bấm kết nối lại.';
    return '';
  });

  const loadDriveStatus = async () => {
    try {
      const { data, error } = await supabase.functions.invoke('get-upload-url', {
        body: { action: 'drive_status' },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      setDriveStatus(data);
    } catch (e) {
      setDriveStatus(null);
      setDriveMessage('Chưa đọc được trạng thái Google Drive: ' + (e.message || e));
    }
  };

  const handleConnectDrive = async () => {
    setDriveLoading(true);
    setDriveMessage('');
    try {
      const { data, error } = await supabase.functions.invoke('get-upload-url', {
        body: { action: 'drive_connect_start' },
      });
      if (error) throw error;
      if (data?.error) throw new Error(data.error);
      if (!data?.authUrl) throw new Error('Máy chủ chưa trả link đăng nhập Google Drive.');
      window.location.assign(data.authUrl);
    } catch (e) {
      setDriveMessage('Lỗi kết nối Google Drive: ' + (e.message || e));
      setDriveLoading(false);
    }
  };

  // --- FILTER & PRIORITY ---
  const [filterConfigs, setFilterConfigs] = useState({ allowed_statuses: [] });
  const [statusList, setStatusList] = useState([]);
  const [priorities, setPriorities] = useState([]);
  const [selectedNewPriority, setSelectedNewPriority] = useState('');
  const [filterLoading, setFilterLoading] = useState(false);
  const [filterMessage, setFilterMessage] = useState('');

  // --- SHEETS SYNC ---
  const [sheetDailyUrl, setSheetDailyUrl] = useState('');
  const [sheetDailyGid, setSheetDailyGid] = useState('0');
  const [sheetPrintUrl, setSheetPrintUrl] = useState('');
  const [sheetPrintGid, setSheetPrintGid] = useState('0');
  // Sheet Hàng đặt chưa về: sổ đặt hàng từ xưởng (Ngày / Mã SKU / SL chưa về).
  // Trang Check hàng giục về đọc sheet này để hiện ngày đặt gần nhất + SL chưa về.
  const [sheetOrderedUrl, setSheetOrderedUrl] = useState('');
  const [sheetOrderedGid, setSheetOrderedGid] = useState('0');
  const [orderedLastScan, setOrderedLastScan] = useState('');
  // Sheet Hàng đặt chưa về của kho LUNARA (sheet thứ 2).
  const [sheetOrderedLunaraUrl, setSheetOrderedLunaraUrl] = useState('');
  const [sheetOrderedLunaraGid, setSheetOrderedLunaraGid] = useState('0');
  const [orderedLunaraLastScan, setOrderedLunaraLastScan] = useState('');
  const [syncLoading, setSyncLoading] = useState(false);
  const [sheetMessage, setSheetMessage] = useState('');
  // Cấu hình cột tự gán: null = chưa cấu hình riêng, dùng cách quét cũ.
  // Khi khác null: { codeChain: [{ db: 'id'|'carrier_code', header }], dateHeader }
  // codeChain theo thứ tự trên xuống = thứ tự thử khi đối chiếu mã đơn.
  const [dailyMap, setDailyMap] = useState(null);
  const [printMap, setPrintMap] = useState(null);
  const [dailyLastScan, setDailyLastScan] = useState('');
  const [printLastScan, setPrintLastScan] = useState('');
  const [syncDailyLoading, setSyncDailyLoading] = useState(false);
  const [syncPrintLoading, setSyncPrintLoading] = useState(false);
  const [dailySummary, setDailySummary] = useState(null);
  const [printSummary, setPrintSummary] = useState(null);
  const [dailyScanMessage, setDailyScanMessage] = useState('');
  const [printScanMessage, setPrintScanMessage] = useState('');
  // Log đơn in có trong sheet nhưng DB không tìm thấy — chỉ owner/super_admin thấy.
  const [printMissing, setPrintMissing] = useState([]);
  // Log đơn đi có trong sheet nhưng DB không tìm thấy — chỉ owner/super_admin thấy.
  const [dailyMissing, setDailyMissing] = useState([]);

  // --- EDGE FUNCTIONS SYNC ---
  const [syncDays, setSyncDays] = useState(1); 
  const [isSyncingOrder, setIsSyncingOrder] = useState(false);
  const [syncOrderMessage, setSyncOrderMessage] = useState('');
  const [syncOrderStatus, setSyncOrderStatus] = useState('idle');
  
  const [isSyncingInventory, setIsSyncingInventory] = useState(false);
  const [syncInventoryStatus, setSyncInventoryStatus] = useState('idle');
  const [isSyncingMaster, setIsSyncingMaster] = useState(false);
  const [syncMasterStatus, setSyncMasterStatus] = useState('idle');
  const [syncProductMessage, setSyncProductMessage] = useState(''); 
  
  const [isSyncingReturns, setIsSyncingReturns] = useState(false);
  const [syncReturnsMessage, setSyncReturnsMessage] = useState({ text: '', type: '' });
  // Ngày VN tính bằng UTC+7 thuần, không dùng Intl timeZone: có trình duyệt
  // không nhận tên múi giờ Asia/Ho_ChiMinh và làm sập cả trang (lỗi 2026-11-03).
  const vnTodayStr = () => new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const [syncReturnsFrom, setSyncReturnsFrom] = useState(() => {
    const d = new Date(vnTodayStr() + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - 30);
    return d.toISOString().slice(0, 10);
  });
  const [syncReturnsTo, setSyncReturnsTo] = useState(() => vnTodayStr());

  // --- BAO TRI (404) ---
  const [maintenanceOn, setMaintenanceOn] = useState(false);
  const [maintenanceLoading, setMaintenanceLoading] = useState(false);
  const [maintenanceMessage, setMaintenanceMessage] = useState('');
  // Mã khôi phục bảo trì (Google Authenticator): secret chỉ trả về 1 lần
  // lúc tạo để quét QR, không lưu trong state lâu dài ngoài phiên này.
  const [totpConfigured, setTotpConfigured] = useState(null);
  const [zaloToken, setZaloToken] = useState('');
  const [geminiKey, setGeminiKey] = useState('');
  const [groqKey, setGroqKey] = useState('');
  const [deepseekKey, setDeepseekKey] = useState('');
  // Nhận diện ảnh sản phẩm: URL project Supabase riêng lưu trong botCfg,
  // service_role key chỉ giữ tạm ở state này rồi gửi lên server lưu bí mật,
  // không bao giờ lưu vào botCfg/trình duyệt.
  const [imageDbKey, setImageDbKey] = useState('');
  const [imageDbBusy, setImageDbBusy] = useState(false);
  const [imageDbStatus, setImageDbStatus] = useState('');
  const [botCfg, setBotCfg] = useState(null);
  const [ownerDirectiveText, setOwnerDirectiveText] = useState('');
  const [ownerDirectiveScope, setOwnerDirectiveScope] = useState('');
  const [ownerDirectiveScopeId, setOwnerDirectiveScopeId] = useState('');
  const [openCaseIds, setOpenCaseIds] = useState(() => new Set());
  const toggleCaseOpen = (id) => setOpenCaseIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const [zaloStatus, setZaloStatus] = useState(null);
  const [pcUserMapText, setPcUserMapText] = useState('{}');
  const [pcGroupMapText, setPcGroupMapText] = useState('{}');
  const [pcNewSecret, setPcNewSecret] = useState('');
  const [blockManualId, setBlockManualId] = useState('');
  const [blockedLocal, setBlockedLocal] = useState(() => new Set());
  const [pcMode, setPcMode] = useState('official');
  const [zaloMsg, setZaloMsg] = useState('');
  const [zaloBusy, setZaloBusy] = useState(false);
  const [dbSizeMb, setDbSizeMb] = useState(null);
  const [supabaseLimits, setSupabaseLimits] = useState(null);
  const [sheetTabsState, setSheetTabsState] = useState(null); // {row, tabs, loading, error}
  const [totpSecret, setTotpSecret] = useState('');
  const [totpQr, setTotpQr] = useState('');
  const [totpConfirmCode, setTotpConfirmCode] = useState('');
  const [totpConfirming, setTotpConfirming] = useState(false);
  const [totpLoading, setTotpLoading] = useState(false);
  const [totpMsg, setTotpMsg] = useState('');
  const [totpCopied, setTotpCopied] = useState(false);

  // --- GIAO DIEN TET 2027 (chi Owner bat/tat) ---
  const [tetEnabled, setTetEnabled] = useState(false);
  const [tetLoading, setTetLoading] = useState(false);
  const [tetMessage, setTetMessage] = useState('');
  // Cài đặt Tết: ngày mùng 1 / năm / can chi — sang năm mới chỉ đổi 3 ô này.
  const [tetDate, setTetDate] = useState(TET_DEFAULTS.date);
  // Giao diện Giáng sinh 2026: chỉ bật/tắt (không có cài đặt ngày —
  // mốc đếm ngược cố định 25/12/2026 trong lib/christmasConfig).
  const [christmasEnabled, setChristmasEnabled] = useState(false);
  const [christmasLoading, setChristmasLoading] = useState(false);
  const [christmasMessage, setChristmasMessage] = useState('');
  // Nhạc nền Giáng sinh: công tắc nằm ở đây (Admin) thay cho nút nổi
  // góc màn hình — bật/tắt ngay trên trình duyệt này, nhớ vào localStorage.
  const [christmasMusicOn, setChristmasMusicOn] = useState(() => {
    try { return localStorage.getItem(CHRISTMAS_MUSIC_KEY) === '1'; } catch { return false; }
  });
  const [tetYearLabel, setTetYearLabel] = useState(TET_DEFAULTS.yearLabel);
  const [tetCanChi, setTetCanChi] = useState(TET_DEFAULTS.canChi);
  const [tetSettingsLoading, setTetSettingsLoading] = useState(false);
  // Cài đặt báo cáo Check hàng giục về: số ngày N (đơn tạo hơn N ngày
  // mà chưa đủ hàng thì vào báo cáo). Mặc định 7 ngày.
  const [urgeDays, setUrgeDays] = useState('7');
  const [urgeDaysLoading, setUrgeDaysLoading] = useState(false);
  const [urgeDaysMessage, setUrgeDaysMessage] = useState('');
  // Tra cuu cuoc Netpost: can nang trung binh 1 san pham (kg) — trang
  // tra cuu cong khai dung so nay de uoc luong can nang tu so luong
  // san pham (can = so luong x can TB). Mac dinh 0,7 kg.
  const [netpostAvgProductWeight, setNetpostAvgProductWeight] = useState('0.7');
  const [netpostAvgProductWeightLoading, setNetpostAvgProductWeightLoading] = useState(false);
  const [netpostAvgProductWeightMessage, setNetpostAvgProductWeightMessage] = useState('');

  // --- DB CLEANUP & STORAGE ---
  const [cleanDays, setCleanDays] = useState('180');
  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanProgress, setCleanProgress] = useState(null);
  const [cleanMessage, setCleanMessage] = useState({ text: '', type: '' });
  const [confirmCleanStep, setConfirmCleanStep] = useState(false);
  const [dbUsage, setDbUsage] = useState({ used: 0, total: 500 * 1024 * 1024 });

  // --- GLOBAL NOTIFICATION (POPUP) ---
  const [globalNotif, setGlobalNotif] = useState({ enabled: false, type: 'info', title: '', content: '' });
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifMessage, setNotifMessage] = useState('');

  // --- GLOBAL BANNER (CHẠY NGANG) ---
  const [bannerNotif, setBannerNotif] = useState({ enabled: false, type: 'info', content: '', speed: 15 });
  const [bannerLoading, setBannerLoading] = useState(false);
  const [bannerMessage, setBannerMessage] = useState('');

  // --- ENV CONSTANTS ---
  const projectUrl = SUPABASE_URL;
  const anonKey = SUPABASE_ANON_KEY;

  useEffect(() => {
    if (currentUserId && createRoleOptions.length && !createRoleOptions.some(([role]) => role === userForm.role)) {
      setUserForm((prev) => ({ ...prev, role: createRoleOptions[0][0] }));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserId, currentUserEmail, currentUserAppMeta]);

  useEffect(() => {
    loadCurrentUserData();
    fetchData();
    fetchDbSize();
    fetchWebhookStatus();
  }, []);

  useEffect(() => {
    if (activeTab === 'users' && activeSub !== 'profile') fetchSystemUsers();
    if (activeTab === 'monitor' && activeSub === 'logs') { if (users.length === 0) fetchSystemUsers(); fetchActionLogs(1); }
    if (activeTab === 'monitor' && activeSub === 'webhook') fetchWebhookStatus();
    if (!(activeTab === 'monitor' && activeSub === 'database')) setConfirmCleanStep(false);
  }, [activeTab, activeSub]);

  // --- UTILITY: CUSTOM MODAL ---
  const showCustomDialog = (type, title, message) => type === 'confirm'
    ? (/xóa|vô hiệu hóa|bảo trì/i.test(`${title} ${message}`) ? appDanger(message, { title, confirmLabel: 'Xác nhận' }) : appConfirm(message, { title, confirmLabel: 'Xác nhận' }))
    : appAlert(message, { title });

  const loadCurrentUserData = async () => {
    setIsAuthLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (user) {
      setCurrentUserId(user.id || '');
      setCurrentUserEmail(user.email || '');
      setCurrentUserMeta(user.user_metadata || {});
      setCurrentUserAppMeta(user.app_metadata || {});
      setProfileName(user.user_metadata?.full_name || '');
    }
    setIsAuthLoading(false);
  };

  const fetchDbSize = async () => {
    try {
      const { data, error } = await supabase.rpc('get_db_size');
      if (!error && data !== null) {
        setDbUsage(prev => ({ ...prev, used: parseInt(data) }));
      }
    } catch (e) {
      console.warn("Chưa cài đặt RPC get_db_size trên Supabase.");
    }
  };

  const getDynamicPriorityOptions = () => {
    const options = filterConfigs.allowed_statuses.map(statusId => {
      const st = statusList.find(s => String(s.id) === String(statusId));
      return { id: `STATUS_${statusId}`, label: ` Ưu tiên: Đơn ${st ? st.name : 'Mã ' + statusId} (${statusId})` };
    });
    options.push({ id: 'DATE_ASC', label: ' Ưu tiên Thời gian: Đơn tạo cũ nhất xếp trước' });
    return options;
  };

  const fetchData = async () => {
    const { data: statuses } = await supabase.from('order_statuses').select('id,name').order('id');
    if (statuses) setStatusList(statuses);

    const { data: configs } = await supabase.from('system_configs').select('*');
    if (configs) {
      const configMap = {};
      configs.forEach(item => configMap[item.key] = item.value);
      setMaintenanceOn(configMap['maintenance_mode'] === 'true');
      setTetEnabled(configMap['tet_theme_enabled'] === 'true');
      setChristmasEnabled(configMap['christmas_theme_enabled'] === 'true');
      if (configMap['tet_date']) setTetDate(configMap['tet_date']);
      if (configMap['tet_year_label']) setTetYearLabel(configMap['tet_year_label']);
      if (configMap['tet_can_chi']) setTetCanChi(configMap['tet_can_chi']);
      if (configMap['urge_back_days']) setUrgeDays(configMap['urge_back_days']);
      if (configMap['netpost_avg_product_weight_kg']) setNetpostAvgProductWeight(configMap['netpost_avg_product_weight_kg']);
      
      // 2026-12-08: KHONG doc nhanh_secret_key tu system_configs nua —
      // secret sua tren web, luu vao bang system_secrets (RLS chi Owner),
      // khong hien thi o day. Chi nap App ID / Business ID (dinh danh).
      setApiConfigs(prev => ({
          ...prev,
          nhanh_app_id: configMap['nhanh_app_id'] || '',
          nhanh_business_id: configMap['nhanh_business_id'] || ''
      }));

      if (configMap['nhanh_token_updated_at']) {
        setNhanhTokenUpdatedAt(configMap['nhanh_token_updated_at']);
        const updatedDate = new Date(configMap['nhanh_token_updated_at']);
        const now = new Date();
        const diffTime = now - updatedDate;
        const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
        const remain = 365 - diffDays;
        setNhanhDaysLeft(remain);

        if (remain < 15 && !hasWarnedNhanh.current) {
          hasWarnedNhanh.current = true;
          setTimeout(() => {
            showCustomDialog('alert', '️ Cảnh báo kết nối Nhanh.vn', `Kết nối Nhanh.vn còn ${remain} ngày nữa hết hạn (Hạn mức 365 ngày). Vui lòng cập nhật Access Code mới để tránh gián đoạn hệ thống.`);
          }, 800);
        }
      }

      setSheetDailyUrl(configMap['sheet_daily_url'] || '');
      setSheetDailyGid(configMap['sheet_daily_gid'] || '0');
      setSheetPrintUrl(configMap['sheet_print_url'] || '');
      setSheetPrintGid(configMap['sheet_print_gid'] || '0');
      setSheetOrderedUrl(configMap['sheet_ordered_url'] || '');
      setSheetOrderedGid(configMap['sheet_ordered_gid'] || '0');
      setSheetOrderedLunaraUrl(configMap['sheet_ordered_lunara_url'] || '');
      setSheetOrderedLunaraGid(configMap['sheet_ordered_lunara_gid'] || '0');
      const parseSheetMap = (raw) => {
        try {
          const p = JSON.parse(raw || '');
          if (p && Array.isArray(p.code_chain) && p.code_chain.length > 0) {
            return { codeChain: p.code_chain.filter(c => c && (c.db === 'id' || c.db === 'carrier_code') && c.header).map(c => ({ db: c.db, header: String(c.header) })), dateHeader: String(p.date_header || 'Ngày') };
          }
        } catch {}
        return null;
      };
      setDailyMap(parseSheetMap(configMap['sheet_daily_map']));
      setPrintMap(parseSheetMap(configMap['sheet_print_map']));
      setDailyLastScan(configMap['sheet_daily_last_scan_at'] || '');
      setPrintLastScan(configMap['sheet_print_last_scan_at'] || '');
      setOrderedLastScan(configMap['sheet_ordered_last_scan_at'] || '');
      setOrderedLunaraLastScan(configMap['sheet_ordered_lunara_last_scan_at'] || '');

      let savedStatuses = ['54', '55', '56', '42', '40'];
      if (configMap['print_allowed_statuses']) savedStatuses = configMap['print_allowed_statuses'].split(',');
      setFilterConfigs({ allowed_statuses: savedStatuses });

      const dynamicOptions = [
        ...savedStatuses.map(id => {
            const st = statuses?.find(s => String(s.id) === String(id));
            return { id: `STATUS_${id}`, label: ` Ưu tiên: Đơn ${st ? st.name : id} (${id})` };
        }),
        { id: 'DATE_ASC', label: ' Ưu tiên Thời gian: Đơn tạo cũ nhất xếp trước' }
      ];

      if (configMap['print_priority_mode']) {
        const savedOrder = configMap['print_priority_mode'].split(',');
        const restored = savedOrder.map(id => dynamicOptions.find(p => p.id === id)).filter(Boolean);
        setPriorities(restored);
      }

      // Restore Notifications
      if (configMap['global_notification']) try { setGlobalNotif(JSON.parse(configMap['global_notification'])); } catch(e) {}
      if (configMap['global_banner']) try { setBannerNotif(JSON.parse(configMap['global_banner'])); } catch(e) {}
    }
  };

  const callUserManagementApi = async (payload) => {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`${projectUrl}/functions/v1/manage-users`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${session?.access_token}`,
        'apikey': anonKey
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Lỗi xử lý hệ thống');
    return data;
  };

  // Ghi dau thu hoi phien cho tai khoan bi xoa/doi quyen. Neu ghi that bai thi bo qua -
  // Layout van da ra bang kiem tra dinh ky (getUser that bai neu bi xoa, role moi neu bi doi quyen).
  const notifySessionRevoked = async (targetUserId) => {
    try {
      await supabase.from('system_configs').upsert({ key: sessionRevokedKey(targetUserId), value: new Date().toISOString() }, { onConflict: 'key' });
    } catch (e) { console.warn('Khong ghi duoc session_revoked:', e?.message); }
  };

  const fetchSystemUsers = async () => {
    setLoading(true); setUserMessage('');
    try {
      const data = await callUserManagementApi({ action: 'list' });
      setUsers(data.users || []);
    } catch (err) {
      setUserMessage(` Lỗi tải thành viên: ${err.message}`);
    } finally { setLoading(false); }
  };

  // --- CHI TIET USER / KICK / KHOA / NHAT KY (OWNER ONLY) ---
  const isUserBanned = (u) => u?.banned_until && new Date(u.banned_until).getTime() > Date.now();
  const ACTION_LABELS = { send: 'Gửi đơn', ecom_send: 'Gửi đơn sàn', edit: 'Sửa đơn', cancel: 'Hủy đơn', print: 'In đơn' };
  const RESULT_LABELS = { ok: 'Thành công', failed: 'Thất bại', existed: 'Đã gửi rồi', partial: 'Thành công một phần' };
  const isDeviceOnline = (lastSeen) => lastSeen && (Date.now() - new Date(lastSeen).getTime() <= 10 * 60 * 1000);
  const fmtLogDetail = (log) => {
    const d = log.details || {};
    // Dòng log gộp theo lô (từ 18/11/2026): chi tiết là tóm tắt cả lô.
    if ((log.action === 'send' || log.action === 'ecom_send') && typeof d.total_count === 'number') {
      return `Gửi ${d.total_count} đơn: ${d.ok_count ?? 0} thành công, ${d.fail_count ?? 0} lỗi`;
    }
    if (log.action === 'send') return d.carrier_code ? `Mã vận đơn: ${d.carrier_code}` : (d.message || '');
    if (log.action === 'edit') return d.fields ? `Đổi: ${(d.fields || []).join(', ')}` : '';
    if (log.action === 'cancel') return d.reason ? `Lý do: ${d.reason}` : (d.message || '');
    if (log.action === 'print') return d.print_size ? `Khổ: ${d.print_size}` : '';
    return d.message || '';
  };

  const fetchUserDetail = async (u) => {
    if (!canViewUserDetail(u)) { appToast(hierarchyLockTitle, 'error'); return; }
    setDetailUser(u); setDetailData(null); setDetailMsg(''); setDetailLoading(true);
    try {
      const data = await callUserManagementApi({ action: 'detail', userId: u.id });
      setDetailData(data);
    } catch (err) {
      setDetailMsg(`Lỗi tải chi tiết: ${err.message}`);
    } finally { setDetailLoading(false); }
  };

  const handleKickUser = async (u) => {
    if (!canAdministerUserTarget(u)) { appToast(hierarchyLockTitle, 'error'); return; }
    const ok = await showCustomDialog('confirm', 'Đá tài khoản ra khỏi hệ thống?', `${u.email} sẽ bị đăng xuất ngay trên mọi thiết bị đang mở app. Tài khoản vẫn đăng nhập lại được sau đó (muốn cấm hẳn thì dùng Khóa tài khoản).`);
    if (!ok) return;
    setActionLoadingId(u.id);
    try {
      await callUserManagementApi({ action: 'kick', userId: u.id });
      setDetailMsg('Đã đá tài khoản ra khỏi hệ thống.');
    } catch (err) {
      setDetailMsg(`Lỗi: ${err.message}`);
    } finally { setActionLoadingId(null); }
  };

  const handleBanUser = async (u, ban) => {
    if (!canAdministerUserTarget(u)) { appToast(hierarchyLockTitle, 'error'); return; }
    const ok = await showCustomDialog('confirm', ban ? 'Khóa tài khoản?' : 'Mở khóa tài khoản?', ban ? `${u.email} sẽ không đăng nhập được nữa cho đến khi quản trị cấp cao hơn mở khóa.` : `${u.email} sẽ đăng nhập lại được bình thường.`);
    if (!ok) return;
    setActionLoadingId(u.id);
    try {
      await callUserManagementApi({ action: ban ? 'ban' : 'unban', userId: u.id });
      setDetailMsg(ban ? 'Đã khóa tài khoản.' : 'Đã mở khóa tài khoản.');
      const data = await callUserManagementApi({ action: 'list' });
      setUsers(data.users || []);
      const refreshed = (data.users || []).find(x => x.id === u.id);
      if (refreshed) { setDetailUser(refreshed); fetchUserDetail(refreshed); }
    } catch (err) {
      setDetailMsg(`Lỗi: ${err.message}`);
    } finally { setActionLoadingId(null); }
  };

  const fetchActionLogs = async (page = 1) => {
    setLogsLoading(true);
    try {
      const data = await callUserManagementApi({
        action: 'action_logs',
        filterUserId: logFilterUser || undefined,
        filterAction: logFilterAction || undefined,
        filterOrderId: logFilterOrder || undefined,
        logLimit: 50,
        logOffset: (page - 1) * 50,
      });
      setLogs(data.logs || []); setLogsTotal(data.total || 0); setLogPage(page);
    } catch (err) {
      setUserMessage(`Lỗi tải nhật ký: ${err.message}`);
    } finally { setLogsLoading(false); }
  };

  // Cảnh báo webhook im lặng: giờ làm việc (7h-22h VN) mà quá 30 phút
  // không có sự kiện mới vào hộp thư.
  const webhookSilence = (() => {
    const latest = webhookData?.recent?.[0]?.received_at;
    if (!latest) return null;
    const minutes = Math.floor((Date.now() - new Date(latest).getTime()) / 60000);
    const vnHour = new Date(Date.now() + 7 * 3600 * 1000).getUTCHours();
    if (minutes <= 30 || vnHour < 7 || vnHour >= 22) return null;
    return { minutes, latest };
  })();

  const fetchWebhookStatus = async () => {
    setWebhookLoading(true);
    try {
      const data = await callUserManagementApi({ action: 'webhook_status' });
      setWebhookData(data);
    } catch (err) {
      // Không có quyền xem thì lặng lẽ bỏ qua (tab cũng bị ẩn).
      setWebhookData(null);
    } finally { setWebhookLoading(false); }
  };

  const retryWebhook = async (webhookId) => {
    try {
      await callUserManagementApi({ action: 'webhook_retry', webhookId: webhookId || undefined });
      await fetchWebhookStatus();
    } catch (err) {
      setUserMessage(`Lỗi thử lại webhook: ${err.message}`);
    }
  };

  const handleUpdateProfile = async (e) => {
    e.preventDefault();
    if (!profileName.trim()) { setProfileMessage(' Tên hiển thị không được để trống.'); return; }
    setProfileLoading(true);
    try {
      const updates = { data: { full_name: profileName } };
      if (profilePassword) {
        if (!currentPassword) throw new Error('Vui lòng nhập mật khẩu hiện tại để được phép đổi mật khẩu mới.');
        if (profilePassword.length < 6) throw new Error('Mật khẩu mới phải có ít nhất 6 ký tự.');
        const { error: verifyError } = await supabase.auth.signInWithPassword({ email: currentUserEmail, password: currentPassword });
        if (verifyError) throw new Error('Mật khẩu hiện tại không chính xác!');
        updates.password = profilePassword;
      }
      const { error } = await supabase.auth.updateUser(updates);
      if (error) throw error;
      setProfileMessage(' Đã cập nhật hồ sơ cá nhân thành công!');
      setProfilePassword(''); setCurrentPassword('');
      await loadCurrentUserData();
    } catch (err) { setProfileMessage(` Lỗi: ${err.message}`); } finally { setProfileLoading(false); }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    if (!userForm.email || !userForm.fullName) { 
      await showCustomDialog('alert', 'Thiếu thông tin', 'Vui lòng điền họ tên và email tài khoản!');
      return; 
    }
    setLoading(true); setUserMessage('');
    try {
      await callUserManagementApi({ action: 'invite', ...userForm });
      setUserMessage(` Đã gửi email mời tới ${userForm.email}. Nhân viên bấm link trong email để đặt mật khẩu lần đầu.`);
      setUserForm({ email: '', fullName: '', role: 'user' });
      await fetchSystemUsers();
    } catch (err) { setUserMessage(` Lỗi gửi lời mời: ${err.message}`); } finally { setLoading(false); }
  };

  const handleResendInvite = async (targetUser) => {
    if (!canResendUserInvite(targetUser)) { appToast(hierarchyLockTitle, 'error'); return; }
    setActionLoadingId(targetUser.id); setUserMessage('');
    try {
      await callUserManagementApi({ action: 'resend_invite', userId: targetUser.id });
      setUserMessage(` Đã gửi lại email đặt mật khẩu tới ${targetUser.email}.`);
    } catch (err) { setUserMessage(` Lỗi gửi lại lời mời: ${err.message}`); }
    finally { setActionLoadingId(null); }
  };

  const handleOpenEditModal = (targetUser) => {
    if (!canEditUserTarget(targetUser)) { appToast(hierarchyLockTitle, 'error'); return; }
    setEditingUser(targetUser);
    setEditForm({ fullName: targetUser.user_metadata?.full_name || '', role: getUserRole(targetUser) });
    setEditAvatarUrl(targetUser.user_metadata?.avatar_url || null);
    setEditAvatarBlob(null);
    setEditAvatarRemoved(false);
  };

  const handleSaveEditedInfo = async (e) => {
    e.preventDefault();
    if (!editForm.fullName.trim()) { 
      await showCustomDialog('alert', 'Cảnh báo', 'Họ và tên không được để trống!');
      return; 
    }
    if (!canEditUserTarget(editingUser)) {
      await showCustomDialog('alert', 'Không có quyền', hierarchyLockTitle);
      return;
    }
    setLoading(true);
    try {
      let avatarUrl;
      let removeAvatar;
      if (editAvatarRemoved) {
        removeAvatar = true;
      } else if (editAvatarBlob) {
        // Không ghi trực tiếp vào thư mục Storage của người khác. Edge
        // kiểm quyền/cấp bậc rồi cấp signed URL đúng path avatar target.
        const signed = await callUserManagementApi({ action: 'avatar_upload_url', userId: editingUser.id });
        const { error: uploadError } = await supabase.storage
          .from('avatars')
          .uploadToSignedUrl(signed.path, signed.token, editAvatarBlob, { upsert: true, contentType: 'image/jpeg' });
        if (uploadError) throw uploadError;
        avatarUrl = `${signed.publicUrl}?v=${Date.now()}`;
      }
      // Chi doi ten + anh. Vai tro/quyen KHONG doi o day nua: edge
      // update_info da cam role (400 neu gui role/is_owner); doi vai tro
      // chi qua muc "Phan quyen tai khoan" (action set_role_permissions).
      await callUserManagementApi({ action: 'update_info', userId: editingUser.id, fullName: editForm.fullName, avatarUrl, removeAvatar });
      setUserMessage(` Đã cập nhật thông tin thành công.`);
      setEditingUser(null); await fetchSystemUsers();
    } catch (err) { 
      await showCustomDialog('alert', 'Lỗi thao tác', ` Lỗi lưu thông tin: ${err.message}`);
    } finally { setLoading(false); }
  };

  // --- PHAN QUYEN TAI KHOAN (chi Owner) ---
  // Doi vai tro + quyen le cua 1 user qua edge manage-users action
  // 'set_role_permissions'. Khong bao gio cap 'owner' qua duong nay (edge
  // chan); Owner duy nhat la contact.hotavinh@gmail.com. Sau khi luu,
  // edge tu ghi session_revoked de user doi phai dang nhap lai.
  const handlePermTargetChange = (userId) => {
    setPermTargetId(userId);
    setPermMsg('');
    const target = users.find((u) => u.id === userId);
    if (target) {
      setPermRole(getUserRole(target));
      setPermGrants(getExtraGrants(target));
      setPermRevoked(getRevokedPermissions(target));
    } else {
      setPermRole('user');
      setPermGrants([]);
      setPermRevoked([]);
    }
  };

  const handlePermGrantToggle = (permId) => {
    setPermGrants((prev) => (prev.includes(permId) ? prev.filter((p) => p !== permId) : [...prev, permId]));
  };

  // Toggle chung cho moi checkbox quyen: quyen trong goi vai tro thi
  // bat/tat "quyen bi tat" (revoked — tat thang cap); quyen ngoai goi
  // thi bat/tat quyen le (grants). Doi vai tro khong loc permRevoked —
  // quyen da tat gan theo tai khoan, doi vai tro van giu.
  const handlePermToggle = (permId) => {
    const inPackage = (ROLE_PACKAGES[permRole] || []).includes(permId);
    if (inPackage) {
      setPermRevoked((prev) => (prev.includes(permId) ? prev.filter((p) => p !== permId) : [...prev, permId]));
    } else {
      handlePermGrantToggle(permId);
    }
  };

  const handleSavePerms = async () => {
    const target = users.find((u) => u.id === permTargetId);
    if (!target) { setPermMsg('Chưa chọn tài khoản cần phân quyền.'); return; }
    if (isOwnerUser(target)) { setPermMsg('Không đổi quyền của tài khoản Owner qua mục này.'); return; }
    setPermSaving(true); setPermMsg('');
    try {
      await callUserManagementApi({ action: 'set_role_permissions', userId: target.id, role: permRole, permissions: permGrants, revoked_permissions: permRevoked });
      setPermMsg(` Đã lưu phân quyền cho [${target.email}]. Tài khoản này sẽ phải đăng nhập lại.`);
      await fetchSystemUsers();
    } catch (err) {
      setPermMsg(` Lỗi lưu phân quyền: ${err.message}`);
    } finally { setPermSaving(false); }
  };

  const handleCopyPerms = async () => {
    const src = users.find((u) => u.id === copySrcId);
    const dst = users.find((u) => u.id === copyDstId);
    if (!src || !dst) { setCopyMsg('Lỗi: chưa chọn đủ tài khoản nguồn và đích.'); return; }
    if (src.id === dst.id) { setCopyMsg('Lỗi: không sao chép quyền cho chính tài khoản đó.'); return; }
    if (isOwnerUser(src) || isOwnerUser(dst)) { setCopyMsg('Lỗi: không sao chép quyền từ hoặc sang tài khoản Owner.'); return; }
    if (!(await appConfirm(`Sao chép quyền từ ${src.email} sang ${dst.email}? Quyền lẻ và quyền bị tắt của ${dst.email} sẽ bị ghi đè toàn bộ, vai trò ${roleLabel(getUserRole(dst))} giữ nguyên. Tài khoản đích sẽ phải đăng nhập lại.`))) return;
    setCopySaving(true); setCopyMsg('');
    try {
      await callUserManagementApi({ action: 'copy_permissions', sourceUserId: src.id, targetUserId: dst.id });
      setCopyMsg(`Đã sao chép quyền từ [${src.email}] sang [${dst.email}]. Tài khoản đích sẽ phải đăng nhập lại.`);
      await fetchSystemUsers();
    } catch (err) {
      setCopyMsg(`Lỗi sao chép quyền: ${err.message}`);
    } finally { setCopySaving(false); }
  };

  const handleDeleteUser = async (targetUser) => {
    if (!canAdministerUserTarget(targetUser)) {
      await showCustomDialog('alert', 'Từ chối', hierarchyLockTitle);
      return;
    }
    const confirmed = await showCustomDialog('confirm', 'Xác nhận vô hiệu hóa', ` XÓA VĨNH VIỄN tài khoản [${targetUser.user_metadata?.full_name || targetUser.email}]? Dữ liệu không thể phục hồi.`);
    if (!confirmed) return;

    setActionLoadingId(targetUser.id);
    try {
      await callUserManagementApi({ action: 'delete', userId: targetUser.id });
      await notifySessionRevoked(targetUser.id);
      setUserMessage(` Đã xóa sổ tài khoản khỏi hệ thống.`);
      await fetchSystemUsers();
    } catch (err) { setUserMessage(` Không thể xóa: ${err.message}`); } finally { setActionLoadingId(null); }
  };

  const handleApiChange = (e) => setApiConfigs({ ...apiConfigs, [e.target.name]: e.target.value });

  const handleRegenVerifyCode = () => {
    const vc = makeVerifyCode();
    try { localStorage.setItem('nhanh_verify_code', vc); } catch (e) {}
    setApiConfigs(prev => ({ ...prev, nhanh_verify_code: vc }));
  };

  // Link cấp quyền đã ghép sẵn App ID + mã verify + returnLink cố định
  // (đổi App ID hay bấm "Tạo mã mới" là link tự đổi theo).
  const nhanhAuthLink = buildNhanhAuthLink(apiConfigs.nhanh_app_id, apiConfigs.nhanh_verify_code);
  const isAuthLinkReady = Boolean(apiConfigs.nhanh_app_id && apiConfigs.nhanh_verify_code);

  const handleCopyAuthLink = async () => {
    if (!isAuthLinkReady) return;
    try {
      await navigator.clipboard.writeText(nhanhAuthLink);
      setAuthLinkCopied(true);
      setTimeout(() => setAuthLinkCopied(false), 3000);
    } catch (e) { /* trình duyệt chặn copy thì người dùng tự bôi đen link */ }
  };
  
  const handleSaveApi = async (e) => {
    e.preventDefault();
    setApiLoading(true); setApiMessage('');
    try {
      const { data, error } = await supabase.functions.invoke('nhanh-auth', { body: { ...apiConfigs, access_code: apiConfigs.nhanh_access_code } });
      if (error || data?.error) throw new Error(error?.message || data?.error);
      
      const nowIso = new Date().toISOString();
      await supabase.from('system_configs').upsert([
        { key: 'nhanh_token_updated_at', value: nowIso }
      ], { onConflict: 'key' });

      setApiMessage(' Đã đổi Token thành công!');
      const freshVc = makeVerifyCode();
      try { localStorage.setItem('nhanh_verify_code', freshVc); } catch (e) {}
      setApiConfigs(prev => ({ ...prev, nhanh_access_code: '', nhanh_verify_code: freshVc }));
      setNhanhDaysLeft(365);
    } catch (error) { setApiMessage(' Lỗi: ' + error.message); } finally { setApiLoading(false); }
  };

  // 2026-12-08: ma verify webhook sua tren web, luu vao bang
  // system_secrets (RLS chi Owner) — khong luu/xoa o day nua. Edge
  // nhanh-webhook doc ma tu bang truoc, Edge Secret chi la du phong;
  // fail closed khi chua cai o ca 2 cho.

  const handleStatusToggle = (statusId) => {
    const idStr = String(statusId);
    setFilterConfigs(prev => {
      const current = prev.allowed_statuses;
      if (current.includes(idStr)) {
        setPriorities(priorities.filter(p => p.id !== `STATUS_${idStr}`));
        return { allowed_statuses: current.filter(id => id !== idStr) }; 
      } else {
        return { allowed_statuses: [...current, idStr] }; 
      }
    });
  };

  const handleDragStart = (e, index) => e.dataTransfer.setData('dragIndex', index);
  const handleDrop = (e, dropIndex) => {
    const dragIndex = Number(e.dataTransfer.getData('dragIndex'));
    const newPriorities = [...priorities];
    const [draggedItem] = newPriorities.splice(dragIndex, 1);
    newPriorities.splice(dropIndex, 0, draggedItem);
    setPriorities(newPriorities);
  };

  const handleRemovePriority = (idToRemove) => setPriorities(priorities.filter(p => p.id !== idToRemove));

  const handleAddPriority = () => {
    if (!selectedNewPriority) return;
    const dynamicOptions = getDynamicPriorityOptions();
    const ruleToAdd = dynamicOptions.find(p => p.id === selectedNewPriority);
    if (ruleToAdd && !priorities.some(p => p.id === ruleToAdd.id)) setPriorities([...priorities, ruleToAdd]);
    setSelectedNewPriority('');
  };

  const handleSaveFilter = async (e) => {
    e.preventDefault();
    setFilterLoading(true); setFilterMessage('');
    try {
      const updates = [
        { key: 'print_allowed_statuses', value: filterConfigs.allowed_statuses.join(',') },
        { key: 'print_priority_mode', value: priorities.map(p => p.id).join(',') }
      ];
      await supabase.from('system_configs').upsert(updates, { onConflict: 'key' });
      setFilterMessage(' Đã lưu cấu hình Lọc & Ưu tiên!');
    } catch (error) { setFilterMessage(' Lỗi: ' + error.message); } finally { setFilterLoading(false); }
  };

  const handleSyncOrdersData = async () => {
    setIsSyncingOrder(true); setSyncOrderStatus('idle'); setSyncOrderMessage(`Đang kéo dữ liệu Đơn hàng ${syncDays} ngày qua...`);
    try {
      // Batch 4: gui JWT cua user (edge sync-nhanh doi sync.trigger) —
      // anon key se 401 sau deploy. Mau giong handleTriggerSyncSheets.
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${projectUrl}/functions/v1/sync-nhanh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token || ''}`, 'apikey': anonKey },
        body: JSON.stringify({ daysToSync: Number(syncDays) })
      });
      const textData = await res.text();
      let data;
      try { data = JSON.parse(textData); } catch(e) { throw new Error(`Máy chủ sập: ${textData}`); }
      if (!res.ok) throw new Error(`[Lỗi Server] ${data.error || data.message || textData}`);
      if (data && data.success) {
        setSyncOrderStatus('success'); setSyncOrderMessage(` Đồng bộ thành công ${data.totalSynced} đơn hàng.`);
      } else { throw new Error(data?.error || 'Lỗi logic Edge Function'); }
    } catch (err) { setSyncOrderStatus('error'); setSyncOrderMessage(` ${err.message}`); } finally { setIsSyncingOrder(false); }
  };

  const handleSyncInventoryOnly = async () => {
    setIsSyncingInventory(true); setSyncInventoryStatus('idle'); setSyncProductMessage(`Đang kéo Tồn Kho...`);
    try {
      // Batch 4: gui JWT cua user (edge sync-products doi inventory.sync).
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${projectUrl}/functions/v1/sync-products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token || ''}`, 'apikey': anonKey },
        body: JSON.stringify({ mode: 'inventory' }) 
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi server');
      setSyncInventoryStatus('success'); setSyncProductMessage(`️ Cập nhật Tồn Kho thành công cho ${data.totalSynced} sản phẩm.`);
    } catch (err) { setSyncInventoryStatus('error'); setSyncProductMessage(` ${err.message}`); } finally { setIsSyncingInventory(false); }
  };

  const handleSyncMasterData = async () => {
    const confirmed = await showCustomDialog('confirm', 'Tải danh mục Sản phẩm', "Quá trình cào Master Data (Tên, Mã Vạch) sẽ mất nhiều thời gian. Xác nhận tiến hành chạy?");
    if (!confirmed) return;
    
    setIsSyncingMaster(true); setSyncMasterStatus('idle'); setSyncProductMessage(`Đang cào Master Data...`);
    try {
      // Batch 4: gui JWT cua user (edge sync-products doi inventory.sync).
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch(`${projectUrl}/functions/v1/sync-products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token || ''}`, 'apikey': anonKey },
        body: JSON.stringify({ mode: 'master' }) 
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Lỗi server');
      setSyncMasterStatus('success'); setSyncProductMessage(` Đã làm mới toàn bộ ${data.totalSynced} sản phẩm.`);
    } catch (err) { setSyncMasterStatus('error'); setSyncProductMessage(` ${err.message}`); } finally { setIsSyncingMaster(false); }
  };

  const handleSaveConfig = async () => {
    setSyncLoading(true); setSheetMessage('');
    try {
      const mapToValue = (m) => m ? JSON.stringify({ code_chain: m.codeChain, date_header: m.dateHeader }) : '';
      const updates = [
        { key: 'sheet_daily_url', value: sheetDailyUrl }, { key: 'sheet_daily_gid', value: sheetDailyGid },
        { key: 'sheet_print_url', value: sheetPrintUrl }, { key: 'sheet_print_gid', value: sheetPrintGid },
        { key: 'sheet_ordered_url', value: sheetOrderedUrl }, { key: 'sheet_ordered_gid', value: sheetOrderedGid },
        { key: 'sheet_ordered_lunara_url', value: sheetOrderedLunaraUrl }, { key: 'sheet_ordered_lunara_gid', value: sheetOrderedLunaraGid },
        { key: 'sheet_daily_map', value: mapToValue(dailyMap) },
        { key: 'sheet_print_map', value: mapToValue(printMap) }
      ];
      const { error } = await supabase.from('system_configs').upsert(updates, { onConflict: 'key' });
      if (error) throw error;
      setSheetMessage('Đã lưu cấu hình liên kết và cấu hình cột thành công!');
    } catch (err) { setSheetMessage('Lỗi lưu cấu hình: ' + err.message); } finally { setSyncLoading(false); }
  };

  const handleTriggerSyncSheets = async (type) => {
    const isDaily = type === 'daily';
    const setLoading = isDaily ? setSyncDailyLoading : setSyncPrintLoading;
    const setScanMessage = isDaily ? setDailyScanMessage : setPrintScanMessage;
    const setSummary = isDaily ? setDailySummary : setPrintSummary;
    setLoading(true); setScanMessage(''); setSummary(null);
    if (!isDaily) setPrintMissing([]);
    if (isDaily) setDailyMissing([]);
    try {
        // Gửi kèm JWT của người đang đăng nhập để backend biết có phải
        // owner/super_admin không — chỉ khi đó backend mới trả danh sách
        // mã không tìm thấy. Không có token thì quét vẫn chạy, chỉ có số lượng.
        const { data: { session } } = await supabase.auth.getSession();
        const headers = { 'Content-Type': 'application/json' };
        if (session?.access_token) headers['Authorization'] = `Bearer ${session.access_token}`;
        const res = await fetch(`${projectUrl}/functions/v1/sync-sheets`, { method: 'POST', headers, body: JSON.stringify({ type }) });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || 'Lỗi server');
        const summary = data.debug?.[isDaily ? 'daily_sheet' : 'print_sheet'] || {};
        setSummary(summary);
        if (summary.error) {
          setScanMessage('Thất bại: ' + summary.error);
        } else if (summary.skipped) {
          setScanMessage(summary.reason || 'Chưa cấu hình sheet này.');
        } else {
          setScanMessage(`Đã quét xong: ${summary.total_rows_parsed ?? 0} dòng, khớp ${summary.matched ?? 0} đơn, cập nhật ${summary.final_unique_updated ?? 0} đơn.`);
          if (!isDaily && Array.isArray(summary.missing)) setPrintMissing(summary.missing);
          if (isDaily && Array.isArray(summary.missing)) setDailyMissing(summary.missing);
          if (isDaily) setDailyLastScan(new Date().toISOString()); else setPrintLastScan(new Date().toISOString());
        }
    } catch (err) { setScanMessage('Lỗi kết nối: ' + err.message); }
    setLoading(false);
  };

  const downloadPrintMissingCsv = () => {
    if (!printMissing.length) return;
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Dòng sheet', 'Mã gốc', 'Mã chuẩn hóa', 'Ngày trong sheet', 'Đã thử (theo thứ tự)']];
    printMissing.forEach(m => {
      rows.push([
        m.sheet_row,
        (m.codes || []).map(c => `${c.header}: ${c.raw}`).join(' | '),
        (m.codes || []).map(c => c.cleaned).filter(Boolean).join(' | '),
        m.date_raw || '',
        (m.codes || []).map(c => c.db === 'id' ? 'ID đơn' : 'Mã vận đơn').join(' -> ')
      ]);
    });
    const csv = '﻿' + rows.map(r => r.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `don-in-thieu-db-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  const downloadDailyMissingCsv = () => {
    if (!dailyMissing.length) return;
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Dòng sheet', 'Mã gốc', 'Mã chuẩn hóa', 'Ngày trong sheet', 'Đã thử (theo thứ tự)']];
    dailyMissing.forEach(m => {
      rows.push([
        m.sheet_row,
        (m.codes || []).map(c => `${c.header}: ${c.raw}`).join(' | '),
        (m.codes || []).map(c => c.cleaned).filter(Boolean).join(' | '),
        m.date_raw || '',
        (m.codes || []).map(c => c.db === 'id' ? 'ID đơn' : 'Mã vận đơn').join(' -> ')
      ]);
    });
    const csv = '﻿' + rows.map(r => r.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `don-di-thieu-db-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  // --- Cấu hình cột quét sheet (hàm trả về JSX, không phải component riêng
  // để tránh mất focus khi gõ) ---
  const defaultSheetMap = () => ({ codeChain: [{ db: 'id', header: '' }, { db: 'carrier_code', header: '' }], dateHeader: 'Ngày' });
  const renderSheetMapEditor = (kind, map, setMap) => {
    if (!map) {
      return (
        <div className="mt-4 bg-white p-4 rounded-xl border border-slate-200">
          <p className="text-sm text-slate-600 font-medium">Chưa cấu hình cột riêng. Hệ thống đang quét theo cách cũ: mã lấy từ cột “Mã vận đơn” / “Mã đơn hàng” / “Mã đơn” (cột nào có trước), ngày lấy từ cột “Ngày”, tìm theo mã vận đơn trước rồi tới ID đơn.</p>
          <button onClick={() => setMap(defaultSheetMap())} className="mt-3 px-4 py-2 bg-slate-100 text-slate-700 hover:bg-slate-200 text-sm font-bold rounded-lg transition-colors cursor-pointer">Tạo cấu hình cột riêng</button>
        </div>
      );
    }
    return (
      <div className="mt-4 bg-white p-4 rounded-xl border border-slate-200 space-y-3">
        <p className="text-sm font-bold text-slate-700">Cấu hình cột quét — tiêu đề luôn ở hàng 1, dữ liệu từ hàng 2 trở đi. Thứ tự trên xuống là thứ tự thử: cột trên không tìm thấy đơn thì thử cột dưới.</p>
        {map.codeChain.map((row, idx) => (
          <div key={idx} className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
            <span className="text-xs font-bold text-slate-500 whitespace-nowrap w-28">Mã đối chiếu {idx + 1}</span>
            <select value={row.db} onChange={e => setMap({ ...map, codeChain: map.codeChain.map((r, i) => i === idx ? { ...r, db: e.target.value } : r) })} className="text-sm border border-slate-200 rounded-lg px-3 py-2 bg-white font-medium">
              <option value="id">ID đơn (orders.id)</option>
              <option value="carrier_code">Mã vận đơn (carrier_code)</option>
            </select>
            <input type="text" value={row.header} onChange={e => setMap({ ...map, codeChain: map.codeChain.map((r, i) => i === idx ? { ...r, header: e.target.value } : r) })} placeholder="Tiêu đề cột trong sheet, ví dụ: ID đơn" className="flex-1 text-sm border border-slate-200 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium" />
            <button onClick={() => setMap({ ...map, codeChain: map.codeChain.filter((_, i) => i !== idx) })} disabled={map.codeChain.length <= 1} className="px-3 py-2 text-sm font-bold text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-40 cursor-pointer">Xóa</button>
          </div>
        ))}
        <button onClick={() => setMap({ ...map, codeChain: [...map.codeChain, { db: 'carrier_code', header: '' }] })} className="px-4 py-2 bg-slate-100 text-slate-700 hover:bg-slate-200 text-sm font-bold rounded-lg transition-colors cursor-pointer">Thêm cột đối chiếu</button>
        <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
          <span className="text-xs font-bold text-slate-500 whitespace-nowrap w-28">Cột ngày</span>
          <input type="text" value={map.dateHeader} onChange={e => setMap({ ...map, dateHeader: e.target.value })} placeholder="Tiêu đề cột ngày, ví dụ: Ngày" className="flex-1 text-sm border border-slate-200 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium" />
          <span className="text-xs text-slate-500 font-medium">{kind === 'daily' ? 'Gán vào ngày đi đơn (carrier_date).' : 'Gán vào ngày in (printed_at).'}</span>
        </div>
        <div className="flex justify-end">
          <button onClick={() => setMap(null)} className="px-4 py-2 text-sm font-bold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer">Quay về cách quét cũ (chưa lưu)</button>
        </div>
        <p className="text-xs text-slate-500 font-medium">Nhớ bấm “Lưu cấu hình liên kết” bên dưới để áp dụng. Quét trước khi lưu vẫn dùng cấu hình cũ.</p>
      </div>
    );
  };

  const handleSyncReturns = async () => {
    if (syncReturnsFrom && syncReturnsTo && syncReturnsFrom > syncReturnsTo) {
      setSyncReturnsMessage({ text: 'Từ ngày phải trước Đến ngày.', type: 'error' });
      return;
    }
    setIsSyncingReturns(true);
    const platforms = [{ id: 8195, name: 'Shopee' }, { id: 8855, name: 'TikTok' }, { id: 8142, name: 'Lazada' }];
    let total = 0; let hasError = false;
    // Batch 4: gui JWT cua user (edge sync-ecom-returns doi sync.trigger
    // neu khong co x-cron-secret) — lay 1 lan truoc vong lap.
    const { data: { session: syncReturnsSession } } = await supabase.auth.getSession();
    const syncReturnsToken = syncReturnsSession?.access_token || '';

    try {
      for (const platform of platforms) {
        let currentPage = 1; let hasMoreData = true;
        while (hasMoreData) {
            setSyncReturnsMessage({ text: `Đang cào dữ liệu ${platform.name} (Trang ${currentPage})... Đã kéo: ${total} đơn`, type: 'processing' });
            const res = await fetch(`${projectUrl}/functions/v1/sync-ecom-returns`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${syncReturnsToken}`, 'apikey': anonKey },
                body: JSON.stringify({ platformId: platform.id, page: currentPage, fromDate: syncReturnsFrom || undefined, toDate: syncReturnsTo || undefined }) 
            });
            const textData = await res.text();
            let data;
            try { data = JSON.parse(textData); } catch(e) { throw new Error(`Máy chủ bị sập ở sàn ${platform.name} trang ${currentPage}`); }
            if (!res.ok) { hasError = true; break; }
            
            total += (data.syncedCount || 0);
            if (data.hasMoreData) currentPage = data.nextPage; else hasMoreData = false;
        }
      }
      if (hasError) setSyncReturnsMessage({ text: `️ Đã cào được ${total} đơn, nhưng bị gián đoạn ở một vài trang.`, type: 'error' });
      else setSyncReturnsMessage({ text: ` Hoàn tất! Đã đồng bộ an toàn ${total} đơn trả hàng từ 3 sàn.`, type: 'success' });
    } catch (err) { setSyncReturnsMessage({ text: ` Lỗi hệ thống: ${err.message}`, type: 'error' }); } finally { setIsSyncingReturns(false); }
  };

  // --- BAO TRI (404): chi Owner moi duoc bat/tat ---
  const handleToggleMaintenance = async () => {
    if (!canToggleMaintenance) {
      setMaintenanceMessage('Bạn không có quyền bật/tắt bảo trì (cần quyền maintenance.toggle).');
      return;
    }
    const turningOn = !maintenanceOn;
    if (turningOn) {
      const ok = await showCustomDialog('confirm', 'Bật chế độ bảo trì?', 'Khi bật, tất cả mọi người trừ Owner sẽ chỉ thấy màn hình xám 404 Not Found, kể cả trang đăng nhập. Owner vẫn vào được để tắt lại. Ông có chắc muốn bật không?');
      if (!ok) return;
    }
    setMaintenanceLoading(true);
    setMaintenanceMessage('');
    try {
      await setMaintenanceMode(turningOn);
      setMaintenanceOn(turningOn);
      setMaintenanceMessage(turningOn ? 'Đã bật bảo trì: mọi người khác đang thấy trang 404.' : 'Đã tắt bảo trì: web đã mở lại bình thường.');
    } catch (err) {
      setMaintenanceMessage('Lỗi: ' + (err.message || err));
    } finally {
      setMaintenanceLoading(false);
    }
  };

  const handleToggleTet = async (next) => {
    if (!hasPermission(permUser, 'admin.themes')) {
      setTetMessage('Bạn không có quyền bật/tắt giao diện Tết (cần quyền admin.themes).');
      return;
    }
    setTetLoading(true);
    setTetMessage('');
    try {
      const { error } = await supabase.from('system_configs').upsert(
        { key: 'tet_theme_enabled', value: String(next) },
        { onConflict: 'key' }
      );
      if (error) throw error;
      setTetEnabled(next);
      setTetMessage(next
        ? 'Đã bật giao diện Tết: toàn bộ app khoác áo Tết Hoàng Gia, có đếm ngược và hoa mai rơi.'
        : 'Đã tắt giao diện Tết: app trở về giao diện thường.');
    } catch (err) {
      setTetMessage('Lỗi: ' + (err.message || err));
    } finally {
      setTetLoading(false);
    }
  };

  const handleToggleChristmas = async (next) => {
    if (!hasPermission(permUser, 'admin.themes')) {
      setChristmasMessage('Bạn không có quyền bật/tắt giao diện Giáng sinh (cần quyền admin.themes).');
      return;
    }
    setChristmasLoading(true);
    setChristmasMessage('');
    try {
      const { error } = await supabase.from('system_configs').upsert(
        { key: 'christmas_theme_enabled', value: String(next) },
        { onConflict: 'key' }
      );
      if (error) throw error;
      setChristmasEnabled(next);
      setChristmasMessage(next
        ? 'Đã bật giao diện Giáng sinh: tuyết rơi, mũ Noel, banner Merry Christmas, đếm ngược tới 25/12 và công tắc nhạc ở ngay dưới đây.'
        : 'Đã tắt giao diện Giáng sinh: app trở về giao diện thường.');
    } catch (err) {
      setChristmasMessage('Lỗi: ' + (err.message || err));
    } finally {
      setChristmasLoading(false);
    }
  };

  // Bật/tắt nhạc nền Giáng sinh ngay trên trình duyệt này: ghi lựa chọn
  // rồi phát sự kiện cho component ChristmasMusic (giữ <audio>) phát/dừng.
  const handleToggleChristmasMusic = () => {
    const next = !christmasMusicOn;
    setChristmasMusicOn(next);
    try { localStorage.setItem(CHRISTMAS_MUSIC_KEY, next ? '1' : '0'); } catch {}
    window.dispatchEvent(new CustomEvent(CHRISTMAS_MUSIC_EVENT, { detail: { on: next } }));
  };

  // Lưu cài đặt Tết (ngày mùng 1 / năm / can chi): đếm ngược + nhãn Tết
  // trên toàn app đổi ngay theo realtime, không cần F5, không cần sửa code.
  const loadTotpStatus = async () => {
    try {
      const { data, error } = await supabase.functions.invoke('maintenance-recovery', { body: { action: 'status' } });
      if (error) throw error;
      setTotpConfigured(data?.configured === true);
    } catch {
      setTotpConfigured(false);
    }
  };

  const loadZaloStatus = async () => {
    try {
      const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'status' } });
      if (error) throw error;
      setZaloStatus(data); if (data?.settings) setBotCfg(data.settings);
      if (data?.personalChannel) { setPcUserMapText(JSON.stringify(data.personalChannel.userMap || {}, null, 2)); setPcGroupMapText(JSON.stringify(data.personalChannel.groupMap || {}, null, 2)); setPcMode(data.personalChannel.mode === 'personal' ? 'personal' : 'official'); }
    } catch { setZaloStatus({ tokenConfigured: false, groupConfigured: false }); }
  };
  const handleSetBlock = async (zaloId, blocked, name) => {
    const label = name ? `${name} (${zaloId})` : String(zaloId);
    if (!(await appConfirm(blocked ? `Block ${label}? Bot sẽ không trả lời người này nữa.` : `Bỏ block ${label}? Bot sẽ trả lời người này trở lại.`))) return;
    setZaloBusy(true);
    try {
      const data = await botInvoke({ action: 'set_block', zaloId: String(zaloId), blocked });
      setBlockedLocal((prev) => { const n = new Set(prev); if (blocked) n.add(String(zaloId)); else n.delete(String(zaloId)); return n; });
      setBlockManualId('');
      setZaloMsg(data?.message || (blocked ? `Đã block ${label}.` : `Đã bỏ block ${label}.`));
      loadZaloStatus();
    } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); }
    finally { setZaloBusy(false); }
  };
  const saveBotCfg = async (patch, msg) => { const next = { ...(botCfg || {}), ...patch }; setBotCfg(next); setZaloBusy(true); try { const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_bot_settings', settings: next } }); if (error) throw error; if (data?.settings) setBotCfg(data.settings); setZaloMsg(msg || 'Đã lưu cài đặt bot.'); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } };
  const handleSaveImageDb = async () => {
    const imageDbUrl = String(botCfg?.imageDbUrl || '').trim().replace(/\/+$/, '');
    if (!imageDbUrl) { setImageDbStatus('Dán URL project Supabase ảnh sản phẩm vào ô trước đã.'); return; }
    setImageDbBusy(true); setImageDbStatus('Đang lưu cấu hình...');
    try {
      await saveBotCfg({ imageDbUrl }, 'Đã lưu URL database ảnh sản phẩm.');
      if (imageDbKey.trim()) {
        const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_image_db_key', imageDbKey: imageDbKey.trim(), key: imageDbKey.trim() } });
        if (error) throw error;
        if (data?.success === false) throw new Error(data?.message || 'Lưu khóa không thành công');
        setImageDbKey('');
        setImageDbStatus(data?.message || 'Đã lưu cấu hình và khóa database ảnh sản phẩm.');
        loadZaloStatus();
      } else {
        setImageDbStatus('Đã lưu URL. Chưa nhập khóa mới nên giữ nguyên khóa đã cài trước đó (nếu có).');
      }
    } catch (err) { setImageDbStatus('Lỗi: ' + (err.message || err)); }
    finally { setImageDbBusy(false); }
  };
  const handleSyncProductImages = async () => {
    setImageDbBusy(true); setImageDbStatus('Đang đồng bộ ảnh sản phẩm từ Nhanh, chờ một lúc...');
    try {
      const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'sync_product_images' } });
      if (error) throw error;
      if (data?.success === false) throw new Error(data?.message || 'Đồng bộ không thành công');
      const count = data?.synced ?? data?.count ?? data?.total;
      setImageDbStatus(data?.message || (count != null ? `Đã đồng bộ ${count} sản phẩm từ Nhanh.` : 'Đã đồng bộ ảnh sản phẩm từ Nhanh.'));
      loadZaloStatus();
    } catch (err) { setImageDbStatus('Lỗi: ' + (err.message || err)); }
    finally { setImageDbBusy(false); }
  };

  const handleEmbedProductImages = async () => {
    setImageDbBusy(true);
    try {
      let total = 0;
      for (let round = 0; round < 400; round++) {
        const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'embed_product_images', limit: 16 } });
        if (error) throw error;
        total += Number(data?.done || 0);
        setImageDbStatus(data?.message || `Đã tạo vector ${total} ảnh...`);
        if (data?.quota || !data?.remaining) break;
        if (!data?.done && data?.failed) break;
      }
    } catch (err) { setImageDbStatus('Lỗi: ' + (err.message || err)); }
    finally { setImageDbBusy(false); }
  };

  const handleBotDb = async (action) => {
    setImageDbBusy(true);
    try {
      const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action } });
      if (error) throw error;
      if (data?.success === false) throw new Error(data?.message || 'Không thành công');
      if (action === 'bot_db_status') {
        const missing = Object.entries(data.tables || {}).filter(([, v]) => v !== true).map(([k]) => k);
        const active = (data.active || []).join(', ') || 'chưa nhóm nào (đang ở DB chính)';
        setImageDbStatus(missing.length ? `DB-BOT còn thiếu bảng: ${missing.join(', ')}. Chạy supabase/db_bot_schema.sql trong SQL Editor của project ảnh trước.` : `DB-BOT đủ bảng. Nhóm đang chạy bên DB-BOT: ${active}.`);
      } else if (action === 'bot_db_migrate') {
        const c = data.copied || {};
        setImageDbStatus(`Đã chuyển data bot sang DB riêng: cấu hình ${c.bot_kv || 0}, nhắc việc ${c.zalo_reminders || 0}, lịch lệnh ${c.scheduled_commands || 0}, hàng đợi cũ ${c.zalo_send_queue || 0}, nhật ký hỏi đáp ${c.zalo_qa_log || 0}. Bấm Clear bản cũ để xóa bản sao ở DB chính sau đối chiếu.`);
      } else if (action === 'bot_db_clear_old') {
        const d = data.deleted || {}; const k = data.kept || {};
        setImageDbStatus(`Đã clear bản cũ DB chính: cấu hình ${d.bot_kv || 0}, nhắc việc ${d.zalo_reminders || 0}, lịch lệnh ${d.scheduled_commands || 0}, hàng đợi ${d.zalo_send_queue || 0}, nhật ký hỏi đáp ${d.zalo_qa_log || 0}${k.zalo_send_queue ? `; giữ ${k.zalo_send_queue} hàng đợi đang gửi` : ''}.`);
      } else setImageDbStatus(data?.message || 'Đã quay lui về DB chính.');
      loadZaloStatus();
    } catch (err) { setImageDbStatus('Lỗi: ' + (err.message || err)); }
    finally { setImageDbBusy(false); }
  };
  const suggestSheetDesc = (sheetName, tabName) => {
    const base = String(sheetName || '').replace(/^báo cáo\s+/i, '').trim() || 'sheet';
    const tab = String(tabName || '').trim();
    const low = tab.toLowerCase();
    const month = tab.match(/^(\d{1,2})\/(\d{4})$/);
    if (month) return `Dữ liệu ${base} tháng ${Number(month[1])}/${month[2]}, tra cứu khi hỏi ${base} tháng ${Number(month[1])}`;
    if (low.includes('nhóm lỗi')) return `Thống kê lỗi ${base} theo nhóm lỗi, tra cứu khi hỏi nhóm lỗi nào nhiều nhất`;
    if (low.includes('lý do hoàn') || low.includes('lí do hoàn')) return `Thống kê lý do hoàn ${base}, tra cứu khi hỏi vì sao đơn hoàn, lý do hoàn nào nhiều nhất`;
    if (low.includes('năng suất')) return `Báo cáo năng suất ${base}, tra cứu khi hỏi năng suất, sản lượng theo ngày hoặc theo người`;
    if (low.includes('tổng hợp')) return `Tổng hợp ${base} theo mã và ngày, tra cứu khi hỏi tổng số theo mã sản phẩm hoặc theo ngày`;
    if (low.startsWith('dssp')) return `Danh sách sản phẩm ${base}, tra cứu khi hỏi mã sản phẩm thuộc ${base}`;
    return `Dữ liệu tab ${tab} của ${sheetName || 'sheet'}, tra cứu khi hỏi về ${low}`;
  };
  const handleListSheetTabs = async (i, sh) => {
    if (sheetTabsState?.row === i && !sheetTabsState.loading) { setSheetTabsState(null); return; }
    if (!String(sh.url || '').includes('spreadsheets/d/')) { setZaloMsg('Dán đường dẫn Google Sheet vào dòng này trước đã.'); return; }
    setSheetTabsState({ row: i, tabs: [], loading: true, error: '' });
    try {
      const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'list_sheet_tabs', url: sh.url } });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'Không liệt kê được tab');
      setSheetTabsState({ row: i, tabs: data.tabs || [], loading: false, error: '' });
    } catch (err) { setSheetTabsState({ row: i, tabs: [], loading: false, error: err.message || String(err) }); }
  };
  const handleAddSheetTab = (sh, tab) => {
    const row = { name: `${sh.name || 'Sheet'} - ${tab.name}`, url: tab.url, description: suggestSheetDesc(sh.name, tab.name) };
    setBotCfg({ ...botCfg, sheets: [...(botCfg?.sheets || []), row] });
    setZaloMsg(`Đã thêm dòng "${row.name}" với mô tả gợi ý, sửa lại nếu cần rồi bấm Lưu sheet.`);
  };
  const handleSaveZaloToken = async () => {
    if (!zaloToken.trim()) { setZaloMsg('Dán mã bot Zalo vào ô trước đã.'); return; }
    setZaloBusy(true); setZaloMsg('');
    try {
      const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_token', token: zaloToken.trim() } });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'Lưu không thành công');
      setZaloToken('');
      setZaloMsg((data.message || 'Đã lưu mã bot.') + ' Giờ mời bot vào nhóm kho rồi nhắc tên bot trong nhóm một lần.');
      loadZaloStatus();
    } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); }
    finally { setZaloBusy(false); }
  };
  const handleTestZalo = async () => {
    setZaloBusy(true); setZaloMsg('');
    try {
      const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'test' } });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'Gửi thử không thành công');
      setZaloMsg(data.message || 'Đã gửi tin thử.');
      loadZaloStatus();
    } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); }
    finally { setZaloBusy(false); }
  };

  const handleSetupTotp = async () => {
    if (!isOwner) {
      setTotpMsg('Chỉ Chủ sở hữu (Owner) mới được tạo mã khôi phục.');
      return;
    }
    setTotpLoading(true);
    setTotpMsg('');
    try {
      const { data, error } = await supabase.functions.invoke('maintenance-recovery', { body: { action: 'setup' } });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'Không tạo được mã khôi phục.');
      const qr = await QRCode.toDataURL(data.otpauthUrl, { width: 320, margin: 1 });
      setTotpSecret(data.secret);
      setTotpQr(qr);
      setTotpConfigured(true);
      setTotpMsg('Quét QR bằng Google Authenticator, rồi nhập mã 6 số trong app vào ô xác nhận bên dưới. Xác nhận đúng mới lưu, mã cũ vẫn dùng được cho tới lúc đó.');
    } catch (err) {
      setTotpMsg('Lỗi: ' + (err.message || err));
    } finally {
      setTotpLoading(false);
    }
  };

  const handleCopyTotpSecret = async () => {
    try {
      await navigator.clipboard.writeText(totpSecret || '');
      setTotpCopied(true);
      setTimeout(() => setTotpCopied(false), 3000);
    } catch { setTotpMsg('Không copy được — thử chọn tay.'); }
  };

  const handleConfirmTotp = async () => {
    const code = totpConfirmCode.replace(/\D/g, '');
    if (!totpSecret || code.length !== 6) {
      setTotpMsg('Nhập đủ mã 6 số từ Google Authenticator để xác nhận.');
      return;
    }
    setTotpConfirming(true);
    try {
      const { data, error } = await supabase.functions.invoke('maintenance-recovery', {
        body: { action: 'confirm', secret: totpSecret, code },
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'Xác nhận không thành công.');
      setTotpConfigured(true);
      setTotpQr('');
      setTotpSecret('');
      setTotpConfirmCode('');
      setTotpMsg(data.message || 'Đã xác nhận và lưu mã khôi phục.');
    } catch (err) {
      setTotpMsg('Lỗi: ' + (err.message || err));
    } finally {
      setTotpConfirming(false);
    }
  };

  const handleSaveTetSettings = async () => {
    if (!hasPermission(permUser, 'admin.themes')) {
      setTetMessage('Bạn không có quyền đổi cài đặt Tết (cần quyền admin.themes).');
      return;
    }
    const date = String(tetDate || '').trim() || TET_DEFAULTS.date;
    const yearLabel = String(tetYearLabel || '').trim() || TET_DEFAULTS.yearLabel;
    const canChi = String(tetCanChi || '').trim() || TET_DEFAULTS.canChi;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setTetMessage('Ngày mùng 1 Tết chưa đúng định dạng (YYYY-MM-DD).');
      return;
    }
    setTetSettingsLoading(true);
    setTetMessage('');
    try {
      const { error } = await supabase.from('system_configs').upsert(
        [
          { key: 'tet_date', value: date },
          { key: 'tet_year_label', value: yearLabel },
          { key: 'tet_can_chi', value: canChi },
        ],
        { onConflict: 'key' }
      );
      if (error) throw error;
      setTetDate(date);
      setTetYearLabel(yearLabel);
      setTetCanChi(canChi);
      setTetMessage(`Đã lưu cài đặt Tết: mùng 1 Tết ${canChi} ${date} (năm ${yearLabel}). Đếm ngược và nhãn Tết đã đổi theo.`);
    } catch (err) {
      setTetMessage('Lỗi: ' + (err.message || err));
    } finally {
      setTetSettingsLoading(false);
    }
  };

  // Lưu số ngày N cho báo cáo Check hàng giục về (đơn tạo hơn N ngày
  // mà chưa đủ hàng thì vào báo cáo). Trang đọc lại khi mở/Tải lại.
  const handleSaveUrgeDays = async () => {
    if (!canEditConfig) {
      setUrgeDaysMessage('Bạn không có quyền đổi cài đặt này (cần quyền config.edit).');
      return;
    }
    const n = Number.parseInt(String(urgeDays || '').trim(), 10);
    if (!Number.isFinite(n) || n < 1) {
      setUrgeDaysMessage('Số ngày phải là số nguyên từ 1 trở lên.');
      return;
    }
    setUrgeDaysLoading(true);
    setUrgeDaysMessage('');
    try {
      const { error } = await supabase.from('system_configs').upsert(
        { key: 'urge_back_days', value: String(n) },
        { onConflict: 'key' }
      );
      if (error) throw error;
      setUrgeDays(String(n));
      setUrgeDaysMessage(`Đã lưu: báo cáo Check hàng giục về tính đơn tạo hơn ${n} ngày. Mở lại trang (hoặc bấm Tải lại) để thấy số liệu mới.`);
    } catch (err) {
      setUrgeDaysMessage('Lỗi: ' + (err.message || err));
    } finally {
      setUrgeDaysLoading(false);
    }
  };

  // Luu can nang trung binh 1 san pham cho trang tra cuu cuoc Netpost
  // (key system_configs netpost_avg_product_weight_kg). Trang cong khai
  // doc so nay qua edge netpost-quote (action get-config) de uoc luong
  // can nang tu so luong san pham: can = so luong x can TB.
  const handleSaveNetpostAvgProductWeight = async () => {
    if (!canEditConfig) {
      setNetpostAvgProductWeightMessage('Bạn không có quyền đổi cài đặt này (cần quyền config.edit).');
      return;
    }
    const n = parseFloat(String(netpostAvgProductWeight || '').replace(',', '.'));
    if (!Number.isFinite(n) || n < 0.1) {
      setNetpostAvgProductWeightMessage('Cân nặng trung bình phải là số từ 0,1 kg trở lên.');
      return;
    }
    setNetpostAvgProductWeightLoading(true);
    setNetpostAvgProductWeightMessage('');
    try {
      const { error } = await supabase.from('system_configs').upsert(
        { key: 'netpost_avg_product_weight_kg', value: String(n) },
        { onConflict: 'key' }
      );
      if (error) throw error;
      setNetpostAvgProductWeight(String(n));
      setNetpostAvgProductWeightMessage(`Đã lưu: cân nặng trung bình 1 sản phẩm là ${String(n).replace('.', ',')} kg. Trang tra cứu cước sẽ tính cân nặng = số lượng sản phẩm × ${String(n).replace('.', ',')} kg.`);
    } catch (err) {
      setNetpostAvgProductWeightMessage('Lỗi: ' + (err.message || err));
    } finally {
      setNetpostAvgProductWeightLoading(false);
    }
  };

  const handleCleanData = async () => {
    if (!confirmCleanStep) {
        setConfirmCleanStep(true);
        return;
    }

    setIsCleaning(true);
    setCleanProgress(null);
    setCleanMessage({ text: 'Đang xóa theo lô, vui lòng không tắt trang...', type: 'processing' });
    try {
      let totalDeleted = 0;
      let rounds = 0;
      let done = false;
      let lastRemaining = null;
      // Goi lap RPC theo lo 1000 dong/lan. Moi lan goi la 1 transaction rieng nen
      // neu 1 lan bi timeout thi cac lo truoc van giu nguyen, co the goi tiep ma khong mat tien trinh.
      while (!done && rounds < 200) {
        rounds += 1;
        const { data, error } = await supabase.rpc('request_cleanup_batched', { days_old: parseInt(cleanDays), batch_size: 1000 });
        if (error) throw error;
        const deleted = (data?.deleted && Object.values(data.deleted).reduce((a, b) => a + (b || 0), 0)) || 0;
        totalDeleted += deleted;
        lastRemaining = data?.remaining || null;
        done = data?.done === true || deleted === 0;
        setCleanProgress({ rounds, totalDeleted, remaining: lastRemaining, done });
        setCleanMessage({ text: `Đang xóa theo lô ${rounds} — đã xóa ${totalDeleted} dòng. ${done ? 'Đã xong.' : 'Đang tiếp tục...'}`, type: 'processing' });
        if (!done) await new Promise(r => setTimeout(r, 200));
      }
      setCleanMessage({ text: `Đã dọn dẹp xong dữ liệu cũ hơn ${cleanDays} ngày: ${totalDeleted} dòng đã xóa sau ${rounds} lô. Để dung lượng giảm ngay, hãy chạy file VACUUM trong SQL Editor (xem hướng dẫn trong zip) — autovacuum cũng sẽ dọn dần.`, type: 'success' });
      fetchDbSize();
    } catch (err) {
      const msg = String(err.message || err);
      if (/request_cleanup_batched|does not exist|PGRST202/i.test(msg)) {
        setCleanMessage({ text: 'Chưa cài RPC xóa theo lô. Hãy chạy file supabase/20261110_cleanup_new_tables.sql trong SQL Editor một lần, rồi bấm dọn dẹp lại.', type: 'error' });
      } else {
        setCleanMessage({ text: `Lỗi xóa dữ liệu: ${msg}. Các lô đã xóa trước đó vẫn được giữ, có thể bấm lại để tiếp tục từ chỗ đã dừng.`, type: 'error' });
      }
    } finally {
      setIsCleaning(false);
      setConfirmCleanStep(false);
    }
  };

  // --- LƯU THÔNG BÁO GLOBAL ---
  const handleSaveNotification = async (e) => {
    e.preventDefault();
    setNotifLoading(true); setNotifMessage('');
    try {
      const payload = {
        ...globalNotif,
        id: Date.now()
      };
      const { error } = await supabase.from('system_configs').upsert([
        { key: 'global_notification', value: JSON.stringify(payload) }
      ], { onConflict: 'key' });
      
      if (error) throw error;
      setNotifMessage(' Đã lưu và phát thông báo Popup toàn hệ thống!');
      setGlobalNotif(payload);
    } catch(err) {
      setNotifMessage(' Lỗi: ' + err.message);
    } finally {
      setNotifLoading(false);
    }
  };

  // --- LƯU THÔNG BÁO BANNER NGANG ---
  const handleSaveBanner = async (e) => {
    e.preventDefault();
    setBannerLoading(true); setBannerMessage('');
    try {
      const { error } = await supabase.from('system_configs').upsert([
        { key: 'global_banner', value: JSON.stringify(bannerNotif) }
      ], { onConflict: 'key' });
      
      if (error) throw error;
      setBannerMessage(' Đã lưu và cập nhật dải thông báo chạy chữ!');
    } catch(err) {
      setBannerMessage(' Lỗi: ' + err.message);
    } finally {
      setBannerLoading(false);
    }
  };

  // Tai khoan dang chon trong muc Phan quyen (null neu chua chon).
  const permTarget = users.find((u) => u.id === permTargetId) || null;

  const dbUsagePercent = Math.min((dbUsage.used / dbUsage.total) * 100, 100).toFixed(1);
  let barColor = 'bg-emerald-500';
  if (dbUsagePercent > 60) barColor = 'bg-amber-500';
  if (dbUsagePercent > 85) barColor = 'bg-red-500';

  // Quyen doc tu app_metadata (permissions.js) — KHONG doc user_metadata.
  const isOwner = isOwnerUser({ email: currentUserEmail, app_metadata: currentUserAppMeta });
  // Batch 4: user dang xem trang, dung cho hasPermission o cac nut
  // dong bo/quet ben duoi (cung du lieu isOwner o tren dung).
  const permUser = { email: currentUserEmail, app_metadata: currentUserAppMeta };
  const isSuperAdmin = isSuperAdminRole(currentUserAppMeta.role);
  const isAdminOrOwner = isOwner || isAdminRole(currentUserAppMeta.role);
  // Super admin = admin + 3 quyen rieng: Nhanh.vn, Google Sheet don in/don di, nen giao dien.
  // Khong bao gom cac quyen owner khac (don dep DB, cap/xoa tai khoan, thong bao global).
  const canEditSensitiveConfig = hasPermission(permUser, 'config.edit_sensitive');
  const canEditConfig = hasPermission(permUser, 'config.edit');
  const canCreateUsers = hasPermission(permUser, 'users.create');
  const canManageAccounts = hasPermission(permUser, 'users.manage_accounts');
  const canToggleMaintenance = hasPermission(permUser, 'maintenance.toggle');

  // Kiem tra da cai ma khoi phuc bao tri chua (chi Owner).
  // VI TRI BAT BUOC: sau `const isOwner` (deps [isOwner] doc ngay khi
  // goi useEffect -> dat truoc se nem ReferenceError TDZ) NHUNG truoc
  // moi `return` som (isAuthLoading / !isAdminOrOwner): hook sau return
  // som thi render dau (dang tai) khong chay, render sau chay them ->
  // React error #310 "Rendered more hooks than during the previous
  // render", trang Admin trang toan bo (loi that gap 2026-12-02).
  useEffect(() => { if (isOwner) { loadTotpStatus(); loadZaloStatus(); supabase.rpc('db_size_bytes').then(({ data }) => { if (data) setDbSizeMb(Math.round(Number(data) / 1048576)); }); supabase.from('system_configs').select('key, value').in('key', SUPABASE_LIMIT_KEYS).then(({ data }) => setSupabaseLimits(parseSupabaseLimits(data || []))).catch(() => setSupabaseLimits(parseSupabaseLimits([]))); } }, [isOwner]);
  useEffect(() => { if (isOwner) { loadSecretStatus(); loadDriveStatus(); } }, [isOwner]);

  const canViewBotSub = (sub) => isOwner || hasPermission(permUser, 'admin.zalo_bot') || hasPermission(permUser, {
    connect: 'bot.connect', ai: 'bot.ai_config', members: 'bot.permissions', data: 'bot.data_sources', reports: 'bot.reports', telegram: 'bot.telegram',
  }[sub] || 'admin.zalo_bot') || (sub === 'connect' && hasPermission(permUser, 'bot.reset_owner')) || (sub === 'ai' && hasPermission(permUser, 'bot.ai_keys'));
  const canViewAdminSub = (tab, sub) => {
    if (tab === 'overview') return true;
    if (tab === 'connect') return sub === 'nhanh' ? (canEditSensitiveConfig || hasPermission(permUser, 'owner.view_rotate_secrets'))
      : sub === 'drive' ? isOwner : (canEditSensitiveConfig || hasPermission(permUser, 'sheets.scan'));
    if (tab === 'operations') return sub === 'sync' ? ['sync.trigger','inventory.sync','returns.sync'].some((x) => hasPermission(permUser, x))
      : sub === 'print' ? (canEditSensitiveConfig || canEditConfig)
      : sub === 'restock' ? (canEditConfig || hasPermission(permUser, 'settings.restock_report'))
      : sub === 'netpost' ? (canEditConfig || hasPermission(permUser, 'settings.netpost'))
      : canEditConfig;
    if (tab === 'bots') return canViewBotSub(sub);
    if (tab === 'notifications') return sub === 'themes' ? hasPermission(permUser, 'admin.themes') : hasPermission(permUser, 'admin.notifications');
    if (tab === 'users') return sub === 'profile' ? true : sub === 'accounts' ? (canCreateUsers || canManageAccounts) : isOwner;
    if (tab === 'monitor') return sub === 'webhook' ? (hasPermission(permUser, 'admin.webhook_view') || hasPermission(permUser, 'admin.action_logs'))
      : sub === 'logs' ? hasPermission(permUser, 'admin.action_logs')
      : sub === 'database' ? (hasPermission(permUser, 'admin.db_view') || hasPermission(permUser, 'admin.db_cleanup'))
      : (canToggleMaintenance || isOwner || hasPermission(permUser, 'admin.maintenance_recovery'));
    return false;
  };
  const visibleAdminGroups = ADMIN_GROUPS.filter((g) => g.id === 'overview' || g.subs.some(([sub]) => canViewAdminSub(g.id, sub)));
  useEffect(() => {
    if (!currentUserEmail || activeTab === 'overview' || canViewAdminSub(activeTab, activeSub)) return;
    const group = ADMIN_GROUPS.find((g) => g.id === activeTab);
    const first = group?.subs.find(([sub]) => canViewAdminSub(activeTab, sub));
    if (first) setActiveTab(activeTab, first[0]);
    else { setActiveTab('overview'); appToast('Mục này không thuộc quyền của tài khoản, đã chuyển về Tổng quan.', 'error'); }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUserEmail, currentUserAppMeta, activeTab, activeSub]);

  if (isAuthLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] space-y-4">
        <Loader2 className="w-10 h-10 text-blue-600 animate-spin" />
        <p className="text-sm font-semibold text-slate-500 tracking-wide">Đang tải phân quyền hệ thống...</p>
      </div>
    );
  }

  if (!isAdminOrOwner) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[70vh] p-4">
        <div className="max-w-md w-full bg-white p-8 border border-red-200 rounded-2xl shadow-xl flex flex-col items-center text-center gap-4 animate-in zoom-in-95 duration-300">
          <div className="w-20 h-20 bg-red-50 rounded-full flex items-center justify-center mb-2">
            <ShieldAlert size={40} className="text-red-500" />
          </div>
          <h2 className="text-2xl font-bold text-slate-800 uppercase tracking-tight">Truy cập bị từ chối</h2>
          <p className="text-sm font-medium text-slate-500 leading-relaxed">
            Bạn không có quyền truy cập trang quản trị này. Vui lòng liên hệ Owner để được cấp quyền.
          </p>
        </div>
      </div>
    );
  }

  const dynamicOptions = getDynamicPriorityOptions();

  return (
    <div className={`max-w-6xl mx-auto space-y-8 pb-12 mt-8 px-4 sm:px-6 relative ${christmasEnabled ? 'christmas-admin' : ''}`}>
      
      {/* HEADER & TABS */}
      <div className="christmas-admin-header bg-white p-4 sm:p-6 border border-slate-200 rounded-2xl shadow-sm flex flex-col gap-4 sticky top-4 z-40 backdrop-blur-xl bg-white/90">
        <div className="flex items-center gap-4">
          <div className="p-3.5 bg-emerald-50 text-emerald-600 rounded-2xl border border-emerald-100">
            <Settings size={26} strokeWidth={2.5} />
          </div>
          <div>
            <h2 className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight">Quản trị Hệ thống</h2>
            <p className="text-sm text-slate-500 font-medium mt-0.5">Thiết lập kết nối, giao diện & nhân sự</p>
          </div>
        </div>

        <nav className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-2 w-full" aria-label="Nhóm quản trị">
          {visibleAdminGroups.map((group)=>(
            <button key={group.id} onClick={()=>{ const first=group.subs.find(([sub])=>canViewAdminSub(group.id,sub)); setActiveTab(group.id, first?.[0]); setUserMessage(''); if(group.id==='bots') loadZaloStatus(); }} className={`text-left px-3 py-2.5 rounded-xl border transition-all ${activeTab===group.id?'bg-slate-900 text-white border-slate-900 shadow':'bg-white text-slate-700 border-slate-200 hover:border-slate-400'}`}>
              <span className="block text-[13px] font-bold leading-tight">{group.label}</span><span className="block text-[11px] opacity-70 mt-0.5">{group.desc}</span>
            </button>))}
        </nav>
        {activeTab !== 'overview' && (
          <div className="flex gap-1.5 w-full overflow-x-auto pb-1" aria-label="Mục con">
            {ADMIN_GROUPS.find((g)=>g.id===activeTab)?.subs.filter(([sub])=>canViewAdminSub(activeTab,sub)).map(([sub,label])=>(
              <button key={sub} onClick={()=>{setActiveTab(activeTab,sub); setUserMessage(''); if(activeTab==='bots') loadZaloStatus();}} className={`px-3.5 py-2 rounded-xl text-[13px] font-bold whitespace-nowrap border ${activeSub===sub?'bg-emerald-600 text-white border-emerald-600':'bg-white text-slate-600 border-slate-200 hover:border-slate-400'}`}>{label}</button>))}
          </div>
        )}
      </div>

      {userMessage && activeTab !== 'notifications' && !(activeTab === 'users' && activeSub === 'profile') && (
        <div className={`p-4 rounded-2xl border text-sm font-bold flex items-center gap-3 shadow-sm animate-in slide-in-from-top-2 ${userMessage.includes('Lỗi') || userMessage.includes('Không thể') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>
          {userMessage.includes('Lỗi') || userMessage.includes('Không thể') ? <AlertCircle size={20} className="flex-shrink-0"/> : <CheckCircle2 size={20} className="flex-shrink-0"/>} {userMessage}
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB: THÔNG BÁO GLOBAL (OWNER ONLY) */}
      {/* ============================================================== */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          <div className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
              <span><span className="text-slate-500">Tài khoản: </span><span className="font-bold text-slate-900 break-all">{currentUserEmail}</span></span>
              <span><span className="text-slate-500">Vai trò: </span><span className="font-bold text-slate-900">{roleLabel(currentUserAppMeta.role)}{isOwner ? ' (Owner)' : ''}</span></span>
              {hasPermission(permUser, 'admin.db_view') && dbSizeMb!==null && <span><span className="text-slate-500">Database: </span><span className="font-bold text-slate-900">{describeDbUsage(dbSizeMb, supabaseLimits).text}</span></span>}
            </div>
          </div>
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleAdminGroups.filter((g)=>g.id!=='overview').map((group)=>{
              const first=group.subs.find(([sub])=>canViewAdminSub(group.id,sub));
              return <button key={group.id} onClick={()=>{setActiveTab(group.id,first?.[0]); if(group.id==='bots') loadZaloStatus();}} className="text-left bg-white p-5 rounded-2xl border border-slate-200 shadow-sm hover:border-slate-400 transition-all">
                <span className="block font-bold text-slate-900">{group.label}</span><span className="block text-sm text-slate-500 mt-1">{group.desc}</span>
              </button>;
            })}
          </div>
        </div>
      )}
      {activeTab === 'notifications' && ['banner','popup'].includes(activeSub) && hasPermission(permUser, 'admin.notifications') && (
        <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
          
          {/* BANNER THÔNG BÁO (Dải chạy chữ ngang) */}
          <div className={`bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80 ${activeSub !== 'banner' ? 'hidden' : ''}`}>
            <h2 className="text-xl font-bold mb-2 text-slate-900 flex items-center gap-2">
              <MonitorPlay size={22} className="text-orange-500"/> Dải thông báo chạy ngang (Marquee)
            </h2>
            <p className="text-sm text-slate-500 font-medium border-b border-slate-200 pb-6 mb-6">
              Chèn một dải thông báo chạy liên tục ngay trên cùng màn hình của hệ thống. Phù hợp để tuyên dương, cảnh báo hoặc push sale.
            </p>

            {bannerMessage && <div className={`p-4 mb-6 rounded-xl font-bold text-sm shadow-sm flex gap-2 ${bannerMessage.includes('Lỗi') ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>{bannerMessage.includes('Lỗi') ? <AlertCircle size={18}/> : <CheckCircle2 size={18}/>} {bannerMessage}</div>}

            <form onSubmit={handleSaveBanner} className="space-y-6">
              
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-5 bg-orange-50/50 border border-orange-200/50 rounded-2xl gap-4">
                <div>
                  <h3 className="text-sm font-bold text-orange-900">Kích hoạt Dải chữ chạy</h3>
                  <p className="text-xs text-orange-700 font-medium mt-1">Bật để hiển thị. Nội dung sẽ được cập nhật trực tiếp tới toàn bộ nhân viên kho.</p>
                </div>
                <ToggleSwitch checked={bannerNotif.enabled} onChange={(c) => setBannerNotif({...bannerNotif, enabled: c})} color="bg-orange-500" />
              </div>

              <div className={`transition-all duration-300 ${bannerNotif.enabled ? 'opacity-100' : 'opacity-40 pointer-events-none'}`}>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Loại giao diện Banner</label>
                    <select 
                      value={bannerNotif.type} 
                      onChange={(e) => setBannerNotif({...bannerNotif, type: e.target.value})}
                      className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-orange-500/20 bg-white cursor-pointer transition"
                    >
                      <option value="info">Thông tin chung (Màu Xanh gradient)</option>
                      <option value="alert">Báo động khẩn (Màu Đỏ nhấp nháy)</option>
                      <option value="warning">Cảnh báo (Màu Vàng-Cam)</option>
                    </select>
                  </div>
                  
                  <div className="md:col-span-1">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Tốc độ chạy (Giây)</label>
                    <input 
                      type="number" 
                      min="5" max="60"
                      value={bannerNotif.speed} 
                      onChange={(e) => setBannerNotif({...bannerNotif, speed: Number(e.target.value)})} 
                      className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-orange-500/20 text-sm font-medium transition bg-slate-50 focus:bg-white" 
                      required={bannerNotif.enabled}
                    />
                    <p className="text-xs text-slate-400 mt-1">Gợi ý: Dưới 10 là nhanh, 15 là vừa, trên 20 là chậm.</p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Nội dung chữ chạy (Nên dùng kèm Emoji)</label>
                  <input 
                    type="text"
                    value={bannerNotif.content} 
                    onChange={(e) => setBannerNotif({...bannerNotif, content: e.target.value})} 
                    placeholder="VD:  Xin chúc mừng bộ phận Kho xuất sắc đạt 200% KPI ngày!..." 
                    className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-orange-500/20 text-sm font-medium transition bg-slate-50 focus:bg-white" 
                    required={bannerNotif.enabled}
                  />
                </div>
              </div>

              <div className="pt-6 border-t border-slate-100 flex justify-end">
                <button type="submit" disabled={bannerLoading} className="w-full sm:w-auto px-8 py-3.5 bg-orange-500 text-white text-sm font-bold rounded-xl shadow-md hover:bg-orange-600 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2">
                  {bannerLoading ? <Loader2 size={18} className="animate-spin"/> : <SaveIcon/>} Lưu Dải thông báo
                </button>
              </div>
            </form>
          </div>

          {/* THÔNG BÁO POPUP CŨ (Nằm giữa màn hình) */}
          <div className={`bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80 ${activeSub !== 'popup' ? 'hidden' : ''}`}>
            <h2 className="text-xl font-bold mb-2 text-slate-900 flex items-center gap-2">
              <Megaphone size={22} className="text-blue-600"/> Phát thông báo dạng Popup
            </h2>
            <p className="text-sm text-slate-500 font-medium border-b border-slate-200 pb-6 mb-6">
              Gửi thông báo bật lên chính giữa màn hình. Nhân viên phải bấm "Đã hiểu" hoặc "Tắt thông báo" để thu gọn.
            </p>

            {notifMessage && <div className={`p-4 mb-6 rounded-xl font-bold text-sm shadow-sm flex gap-2 ${notifMessage.includes('Lỗi') ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>{notifMessage.includes('Lỗi') ? <AlertCircle size={18}/> : <CheckCircle2 size={18}/>} {notifMessage}</div>}

            <form onSubmit={handleSaveNotification} className="space-y-6">
              
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between p-5 bg-slate-50 border border-slate-200 rounded-2xl gap-4">
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Kích hoạt thông báo Popup</h3>
                  <p className="text-xs text-slate-500 font-medium mt-1">Bật để hiển thị thông báo. Tắt để ẩn thông báo với tất cả mọi người.</p>
                </div>
                <ToggleSwitch checked={globalNotif.enabled} onChange={(c) => setGlobalNotif({...globalNotif, enabled: c})} color="bg-slate-700" />
              </div>

              <div className={`transition-all duration-300 ${globalNotif.enabled ? 'opacity-100' : 'opacity-40 pointer-events-none'}`}>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mb-6">
                  <div className="md:col-span-1">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Loại thông báo</label>
                    <select 
                      value={globalNotif.type} 
                      onChange={(e) => setGlobalNotif({...globalNotif, type: e.target.value})}
                      className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-slate-500/20 bg-white cursor-pointer transition"
                    >
                      <option value="info">Thông báo chung (Màu Xám)</option>
                      <option value="update">Cập nhật tính năng (Màu Xanh)</option>
                    </select>
                  </div>
                  
                  <div className="md:col-span-2">
                    <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Tiêu đề (Header)</label>
                    <input 
                      type="text" 
                      value={globalNotif.title} 
                      onChange={(e) => setGlobalNotif({...globalNotif, title: e.target.value})} 
                      placeholder="VD: Cập nhật tính năng In Đơn tự động..." 
                      className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 text-sm font-medium transition bg-slate-50 focus:bg-white" 
                      required={globalNotif.enabled}
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Nội dung chi tiết</label>
                  <textarea 
                    rows={5} 
                    value={globalNotif.content} 
                    onChange={(e) => setGlobalNotif({...globalNotif, content: e.target.value})} 
                    placeholder="Nhập nội dung cần thông báo cho nhân viên..." 
                    className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 text-sm font-medium transition bg-slate-50 focus:bg-white resize-none custom-scrollbar" 
                    required={globalNotif.enabled}
                  />
                </div>
                
                <div className="mt-4 p-4 bg-blue-50/50 border border-blue-100 rounded-xl flex gap-3 text-blue-800 text-sm">
                  <Info size={18} className="shrink-0 mt-0.5" />
                  <p className="font-medium leading-relaxed">
                    <strong>Lưu ý:</strong> Khi bạn bấm "Phát thông báo", một ID mới sẽ được tạo. Những nhân viên đã từng bấm <i>"Tắt thông báo này"</i> ở lần trước sẽ <strong>thấy lại popup này</strong> để đảm bảo họ không bỏ lỡ thông tin mới.
                  </p>
                </div>
              </div>

              <div className="pt-6 border-t border-slate-100 flex justify-end">
                <button type="submit" disabled={notifLoading} className="w-full sm:w-auto px-8 py-3.5 bg-emerald-600 text-white text-sm font-bold rounded-xl shadow-sm hover:bg-emerald-700 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-2">
                  {notifLoading ? <Loader2 size={18} className="animate-spin"/> : <Megaphone size={18}/>} Phát thông báo Popup
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB: CẤU HÌNH HỆ THỐNG */}
      {/* ============================================================== */}
      {['connect','operations','notifications','monitor'].includes(activeTab) && (
        <div className="christmas-admin-sections space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
          
          {(activeTab === 'connect' && activeSub === 'nhanh') && (<>
          {/* SECTION 1: KẾT NỐI API */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
            <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 pb-4 mb-6 border-b border-slate-200"><Settings size={20} className="text-blue-600"/> Cài đặt kết nối Nhanh.vn</h2>
            
            {/* THÔNG BÁO THỜI GIAN TOKEN — chi hien trang thai + lan cap
                nhat cuoi (nhanh_token_updated_at), khong hien gia tri token. */}
            {nhanhDaysLeft !== null ? (
              <div className={`mb-6 p-4 rounded-xl border flex items-center gap-3 text-sm font-bold shadow-sm ${nhanhDaysLeft < 15 ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
                {nhanhDaysLeft < 15 ? <AlertTriangle size={20} className="animate-pulse flex-shrink-0"/> : <CheckCircle2 size={20} className="flex-shrink-0"/>}
                <span>
                  Trạng thái liên kết API: {nhanhDaysLeft < 0 ? 'Đã hết hạn! Vui lòng thay Token mới.' : `Hợp lệ (Còn lại ${nhanhDaysLeft} ngày)`}
                  {nhanhTokenUpdatedAt && <span className="block text-xs font-medium opacity-80 mt-1">Access Token cập nhật lần cuối: {new Date(nhanhTokenUpdatedAt).toLocaleString('vi-VN')}</span>}
                </span>
              </div>
            ) : (
              <div className="mb-6 p-4 rounded-xl border flex items-center gap-3 text-sm font-bold shadow-sm bg-slate-50 text-slate-600 border-slate-200">
                <AlertTriangle size={20} className="flex-shrink-0"/>
                Trạng thái liên kết API: Chưa cài — bấm Lưu Token mới sau khi lấy Access Code.
              </div>
            )}

            {apiMessage && <div className={`p-4 mb-6 rounded-xl font-bold text-sm shadow-sm flex gap-2 ${apiMessage.includes('') ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}><CheckCircle2 size={18}/> {apiMessage}</div>}
            
            {canEditSensitiveConfig ? (
              <>
              <form onSubmit={handleSaveApi} className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    <div>
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 block">App ID</label>
                      <input type="text" name="nhanh_app_id" value={apiConfigs.nhanh_app_id} onChange={handleApiChange} className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition" />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 block">Business ID</label>
                      <input type="text" name="nhanh_business_id" value={apiConfigs.nhanh_business_id} onChange={handleApiChange} className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition" />
                    </div>
                </div>
                {/* 2026-12-08: Secret Key sua tren web — luu vao bang
                    system_secrets (RLS chi Owner). Gia tri cu khong hien
                    thi; Edge Secret NHANH_SECRET_KEY giu lam du phong khi
                    bang chua co gia tri. O nay nam trong form Luu Token
                    nen chan Enter keo theo submit form (Enter = luu secret). */}
                <div onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleSaveSecret('nhanh_secret_key'); } }}>
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 block">Secret Key</label>
                  <p className="text-sm text-slate-600 leading-relaxed mb-2">
                    {isOwner
                      ? (secretInstalled.nhanh_secret_key
                        ? 'Đã cài trong bảng system_secrets.'
                        : 'Chưa cài trong bảng system_secrets — edge đang dùng Edge Secret NHANH_SECRET_KEY dự phòng.')
                      : 'Chỉ Owner xem được trạng thái và lưu Secret Key.'}
                    {secretMigrationMissing && isOwner ? ' (Chưa chạy migration 20261208_system_secrets.sql nên chưa lưu được.)' : ''}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input type="password" autoComplete="new-password" value={secretInputs.nhanh_secret_key} onChange={(e) => setSecretInputs((v) => ({ ...v, nhanh_secret_key: e.target.value }))} placeholder="Dán Secret Key mới của app Nhanh (xem trên open.nhanh.vn)..." className="flex-1 px-4 py-3 border border-slate-200 rounded-xl text-sm bg-white outline-none font-mono focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700" />
                    {hasPermission(permUser, 'owner.view_rotate_secrets') ? (<button type="button" onClick={() => handleSaveSecret('nhanh_secret_key')} disabled={secretSaving.nhanh_secret_key} className="px-4 py-3 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 transition whitespace-nowrap disabled:opacity-50 flex items-center justify-center gap-2">{secretSaving.nhanh_secret_key ? <Loader2 size={15} className="animate-spin" /> : <SaveIcon />} Lưu Secret Key</button>) : (<LockedButton notice="Chỉ Owner mới được lưu secret (cần quyền owner.view_rotate_secrets)." className="px-4 py-3 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl whitespace-nowrap justify-center">Lưu Secret Key</LockedButton>)}
                  </div>
                  {secretMsgs.nhanh_secret_key && <p className="text-xs text-slate-500 mt-2 leading-relaxed">{secretMsgs.nhanh_secret_key}</p>}
                  <p className="text-xs text-slate-500 mt-2 leading-relaxed">Lưu xong có hiệu lực ngay lần đổi token sau (bấm Lưu Token mới ở dưới). Không cần deploy lại.</p>
                </div>
                
                <div className="bg-amber-50/50 p-5 sm:p-6 border border-amber-200/60 rounded-2xl flex flex-col gap-4">
                  <div>
                    <label className="text-xs font-bold text-amber-800 uppercase tracking-wider mb-2 block flex items-center gap-1.5"><KeyRound size={14}/> Mã Verify Code (bắt buộc khi cấp quyền kiểu mới)</label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input type="text" name="nhanh_verify_code" value={apiConfigs.nhanh_verify_code} readOnly className="flex-1 px-4 py-3 border border-amber-300/60 rounded-xl text-sm bg-white outline-none font-mono font-medium" />
                      <button type="button" onClick={handleRegenVerifyCode} className="px-4 py-3 bg-white border border-amber-300/60 text-amber-800 text-sm font-bold rounded-xl hover:bg-amber-100/60 transition whitespace-nowrap flex items-center justify-center gap-2"><RefreshCcw size={15} /> Tạo mã mới</button>
                    </div>
                    <div className="mt-3">
                      <label className="text-xs font-bold text-amber-800 uppercase tracking-wider mb-2 block">Link cấp quyền Nhanh.vn (đã ghép sẵn — bấm để copy)</label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input type="text" value={nhanhAuthLink} readOnly className="flex-1 px-4 py-3 border border-amber-300/60 rounded-xl text-sm bg-white outline-none font-mono" />
                        <button type="button" onClick={handleCopyAuthLink} disabled={!isAuthLinkReady} className="px-4 py-3 bg-amber-600 text-white text-sm font-bold rounded-xl hover:bg-amber-700 transition whitespace-nowrap flex items-center justify-center gap-2 disabled:opacity-50">{authLinkCopied ? <Check size={15} /> : <Copy size={15} />} {authLinkCopied ? 'Đã copy link' : 'Sao chép link'}</button>
                        <a href={nhanhAuthLink} target="_blank" rel="noreferrer" className={`px-4 py-3 bg-white border border-amber-300/60 text-amber-800 text-sm font-bold rounded-xl hover:bg-amber-100/60 transition whitespace-nowrap flex items-center justify-center gap-2 ${!isAuthLinkReady ? 'opacity-50 pointer-events-none' : ''}`}><ExternalLink size={15} /> Mở link</a>
                      </div>
                      <p className="text-xs text-amber-700/80 mt-2 leading-relaxed">Trước khi mở link: vào open.nhanh.vn, đặt Redirect URL của app đúng chính xác <span className="font-mono font-bold">{NHANH_OAUTH_CALLBACK_URL}</span>. Sau đó mở link trên, đăng nhập, tick đủ quyền (kể cả sàn TMĐT, In đơn hàng) rồi xác nhận. Nhanh sẽ quay về popup “Access code của bạn là …”; bấm <b>Lưu vào WMS</b> để tự đổi và lưu token, hoặc Sao chép rồi dán vào ô dưới.</p>
                      <p className="text-xs font-bold text-amber-800 mt-1 leading-relaxed">Chú ý: Cần đăng nhập Nhanh.vn đúng với Appid đang liên kết.</p>
                    </div>
                  </div>
                  <div className="flex flex-col md:flex-row md:items-end gap-4">
                    <div className="flex-1">
                      <label className="text-xs font-bold text-amber-800 uppercase tracking-wider mb-2 block flex items-center gap-1.5"><KeyRound size={14}/> Mã Access Code mới (Hạn 15p)</label>
                      <input type="text" name="nhanh_access_code" value={apiConfigs.nhanh_access_code} onChange={handleApiChange} className="w-full px-4 py-3 border border-amber-300/60 rounded-xl text-sm bg-white outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 font-medium transition placeholder:text-amber-300" placeholder="Paste access code lấy từ Nhanh.vn vào đây..." />
                    </div>
                    {/* Batch 4: nut Luu Token moi goi edge nhanh-auth doi
                        quyen owner.view_rotate_secrets (chi Owner) —
                        muc nay hien cho ca Super Admin/Quan ly nen khoa
                        nut lai thay vi de bam roi moi 403. */}
                    {hasPermission(permUser, 'owner.view_rotate_secrets') ? (<button type="submit" disabled={apiLoading} className="w-full md:w-auto px-8 py-3 bg-emerald-600 text-white font-bold rounded-xl shadow-md hover:bg-emerald-700 transition-all cursor-pointer text-sm disabled:opacity-50 flex items-center justify-center gap-2 whitespace-nowrap">
                      {apiLoading ? <Loader2 size={16} className="animate-spin" /> : <SaveIcon />} Lưu Token mới
                    </button>) : (<LockedButton notice="Chỉ Owner mới được lưu token Nhanh mới (cần quyền owner.view_rotate_secrets)." className="w-full md:w-auto px-8 py-3 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl shadow-md whitespace-nowrap justify-center">Lưu Token mới</LockedButton>)}
                  </div>
                </div>
              </form>
              {/* 2026-12-08: Ma verify webhook sua tren web — luu vao bang
                  system_secrets (RLS chi Owner). Gia tri cu khong hien
                  thi; Edge Secret NHANH_WEBHOOK_VERIFY_TOKEN giu lam du
                  phong khi bang chua co gia tri. Webhook chi nhan su kien
                  dung ma nay; chua cai o ca 2 cho thi moi su kien deu bi
                  tu choi (tru event 'verify'). */}
              <div className="mt-5 p-5 sm:p-6 bg-slate-50 border border-slate-200 rounded-2xl flex flex-col gap-3">
                <div>
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 block flex items-center gap-1.5"><KeyRound size={14}/> Mã Verify Webhook (Nhanh.vn)</label>
                  <p className="text-sm text-slate-600 leading-relaxed mb-2">
                    {isOwner
                      ? (secretInstalled.nhanh_webhook_verify_token
                        ? 'Đã cài trong bảng system_secrets.'
                        : 'Chưa cài trong bảng system_secrets — edge đang dùng Edge Secret NHANH_WEBHOOK_VERIFY_TOKEN dự phòng.')
                      : 'Chỉ Owner xem được trạng thái và lưu mã verify webhook.'}
                    {secretMigrationMissing && isOwner ? ' (Chưa chạy migration 20261208_system_secrets.sql nên chưa lưu được.)' : ''}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input type="password" autoComplete="new-password" value={secretInputs.nhanh_webhook_verify_token} onChange={(e) => setSecretInputs((v) => ({ ...v, nhanh_webhook_verify_token: e.target.value }))} placeholder="Dán mã verify webhook mới (xem trên open.nhanh.vn)..." className="flex-1 px-4 py-3 border border-slate-200 rounded-xl text-sm bg-white outline-none font-mono focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700" />
                    {hasPermission(permUser, 'owner.view_rotate_secrets') ? (<button type="button" onClick={() => handleSaveSecret('nhanh_webhook_verify_token')} disabled={secretSaving.nhanh_webhook_verify_token} className="px-4 py-3 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 transition whitespace-nowrap disabled:opacity-50 flex items-center justify-center gap-2">{secretSaving.nhanh_webhook_verify_token ? <Loader2 size={15} className="animate-spin" /> : <SaveIcon />} Lưu mã verify</button>) : (<LockedButton notice="Chỉ Owner mới được lưu secret (cần quyền owner.view_rotate_secrets)." className="px-4 py-3 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl whitespace-nowrap justify-center">Lưu mã verify</LockedButton>)}
                  </div>
                  {secretMsgs.nhanh_webhook_verify_token && <p className="text-xs text-slate-500 mt-2 leading-relaxed">{secretMsgs.nhanh_webhook_verify_token}</p>}
                  <p className="text-xs text-slate-500 mt-2 leading-relaxed">Lưu xong có hiệu lực ngay lần webhook sau, không cần deploy lại. Đổi mã này thì nhớ đổi cả mã verify webhook trong cài đặt app trên Nhanh.vn cho khớp, không webhook sẽ bị từ chối hết.</p>
                </div>
              </div>
              </>
            ) : (
              <LockedFeature msg="Chỉ Chủ sở hữu (Owner) hoặc Super Admin mới được quyền thay đổi cấu hình kết nối Nhanh.vn." />
            )}
          </div>


          </>)}
          {(activeTab === 'connect' && activeSub === 'drive') && (<>
          {/* SECTION: GOOGLE DRIVE VIDEO KHIẾU NẠI (chỉ Owner) */}
          {isOwner && (
            <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
              <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 pb-4 mb-6 border-b border-slate-200"><Database size={20} className="text-emerald-600"/> Google Drive video khiếu nại</h2>
              <div className={`mb-5 p-4 rounded-xl border flex items-center gap-3 text-sm font-bold shadow-sm ${driveStatus?.connected ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}`}>
                {driveStatus?.connected ? <CheckCircle2 size={20} className="flex-shrink-0"/> : <AlertTriangle size={20} className="flex-shrink-0"/>}
                <span>
                  {driveStatus?.connected
                    ? 'Đã kết nối Drive bằng quyền drive.file.'
                    : 'Chưa có token Drive mới trong hệ thống; WMS vẫn đang dùng cấu hình dự phòng cũ.'}
                  {driveStatus?.connectedAt && <span className="block text-xs font-medium opacity-80 mt-1">Kết nối lúc {new Date(driveStatus.connectedAt).toLocaleString('vi-VN')}{driveStatus.connectedBy ? ` bởi ${driveStatus.connectedBy}` : ''}</span>}
                </span>
              </div>
              {driveMessage && <p className="text-sm font-medium text-slate-600 mb-5">{driveMessage}</p>}
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <button type="button" onClick={handleConnectDrive} disabled={driveLoading} className="px-5 py-3 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 transition disabled:opacity-50 flex items-center justify-center gap-2">
                  {driveLoading ? <Loader2 size={16} className="animate-spin"/> : <ExternalLink size={16}/>}
                  {driveStatus?.connected ? 'Kết nối lại Google Drive' : 'Kết nối Google Drive'}
                </button>
                <p className="text-xs text-slate-500 leading-relaxed">Đăng nhập tài khoản Drive 5TB và đồng ý quyền tạo/sửa file do WMS tạo. Token được lưu ở máy chủ, không hiển thị trên web.</p>
              </div>
              {driveStatus?.redirectUri && <p className="text-xs text-slate-500 mt-4 leading-relaxed">Callback cần khai trong Google Cloud: <span className="font-mono break-all">{driveStatus.redirectUri}</span></p>}
            </div>
          )}

          </>)}
          {(activeTab === 'operations' && activeSub === 'reasons') && (<>
          {/* SECTION: DANH MỤC LÝ DO ĐƠN CHƯA ĐÓNG GÓI */}
          <UnpackedReasonCatalogSettings canEdit={canEditConfig} userEmail={currentUserEmail} />

          </>)}
          {(activeTab === 'connect' && activeSub === 'sheets') && (<>
          {/* SECTION 2: GOOGLE SHEETS */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 border-b border-slate-200 pb-4">
              <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2"><Database size={20} className="text-indigo-600"/> Liên kết Google Sheets</h2>
              <div className="flex gap-2">
                {hasPermission(permUser, 'sheets.scan') ? (
                  <button onClick={() => handleTriggerSyncSheets('daily')} disabled={syncDailyLoading || syncPrintLoading} className="px-4 py-2 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-sm font-bold rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer">
                    {syncDailyLoading ? <Loader2 size={16} className="animate-spin"/> : <RefreshCcw size={16}/>} Quét đơn đi
                  </button>
                ) : (
                  <LockedButton notice="Bạn không có quyền quét Google Sheet (cần quyền sheets.scan)." className="px-4 py-2 bg-slate-100 border border-slate-200 text-slate-400 text-sm font-bold rounded-lg">Quét đơn đi</LockedButton>
                )}
                {hasPermission(permUser, 'sheets.scan') ? (
                  <button onClick={() => handleTriggerSyncSheets('print')} disabled={syncDailyLoading || syncPrintLoading} className="px-4 py-2 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 text-sm font-bold rounded-lg transition-colors flex items-center gap-2 disabled:opacity-50 cursor-pointer">
                    {syncPrintLoading ? <Loader2 size={16} className="animate-spin"/> : <RefreshCcw size={16}/>} Quét đơn in
                  </button>
                ) : (
                  <LockedButton notice="Bạn không có quyền quét Google Sheet (cần quyền sheets.scan)." className="px-4 py-2 bg-slate-100 border border-slate-200 text-slate-400 text-sm font-bold rounded-lg">Quét đơn in</LockedButton>
                )}
              </div>
            </div>

            {sheetMessage && <div className={`p-4 mb-6 rounded-xl font-bold text-sm shadow-sm flex gap-2 ${sheetMessage.includes('Lỗi') ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}><CheckCircle2 size={18}/> {sheetMessage}</div>}
            {dailyScanMessage && <div className={`p-4 mb-4 rounded-xl font-bold text-sm shadow-sm flex gap-2 ${dailyScanMessage.includes('Lỗi') || dailyScanMessage.includes('Thất bại') ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}><CheckCircle2 size={18}/> Đơn đi: {dailyScanMessage}</div>}
            {dailySummary && !dailySummary.error && !dailySummary.skipped && (
              <div className="p-4 mb-4 rounded-xl text-sm font-medium bg-slate-50 text-slate-700 border border-slate-200">
                Kết quả quét đơn đi: {dailySummary.total_rows_parsed ?? 0} dòng dữ liệu, khớp {dailySummary.matched ?? 0} đơn (theo ID: {dailySummary.matched_by_id ?? 0}, theo mã vận đơn: {dailySummary.matched_by_carrier ?? 0}), cập nhật {dailySummary.final_unique_updated ?? 0} đơn, không tìm thấy {dailySummary.missing_count ?? dailySummary.skipped_not_found ?? 0} mã, ngày không hợp lệ {dailySummary.skipped_invalid_date ?? 0} dòng.
              </div>
            )}
            {canEditSensitiveConfig && dailySummary && !dailySummary.error && !dailySummary.skipped && dailyMissing.length > 0 && (
              <div className="mb-4 bg-white p-5 rounded-2xl border border-amber-200">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <h3 className="text-base font-bold text-slate-800">Log đơn đi có trong sheet nhưng database không tìm thấy — {dailyMissing.length} dòng (chỉ Owner và Super Admin thấy)</h3>
                  <button onClick={downloadDailyMissingCsv} className="px-4 py-2 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap">Tải danh sách (CSV)</button>
                </div>
                <p className="text-sm text-slate-500 font-medium mb-3">Bảng hiển thị tối đa 500 dòng đầu, file CSV tải về đủ toàn bộ. Dòng sheet tính từ hàng 1 là tiêu đề.</p>
                <div className="overflow-auto max-h-96 border border-slate-100 rounded-xl">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 sticky top-0 z-10">
                      <tr className="text-left text-xs font-bold text-slate-500 uppercase border-b border-slate-200">
                        <th className="px-4 py-3">Dòng sheet</th>
                        <th className="px-4 py-3">Mã gốc trong sheet</th>
                        <th className="px-4 py-3">Mã chuẩn hóa</th>
                        <th className="px-4 py-3">Ngày trong sheet</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dailyMissing.slice(0, 500).map((m, i) => (
                        <tr key={i} className="border-t border-slate-100 hover:bg-slate-50 transition-colors">
                          <td className="px-4 py-3 font-bold">{m.sheet_row}</td>
                          <td className="px-4 py-3 font-medium">{(m.codes || []).map(c => `${c.header}: ${c.raw}`).join(' | ')}</td>
                          <td className="px-4 py-3 font-medium">{(m.codes || []).map(c => c.cleaned).filter(Boolean).join(' | ')}</td>
                          <td className="px-4 py-3">{m.date_raw}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {dailySummary.conflicts && dailySummary.conflicts.length > 0 && (
                  <p className="mt-3 text-sm font-bold text-amber-700">Cảnh báo xung đột: {dailySummary.conflicts.length} dòng có 2 cột mã khớp 2 đơn khác nhau, hệ thống đã ưu tiên cột đứng trước. Kiểm tra lại các dòng này trong file CSV nếu cần — chi tiết xung đột nằm trong phản hồi quét.</p>
                )}
              </div>
            )}
            {canEditSensitiveConfig && dailySummary && !dailySummary.error && !dailySummary.skipped && (dailySummary.missing_count ?? 0) > 0 && dailyMissing.length === 0 && (
              <div className="p-4 mb-4 rounded-xl font-bold text-sm bg-amber-50 text-amber-700 border border-amber-200">Có {dailySummary.missing_count} mã không tìm thấy, nhưng backend không trả danh sách chi tiết (có thể do phiên đăng nhập hết hạn hoặc quyền chưa phải Owner/Super Admin). Thử đăng nhập lại rồi quét lại.</div>
            )}
            {printScanMessage && <div className={`p-4 mb-4 rounded-xl font-bold text-sm shadow-sm flex gap-2 ${printScanMessage.includes('Lỗi') || printScanMessage.includes('Thất bại') ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}><CheckCircle2 size={18}/> Đơn in: {printScanMessage}</div>}
            {printSummary && !printSummary.error && !printSummary.skipped && (
              <div className="p-4 mb-6 rounded-xl text-sm font-medium bg-slate-50 text-slate-700 border border-slate-200">
                Kết quả quét đơn in: {printSummary.total_rows_parsed ?? 0} dòng dữ liệu, khớp {printSummary.matched ?? 0} đơn (theo ID: {printSummary.matched_by_id ?? 0}, theo mã vận đơn: {printSummary.matched_by_carrier ?? 0}), cập nhật {printSummary.final_unique_updated ?? 0} đơn, không tìm thấy {printSummary.missing_count ?? printSummary.skipped_not_found ?? 0} mã, ngày không hợp lệ {printSummary.skipped_invalid_date ?? 0} dòng.
              </div>
            )}

            {canEditSensitiveConfig && printSummary && !printSummary.error && !printSummary.skipped && printMissing.length > 0 && (
              <div className="mb-6 bg-white p-5 rounded-2xl border border-amber-200">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
                  <h3 className="text-base font-bold text-slate-800">Log đơn in có trong sheet nhưng database không tìm thấy — {printMissing.length} dòng (chỉ Owner và Super Admin thấy)</h3>
                  <button onClick={downloadPrintMissingCsv} className="px-4 py-2 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap">Tải danh sách (CSV)</button>
                </div>
                <p className="text-sm text-slate-500 font-medium mb-3">Bảng hiển thị tối đa 500 dòng đầu, file CSV tải về đủ toàn bộ. Dòng sheet tính từ hàng 1 là tiêu đề.</p>
                <div className="overflow-auto max-h-96 border border-slate-100 rounded-xl">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 sticky top-0 z-10">
                      <tr className="text-left text-xs font-bold text-slate-500 uppercase border-b border-slate-200">
                        <th className="px-4 py-3">Dòng sheet</th>
                        <th className="px-4 py-3">Mã gốc trong sheet</th>
                        <th className="px-4 py-3">Mã chuẩn hóa</th>
                        <th className="px-4 py-3">Ngày trong sheet</th>
                      </tr>
                    </thead>
                    <tbody>
                      {printMissing.slice(0, 500).map((m, i) => (
                        <tr key={i} className="border-t border-slate-100 hover:bg-slate-50 transition-colors">
                          <td className="px-4 py-3 font-bold">{m.sheet_row}</td>
                          <td className="px-4 py-3 font-medium">{(m.codes || []).map(c => `${c.header}: ${c.raw}`).join(' | ')}</td>
                          <td className="px-4 py-3 font-medium">{(m.codes || []).map(c => c.cleaned).filter(Boolean).join(' | ')}</td>
                          <td className="px-4 py-3">{m.date_raw}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {printSummary.conflicts && printSummary.conflicts.length > 0 && (
                  <p className="mt-3 text-sm font-bold text-amber-700">Cảnh báo xung đột: {printSummary.conflicts.length} dòng có 2 cột mã khớp 2 đơn khác nhau, hệ thống đã ưu tiên cột đứng trước. Kiểm tra lại các dòng này trong file CSV nếu cần — chi tiết xung đột nằm trong phản hồi quét.</p>
                )}
              </div>
            )}
            {canEditSensitiveConfig && printSummary && !printSummary.error && !printSummary.skipped && (printSummary.missing_count ?? 0) > 0 && printMissing.length === 0 && (
              <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-amber-50 text-amber-700 border border-amber-200">Có {printSummary.missing_count} mã không tìm thấy, nhưng backend không trả danh sách chi tiết (có thể do phiên đăng nhập hết hạn hoặc quyền chưa phải Owner/Super Admin). Thử đăng nhập lại rồi quét lại.</div>
            )}

            {canEditSensitiveConfig ? (
              <div className="space-y-6">
                <div className="bg-slate-50 p-5 rounded-2xl border border-slate-100">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
                        <div className="md:col-span-3">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Link Sheet Đơn Đi (Log)</label>
                            <input type="text" value={sheetDailyUrl} onChange={e => setSheetDailyUrl(e.target.value)} placeholder="https://docs.google.com/..." className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Mã GID</label>
                            <input type="text" value={sheetDailyGid} onChange={e => setSheetDailyGid(e.target.value)} placeholder="0" className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                        </div>
                    </div>
                    {dailyLastScan && <p className="mt-3 text-xs text-slate-500 font-medium">Lần quét đơn đi trước: {new Date(dailyLastScan).toLocaleString('vi-VN')}</p>}
                    {renderSheetMapEditor('daily', dailyMap, setDailyMap)}
                </div>

                <div className="bg-slate-50 p-5 rounded-2xl border border-slate-100">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
                        <div className="md:col-span-3">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Link Sheet Đơn In (Giao việc)</label>
                            <input type="text" value={sheetPrintUrl} onChange={e => setSheetPrintUrl(e.target.value)} placeholder="https://docs.google.com/..." className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Mã GID</label>
                            <input type="text" value={sheetPrintGid} onChange={e => setSheetPrintGid(e.target.value)} placeholder="1245667" className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                        </div>
                    </div>
                    {printLastScan && <p className="mt-3 text-xs text-slate-500 font-medium">Lần quét đơn in trước: {new Date(printLastScan).toLocaleString('vi-VN')}</p>}
                    {renderSheetMapEditor('print', printMap, setPrintMap)}
                </div>

                <div className="bg-slate-50 p-5 rounded-2xl border border-slate-100">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
                        <div className="md:col-span-3">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Link Sheet Hàng Đặt Chưa Về (AMELIE)</label>
                            <input type="text" value={sheetOrderedUrl} onChange={e => setSheetOrderedUrl(e.target.value)} placeholder="https://docs.google.com/..." className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                            <p className="mt-2 text-xs text-slate-500 font-medium leading-relaxed">Sổ đặt hàng từ xưởng của kho AMELIE — hàng 1 cần có 3 cột: Ngày, Mã (mã SKU, vd 26AD8-RH685P-GN-S), Số lượng chưa về. Trang Check hàng giục về dùng sheet này để hiện ngày đặt gần nhất + SL chưa về của từng sản phẩm. Sheet phải để công khai (ai có link cũng xem được) như 2 sheet trên.</p>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Mã GID</label>
                            <input type="text" value={sheetOrderedGid} onChange={e => setSheetOrderedGid(e.target.value)} placeholder="0" className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                        </div>
                    </div>
                    {orderedLastScan && <p className="mt-3 text-xs text-slate-500 font-medium">Lần đọc sheet hàng đặt chưa về (AMELIE) trước: {new Date(orderedLastScan).toLocaleString('vi-VN')}</p>}
                </div>

                <div className="bg-slate-50 p-5 rounded-2xl border border-slate-100">
                    <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
                        <div className="md:col-span-3">
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Link Sheet Hàng Đặt Chưa Về (LUNARA)</label>
                            <input type="text" value={sheetOrderedLunaraUrl} onChange={e => setSheetOrderedLunaraUrl(e.target.value)} placeholder="https://docs.google.com/..." className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                            <p className="mt-2 text-xs text-slate-500 font-medium leading-relaxed">Sổ đặt hàng từ xưởng của kho LUNARA — cùng cấu trúc 3 cột như sheet AMELIE (Ngày, Mã SKU, Số lượng chưa về). Trang Check hàng giục về hiện riêng 1 dòng cho kho LUNARA.</p>
                        </div>
                        <div>
                            <label className="block text-xs font-bold text-slate-500 uppercase mb-2 tracking-wider">Mã GID</label>
                            <input type="text" value={sheetOrderedLunaraGid} onChange={e => setSheetOrderedLunaraGid(e.target.value)} placeholder="0" className="w-full text-sm border border-slate-200 rounded-xl px-4 py-3 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-white"/>
                        </div>
                    </div>
                    {orderedLunaraLastScan && <p className="mt-3 text-xs text-slate-500 font-medium">Lần đọc sheet hàng đặt chưa về (LUNARA) trước: {new Date(orderedLunaraLastScan).toLocaleString('vi-VN')}</p>}
                </div>

                <div className="flex justify-end">
                    <button onClick={handleSaveConfig} disabled={syncLoading} className="px-8 py-3 bg-emerald-600 text-white text-sm font-bold rounded-xl shadow-md hover:bg-emerald-700 transition-colors cursor-pointer disabled:opacity-50">
                        Lưu cấu hình liên kết
                    </button>
                </div>
              </div>
            ) : (
              <LockedFeature msg="Chỉ Chủ sở hữu (Owner) hoặc Super Admin mới được quyền thay đổi link Google Sheet đơn in / đơn đi." />
            )}
          </div>

          </>)}
          {(activeTab === 'operations' && activeSub === 'sync') && (<>
          {/* SECTION 3: ĐỒNG BỘ CỤC BỘ (MANUAL SYNC) */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
            <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 mb-2">
              <DownloadCloud size={20} className="text-blue-600"/> Đồng bộ dữ liệu thủ công
            </h2>
            <p className="text-sm text-slate-500 font-medium border-b border-slate-200 pb-6 mb-6">Sử dụng khi Webhook bị lỗi hoặc cần ép hệ thống cập nhật tức thì (Force Sync).</p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Đơn hàng */}
              <div className="bg-blue-50/50 p-6 rounded-2xl border border-blue-100/60 flex flex-col justify-between">
                <div>
                  <h3 className="font-bold text-blue-900 mb-1">Đồng bộ Đơn hàng</h3>
                  <p className="text-xs text-blue-700/70 mb-4">Quét các trạng thái đơn hàng bị miss do hệ thống Nhanh quá tải.</p>
                </div>
                <div className="flex items-center gap-3">
                  <select value={syncDays} onChange={e => setSyncDays(e.target.value)} disabled={isSyncingOrder} className="px-4 py-2.5 border border-blue-200 bg-white rounded-xl text-sm font-bold text-blue-900 outline-none focus:ring-2 focus:ring-slate-500/20 cursor-pointer disabled:opacity-50 flex-1">
                    <option value={1}>1 ngày qua</option>
                    <option value={3}>3 ngày qua</option>
                    <option value={7}>7 ngày qua</option>
                    <option value={30}>30 ngày qua</option>
                  </select>
                  {hasPermission(permUser, 'sync.trigger') ? (<button onClick={handleSyncOrdersData} disabled={isSyncingOrder} className="px-5 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl shadow-sm hover:bg-emerald-700 transition disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2">
                    {isSyncingOrder ? <Loader2 size={16} className="animate-spin" /> : <DownloadCloud size={16} />} Kéo
                  </button>) : (<LockedButton notice="Bạn không có quyền đồng bộ đơn hàng (cần quyền sync.trigger)." className="px-5 py-2.5 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl shadow-sm justify-center">Kéo</LockedButton>)}
                </div>
                {syncOrderMessage && <p className={`mt-3 text-xs font-bold ${syncOrderStatus === 'error' ? 'text-red-500' : 'text-blue-600'}`}>{syncOrderMessage}</p>}
              </div>

              {/* Hàng hóa */}
              <div className="bg-slate-50 p-6 rounded-2xl border border-slate-200/60 flex flex-col justify-between">
                <div>
                  <h3 className="font-bold text-slate-800 mb-1">Sản phẩm & Tồn kho</h3>
                  <p className="text-xs text-slate-500 mb-4">Cập nhật nhanh Tồn kho thực tế hoặc Quét toàn bộ Danh bạ SP.</p>
                </div>
                <div className="flex items-center gap-3">
                  {hasPermission(permUser, 'inventory.sync') ? (<button onClick={handleSyncInventoryOnly} disabled={isSyncingInventory || isSyncingMaster} className="flex-1 px-4 py-2.5 bg-amber-500 hover:bg-amber-600 text-white text-sm font-bold rounded-xl shadow-md transition disabled:opacity-50 cursor-pointer flex justify-center gap-2">
                    {isSyncingInventory ? <Loader2 size={16} className="animate-spin"/> : <Zap size={16}/>} Tồn kho
                  </button>) : (<LockedButton notice="Bạn không có quyền đồng bộ tồn kho (cần quyền inventory.sync)." className="flex-1 px-4 py-2.5 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl shadow-md justify-center">Tồn kho</LockedButton>)}
                  {hasPermission(permUser, 'inventory.sync') ? (<button onClick={handleSyncMasterData} disabled={isSyncingInventory || isSyncingMaster} className="flex-1 px-4 py-2.5 bg-slate-800 hover:bg-slate-900 text-white text-sm font-bold rounded-xl shadow-md transition disabled:opacity-50 cursor-pointer flex justify-center gap-2">
                    {isSyncingMaster ? <Loader2 size={16} className="animate-spin"/> : <PackageSearch size={16}/>} Master
                  </button>) : (<LockedButton notice="Bạn không có quyền đồng bộ danh mục sản phẩm (cần quyền inventory.sync)." className="flex-1 px-4 py-2.5 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl shadow-md justify-center">Master</LockedButton>)}
                </div>
                {syncProductMessage && <p className="mt-3 text-xs font-bold text-slate-600">{syncProductMessage}</p>}
              </div>

              {/* Trả hàng */}
              <div className="md:col-span-2 bg-indigo-50/50 p-6 rounded-2xl border border-indigo-100/60 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div>
                  <h3 className="font-bold text-indigo-900 mb-1 flex items-center gap-2"><RefreshCcw size={16}/> Đồng bộ Đơn Trả Hàng (Returns)</h3>
                  <p className="text-xs text-indigo-700/70">Kéo danh sách hoàn hàng từ Shopee, TikTok, Lazada về hệ thống.</p>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-indigo-900">Từ ngày</span>
                    <input type="date" value={syncReturnsFrom} onChange={e => setSyncReturnsFrom(e.target.value)} className="text-sm border border-indigo-200 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium bg-white" />
                    <span className="text-xs font-bold text-indigo-900">Đến ngày</span>
                    <input type="date" value={syncReturnsTo} onChange={e => setSyncReturnsTo(e.target.value)} className="text-sm border border-indigo-200 rounded-lg px-3 py-2 outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium bg-white" />
                    <span className="text-xs text-indigo-700/70">Theo ngày cập nhật trên Nhanh, mặc định 30 ngày gần nhất.</span>
                  </div>
                  {syncReturnsMessage.text && <p className={`mt-2 text-xs font-bold ${syncReturnsMessage.type === 'error' ? 'text-red-500' : 'text-indigo-600'}`}>{syncReturnsMessage.text}</p>}
                </div>
                {cleanProgress && (
                <div className="p-4 mb-6 rounded-xl border border-slate-200 bg-white text-sm font-medium text-slate-700">
                  Đã xóa: <strong>{cleanProgress.totalDeleted} dòng</strong> · Số lô: {cleanProgress.rounds}
                  {cleanProgress.remaining && (<span> · Còn lại: {Object.entries(cleanProgress.remaining).filter(([, v]) => (v ?? 0) > 0).map(([k, v]) => `${k}: ${v}`).join(', ') || '0 dòng'}</span>)}
                </div>
              )}

              {(hasPermission(permUser, 'returns.sync') || hasPermission(permUser, 'sync.trigger')) ? (
                  <button onClick={handleSyncReturns} disabled={isSyncingReturns} className="w-full sm:w-auto px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl shadow-sm transition disabled:opacity-50 cursor-pointer flex justify-center items-center gap-2 whitespace-nowrap">
                    {isSyncingReturns ? <Loader2 size={16} className="animate-spin"/> : <DownloadCloud size={16}/>} Kéo Hoàn Hàng
                  </button>
                ) : (
                  <LockedButton notice="Bạn không có quyền kéo đơn Trả hàng hoàn tiền (cần quyền returns.sync)." className="w-full sm:w-auto px-6 py-2.5 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl shadow-sm justify-center whitespace-nowrap">Kéo Hoàn Hàng</LockedButton>
                )}
              </div>
            </div>
          </div>

          </>)}
          {(activeTab === 'operations' && activeSub === 'print') && (<>
          {/* SECTION 4: FILTER & PRIORITY */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
            <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 pb-4 mb-6 border-b border-slate-200"><Settings size={20} className="text-slate-600"/> Cấu hình Lọc & Ưu tiên Đơn In</h2>
            {filterMessage && <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-slate-50 text-slate-700 border border-slate-200 flex gap-2"><CheckCircle2 size={18}/>{filterMessage}</div>}
            
            <form onSubmit={handleSaveFilter} className="space-y-8">
              {/* Lọc Trạng Thái */}
              <div>
                <label className="block text-sm font-bold text-slate-800 mb-3">1. Các trạng thái đơn hiển thị trên App In</label>
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 p-5 bg-slate-50/50 border border-slate-200 rounded-2xl max-h-64 overflow-y-auto custom-scrollbar">
                  {statusList.map(status => (
                    <label key={status.id} className={`flex items-center gap-3 cursor-pointer p-3 rounded-xl border transition shadow-sm ${filterConfigs.allowed_statuses.includes(String(status.id)) ? 'bg-slate-100 border-slate-300' : 'bg-white border-slate-200 hover:bg-slate-50'}`}>
                      <input type="checkbox" className="w-4 h-4 cursor-pointer accent-slate-700" checked={filterConfigs.allowed_statuses.includes(String(status.id))} onChange={() => handleStatusToggle(status.id)} />
                      <span className="text-xs font-bold text-slate-700 leading-tight">
                        <span className="text-slate-400 mr-1 opacity-70">[{status.id}]</span><br/>{status.name}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              
              {/* Sắp xếp ưu tiên */}
              <div>
                <label className="block text-sm font-bold text-slate-800 mb-3">2. Thứ tự ưu tiên (Kéo thả để sắp xếp)</label>
                <div className="flex flex-col sm:flex-row gap-3 mb-5">
                    <select value={selectedNewPriority} onChange={(e) => setSelectedNewPriority(e.target.value)} className="flex-1 px-4 py-3 border border-slate-200 rounded-xl bg-slate-50 font-bold text-sm outline-none cursor-pointer focus:ring-2 focus:ring-slate-500/20 transition">
                        <option value="">-- Chọn luật ưu tiên để thêm --</option>
                        {dynamicOptions.filter(opt => !priorities.some(p => p.id === opt.id)).map(opt => (
                            <option key={opt.id} value={opt.id}>{opt.label}</option>
                        ))}
                    </select>
                    <button type="button" onClick={handleAddPriority} className="bg-white border border-slate-300 text-slate-700 px-8 py-3 rounded-xl text-sm font-bold shadow-sm hover:bg-slate-50 cursor-pointer transition whitespace-nowrap">Thêm luật</button>
                </div>
                
                <div className="space-y-2.5 bg-slate-50/80 p-5 border border-slate-200 rounded-2xl min-h-[120px]">
                  {priorities.length === 0 && <p className="text-slate-400 text-sm font-medium text-center py-6 border-2 border-dashed border-slate-200 rounded-xl">Chưa có luật ưu tiên nào được chọn.</p>}
                  {priorities.map((item, index) => (
                    <div key={item.id} draggable onDragStart={(e) => handleDragStart(e, index)} onDragOver={(e) => e.preventDefault()} onDrop={(e) => handleDrop(e, index)}
                      className="flex items-center justify-between p-3.5 bg-white border border-slate-200 rounded-xl shadow-sm cursor-grab active:cursor-grabbing hover:border-slate-400 transition group"
                    >
                      <div className="flex items-center gap-3">
                        <div className="text-slate-300">⋮⋮</div>
                        <span className="font-bold text-sm text-slate-700 flex items-center gap-3">
                          <span className="bg-slate-100 text-slate-500 px-2 py-0.5 rounded text-xs font-bold w-6 text-center">{index + 1}</span>
                          {item.label}
                        </span>
                      </div>
                      <button type="button" onClick={() => handleRemovePriority(item.id)} className="text-red-400 hover:text-red-600 hover:bg-red-50 p-2 rounded-lg cursor-pointer transition opacity-50 group-hover:opacity-100"><X size={16}/></button>
                    </div>
                  ))}
                </div>
              </div>
              
              <button type="submit" disabled={filterLoading} className="w-full bg-emerald-600 text-white font-bold py-3.5 rounded-xl shadow-md hover:bg-emerald-700 transition cursor-pointer text-sm flex items-center justify-center gap-2">
                {filterLoading ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18}/>} Lưu Cấu hình Lọc & Ưu tiên
              </button>
            </form>
          </div>

          </>)}
          {(activeTab === 'operations' && activeSub === 'print') && (<>
          {/* SECTION: CÀI ĐẶT IN ĐƠN (cảnh báo khách + mẫu bill/người gửi;
              lọc & ưu tiên ở khối ngay trên, cùng 1 mục) */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
            <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 pb-4 mb-6 border-b border-slate-200"><Printer size={20} className="text-blue-600" /> Cài đặt in đơn</h2>
            <PrintOrderSettings canEdit={canEditSensitiveConfig} userEmail={currentUserEmail} />
            <div className="border-t border-slate-200 mt-8 pt-8">
              {canEditSensitiveConfig ? (
                <PrintSettings />
              ) : (
                <LockedFeature msg="Chỉ Chủ sở hữu (Owner) hoặc Super Admin mới được quyền thay đổi mẫu bill / thông tin người gửi." />
              )}
            </div>
          </div>

          </>)}
          {(activeTab === 'notifications' && activeSub === 'themes') && (<>
          {/* SECTION: GIAO DIỆN TẾT NGUYÊN ĐÁN (quyền admin.themes) */}
          {hasPermission(permUser, 'admin.themes') && (
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border-2 border-[#E7BD68]/60 mt-8">
            <h2 className="text-xl font-bold mb-1 text-slate-900 flex items-center gap-2">
              <PartyPopper size={22} className="text-[#8F1420]" /> Giao diện Tết Nguyên Đán {tetYearLabel}
            </h2>
            <p className="text-sm text-slate-500 mb-4 font-medium max-w-3xl leading-relaxed">
              Bật để toàn bộ app khoác áo Tết Hoàng Gia (đỏ rượu vang – vàng kim): sidebar đỏ, banner "Chúc Mừng Năm Mới", dải chữ "Tân Xuân Đại Cát – Vạn Sự Như Ý", hoa mai rơi, và widget "Đếm ngược Tết về" ở góc dưới phải (đếm tới mùng 1 Tết {tetCanChi}, {tetDate}). Tắt thì app về giao diện thường ngay, không cần F5.
            </p>
            {tetMessage && (
              <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">
                {tetMessage}
              </div>
            )}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
              <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${tetEnabled ? 'bg-[#FFF8EA] text-[#8F1420] border border-[#E7BD68]' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>
                {tetEnabled ? 'Đang bật giao diện Tết' : 'Đang tắt giao diện Tết'}
              </span>
              <div className={tetLoading ? 'opacity-50 pointer-events-none' : ''}>
                <ToggleSwitch checked={tetEnabled} onChange={handleToggleTet} color="bg-[#8F1420]" />
              </div>
            </div>
            <div className="mt-6 pt-5 border-t border-slate-200">
              <div className="text-sm font-bold text-slate-900 mb-1">Cài đặt Tết — sang năm mới chỉ đổi 3 ô này, không cần sửa giao diện</div>
              <p className="text-xs text-slate-500 mb-4">Ngày mùng 1 quyết định mốc đếm ngược (đếm tới 00:00 ngày đó); năm và can chi chỉ là nhãn hiển thị trên banner, câu đối và widget đếm ngược.</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 max-w-2xl">
                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Ngày mùng 1 Tết</span>
                  <input type="date" value={tetDate} onChange={(e) => setTetDate(e.target.value)} className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#8F1420]" />
                </label>
                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Năm hiển thị</span>
                  <input type="text" value={tetYearLabel} onChange={(e) => setTetYearLabel(e.target.value)} placeholder="2027" className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#8F1420]" />
                </label>
                <label className="block">
                  <span className="text-xs font-bold text-slate-700">Can chi</span>
                  <input type="text" value={tetCanChi} onChange={(e) => setTetCanChi(e.target.value)} placeholder="Đinh Mùi" className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#8F1420]" />
                </label>
              </div>
              <button onClick={handleSaveTetSettings} disabled={tetSettingsLoading} className="mt-4 px-4 py-2 rounded-lg bg-[#8F1420] text-white text-sm font-bold hover:bg-[#6d0e18] disabled:opacity-50">
                {tetSettingsLoading ? 'Đang lưu...' : 'Lưu cài đặt Tết'}
              </button>
            </div>
          </div>
          )}

          </>)}
          {(activeTab === 'notifications' && activeSub === 'themes') && (<>
          {/* SECTION: GIAO DIỆN GIÁNG SINH (quyền admin.themes) */}
          {hasPermission(permUser, 'admin.themes') && (
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border-2 border-[#14532d]/50 mt-8">
            <h2 className="text-xl font-bold mb-1 text-slate-900 flex items-center gap-2">
              <TreePine size={22} className="text-[#0B3D2E]" /> Giao diện Giáng sinh 2026
            </h2>
            <p className="text-sm text-slate-500 mb-4 font-medium max-w-3xl leading-relaxed">
              Bật để toàn bộ app khoác áo Giáng sinh (xanh lá đậm – đỏ – vàng kim): tuyết rơi khắp màn hình, mũ Noel trên avatar, banner "Merry Christmas", widget đếm ngược tới 25/12/2026 ở góc dưới phải, và công tắc nhạc không lời ngay dưới đây. Tắt thì app về giao diện thường ngay, không cần F5. Nếu Tết và Giáng sinh cùng bật thì Giáng sinh ưu tiên.
            </p>
            {christmasMessage && (
              <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">
                {christmasMessage}
              </div>
            )}
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
              <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${christmasEnabled ? 'bg-[#F0FDF4] text-[#0B3D2E] border border-[#14532d]' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>
                {christmasEnabled ? 'Đang bật giao diện Giáng sinh' : 'Đang tắt giao diện Giáng sinh'}
              </span>
              <div className={christmasLoading ? 'opacity-50 pointer-events-none' : ''}>
                <ToggleSwitch checked={christmasEnabled} onChange={handleToggleChristmas} color="bg-[#0B3D2E]" />
              </div>
            </div>
            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-3 mt-4 pt-4 border-t border-slate-100">
              <span className="text-sm font-bold text-slate-700 whitespace-nowrap">Nhạc nền Giáng sinh</span>
              <ToggleSwitch checked={christmasMusicOn} onChange={handleToggleChristmasMusic} color="bg-[#C1272D]" />
              <span className="text-xs text-slate-500 font-medium">{CHRISTMAS_MUSIC_CREDIT} · Bật là phát ngay trên trình duyệt này.</span>
            </div>
          </div>
          )}

          </>)}
          {(activeTab === 'operations' && activeSub === 'restock') && (<>
          {/* SECTION: CÀI ĐẶT BÁO CÁO CHECK HÀNG GIỤC VỀ */}
          {canEditConfig && (
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80 mt-8">
            <h2 className="text-xl font-bold mb-1 text-slate-900 flex items-center gap-2">
              <PackageSearch size={22} className="text-[#8F1420]" /> Cài đặt báo cáo Check hàng giục về
            </h2>
            <p className="text-sm text-slate-500 mb-4 font-medium max-w-3xl leading-relaxed">
              Trang "Check hàng giục về" (mục Đơn in) tính các đơn tạo hơn N ngày mà vẫn chưa đủ hàng, tổng hợp theo sản phẩm còn thiếu.
              Đổi số ngày ở đây rồi mở lại trang (hoặc bấm Tải lại) để thấy số liệu mới.
            </p>
            {urgeDaysMessage && (
              <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">
                {urgeDaysMessage}
              </div>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="text-xs font-bold text-slate-700">Số ngày N (đơn tạo hơn N ngày)</span>
                <input type="number" min="1" step="1" value={urgeDays} onChange={(e) => setUrgeDays(e.target.value)} className="mt-1 w-32 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#8F1420]" />
              </label>
              <button onClick={handleSaveUrgeDays} disabled={urgeDaysLoading} className="px-4 py-2 rounded-lg bg-[#8F1420] text-white text-sm font-bold hover:bg-[#6d0e18] disabled:opacity-50">
                {urgeDaysLoading ? 'Đang lưu...' : 'Lưu số ngày'}
              </button>
            </div>
          </div>
          )}

          </>)}
          {(activeTab === 'operations' && activeSub === 'netpost') && (<>
          {/* SECTION: CÀI ĐẶT TRA CỨU CƯỚC NETPOST — CÂN NẶNG TRUNG BÌNH 1 SẢN PHẨM (CHỈ OWNER) */}
          {canEditConfig && (
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80 mt-8">
            <h2 className="text-xl font-bold mb-1 text-slate-900 flex items-center gap-2">
              <Truck size={22} className="text-[#8F1420]" /> Tra cứu cước Netpost — Cân nặng trung bình 1 sản phẩm
            </h2>
            <p className="text-sm text-slate-500 mb-4 font-medium max-w-3xl leading-relaxed">
              Trang tra cứu cước công khai có ô "Số lượng sản phẩm": nhập số lượng thì cân nặng tự tính bằng số lượng × cân nặng trung bình ở đây
              (ví dụ 10 sản phẩm × 0,7 kg = 7 kg) rồi tính cước theo cân nặng đó. Đổi số ở đây thì trang tra cứu lấy số mới ngay lần mở sau.
            </p>
            {netpostAvgProductWeightMessage && (
              <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">
                {netpostAvgProductWeightMessage}
              </div>
            )}
            <div className="flex flex-wrap items-end gap-3">
              <label className="block">
                <span className="text-xs font-bold text-slate-700">Cân nặng trung bình 1 sản phẩm (kg)</span>
                <input type="number" min="0.1" step="0.1" value={netpostAvgProductWeight} onChange={(e) => setNetpostAvgProductWeight(e.target.value)} className="mt-1 w-32 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#8F1420]" />
              </label>
              <button onClick={handleSaveNetpostAvgProductWeight} disabled={netpostAvgProductWeightLoading} className="px-4 py-2 rounded-lg bg-[#8F1420] text-white text-sm font-bold hover:bg-[#6d0e18] disabled:opacity-50">
                {netpostAvgProductWeightLoading ? 'Đang lưu...' : 'Lưu cân nặng'}
              </button>
            </div>
          </div>
          )}

          </>)}
          {(activeTab === 'monitor' && activeSub === 'database') && (<>
          {/* SECTION 7: DANGER ZONE (DB CLEANUP) */}
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border-2 border-red-100 mt-8 relative overflow-hidden">
            {/* Background warning pattern */}
                        <div className="relative z-10">
              <h2 className="text-xl font-bold mb-1 text-red-600 flex items-center gap-2">
                <AlertCircle size={22} /> Danger Zone: Dọn dẹp Database
              </h2>
              <p className="text-sm text-slate-500 font-medium max-w-3xl leading-relaxed border-b border-slate-200 pb-6 mb-6">
                Hành động này sẽ <strong className="text-red-500 font-bold">XÓA VĨNH VIỄN</strong> toàn bộ Dữ liệu giao dịch (Đơn hàng, Lịch sử, Hoàn hàng...) cũ hơn thời gian chọn để tiết kiệm dung lượng. Lần dọn này còn xóa cả <strong className="text-red-500 font-bold">log thao tác</strong> (Gửi/Sửa/Hủy/In), <strong className="text-red-500 font-bold">toàn bộ log xử lý đơn hoàn</strong> (job tick, job extension, lịch sử bắn mã, biên bản map tay đã hết hạn và đơn hạn chế đã hết hạn/thu hồi) cùng <strong className="text-red-500 font-bold">bản ghi check đơn gốc 71/74</strong> (trạng thái hãng + nhận hàng) cũ hơn mốc chọn. Master Data (SP) không bị ảnh hưởng.
              </p>
              
              {/* Progress Bar Storage */}
              <div className="bg-slate-50 p-5 rounded-2xl border border-slate-200 mb-6">
                <div className="flex justify-between items-end mb-2">
                  <div className="flex items-center gap-2 font-bold text-sm text-slate-700">
                    <HardDrive size={16} className="text-slate-400"/> Dung lượng Database
                  </div>
                  <div className="text-xs font-bold text-slate-500 tracking-wide">
                    {formatBytes(dbUsage.used)} / {formatBytes(dbUsage.total, 0)} ({dbUsagePercent}%)
                  </div>
                </div>
                <div className="w-full bg-slate-200 rounded-full h-2.5 overflow-hidden">
                  <div className={`h-2.5 rounded-full transition-all duration-1000 ${barColor}`} style={{width: `${dbUsagePercent}%`}}></div>
                </div>
              </div>

              {cleanMessage.text && (
                <div className={`p-4 mb-6 rounded-xl font-bold text-sm flex items-center gap-2 shadow-sm ${
                  cleanMessage.type === 'success' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 
                  cleanMessage.type === 'error' ? 'bg-red-50 text-red-700 border border-red-200' : 
                  'bg-white border-slate-200 text-slate-700 shadow-lg animate-pulse'
                }`}>
                  {cleanMessage.type === 'success' && <CheckCircle2 size={18} />}
                  {cleanMessage.type === 'error' && <AlertCircle size={18} />}
                  {cleanMessage.type === 'processing' && <Loader2 size={18} className="animate-spin text-red-500" />}
                  {cleanMessage.text}
                </div>
              )}

              {hasPermission(permUser, 'admin.db_cleanup') ? (
                <div className={`transition-all duration-300 p-6 rounded-2xl border ${confirmCleanStep ? 'bg-red-50/80 border-red-300' : 'bg-white border-slate-200 shadow-sm'}`}>
                  <div className="flex flex-col sm:flex-row gap-4 items-end">
                    <div className="flex-1 w-full">
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Chọn mốc thời gian xóa</label>
                      <select 
                        value={cleanDays} 
                        onChange={e => { setCleanDays(e.target.value); setConfirmCleanStep(false); }}
                        disabled={isCleaning || confirmCleanStep}
                        className="w-full px-4 py-3 border border-slate-200 rounded-xl text-sm font-bold text-slate-800 outline-none focus:ring-2 focus:ring-red-100 bg-white disabled:opacity-60 cursor-pointer transition"
                      >
                        <option value="90">Dữ liệu cũ hơn 90 ngày (3 tháng)</option>
                        <option value="180">Dữ liệu cũ hơn 180 ngày (6 tháng)</option>
                        <option value="365">Dữ liệu cũ hơn 365 ngày (1 năm)</option>
                      </select>
                    </div>
                    
                    <div className="w-full sm:w-auto flex gap-2">
                      {confirmCleanStep && (
                        <button onClick={() => setConfirmCleanStep(false)} disabled={isCleaning} className="px-5 py-3 bg-white border border-slate-300 text-slate-600 text-sm font-bold rounded-xl hover:bg-slate-50 transition cursor-pointer">
                          Hủy
                        </button>
                      )}
                      <button 
                        onClick={handleCleanData}
                        disabled={isCleaning}
                        className={`w-full sm:w-auto px-8 py-3 text-sm font-bold rounded-xl shadow-md transition cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50 ${
                          confirmCleanStep 
                            ? 'bg-red-600 text-white hover:bg-red-700 ring-4 ring-red-100 animate-pulse' 
                            : 'bg-white text-red-600 border border-red-200 hover:bg-red-50 hover:border-red-300'
                        }`}
                      >
                        {isCleaning ? <Loader2 size={18} className="animate-spin" /> : confirmCleanStep ? 'Bấm để Xóa Vĩnh Viễn!' : 'Dọn dẹp DB'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <LockedFeature msg="Bạn không có quyền dọn dẹp Database (cần quyền admin.db_cleanup — Owner tick riêng cho từng tài khoản)." />
              )}
            </div>
          </div>

          </>)}
          {(activeTab === 'monitor' && activeSub === 'maintenance') && (<>
          {/* SECTION 8: BAO TRI (404) - CHI OWNER, AN HAN VOI QUYEN KHAC (GIONG TAB THONG BAO) */}
          {canToggleMaintenance && (
          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border-2 border-slate-200 mt-8">
            <h2 className="text-xl font-bold mb-1 text-slate-900 flex items-center gap-2">
              <AlertTriangle size={22} className="text-slate-500" /> Bảo trì hệ thống (404)
            </h2>
            <p className="text-sm text-slate-500 mb-4 font-medium max-w-3xl leading-relaxed">
              Khi bật, tất cả mọi người trừ Owner sẽ chỉ thấy màn hình xám 404 Not Found, kể cả trang đăng nhập. Owner vẫn vào web bình thường để tắt lại, và sẽ thấy banner cảnh báo ở trên cùng.
            </p>
            <p className="text-xs font-bold text-red-600 mb-6 border-b border-slate-200 pb-6">
              Lưu ý: nếu Owner đăng xuất trong lúc đang bật bảo trì thì nhập mã khôi phục 6 số từ Google Authenticator ở trang 404 để vào lại trang đăng nhập (xem mục Mã khôi phục bên dưới).
            </p>
            {maintenanceMessage && (
              <div className="p-4 mb-6 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">
                {maintenanceMessage}
              </div>
            )}
              <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4">
                <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${maintenanceOn ? 'bg-red-50 text-red-700 border border-red-200' : 'bg-emerald-50 text-emerald-700 border border-emerald-200'}`}>
                  {maintenanceOn ? 'Đang bật bảo trì' : 'Đang tắt bảo trì'}
                </span>
                <button
                  onClick={handleToggleMaintenance}
                  disabled={maintenanceLoading}
                  className={`px-8 py-3 text-sm font-bold rounded-xl shadow-md transition cursor-pointer disabled:opacity-50 ${maintenanceOn ? 'bg-slate-900 text-white hover:bg-slate-800' : 'bg-red-600 text-white hover:bg-red-700'}`}
                >
                  {maintenanceLoading ? 'Đang xử lý...' : maintenanceOn ? 'Tắt bảo trì' : 'Bật bảo trì (hiện 404)'}
                </button>
              </div>
              <div className="mt-6 pt-5 border-t border-slate-200">
                <div className="text-sm font-bold text-slate-900 mb-1">Mã khôi phục bảo trì (Google Authenticator)</div>
                <p className="text-xs text-slate-500 mb-4 max-w-3xl leading-relaxed">
                  Nếu Owner lỡ đăng xuất trong lúc đang bật bảo trì, nhập mã 6 số từ Google Authenticator ở trang 404 để vào lại trang đăng nhập (mã có hiệu lực 10 phút, vẫn cần mật khẩu mới vào được app). Tạo mã mới làm mã cũ hết hiệu lực ngay. Chỉ Owner xem được mục này.
                </p>
                {totpMsg && (
                  <div className="p-4 mb-4 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">
                    {totpMsg}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${totpConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>
                    {totpConfigured === null ? 'Đang kiểm tra...' : totpConfigured ? 'Đã cài mã khôi phục' : 'Chưa cài mã khôi phục'}
                  </span>
                  <button onClick={handleSetupTotp} disabled={totpLoading} className="px-4 py-2 rounded-lg bg-slate-900 text-white text-sm font-bold hover:bg-slate-800 disabled:opacity-50">
                    {totpLoading ? 'Đang tạo...' : totpConfigured ? 'Tạo mã khôi phục mới' : 'Tạo mã khôi phục'}
                  </button>
                </div>
                {totpQr && (
                  <div className="mt-4 flex flex-col sm:flex-row items-start gap-4">
                    <img src={totpQr} alt="Mã QR thêm Google Authenticator" className="w-40 h-40 border border-slate-200 rounded-xl bg-white" />
                    <div className="text-sm">
                      <div className="font-bold text-slate-900 mb-1">Quét mã này bằng Google Authenticator</div>
                      <p className="text-xs text-slate-500 mb-2">Không quét được thì nhập tay mã dưới đây vào app (tài khoản AWSAMELIE:Owner).</p>
                      <div className="flex items-center gap-2">
                        <code className="px-2 py-1 bg-slate-100 border border-slate-200 rounded-lg text-xs font-bold tracking-wider break-all">{totpSecret}</code>
                        <button onClick={handleCopyTotpSecret} className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 flex items-center gap-1">
                          <Copy size={13} /> {totpCopied ? 'Đã copy' : 'Copy'}
                        </button>
                      </div>
                      <div className="mt-4">
                        <div className="font-bold text-slate-900 mb-1">Nhập mã 6 số để xác nhận</div>
                        <p className="text-xs text-slate-500 mb-2">Mở Google Authenticator, nhập mã đang hiện của AWSAMELIE:Owner. Đúng mới lưu.</p>
                        <div className="flex items-center gap-2">
                          <input
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            value={totpConfirmCode}
                            maxLength={6}
                            placeholder="123456"
                            onChange={(e) => setTotpConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            onKeyDown={(e) => { if (e.key === 'Enter') handleConfirmTotp(); }}
                            className="w-36 px-3 py-2.5 text-center text-lg font-bold tracking-[0.3em] border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900"
                          />
                          <button onClick={handleConfirmTotp} disabled={totpConfirming} className="px-4 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-50">
                            {totpConfirming ? 'Đang xác nhận...' : 'Xác nhận và lưu'}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
              
          </div>
          )}


          </>)}
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB: QUẢN LÝ TÀI KHOẢN (USERS) */}
      {/* ============================================================== */}

      {activeTab === 'bots' && canViewAdminSub('bots', activeSub) && (
        <div>
{(isOwner || hasPermission(permUser, 'admin.zalo_bot')) && (<div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border-2 border-slate-200">
                {activeSub === 'connect' && (<>
                <div id="bot-connect" className="text-sm font-bold text-slate-900 mb-1 scroll-mt-40">Bot Zalo</div>
                <p className="text-xs text-slate-500 mb-4 max-w-3xl leading-relaxed">
                  Dán mã bot Zalo vào đây rồi bấm lưu. Sau đó mời bot vào nhóm kho bằng đường dẫn trong ứng dụng tạo bot, trưởng nhóm xác nhận, rồi nhắc tên bot trong nhóm một lần để hệ thống ghi mã nhóm. Lịch gửi: 10h30 và 15h30 đơn có mã vận đơn đủ hàng quá 1 ngày, 11h và 16h đơn quá hạn, 17h tổng kết ngày.
                </p>
                {dbSizeMb !== null && <div className={`p-4 mb-4 rounded-xl font-bold text-sm border ${describeDbUsage(dbSizeMb, supabaseLimits).warning ? 'bg-red-50 border-red-200 text-red-700' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>Dung lượng database: {describeDbUsage(dbSizeMb, supabaseLimits).text}{describeDbUsage(dbSizeMb, supabaseLimits).percent >= 80 ? ' - đã từ 80% giới hạn, cần xử lý dung lượng.' : ''}</div>}
                {zaloMsg && <div className="p-4 mb-4 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700">{zaloMsg}</div>}
                <div className="flex flex-wrap items-center gap-3 mb-3">
                  <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${zaloStatus?.tokenConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>{zaloStatus === null ? 'Đang kiểm tra...' : zaloStatus.tokenConfigured ? 'Đã cài mã bot' : 'Chưa cài mã bot'}</span>
                  <span className={`px-3 py-1.5 rounded-lg text-xs font-bold uppercase tracking-wider ${zaloStatus?.groupConfigured ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-amber-50 text-amber-700 border border-amber-200'}`}>{zaloStatus?.groupConfigured ? 'Đã ghi mã nhóm' : 'Chưa ghi mã nhóm'}</span>
                  <button onClick={loadZaloStatus} className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50">Kiểm tra lại</button>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 max-w-3xl">
                  <input type="password" value={zaloToken} onChange={(e) => setZaloToken(e.target.value)} placeholder="Dán mã bot Zalo vào đây" className="flex-1 px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm" />
                  <button onClick={handleSaveZaloToken} disabled={zaloBusy} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 disabled:opacity-50">{zaloBusy ? 'Đang xử lý...' : 'Lưu mã bot'}</button>
                  <button onClick={handleTestZalo} disabled={zaloBusy} className="px-4 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-50">Gửi tin thử vào nhóm</button>
                  <button onClick={async () => { setZaloBusy(true); try { const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'reset_group' } }); if (error) throw error; setZaloMsg('Đã mở đổi nhóm: nhắc bot trong nhóm mới để đặt làm nhóm thông báo.'); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl hover:bg-slate-50 disabled:opacity-50">Đổi nhóm thông báo</button>
                  <button onClick={async () => { setZaloBusy(true); try { const { error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'reset_owner' } }); if (error) throw error; setZaloMsg('Đã đặt lại chủ bot: gõ toilachu trong nhóm để ghi chủ mới.'); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl hover:bg-slate-50 disabled:opacity-50">Đặt lại chủ bot</button>
                </div>
                <div className="flex flex-wrap items-center gap-2 max-w-3xl mt-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-sm font-bold text-slate-700">Nhóm nhận cảnh báo phốt Threads:</span>
                  <span className="text-sm text-slate-600">{zaloStatus?.scandalGroupConfigured ? (zaloStatus.scandalGroupName || 'Đã gán nhóm') : 'Chưa gán (cảnh báo sẽ chờ, không gửi vào nhóm mặc định)'}</span>
                  <button onClick={async () => { setZaloBusy(true); try { const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'scandal_assign_start' } }); if (error) throw error; setZaloMsg(data?.message || 'Đang chờ gán nhóm phốt.'); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50">Đổi nhóm phốt</button>
                  <button onClick={async () => { setZaloBusy(true); try { const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'scandal_assign_cancel' } }); if (error) throw error; setZaloMsg(data?.message || 'Đã hủy chờ gán nhóm phốt.'); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50">Hủy chờ gán</button>
                  {zaloStatus?.scandalGroupConfigured && <button onClick={async () => { if (!(await appConfirm('Gỡ nhóm phốt? Cảnh báo phốt sẽ chờ gán nhóm mới, không gửi vào nhóm mặc định.'))) return; setZaloBusy(true); try { const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'scandal_unassign' } }); if (error) throw error; setZaloMsg(data?.message || 'Đã gỡ nhóm phốt.'); loadZaloStatus(); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className="px-3 py-1.5 bg-white border border-red-200 text-red-600 text-xs font-bold rounded-lg hover:bg-red-50 disabled:opacity-50">Gỡ gán</button>}
                </div>
                <div className="max-w-3xl mt-3">
                  <QueueCard canWrite={isOwner || hasPermission(permUser, 'bot.connect')} pendingCount={zaloStatus?.queuePending} failedCount={zaloStatus?.queueFailed} onChanged={loadZaloStatus} />
                </div>

                <div className="max-w-3xl mt-3 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-700">Kênh acc phụ (listener zca-js):</span>
                    <span className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${zaloStatus?.personalChannel?.enabled ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-white text-slate-500 border-slate-300'}`}>{zaloStatus?.personalChannel?.enabled ? 'Đang bật' : 'Đang tắt'}</span>
                    <span className="text-xs text-slate-500">{zaloStatus?.personalChannel?.secretConfigured ? 'Đã có khóa listener' : 'Chưa có khóa listener'}</span>
                  </div>
                  <p className="text-xs text-slate-500 leading-relaxed">Acc phụ dùng chung bộ não bot, chỉ trả lời khi được tag hoặc reply tin của nó. Chế độ Acc phụ thay hẳn: báo cáo lịch và tin chủ động gửi qua acc phụ, bot chính thức ngừng gửi (hết quota). Chế độ Bot chính thức: báo cáo vẫn gửi bằng bot cũ, acc phụ chỉ trả lời hỏi đáp. Map uid cá nhân (xem trong log listener) sang mã người của bot, threadId nhóm sang mã nhóm của bot. Chưa map thì server từ chối, không trả lời. Cần quyền bot.connect để lưu/tạo khóa.</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="text-xs font-bold text-slate-500">Map người: {"{ uid cá nhân: mã người bot }"}
                      <textarea value={pcUserMapText} onChange={(e)=>setPcUserMapText(e.target.value)} rows={4} spellCheck={false} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-xs font-mono" />
                    </label>
                    <label className="text-xs font-bold text-slate-500">Map nhóm: {"{ threadId: mã nhóm bot }"}
                      <textarea value={pcGroupMapText} onChange={(e)=>setPcGroupMapText(e.target.value)} rows={4} spellCheck={false} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-xs font-mono" />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-600">
                      Chế độ gửi báo cáo/tin chủ động
                      <select value={pcMode} onChange={(e)=>setPcMode(e.target.value)} className="px-2 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-slate-900 bg-white text-slate-900 text-xs font-bold">
                        <option value="official">Bot chính thức (như hiện tại)</option>
                        <option value="personal">Acc phụ thay hẳn (cutover)</option>
                      </select>
                    </label>
                  </div>
                  <p className="text-xs text-slate-500 leading-relaxed">Chỉ chuyển sang Acc phụ thay hẳn khi listener trên VPS đã chạy ổn và map đủ người/nhóm. Muốn quay lui: chọn lại Bot chính thức rồi bấm Lưu. Bấm Lưu map để áp dụng.</p>
                  {(zaloStatus?.users||[]).length>0 && <div className="text-xs text-slate-500">Mã người bot đã biết: {(zaloStatus.users||[]).map(u=>`${u.name} = ${u.id}`).join(' · ')}</div>}
                  <div className="flex flex-wrap gap-2">
                    {[true,false].map((en)=>(
                      <button key={String(en)} disabled={zaloBusy} onClick={async()=>{ let userMap,groupMap; try{ userMap=JSON.parse(pcUserMapText||'{}'); groupMap=JSON.parse(pcGroupMapText||'{}'); }catch{ setZaloMsg('Lỗi: map người/nhóm chưa đúng JSON.'); return; } setZaloBusy(true); try{ const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'personal_channel_save',config:{enabled:en,mode:pcMode,userMap,groupMap}}}); if(error)throw error; if(data?.success===false)throw new Error(data?.message||'Lưu không thành công'); setZaloMsg(data?.message||'Đã lưu kênh acc phụ.'); loadZaloStatus(); }catch(err){ setZaloMsg('Lỗi: '+(err.message||err)); }finally{ setZaloBusy(false); } }} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${en?'bg-emerald-600 text-white border-emerald-600':'bg-white text-slate-600 border-slate-300'}`}>{en?'Lưu map + Bật kênh':'Lưu map + Tắt kênh'}</button>
                    ))}
                    <button disabled={zaloBusy} onClick={async()=>{ setZaloBusy(true); try{ const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'personal_channel_rotate_secret'}}); if(error)throw error; if(data?.success===false)throw new Error(data?.message||'Tạo khóa không thành công'); setPcNewSecret(data?.secret||''); setZaloMsg(data?.message||'Đã tạo khóa listener mới.'); loadZaloStatus(); }catch(err){ setZaloMsg('Lỗi: '+(err.message||err)); }finally{ setZaloBusy(false); } }} className="px-4 py-2 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 disabled:opacity-50">Tạo / đổi khóa listener</button>
                  </div>
                  {pcNewSecret && (
                    <div className="space-y-1">
                      <div className="text-xs font-bold text-amber-700">Khóa mới chỉ hiện lần này: dán vào FORWARD_SECRET trong file .env của listener rồi chạy lại. Không gửi khóa qua chat.</div>
                      <input readOnly value={pcNewSecret} onFocus={(e)=>e.target.select()} className="w-full px-3 py-2.5 border border-amber-300 rounded-xl bg-amber-50 text-slate-900 text-xs font-mono" />
                    </div>
                  )}
                </div>
                </>)}
                {activeSub === 'ai' && (<>
                <div className="flex flex-col sm:flex-row gap-2 max-w-3xl mt-2">
                  <input type="password" value={geminiKey} onChange={(e) => setGeminiKey(e.target.value)} placeholder={zaloStatus?.geminiConfigured ? 'Đã cài khóa Gemini, dán để thay' : 'Dán khóa Gemini API vào đây'} className="flex-1 px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm" />
                  <input type="password" value={groqKey} onChange={(e) => setGroqKey(e.target.value)} placeholder={zaloStatus?.groqConfigured ? 'Đã cài khóa Groq, dán để thay' : 'Dán khóa Groq API dự phòng'} className="flex-1 px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm" />
                  <input type="password" value={deepseekKey} onChange={(e) => setDeepseekKey(e.target.value)} placeholder={zaloStatus?.deepseekConfigured ? 'Đã cài khóa DeepSeek Flash, dán để thay' : 'Dán khóa DeepSeek API (bản Flash rẻ)'} className="flex-1 px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm" />
                  <button onClick={async () => { setZaloBusy(true); try { const { data, error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_ai_keys', geminiKey: geminiKey.trim(), groqKey: groqKey.trim(), deepseekKey: deepseekKey.trim() } }); if (error) throw error; setGeminiKey(''); setGroqKey(''); setDeepseekKey(''); setZaloMsg(data?.message || 'Đã lưu khóa AI.'); loadZaloStatus(); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 disabled:opacity-50">Lưu khóa AI</button>
                </div>
                <div className="flex flex-wrap items-center gap-2 max-w-3xl mt-2">
                  <span className="text-sm font-bold text-slate-700">Chế độ chửi của trợ lý AI:</span>
                  {[['off','Tắt'],['vui','Chửi vui'],['matday','Chửi mất dạy']].map(([mode,label]) => (
                    <button key={mode} onClick={async () => { setZaloBusy(true); try { const { error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_swearing', mode } }); if (error) throw error; setZaloMsg('Đã đặt chế độ chửi: ' + label); loadZaloStatus(); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${(zaloStatus?.swearing || 'off') === mode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}`}>{label}</button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2 max-w-3xl mt-2">
                  <span className="text-sm font-bold text-slate-700">Trả lời ngoài chủ đề kho:</span>
                  {[['off','Tắt'],['on','Bật']].map(([mode,label]) => (
                    <button key={mode} onClick={async () => { setZaloBusy(true); try { const { error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_offtopic', mode } }); if (error) throw error; setZaloMsg('Đã ' + (mode === 'on' ? 'bật' : 'tắt') + ' trả lời ngoài chủ đề kho'); loadZaloStatus(); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} disabled={zaloBusy} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${(zaloStatus?.offTopic || 'off') === mode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'}`}>{label}</button>
                  ))}
                </div>
              
                </>)}
                <div className="mt-5 pt-4 border-t border-slate-200 space-y-4 max-w-3xl">
                {activeSub === 'ai' && (<>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-slate-700">Bot Zalo:</span>
                    {[['enabled','Bật bot'],['aiEnabled','Bật AI (tắt thì chỉ lệnh cứng)']].map(([k,label]) => (
                      <button key={k} disabled={zaloBusy || !botCfg} onClick={() => saveBotCfg({ [k]: !botCfg[k] })} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${botCfg?.[k] ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-300'}`}>{label}: {botCfg?.[k] ? 'Bật' : 'Tắt'}</button>
                    ))}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-2">Thứ tự ưu tiên model AI (hết hạn mức tự chuyển model sau):</div>
                    <div className="space-y-1.5">
                      {[...new Set([...(botCfg?.modelOrder || []), 'gemini','groq','deepseek'])].filter((m) => ['gemini','groq','deepseek'].includes(m)).map((m, i, arr) => (
                        <div key={m} className="flex items-center gap-2 text-sm">
                          <span className="w-6 font-bold text-slate-500">{i + 1}.</span>
                          <span className="font-bold text-slate-800 w-28">{{ gemini: 'Gemini', groq: 'Groq', deepseek: 'DeepSeek Flash' }[m] || m}</span>
                          <span className="text-xs text-slate-500">{zaloStatus?.[m + 'Configured'] ? 'Đã cài khóa' : 'Chưa cài khóa'}</span>
                          <button disabled={zaloBusy || i === 0} onClick={() => { const o = [...arr]; [o[i-1], o[i]] = [o[i], o[i-1]]; saveBotCfg({ modelOrder: o }); }} className="px-2 py-1 border border-slate-300 rounded-lg bg-white disabled:opacity-40">Lên</button>
                          <button disabled={zaloBusy || i === arr.length - 1} onClick={() => { const o = [...arr]; [o[i+1], o[i]] = [o[i], o[i+1]]; saveBotCfg({ modelOrder: o }); }} className="px-2 py-1 border border-slate-300 rounded-lg bg-white disabled:opacity-40">Xuống</button>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-2">Cấu hình cứng AI:</div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {[['aiName','Tên bot'],['aiBirth','Ngày sinh'],['aiOwner','Chủ sở hữu'],['aiFunction','Chức năng'],['aiModelDisplay','Tên model hiển thị khi được hỏi (để trống thì nói thật)']].map(([k,label]) => (
                        <label key={k} className="text-xs font-bold text-slate-500">{label}
                          <input value={botCfg?.[k] || ''} onChange={(e) => setBotCfg({ ...botCfg, [k]: e.target.value })} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                        </label>
                      ))}
                    </div>
                    <button disabled={zaloBusy || !botCfg} onClick={() => saveBotCfg({}, 'Đã lưu cấu hình AI.')} className="mt-2 px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Lưu cấu hình AI</button>
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-1">Bộ nhớ case dùng chung:</div>
                    <p className="text-xs text-slate-500 mb-2">Đúc kết tình huống hay gặp, viết càng ngắn càng tốt. Danh sách này là đúng các case bot đang dùng; bot chỉ đọc tối đa 3 case khớp từ khóa (khoảng 175 token), không nạp toàn bộ. Case hệ thống xóa sẽ tự bổ sung lại, muốn dừng thì tắt. Không ghi thông tin khách hay bí mật.</p>
                    <div className="space-y-2">
                      {(botCfg?.caseMemory || []).map((c, i) => (
                        <div key={c.id || i} className="border border-slate-200 rounded-xl p-3 bg-slate-50 space-y-2">
                          <div className="flex items-center gap-2">
                            <input type="checkbox" className="accent-emerald-600 shrink-0" checked={c.on !== false} onChange={(e) => { const arr=[...(botCfg.caseMemory||[])]; arr[i]={...arr[i],on:e.target.checked}; setBotCfg({...botCfg,caseMemory:arr}); }} title="Bật/tắt case" />
                            <button type="button" onClick={() => toggleCaseOpen(c.id || i)} aria-expanded={openCaseIds.has(c.id || i)} className="flex-1 min-w-0 flex items-center gap-2 text-left px-1 py-1 rounded-lg hover:bg-white">
                              {openCaseIds.has(c.id || i) ? <ChevronDown size={16} className="shrink-0 text-slate-500" /> : <ChevronRight size={16} className="shrink-0 text-slate-500" />}
                              <span className="min-w-0">
                                <span className="block text-sm font-bold text-slate-800 truncate">{c.q || c.k || 'Case mới chưa viết'}</span>
                                <span className="block text-xs text-slate-500 truncate">{c.on !== false ? 'Đang dùng' : 'Đã tắt'} · ~{Math.ceil(((c.q||'').length+(c.a||'').length)/4)} token khi khớp{c.k ? ' · ' + c.k : ''}</span>
                              </span>
                            </button>
                            <button disabled={zaloBusy} onClick={() => saveBotCfg({ caseMemory: (botCfg.caseMemory||[]).filter((_,j)=>j!==i) }, 'Đã xóa case.')} className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-bold text-slate-600 disabled:opacity-50 shrink-0">Xóa</button>
                          </div>
                          {openCaseIds.has(c.id || i) && (<>
                          <input value={c.k || ''} maxLength={120} placeholder="Từ khóa cách nhau dấu phẩy, vd đóng gói, đã chuyển" onChange={(e)=>{const arr=[...(botCfg.caseMemory||[])];arr[i]={...arr[i],k:e.target.value};setBotCfg({...botCfg,caseMemory:arr});}} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm" />
                          <input value={c.q || ''} maxLength={160} placeholder="Tình huống mẫu, viết ngắn" onChange={(e)=>{const arr=[...(botCfg.caseMemory||[])];arr[i]={...arr[i],q:e.target.value};setBotCfg({...botCfg,caseMemory:arr});}} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm" />
                          <textarea value={c.a || ''} maxLength={240} rows={2} placeholder="Cách hiểu/tra/trả lời đúng, viết ngắn nhất" onChange={(e)=>{const arr=[...(botCfg.caseMemory||[])];arr[i]={...arr[i],a:e.target.value};setBotCfg({...botCfg,caseMemory:arr});}} className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white text-slate-900 text-sm" />
                          </>)}
                        </div>
                      ))}
                    </div>
                    <div className="flex gap-2 mt-2">
                      <button disabled={zaloBusy || !botCfg} onClick={() => { const id = 'case-' + Date.now(); setOpenCaseIds(prev => new Set(prev).add(id)); setBotCfg({ ...botCfg, caseMemory: [...(botCfg?.caseMemory || []), { id, k: '', q: '', a: '', on: true }] }); }} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50">Thêm case</button>
                      <button disabled={zaloBusy || !botCfg} onClick={() => saveBotCfg({}, 'Đã lưu bộ nhớ case.')} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Lưu bộ nhớ case</button>
                    </div>
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-1">Mode nghe lời chủ:</div>
                    <p className="text-xs text-slate-500 mb-2">Chỉ Owner bật/tắt và lưu lời. Chỉ thị chỉ đổi câu trả lời của bot, không sửa database hay tự thực hiện thao tác đơn. Nếu chỉ thị bảo báo bừa, bot tự gắn ghi chú báo bừa ở cuối.</p>
                    <div className="flex flex-wrap gap-2 mb-2">
                      <button disabled={zaloBusy} onClick={async () => { setZaloBusy(true); try { const ownerMode={...(zaloStatus?.ownerMode||{directives:[]}),enabled:!zaloStatus?.ownerMode?.enabled}; const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'save_owner_mode',ownerMode}}); if(error)throw error; setZaloStatus({...zaloStatus,ownerMode:data.ownerMode}); setZaloMsg('Đã '+(data.ownerMode.enabled?'bật':'tắt')+' mode nghe lời chủ.'); } catch(err){setZaloMsg('Lỗi: '+(err.message||err));} finally{setZaloBusy(false);} }} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${zaloStatus?.ownerMode?.enabled?'bg-emerald-600 text-white border-emerald-600':'bg-white text-slate-500 border-slate-300'}`}>Mode nghe lời chủ: {zaloStatus?.ownerMode?.enabled?'Bật':'Tắt'}</button>
                    </div>
                    <div className="space-y-2">
                      {(zaloStatus?.ownerMode?.directives||[]).map((d,i)=>(
                        <div key={d.id||i} className="flex items-center gap-2 border border-slate-200 rounded-xl p-3 bg-slate-50 text-sm">
                          <input type="checkbox" className="accent-emerald-600 shrink-0" checked={d.enabled!==false} onChange={async(e)=>{const directives=(zaloStatus.ownerMode.directives||[]).map((x,j)=>j===i?{...x,enabled:e.target.checked}:x); const ownerMode={...zaloStatus.ownerMode,directives}; const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'save_owner_mode',ownerMode}}); if(!error)setZaloStatus({...zaloStatus,ownerMode:data.ownerMode});}} />
                          <span className="flex-1 min-w-0"><span className="block font-bold text-slate-800">{d.text}</span><span className="block text-xs text-slate-500">{(d.scopeName||d.scope)?`Phạm vi: ${d.scopeName||d.scope}${d.scopeId?' · đã gắn ID':''} · `:''}{d.id}</span></span>
                          <select disabled={zaloBusy} value={d.scopeId||''} onChange={async(e)=>{const member=(zaloStatus?.users||[]).find(u=>String(u.id)===e.target.value);const directives=(zaloStatus.ownerMode.directives||[]).map((x,j)=>j===i?{...x,scopeId:member?String(member.id):'',scopeName:member?member.name:(x.scopeName||x.scope||''),scope:member?member.name:(x.scope||x.scopeName||'')}:x);const ownerMode={...zaloStatus.ownerMode,directives};const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'save_owner_mode',ownerMode}});if(!error){setZaloStatus({...zaloStatus,ownerMode:data.ownerMode});setZaloMsg(member?'Đã gắn ID thành viên cho lời chủ.':'Đã bỏ gắn ID, giữ phạm vi theo tên.');}}} className="max-w-[180px] px-2 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-bold text-slate-600 disabled:opacity-50" title="Gắn ID thành viên"><option value="">Theo tên</option>{(zaloStatus?.users||[]).map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
                          <button disabled={zaloBusy} onClick={async()=>{const ownerMode={...zaloStatus.ownerMode,directives:(zaloStatus.ownerMode.directives||[]).filter((_,j)=>j!==i)}; const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'save_owner_mode',ownerMode}}); if(!error){setZaloStatus({...zaloStatus,ownerMode:data.ownerMode});setZaloMsg('Đã xóa lời chủ.');}}} className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs font-bold text-slate-600 disabled:opacity-50">Xóa</button>
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-[2fr_1fr_auto] gap-2 mt-2">
                      <input value={ownerDirectiveText} maxLength={300} onChange={(e)=>setOwnerDirectiveText(e.target.value)} placeholder="Lời chủ, vd riêng chị Thảo em cứ báo bừa đi nhé" className="px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-slate-900 text-sm" />
                      <div className="space-y-2">
                        <select value={ownerDirectiveScopeId} onChange={(e)=>{const member=(zaloStatus?.users||[]).find(u=>String(u.id)===e.target.value);setOwnerDirectiveScopeId(member?String(member.id):'');if(member)setOwnerDirectiveScope(member.name);}} className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-slate-900 text-sm font-medium"><option value="">Tất cả / nhập tên tự do</option>{(zaloStatus?.users||[]).map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</select>
                        <input value={ownerDirectiveScope} maxLength={80} onChange={(e)=>{setOwnerDirectiveScope(e.target.value);setOwnerDirectiveScopeId('');}} placeholder="Phạm vi, vd chị Thảo" className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-slate-900 text-sm" />
                      </div>
                      <button disabled={zaloBusy||!ownerDirectiveText.trim()} onClick={async()=>{setZaloBusy(true);try{const cur=zaloStatus?.ownerMode||{enabled:false,directives:[]};const ownerMode={enabled:true,directives:[...(cur.directives||[]),{id:'chu-'+Date.now().toString(36),text:ownerDirectiveText.trim(),scope:ownerDirectiveScope.trim(),scopeId:ownerDirectiveScopeId,scopeName:ownerDirectiveScope.trim(),enabled:true,createdAt:new Date().toISOString(),createdByName:'Owner'}]};const {data,error}=await supabase.functions.invoke('zalo-notify',{body:{action:'save_owner_mode',ownerMode}});if(error)throw error;setZaloStatus({...zaloStatus,ownerMode:data.ownerMode});setOwnerDirectiveText('');setOwnerDirectiveScope('');setOwnerDirectiveScopeId('');setZaloMsg('Đã lưu lời chủ và bật mode.');}catch(err){setZaloMsg('Lỗi: '+(err.message||err));}finally{setZaloBusy(false);}}} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Lưu lời chủ</button>
                    </div>
                  </div>
                </>)}
                {activeSub === 'members' && (<>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-2">Quyền của bot:</div>
                    <div className="flex flex-wrap gap-2">
                      {[['permReadDb','Đọc toàn bộ database'],['permNhanhEdit','Sửa đơn Nhanh (ghi chú/trạng thái)'],['permSendOrder','Gửi đơn sang hãng']].map(([k,label]) => (
                        <button key={k} disabled={zaloBusy || !botCfg} onClick={() => saveBotCfg({ [k]: !botCfg[k] })} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${botCfg?.[k] ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-300'}`}>{label}: {botCfg?.[k] ? 'Bật' : 'Tắt'}</button>
                      ))}
                    </div>
                    <p className="text-xs text-slate-500 mt-2">Ai cũng yêu cầu hủy/in/sửa/gửi đơn được. Bot luôn hỏi xác nhận trong nhóm; chỉ chủ bot và người được chọn dưới đây trả lời xác nhận mới thực hiện, không trả lời thì không làm.</p>
                  </div>
                </>)}
                {activeSub === 'data' && (<>
                  <div id="bot-data" className="scroll-mt-40">
                    <div className="text-sm font-bold text-slate-700 mb-2">Google Sheet liên kết (AI tự chọn sheet theo mô tả để tra cứu):</div>
                    <div className="space-y-2">
                      {(botCfg?.sheets || []).map((sh, i) => (
                        <div key={i}>
                        <div className="grid grid-cols-1 sm:grid-cols-[1fr_2fr_2fr_auto_auto] gap-2 items-start">
                          <input value={sh.name || ''} placeholder="Tên sheet, vd Báo cáo KCS" onChange={(e) => { const arr = [...botCfg.sheets]; arr[i] = { ...arr[i], name: e.target.value }; setBotCfg({ ...botCfg, sheets: arr }); }} className="px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                          <input value={sh.url || ''} placeholder="Đường dẫn Google Sheet" onChange={(e) => { const arr = [...botCfg.sheets]; arr[i] = { ...arr[i], url: e.target.value }; setBotCfg({ ...botCfg, sheets: arr }); }} className="px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                          <input value={sh.description || ''} placeholder="Mô tả dữ liệu, tra cứu gì ở đây" onChange={(e) => { const arr = [...botCfg.sheets]; arr[i] = { ...arr[i], description: e.target.value }; setBotCfg({ ...botCfg, sheets: arr }); }} className="px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                          <button disabled={zaloBusy} onClick={() => handleListSheetTabs(i, sh)} className="px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap">{sheetTabsState?.row === i && sheetTabsState.loading ? 'Đang tải...' : 'Liệt kê tab'}</button>
                          <button disabled={zaloBusy} onClick={() => saveBotCfg({ sheets: botCfg.sheets.filter((_, j) => j !== i) }, 'Đã xóa sheet.')} className="px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-bold text-slate-600 hover:bg-slate-50 disabled:opacity-50">Xóa</button>
                        </div>
                        {sheetTabsState?.row === i && (
                          <div className="mt-2 ml-1 p-3 border border-slate-200 rounded-xl bg-slate-50">
                            {sheetTabsState.loading ? <p className="text-xs text-slate-500">Đang đọc danh sách tab...</p>
                              : sheetTabsState.error ? <p className="text-xs text-red-600 font-medium">{sheetTabsState.error}</p>
                              : (
                                <div className="flex flex-wrap gap-1.5">
                                  {sheetTabsState.tabs.map((tab) => {
                                    const added = (botCfg?.sheets || []).some((x) => String(x.url || '').includes(`gid=${tab.gid}`) && String(x.url || '').split('/d/')[1]?.split('/')[0] === String(tab.url).split('/d/')[1]?.split('/')[0]);
                                    return (
                                      <span key={tab.gid} className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium text-slate-700">
                                        {tab.name}
                                        <button disabled={added} onClick={() => handleAddSheetTab(sh, tab)} className="font-bold text-emerald-700 hover:text-emerald-800 disabled:text-slate-400">{added ? 'Đã thêm' : '+ Thêm'}</button>
                                      </span>
                                    );
                                  })}
                                </div>
                              )}
                            <p className="text-xs text-slate-500 mt-2">Thêm tab sẽ tạo dòng riêng có mã gid, mô tả tự gợi ý theo tên tab và sửa được. Dòng không có mã gid thì bot quét tất cả tab.</p>
                          </div>
                        )}
                        </div>
                      ))}
                    </div>
                    <div className="flex gap-2 mt-2">
                      <button disabled={zaloBusy || !botCfg} onClick={() => setBotCfg({ ...botCfg, sheets: [...(botCfg?.sheets || []), { name: '', url: '', description: '' }] })} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50">Thêm sheet</button>
                      <button disabled={zaloBusy || !botCfg} onClick={() => saveBotCfg({}, 'Đã lưu danh sách sheet.')} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Lưu sheet</button>
                    </div>
                    <p className="text-xs text-slate-500 mt-2">Sheet cần chia sẻ "Bất kỳ ai có đường dẫn đều xem được" để bot đọc được.</p>
                  </div>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-1">Nhận diện ảnh sản phẩm:</div>
                    <p className="text-xs text-slate-500 mb-2">Database ảnh nằm ở project Supabase riêng (chạy file <span className="font-medium">supabase/product_image_db_schema.sql</span> trong project đó trước). Dán Project URL và khóa service_role của project riêng vào đây, lưu xong bấm đồng bộ để kéo ảnh sản phẩm từ Nhanh về. Khóa chỉ lưu ở server, không hiện lại.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <label className="text-xs font-bold text-slate-500">URL project Supabase ảnh
                        <input value={botCfg?.imageDbUrl || ''} onChange={(e) => setBotCfg({ ...botCfg, imageDbUrl: e.target.value })} placeholder="https://xxxx.supabase.co" className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                      </label>
                      <label className="text-xs font-bold text-slate-500">Khóa service_role
                        <input type="password" value={imageDbKey} onChange={(e) => setImageDbKey(e.target.value)} placeholder={(zaloStatus?.imageDbKeyConfigured || zaloStatus?.imageDbConfigured) ? 'Đã cài khóa, dán để thay' : 'Dán khóa service_role vào đây'} className="mt-1 w-full px-3 py-2.5 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-2 mt-2">
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={handleSaveImageDb} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">{imageDbBusy ? 'Đang xử lý...' : 'Lưu cấu hình ảnh'}</button>
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={handleSyncProductImages} className="px-4 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-50">{imageDbBusy ? 'Đang xử lý...' : 'Đồng bộ ảnh từ Nhanh'}</button>
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={handleEmbedProductImages} className="px-4 py-2.5 bg-violet-600 text-white text-sm font-bold rounded-xl hover:bg-violet-700 disabled:opacity-50">{imageDbBusy ? 'Đang xử lý...' : 'Tạo vector ảnh'}</button>
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={() => handleBotDb('bot_db_status')} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-800 text-sm font-bold rounded-xl disabled:opacity-50">Kiểm tra DB-BOT</button>
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={() => handleBotDb('bot_db_migrate')} className="px-4 py-2.5 bg-blue-600 text-white text-sm font-bold rounded-xl hover:bg-blue-700 disabled:opacity-50">Chuyển data bot sang DB riêng</button>
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={() => handleBotDb('bot_db_clear_old')} className="px-4 py-2.5 bg-amber-600 text-white text-sm font-bold rounded-xl hover:bg-amber-700 disabled:opacity-50">Clear bản cũ DB chính</button>
                      <button disabled={imageDbBusy || zaloBusy || !botCfg} onClick={() => handleBotDb('bot_db_rollback')} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-800 text-sm font-bold rounded-xl disabled:opacity-50">Quay lui về DB chính</button>
                    </div>
                    <p className="text-xs text-slate-500 mt-2">{imageDbStatus || (botCfg?.imageDbUrl ? 'Đã có URL database ảnh. Lưu cấu hình trước khi đồng bộ nếu vừa sửa URL/khóa.' : 'Chưa cấu hình database ảnh sản phẩm.')}</p>
                  </div>
                </>)}
                {activeSub === 'members' && (<>
                  <div>
                    <div className="text-sm font-bold text-slate-700 mb-2">Người được xác nhận thao tác đơn (ngoài chủ bot):</div>
                    {(zaloStatus?.users || []).length === 0 ? <p className="text-xs text-slate-500">Chưa có ai tương tác với bot.</p> : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                        {(zaloStatus.users).map((u) => (
                          <div key={u.id} className="flex items-center gap-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2">
                            <input type="checkbox" className="accent-emerald-600" checked={(botCfg?.allowedUsers || []).includes(u.id)} onChange={(e) => { const cur = botCfg?.allowedUsers || []; saveBotCfg({ allowedUsers: e.target.checked ? [...cur, u.id] : cur.filter((x) => x !== u.id) }); }} />
                            <span className="flex-1">{u.name || '(chưa có tên)'} <span className="text-xs text-slate-400">ID {u.id}</span></span>
                            <input value={botCfg?.xungHo?.[u.id] || ''} placeholder="Danh xưng, vd Chị" onChange={(e) => setBotCfg({ ...botCfg, xungHo: { ...(botCfg?.xungHo || {}), [u.id]: e.target.value } })} onBlur={() => saveBotCfg({}, 'Đã lưu danh xưng.')} className="w-24 px-2 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-slate-900 bg-white text-slate-900 text-xs font-medium" />
                            <input value={botCfg?.fixedNames?.[u.id] || ''} placeholder="Tên cứng, vd Thủy" onChange={(e) => setBotCfg({ ...botCfg, fixedNames: { ...(botCfg?.fixedNames || {}), [u.id]: e.target.value } })} onBlur={() => saveBotCfg({}, 'Đã lưu tên cứng.')} className="w-28 px-2 py-1.5 border border-slate-300 rounded-lg outline-none focus:border-slate-900 bg-white text-slate-900 text-xs font-medium" />
                            {blockedIdSet(zaloStatus, blockedLocal).has(String(u.id)) && <span className="px-2 py-1 rounded-lg text-[11px] font-bold bg-red-50 text-red-700 border border-red-200">Đã block</span>}
                            <button disabled={zaloBusy} onClick={() => handleSetBlock(u.id, !blockedIdSet(zaloStatus, blockedLocal).has(String(u.id)), u.name)} className={`px-2.5 py-1.5 border rounded-lg text-xs font-bold disabled:opacity-50 ${blockedIdSet(zaloStatus, blockedLocal).has(String(u.id)) ? 'bg-white border-slate-300 text-slate-600' : 'bg-white border-red-200 text-red-600'}`}>{blockedIdSet(zaloStatus, blockedLocal).has(String(u.id)) ? 'Bỏ block' : 'Block'}</button>
                          </div>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2 mt-3">
                      <input value={blockManualId} onChange={(e) => setBlockManualId(e.target.value)} placeholder="Block theo mã Zalo ID (người chưa có trong danh sách)" className="flex-1 min-w-64 px-3 py-2 border border-slate-300 rounded-xl outline-none focus:border-slate-900 bg-white text-slate-900 text-sm font-medium" />
                      <button disabled={zaloBusy || !blockManualId.trim()} onClick={() => handleSetBlock(blockManualId.trim(), true)} className="px-3.5 py-2 bg-white border border-red-200 text-red-600 text-sm font-bold rounded-xl disabled:opacity-50">Block mã này</button>
                      <button disabled={zaloBusy || !blockManualId.trim()} onClick={() => handleSetBlock(blockManualId.trim(), false)} className="px-3.5 py-2 bg-white border border-slate-300 text-slate-600 text-sm font-bold rounded-xl disabled:opacity-50">Bỏ block mã này</button>
                    </div>
                  </div>
                </>)}
                {activeSub === 'ai' && (<>
                  <div className="max-w-3xl mt-4"><QaLogCard /></div>
                </>)}
                </div>
</div>)}
          <div id="bot-reports" className={activeSub === 'reports' ? 'scroll-mt-40' : 'hidden'}><ScheduledCommands readOnly={!(isOwner || hasPermission(permUser, 'bot.reports'))} /><ReportSettings readOnly={!(isOwner || hasPermission(permUser, 'bot.reports'))} isOwner={isOwner} /></div>
          <div className={`bg-white p-6 sm:p-8 rounded-2xl shadow-sm border-2 border-slate-200 mt-6 ${activeSub !== 'telegram' ? 'hidden' : ''}`}>
            <div id="bot-telegram" className="text-sm font-bold text-slate-900 mb-1 scroll-mt-40">Bot Telegram</div>
            <p className="text-xs text-slate-500 mb-4 max-w-3xl leading-relaxed">Bot in đơn sàn từ xa. Cài đặt chi tiết (email máy in, lọc đơn) dùng lệnh /setting ngay trong Telegram. Tắt bot ở đây thì bot không xử lý tin nhắn nữa.</p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-slate-700">Bot Telegram:</span>
              <button disabled={zaloBusy} onClick={async () => { setZaloBusy(true); try { const { error } = await supabase.functions.invoke('zalo-notify', { body: { action: 'save_telegram_enabled', enabled: !(zaloStatus?.telegramEnabled !== false) } }); if (error) throw error; setZaloMsg('Đã ' + (zaloStatus?.telegramEnabled !== false ? 'tắt' : 'bật') + ' bot Telegram.'); loadZaloStatus(); } catch (err) { setZaloMsg('Lỗi: ' + (err.message || err)); } finally { setZaloBusy(false); } }} className={`px-4 py-2 text-sm font-bold rounded-xl border disabled:opacity-50 ${zaloStatus?.telegramEnabled !== false ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-300'}`}>{zaloStatus?.telegramEnabled !== false ? 'Đang bật' : 'Đang tắt'}</button>
            </div>
          </div>
        </div>
      )}

      {activeTab === 'users' && activeSub === 'accounts' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 sm:gap-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
          
          {/* Cấp tài khoản mới */}
          <div className="bg-white p-6 sm:p-8 border border-slate-200/80 rounded-2xl shadow-sm h-fit">
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 pb-4 mb-6 border-b border-slate-200"><UserPlus size={20} className="text-blue-600" /> Mời tài khoản mới qua email</h3>
            {canCreateUsers ? (
              <form onSubmit={handleCreateUser} className="space-y-4">
                <div>
                  <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Họ và tên</label>
                  <input type="text" placeholder="Nguyễn Văn A" value={userForm.fullName} onChange={e => setUserForm({...userForm, fullName: e.target.value})} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 text-sm font-medium transition bg-slate-50 focus:bg-white" />
                </div>
                <div>
                  <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Email đăng nhập</label>
                  <input type="email" placeholder="username@gmail.com" value={userForm.email} onChange={e => setUserForm({...userForm, email: e.target.value})} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 text-sm font-medium transition bg-slate-50 focus:bg-white" />
                </div>
                <div>
                  <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Cấp bậc ban đầu</label>
                  <select value={userForm.role} onChange={e => setUserForm({...userForm, role: e.target.value})} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 bg-slate-50 text-sm font-bold cursor-pointer transition focus:bg-white">
                    {createRoleOptions.map(([role, label]) => (
                      <option key={role} value={role}>{label}</option>
                    ))}
                  </select>
                </div>
                <button type="submit" disabled={loading} className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-sm transition cursor-pointer mt-2 flex items-center justify-center gap-2 disabled:opacity-50 text-sm">
                  {loading ? <Loader2 size={18} className="animate-spin" /> : <UserPlus size={18} />} Gửi email mời
                </button>
              </form>
            ) : (
              <LockedFeature msg="Chỉ Chủ sở hữu (Owner) mới có quyền cấp phát tài khoản nhân sự mới." />
            )}
          </div>

          {/* Bảng Danh Sách */}
          <div className="bg-white border border-slate-200/80 rounded-2xl shadow-sm overflow-hidden lg:col-span-2 flex flex-col h-full min-h-[500px]">
            <div className="p-6 border-b border-slate-200 flex justify-between items-center">
              <span className="text-base font-bold text-slate-800 flex items-center gap-2">
                <Users size={20} className="text-blue-600"/> Danh sách Nhân sự <span className="bg-slate-100 text-slate-600 text-xs px-2 py-0.5 rounded-full">{users.length}</span>
              </span>
              <button onClick={fetchSystemUsers} className="text-sm font-bold text-slate-700 hover:text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 px-3 py-1.5 rounded-lg cursor-pointer flex items-center gap-1.5 transition">
                <RefreshCcw size={14}/> Refresh
              </button>
            </div>

            {loading && users.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-sm font-bold text-slate-400 gap-3">
                <Loader2 size={32} className="animate-spin text-blue-500" /> Đang tải danh sách...
              </div>
            ) : (
              <div className="overflow-x-auto flex-1 p-2">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 sticky top-0 z-10">
                    <tr className="text-xs font-bold text-slate-500 uppercase tracking-wider border-b border-slate-200">
                      <th className="py-3.5 px-4">Họ tên & Email</th>
                      <th className="py-3.5 px-4 text-center">Phân quyền</th>
                      <th className="py-3.5 px-4 text-right">Tác vụ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {users.map(u => {
                      const uRole = getUserRole(u);
                      const uName = u.user_metadata?.full_name || 'Chưa cập nhật';
                      const isTargetOwner = isOwnerUser(u);
                      const isMe = u.id === currentUserId;
                      const canEditTarget = canEditUserTarget(u);
                      const canAdministerTarget = canAdministerUserTarget(u);
                      const canViewTarget = canViewUserDetail(u);
                      const canResendTarget = canResendUserInvite(u);

                      return (
                        <tr key={u.id} className="hover:bg-slate-50 transition-colors group rounded-xl">
                          <td className="py-3.5 px-4 rounded-l-xl">
                            <div className="flex items-center gap-3">
                              <UserAvatar avatarUrl={u.user_metadata?.avatar_url || null} name={uName} email={u.email} size={36} />
                              <div className="min-w-0">
                                <div className={`font-bold text-slate-800 flex items-center gap-2 ${canViewTarget ? 'cursor-pointer hover:text-slate-900' : ''}`} onClick={() => canViewTarget && fetchUserDetail(u)} title={canViewTarget ? 'Bấm để xem chi tiết tài khoản' : hierarchyLockTitle}>
                                  {uName} {isMe && <span className="text-xs bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-bold uppercase tracking-widest">(Bạn)</span>}
                                </div>
                                <div className="text-xs text-slate-500 font-medium">{u.email}</div>
                                {isUserBanned(u) && <div className="text-xs font-bold text-red-600 mt-0.5">Đã khóa tài khoản</div>}
                                {!u.email_confirmed_at && <div className="text-xs font-bold text-amber-600 mt-0.5">Chờ kích hoạt qua email</div>}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-4 text-center">
                            <span className={`px-3 py-1 border rounded-lg text-xs font-bold uppercase tracking-widest inline-block ${isTargetOwner ? 'bg-amber-50 text-amber-700 border-amber-200' : uRole === 'manager' ? 'bg-sky-50 text-sky-700 border-sky-200' : uRole === 'super_admin' ? 'bg-rose-50 text-rose-700 border-rose-200' : uRole === 'admin' ? 'bg-purple-50 text-purple-700 border-purple-200' : 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                              {isTargetOwner ? 'Owner' : roleLabel(uRole)}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 rounded-r-xl text-right">
                            <div className="flex items-center justify-end gap-2">
                              {canManageAccounts ? (
                                <>
                                  {!u.email_confirmed_at && canCreateUsers && (
                                    <button onClick={() => handleResendInvite(u)} disabled={actionLoadingId === u.id || !canResendTarget} className="px-2.5 py-1.5 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed" title={canResendTarget ? 'Gửi lại email đặt mật khẩu' : hierarchyLockTitle}>Gửi lại mời</button>
                                  )}
                                  <button onClick={() => handleOpenEditModal(u)} disabled={actionLoadingId === u.id || !canEditTarget} className={`p-2 rounded-lg transition cursor-pointer disabled:cursor-not-allowed ${canEditTarget ? 'text-slate-400 hover:text-slate-900 hover:bg-slate-100' : 'text-slate-200'}`} title={canEditTarget ? 'Chỉnh sửa' : hierarchyLockTitle}>
                                    <Pencil size={16} />
                                  </button>
                                  <button onClick={() => handleDeleteUser(u)} disabled={actionLoadingId === u.id || !canAdministerTarget} className={`p-2 rounded-lg transition cursor-pointer disabled:cursor-not-allowed ${canAdministerTarget ? 'text-slate-400 hover:text-red-600 hover:bg-red-50' : 'text-slate-200'}`} title={canAdministerTarget ? 'Xóa tài khoản' : hierarchyLockTitle}>
                                    {actionLoadingId === u.id ? <Loader2 size={16} className="animate-spin" /> : <Trash2 size={16} />}
                                  </button>
                                  <button onClick={() => handleKickUser(u)} disabled={actionLoadingId === u.id || !canAdministerTarget} className={`p-2 rounded-lg transition cursor-pointer disabled:cursor-not-allowed ${canAdministerTarget ? 'text-slate-400 hover:text-amber-600 hover:bg-amber-50' : 'text-slate-200'}`} title={canAdministerTarget ? 'Đá ra khỏi hệ thống' : hierarchyLockTitle}>
                                    <LogOut size={16} />
                                  </button>
                                  <button onClick={() => handleBanUser(u, !isUserBanned(u))} disabled={actionLoadingId === u.id || !canAdministerTarget} className={`p-2 rounded-lg transition cursor-pointer disabled:cursor-not-allowed ${canAdministerTarget ? 'text-slate-400 hover:text-red-600 hover:bg-red-50' : 'text-slate-200'}`} title={canAdministerTarget ? (isUserBanned(u) ? 'Mở khóa tài khoản' : 'Khóa tài khoản') : hierarchyLockTitle}>
                                    <Ban size={16} />
                                  </button>
                                </>
                              ) : (
                                <Lock size={14} className="text-slate-300 mx-auto"/>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* PHÂN QUYỀN TÀI KHOẢN (chỉ Owner) — đổi vai trò + cấp quyền lẻ.
          Luu qua edge manage-users action 'set_role_permissions'; user bi
          doi se phai dang nhap lai (edge ghi session_revoked). */}
      {activeTab === 'users' && activeSub === 'permissions' && isOwner && (
        <div className="bg-white p-6 sm:p-8 border border-slate-200/80 rounded-2xl shadow-sm animate-in fade-in slide-in-from-bottom-4 duration-500">
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 pb-4 mb-6 border-b border-slate-200">
            <ShieldAlert size={20} className="text-amber-600" /> Phân quyền tài khoản
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">CHỈ OWNER</span>
          </h3>
          <p className="text-sm text-slate-500 font-medium mb-6">
            Đổi vai trò và cấp / tắt quyền cho từng tài khoản. Quyền lẻ cộng thêm ngoài gói vai trò; quyền trong gói vai trò cũng tắt được riêng từng tài khoản (bỏ tick là tắt — tắt thắng cấp). Tài khoản bị đổi sẽ phải đăng nhập lại.
          </p>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
            <div>
              <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Tài khoản</label>
              <select value={permTargetId} onChange={e => handlePermTargetChange(e.target.value)} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 bg-slate-50 text-sm font-bold cursor-pointer transition focus:bg-white">
                <option value="">— Chọn tài khoản —</option>
                {users.map(u => (
                  <option key={u.id} value={u.id}>{u.user_metadata?.full_name || u.email} — {u.email} ({isOwnerUser(u) ? 'Owner' : roleLabel(getUserRole(u))})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Vai trò mới</label>
              <select
                value={permRole}
                onChange={e => { const r = e.target.value; setPermRole(r); setPermGrants(prev => prev.filter(id => !(ROLE_PACKAGES[r] || []).includes(id))); }}
                disabled={!permTarget || isOwnerUser(permTarget)}
                className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 bg-slate-50 text-sm font-bold cursor-pointer transition focus:bg-white disabled:bg-slate-100 disabled:cursor-not-allowed"
              >
                <option value="user">Staff</option>
                <option value="admin">Admin</option>
                <option value="super_admin">Super Admin (Admin + Nhanh / Sheet / Giao diện)</option>
                <option value="manager">Manager (Gần full, trừ 3 việc chỉ Owner)</option>
              </select>
              <p className="text-xs text-slate-500 font-medium mt-2">Không cấp được vai trò Owner qua đây — Owner duy nhất là contact.hotavinh@gmail.com.</p>
            </div>
          </div>

          {permTarget && (
            <>
              {isOwnerUser(permTarget) ? (
                <p className="text-sm font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">Tài khoản Owner có toàn bộ quyền — không đổi vai trò / quyền ở đây.</p>
              ) : (
                <>
                  {PERM_SECTIONS.map(([group, match]) => { const sectionPerms = PERMISSIONS.filter(p => match(p) && !PERM_SECTIONS.slice(0, PERM_SECTIONS.findIndex(([g]) => g === group)).some(([, m]) => m(p))); if (!sectionPerms.length) return null; return (
                    <div key={group} className="mb-5">
                      <h4 className="text-sm font-bold text-slate-800 uppercase tracking-wide mb-3 border-b border-slate-200 pb-2">{group} <span className="text-slate-400 normal-case">({sectionPerms.length} quyền)</span></h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {sectionPerms.map(p => {
                          const inPackage = (ROLE_PACKAGES[permRole] || []).includes(p.id);
                          const isRevoked = inPackage && permRevoked.includes(p.id);
                          const isOwnerPerm = p.id.startsWith('owner.'); const checked = isOwnerPerm ? false : inPackage ? !isRevoked : permGrants.includes(p.id);
                          return (
                            <label key={p.id} className={`flex items-start gap-2 px-3 py-2 rounded-lg border text-sm font-medium cursor-pointer transition ${isRevoked ? 'bg-amber-50 border-amber-300 text-amber-800' : inPackage ? 'bg-slate-50 border-slate-200 text-slate-500' : 'bg-white border-slate-200 text-slate-700 hover:border-slate-400'}`}>
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={isOwnerPerm} onChange={() => handlePermToggle(p.id)}
                                className={`mt-0.5 cursor-pointer ${isRevoked ? 'accent-amber-600' : 'accent-emerald-600'}`}
                              />
                              <span>{p.label}{isOwnerPerm && <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 align-middle">Chỉ Owner</span>}{isRevoked && <span className="ml-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 text-amber-700 border border-amber-200 align-middle">Đã tắt</span>}{inPackage && <span className="block text-xs text-slate-400 font-medium">Có sẵn theo gói {roleLabel(permRole)}</span>}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  ); })}

                  <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 mb-4 text-sm">
                    {(() => {
                      const eff = effectivePermissions({ email: permTarget.email, app_metadata: { role: permRole, permissions: permGrants, revoked_permissions: permRevoked } });
                      return (
                        <>
                          <p className="font-medium text-slate-700">Quyền hiệu lực sau khi lưu: <span className="font-bold text-slate-900">{eff.length} quyền</span> <span className="text-slate-500">(gói {roleLabel(permRole)}: {(ROLE_PACKAGES[permRole] || []).length} + quyền lẻ: {permGrants.length} − đã tắt: {permRevoked.length})</span></p>
                          {permGrants.length > 0 && (
                            <p className="font-medium text-slate-600 mt-1">Quyền lẻ đã cấp: {permGrants.map(id => PERMISSIONS.find(p => p.id === id)?.label || id).join(', ')}</p>
                          )}
                          {permRevoked.length > 0 && (
                            <p className="font-medium text-amber-700 mt-1">Quyền đã tắt: {permRevoked.map(id => PERMISSIONS.find(p => p.id === id)?.label || id).join(', ')}</p>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  {permMsg && (
                    <p className={`text-sm font-bold mb-4 ${permMsg.includes('Lỗi') ? 'text-red-600' : 'text-emerald-600'}`}>{permMsg}</p>
                  )}
                  <button onClick={handleSavePerms} disabled={permSaving || !permTarget} className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl shadow-sm transition cursor-pointer disabled:opacity-50 flex items-center gap-2">
                    {permSaving ? <Loader2 size={16} className="animate-spin" /> : <SaveIcon />} Lưu phân quyền
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}

      {activeTab === 'users' && activeSub === 'copy' && isOwner && (
        <div className="bg-white p-6 sm:p-8 border border-slate-200/80 rounded-2xl shadow-sm">
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2 pb-4 mb-4 border-b border-slate-200">
            <ShieldAlert size={20} className="text-amber-600" /> Sao chép quyền giữa tài khoản
            <span className="text-xs font-bold px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200">CHỈ OWNER</span>
          </h3>
          <p className="text-sm text-slate-500 font-medium mb-4">Sao chép quyền lẻ và quyền bị tắt từ tài khoản nguồn sang tài khoản đích, ghi đè toàn bộ. Vai trò của tài khoản đích giữ nguyên. Không sao chép từ hoặc sang tài khoản Owner.</p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
            <div>
              <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Tài khoản nguồn (A)</label>
              <select value={copySrcId} onChange={e => { setCopySrcId(e.target.value); setCopyMsg(''); }} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none bg-slate-50 text-sm font-bold cursor-pointer">
                <option value="">— Chọn tài khoản nguồn —</option>
                {users.filter(u => !isOwnerUser(u)).map(u => (
                  <option key={u.id} value={u.id}>{u.user_metadata?.full_name || u.email} — {u.email} ({roleLabel(getUserRole(u))})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block mb-1.5 text-xs font-bold text-slate-500 uppercase tracking-wider">Tài khoản đích (B)</label>
              <select value={copyDstId} onChange={e => { setCopyDstId(e.target.value); setCopyMsg(''); }} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none bg-slate-50 text-sm font-bold cursor-pointer">
                <option value="">— Chọn tài khoản đích —</option>
                {users.filter(u => !isOwnerUser(u) && u.id !== copySrcId).map(u => (
                  <option key={u.id} value={u.id}>{u.user_metadata?.full_name || u.email} — {u.email} ({roleLabel(getUserRole(u))})</option>
                ))}
              </select>
            </div>
          </div>
          {(() => {
            const src = users.find(u => u.id === copySrcId);
            const dst = users.find(u => u.id === copyDstId);
            if (!src || !dst) return null;
            const srcGrants = getExtraGrants(src); const srcRevoked = getRevokedPermissions(src);
            const dstGrants = getExtraGrants(dst); const dstRevoked = getRevokedPermissions(dst);
            const label = (id) => PERMISSIONS.find(p => p.id === id)?.label || id;
            const added = srcGrants.filter(id => !dstGrants.includes(id));
            const removed = dstGrants.filter(id => !srcGrants.includes(id));
            return (
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 mb-4 text-sm space-y-1">
                <p className="font-medium text-slate-700">Nguồn có <span className="font-bold">{srcGrants.length} quyền lẻ</span> và <span className="font-bold">{srcRevoked.length} quyền bị tắt</span>. Đích giữ vai trò <span className="font-bold">{roleLabel(getUserRole(dst))}</span>, quyền lẻ hiện tại {dstGrants.length}, quyền bị tắt hiện tại {dstRevoked.length} sẽ bị ghi đè.</p>
                {added.length > 0 && <p className="font-medium text-emerald-700">Đích sẽ được thêm quyền lẻ: {added.map(label).join(', ')}</p>}
                {removed.length > 0 && <p className="font-medium text-red-600">Đích sẽ bị gỡ quyền lẻ: {removed.map(label).join(', ')}</p>}
                {added.length === 0 && removed.length === 0 && <p className="font-medium text-slate-500">Quyền lẻ hai tài khoản đang giống nhau.</p>}
              </div>
            );
          })()}
          {copyMsg && <p className={`text-sm font-bold mb-4 ${copyMsg.includes('Lỗi') ? 'text-red-600' : 'text-emerald-600'}`}>{copyMsg}</p>}
          <button onClick={handleCopyPerms} disabled={copySaving || !copySrcId || !copyDstId} className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl shadow-sm transition cursor-pointer disabled:opacity-50 flex items-center gap-2">
            {copySaving ? <Loader2 size={16} className="animate-spin" /> : <SaveIcon />} Sao chép quyền
          </button>
        </div>
      )}

      {/* MODAL: CHI TIET USER (OWNER ONLY) */}
      {detailUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50" onClick={() => setDetailUser(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <div className="px-5 py-4 border-b border-slate-200 flex justify-between items-start bg-slate-50">
              <div>
                <h3 className="font-bold text-lg text-slate-800">{detailUser.user_metadata?.full_name || 'Chưa cập nhật'}</h3>
                <p className="text-sm text-slate-500">{detailUser.email}</p>
              </div>
              <button onClick={() => setDetailUser(null)} className="text-slate-400 hover:text-slate-600"><X size={22} /></button>
            </div>
            <div className="p-5 overflow-y-auto space-y-6">
              {detailLoading && <p className="text-sm text-slate-500 font-medium flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> Đang tải chi tiết...</p>}
              {detailMsg && <p className="text-sm font-medium text-slate-700">{detailMsg}</p>}
              {detailData && (
                <>
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => handleKickUser(detailUser)} disabled={actionLoadingId === detailUser.id || !canAdministerUserTarget(detailUser)} title={canAdministerUserTarget(detailUser) ? 'Đá ra khỏi hệ thống' : hierarchyLockTitle} className="px-4 py-2 bg-amber-600 text-white text-sm font-bold rounded-lg hover:bg-amber-700 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2"><LogOut size={15} /> Đá ra khỏi hệ thống</button>
                    {isUserBanned(detailData.user) ? (
                      <button onClick={() => handleBanUser(detailUser, false)} disabled={actionLoadingId === detailUser.id || !canAdministerUserTarget(detailUser)} title={canAdministerUserTarget(detailUser) ? 'Mở khóa tài khoản' : hierarchyLockTitle} className="px-4 py-2 bg-emerald-600 text-white text-sm font-bold rounded-lg hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed">Mở khóa tài khoản</button>
                    ) : (
                      <button onClick={() => handleBanUser(detailUser, true)} disabled={actionLoadingId === detailUser.id || !canAdministerUserTarget(detailUser)} title={canAdministerUserTarget(detailUser) ? 'Khóa tài khoản' : hierarchyLockTitle} className="px-4 py-2 bg-red-600 text-white text-sm font-bold rounded-lg hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2"><Ban size={15} /> Khóa tài khoản</button>
                    )}
                  </div>
                  <section>
                    <h4 className="text-sm font-bold text-slate-800 uppercase tracking-wide mb-2 border-b border-slate-200 pb-2">Thông tin</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 text-sm">
                      <p className="py-1"><span className="text-slate-500">Vai trò: </span><span className="font-bold">{isOwnerUser(detailData.user) ? 'Owner' : roleLabel(getUserRole(detailData.user))}</span></p>
                      <p className="py-1"><span className="text-slate-500">Trạng thái: </span><span className={`font-bold ${isUserBanned(detailData.user) ? 'text-red-600' : 'text-emerald-600'}`}>{isUserBanned(detailData.user) ? 'Đã khóa' : 'Đang hoạt động'}</span></p>
                      <p className="py-1"><span className="text-slate-500">Ngày tạo: </span><span className="font-bold">{detailData.user.created_at ? new Date(detailData.user.created_at).toLocaleString('vi-VN') : 'Chưa có'}</span></p>
                      <p className="py-1"><span className="text-slate-500">Lần cuối đăng nhập: </span><span className="font-bold">{detailData.user.last_sign_in_at ? new Date(detailData.user.last_sign_in_at).toLocaleString('vi-VN') : 'Chưa đăng nhập lần nào'}</span></p>
                    </div>
                  </section>
                  <section>
                    <h4 className="text-sm font-bold text-slate-800 uppercase tracking-wide mb-2 border-b border-slate-200 pb-2">Thiết bị đang đăng nhập</h4>
                    {detailData.devices.length === 0 ? (
                      <p className="text-sm text-slate-500">Chưa ghi nhận thiết bị nào (thiết bị chỉ hiện sau khi user mở app bản mới có ghi hiện diện).</p>
                    ) : (
                      <ul className="space-y-2">
                        {detailData.devices.map(d => (
                          <li key={`${d.user_id}-${d.device_id}`} className="flex items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-sm">
                            <div>
                              <p className="font-bold text-slate-800">{shortDeviceName(d.user_agent)}</p>
                              <p className="text-xs text-slate-500">Thấy lần cuối: {d.last_seen_at ? new Date(d.last_seen_at).toLocaleString('vi-VN') : 'Chưa có'}</p>
                            </div>
                            {isDeviceOnline(d.last_seen_at) ? <span className="px-2 py-0.5 rounded text-xs font-bold bg-emerald-100 text-emerald-700 shrink-0">Đang online</span> : <span className="px-2 py-0.5 rounded text-xs font-bold bg-slate-100 text-slate-500 shrink-0">Ngoại tuyến</span>}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="text-xs text-slate-400 mt-2">Online = thiết bị còn mở app trong 10 phút gần nhất.</p>
                  </section>
                  <section>
                    <h4 className="text-sm font-bold text-slate-800 uppercase tracking-wide mb-2 border-b border-slate-200 pb-2">Lịch sử đăng nhập (20 gần nhất)</h4>
                    {detailData.logins.length === 0 ? (
                      <p className="text-sm text-slate-500">Chưa có lịch sử (chỉ ghi từ sau khi deploy bản mới).</p>
                    ) : (
                      <ul className="space-y-1.5 text-sm">
                        {detailData.logins.map(l => (
                          <li key={l.id} className="flex justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                            <span className="font-medium text-slate-800">{shortDeviceName(l.user_agent)}</span>
                            <span className="text-slate-500 whitespace-nowrap">{l.signed_in_at ? new Date(l.signed_in_at).toLocaleString('vi-VN') : 'Chưa có'}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section>
                    <h4 className="text-sm font-bold text-slate-800 uppercase tracking-wide mb-2 border-b border-slate-200 pb-2">Thao tác gần nhất (20)</h4>
                    {detailData.actions.length === 0 ? (
                      <p className="text-sm text-slate-500">Chưa có thao tác nào (log chỉ ghi từ sau khi chạy migration và deploy edge mới).</p>
                    ) : (
                      <ul className="space-y-1.5 text-sm">
                        {detailData.actions.map(a => (
                          <li key={a.id} className="flex flex-wrap justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                            <span className="font-bold text-slate-800">{ACTION_LABELS[a.action] || a.action}{a.target_id ? ` · Đơn #${a.target_id}` : ''}</span>
                            <span className="text-slate-500">{a.created_at ? new Date(a.created_at).toLocaleString('vi-VN') : ''} · {RESULT_LABELS[a.result] || a.result || ''}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB: NHAT KY THAO TAC (OWNER ONLY) */}
      {/* ============================================================== */}
      {activeTab === 'monitor' && activeSub === 'logs' && hasPermission(permUser, 'admin.action_logs') && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200/80">
            <h2 className="text-xl font-bold text-slate-900">Nhật ký thao tác đơn</h2>
            <p className="text-sm text-slate-500 mt-1">Toàn bộ thao tác Gửi / Sửa / Hủy / In đơn của mọi tài khoản, mới nhất trước.</p>
            <div className="flex flex-wrap gap-2 mt-4 pt-4 border-t border-slate-200">
              <select value={logFilterUser} onChange={(e) => setLogFilterUser(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none bg-white">
                <option value="">Tất cả tài khoản</option>
                {users.map(u => <option key={u.id} value={u.id}>{u.email}</option>)}
              </select>
              <select value={logFilterAction} onChange={(e) => setLogFilterAction(e.target.value)} className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none bg-white">
                <option value="">Mọi hành động</option>
                <option value="send">Gửi đơn</option>
                <option value="edit">Sửa đơn</option>
                <option value="cancel">Hủy đơn</option>
                <option value="print">In đơn</option>
              </select>
              <input value={logFilterOrder} onChange={(e) => setLogFilterOrder(e.target.value)} placeholder="Lọc theo mã đơn..." className="px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none" />
              <button onClick={() => fetchActionLogs(1)} disabled={logsLoading} className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-lg disabled:opacity-50">Lọc</button>
              <button onClick={() => fetchActionLogs(logPage)} disabled={logsLoading} className="px-3 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg disabled:opacity-50 flex items-center gap-1"><RefreshCcw size={14} /> Tải lại</button>
            </div>
            {logsLoading && logs.length === 0 ? (
              <p className="text-sm text-slate-500 font-medium py-8 text-center flex items-center justify-center gap-2"><Loader2 size={15} className="animate-spin" /> Đang tải nhật ký...</p>
            ) : logs.length === 0 ? (
              <p className="text-sm text-slate-500 py-8 text-center">Chưa có thao tác nào (log chỉ ghi từ sau khi chạy migration và deploy edge mới).</p>
            ) : (
              <>
                <div className="overflow-x-auto mt-4">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 sticky top-0 z-10">
                      <tr className="text-xs font-bold text-slate-500 uppercase tracking-wider border-b border-slate-200">
                        <th className="py-3.5 px-4">Thời gian</th>
                        <th className="py-3.5 px-4">Tài khoản</th>
                        <th className="py-3.5 px-4">Hành động</th>
                        <th className="py-3.5 px-4">Đơn</th>
                        <th className="py-3.5 px-4">Kết quả</th>
                        <th className="py-3.5 px-4">Chi tiết</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-slate-700">
                      {logs.map(l => (
                        <tr key={l.id} className="hover:bg-slate-50 transition-colors">
                          <td className="py-3.5 px-4 whitespace-nowrap">{l.created_at ? new Date(l.created_at).toLocaleString('vi-VN') : ''}</td>
                          <td className="py-3.5 px-4">{l.user_email || '—'}</td>
                          <td className="py-3.5 px-4 font-bold">{ACTION_LABELS[l.action] || l.action}</td>
                          <td className="py-3.5 px-4">{l.target_id || '—'}</td>
                          <td className="py-3.5 px-4"><span className={`px-2 py-0.5 rounded text-xs font-bold ${l.result === 'failed' ? 'bg-red-100 text-red-700' : l.result === 'partial' ? 'bg-amber-100 text-amber-700' : 'bg-emerald-100 text-emerald-700'}`}>{RESULT_LABELS[l.result] || l.result || '—'}</span></td>
                          <td className="py-3.5 px-4 text-slate-500">{fmtLogDetail(l)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="flex items-center justify-between mt-4 text-sm">
                  <span className="text-slate-500">Tổng {logsTotal} dòng · Trang {logPage} / {Math.max(1, Math.ceil(logsTotal / 50))}</span>
                  <div className="flex gap-2">
                    <button onClick={() => fetchActionLogs(Math.max(1, logPage - 1))} disabled={logsLoading || logPage <= 1} className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-bold disabled:opacity-40">Trước</button>
                    <button onClick={() => fetchActionLogs(logPage + 1)} disabled={logsLoading || logPage * 50 >= logsTotal} className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg font-bold disabled:opacity-40">Sau</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB: WEBHOOK (hộp thư đơn + sản phẩm) */}
      {/* ============================================================== */}
      {activeTab === 'monitor' && activeSub === 'webhook' && (hasPermission(permUser, 'admin.webhook_view') || hasPermission(permUser, 'admin.action_logs')) && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
          <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200/80">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Webhook</h2>
                <p className="text-sm text-slate-500 mt-1">Hộp thư webhook đơn hàng và sản phẩm từ Nhanh, payload giữ 48 giờ. Dòng lỗi được thử lại tự động tối đa 5 lần.</p>
              </div>
              <button onClick={fetchWebhookStatus} disabled={webhookLoading} className="px-3 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg disabled:opacity-50 flex items-center gap-1"><RefreshCcw size={14} /> Tải lại</button>
            </div>
            {webhookSilence && (
              <div className="mt-4 p-4 rounded-xl border border-red-200 bg-red-50 text-red-700 text-sm font-bold flex items-center gap-3">
                <AlertCircle size={18} className="shrink-0" />
                <span>Webhook im lặng {webhookSilence.minutes} phút, sự kiện gần nhất lúc {new Date(webhookSilence.latest).toLocaleString('vi-VN')}. Kiểm tra ngay, đơn có thể đang chậm cập nhật trạng thái/mã vận đơn.</span>
              </div>
            )}
            {(webhookData?.counts?.failed || 0) > 0 && (
              <div className="mt-4 p-4 rounded-xl border border-red-200 bg-red-50 text-red-700 text-sm font-bold flex flex-wrap items-center gap-3">
                <AlertCircle size={18} className="shrink-0" />
                <span>Có {webhookData.counts.failed} webhook đang lỗi, đơn liên quan có thể chưa cập nhật trạng thái/mã vận đơn.</span>
                <button onClick={() => retryWebhook()} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-sm font-bold rounded-lg">Thử lại tất cả</button>
              </div>
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4">
              {[
                ['Đang chờ', webhookData?.counts?.pending || 0, 'text-amber-700'],
                ['Đang xử lý', webhookData?.counts?.processing || 0, 'text-sky-700'],
                ['Lỗi', webhookData?.counts?.failed || 0, 'text-red-700'],
                ['Đã xong (48 giờ)', webhookData?.counts?.done || 0, 'text-emerald-700'],
              ].map(([label, value, cls]) => (
                <div key={label} className="bg-slate-50 border border-slate-200 rounded-2xl p-4 text-center">
                  <div className={`text-2xl font-bold ${cls}`}>{value}</div>
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mt-1">{label}</div>
                </div>
              ))}
            </div>
            {webhookLoading && !webhookData ? (
              <p className="text-sm text-slate-500 font-medium py-8 text-center flex items-center justify-center gap-2"><Loader2 size={15} className="animate-spin" /> Đang tải...</p>
            ) : (webhookData?.problems || []).length > 0 ? (
              <div className="overflow-x-auto mt-4">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50">
                    <tr className="text-xs font-bold text-slate-500 uppercase tracking-wider border-b border-slate-200">
                      <th className="py-3 px-4">Nhận lúc</th>
                      <th className="py-3 px-4">Sự kiện</th>
                      <th className="py-3 px-4">Đơn</th>
                      <th className="py-3 px-4">Trạng thái</th>
                      <th className="py-3 px-4">Lỗi</th>
                      <th className="py-3 px-4"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-700">
                    {webhookData.problems.map(w => (
                      <tr key={w.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 whitespace-nowrap">{w.received_at ? new Date(w.received_at).toLocaleString('vi-VN') : ''}</td>
                        <td className="py-3 px-4 font-bold">{w.event}</td>
                        <td className="py-3 px-4">{w.order_id || '—'}</td>
                        <td className="py-3 px-4"><span className={`px-2 py-0.5 rounded text-xs font-bold ${w.status === 'failed' ? 'bg-red-100 text-red-700' : 'bg-amber-100 text-amber-700'}`}>{w.status === 'failed' ? `Lỗi (thử ${w.attempts} lần)` : w.status === 'processing' ? 'Đang xử lý' : 'Đang chờ'}</span></td>
                        <td className="py-3 px-4 text-red-600 text-xs max-w-[320px] break-words">{w.last_error || '—'}</td>
                        <td className="py-3 px-4">{w.status === 'failed' && <button onClick={() => retryWebhook(w.id)} className="px-3 py-1.5 bg-white border border-red-300 text-red-700 text-xs font-bold rounded-lg hover:bg-red-50 whitespace-nowrap">Thử lại</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-emerald-700 font-bold py-6 text-center">Không có webhook nào đang chờ hay lỗi.</p>
            )}
            {(webhookData?.recent || []).length > 0 && (
              <div className="mt-4 pt-4 border-t border-slate-200">
                <p className="text-sm font-bold text-slate-700 mb-2">Webhook gần nhất</p>
                <div className="space-y-1">
                  {webhookData.recent.map(w => (
                    <p key={w.id} className="text-xs text-slate-500">
                      {w.received_at ? new Date(w.received_at).toLocaleString('vi-VN') : ''} · <span className="font-bold text-slate-700">{w.event}</span>{w.order_id ? ` · Đơn ${w.order_id}` : ''} · {w.status === 'done' ? 'Đã xong' : w.status === 'failed' ? 'Lỗi' : w.status === 'processing' ? 'Đang xử lý' : 'Đang chờ'}
                    </p>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* TAB: HỒ SƠ (PROFILE) */}
      {/* ============================================================== */}
      {activeTab === 'users' && activeSub === 'profile' && (
        <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-2xl mx-auto">
          <div className="bg-white p-8 rounded-2xl shadow-sm border border-slate-200/80">
            <div className="flex flex-col sm:flex-row items-center sm:items-start gap-6 border-b border-slate-200 pb-8 mb-8">
              <div className="w-24 h-24 bg-gradient-to-tr from-blue-100 to-indigo-50 border-4 border-white shadow-lg text-blue-600 rounded-full flex items-center justify-center relative">
                <User size={40} />
                {isOwner && <div className="absolute -bottom-2 -right-2 bg-amber-500 text-white p-1.5 rounded-full border-2 border-white"><ShieldAlert size={14}/></div>}
              </div>
              <div className="text-center sm:text-left flex-1">
                <h2 className="text-2xl font-bold text-slate-800">{currentUserMeta.full_name || 'Chưa cập nhật tên'}</h2>
                <p className="text-sm font-medium text-slate-500 mt-1">{currentUserEmail}</p>
                <div className="mt-3 flex flex-wrap justify-center sm:justify-start gap-2">
                  <span className={`px-3 py-1 border rounded-lg text-xs font-bold uppercase tracking-widest ${currentUserAppMeta.role === 'manager' ? 'bg-sky-50 text-sky-700 border-sky-200' : currentUserAppMeta.role === 'super_admin' ? 'bg-rose-50 text-rose-700 border-rose-200' : currentUserAppMeta.role === 'admin' ? 'bg-purple-50 text-purple-700 border-purple-200' : 'bg-slate-50 text-slate-600 border-slate-200'}`}>
                    {`Quyền: ${roleLabel(currentUserAppMeta.role || 'user')}`}
                  </span>
                  {isOwner && <span className="px-3 py-1 border rounded-lg text-xs font-bold uppercase tracking-widest bg-amber-50 text-amber-700 border-amber-200 flex items-center gap-1 shadow-sm"><ShieldAlert size={12} /> Cấp cao nhất (Owner)</span>}
                </div>
              </div>
            </div>

            <ProfileAvatarSection />

            {profileMessage && <div className={`p-4 mb-8 rounded-xl font-bold text-sm flex gap-2 shadow-sm ${profileMessage.includes('') ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-red-50 text-red-700 border-red-200'}`}><CheckCircle2 size={18} className="flex-shrink-0"/> {profileMessage}</div>}

            <form onSubmit={handleUpdateProfile} className="space-y-6">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Họ và tên hiển thị</label>
                <input type="text" value={profileName} onChange={(e) => setProfileName(e.target.value)} className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-slate-50 focus:bg-white" placeholder="Nhập tên..." />
              </div>
              
              <div className="pt-6 border-t border-slate-100 space-y-6">
                  <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2"><KeyRound size={16} className="text-slate-400"/> Đổi mật khẩu</h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Mật khẩu hiện tại</label>
                      <div className="relative">
                        <input type={showCurrentPassword ? "text" : "password"} value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} className="w-full pl-4 pr-10 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-slate-50 focus:bg-white" placeholder="Bắt buộc nếu muốn đổi..." />
                        <button type="button" onClick={() => setShowCurrentPassword(!showCurrentPassword)} className="absolute right-4 top-3.5 text-slate-400 hover:text-slate-600">
                          {showCurrentPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Mật khẩu mới</label>
                      <div className="relative">
                        <input type={showPassword ? "text" : "password"} value={profilePassword} onChange={(e) => setProfilePassword(e.target.value)} className="w-full pl-4 pr-10 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 font-medium transition bg-slate-50 focus:bg-white" placeholder="Bỏ trống nếu không đổi..." />
                        <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute right-4 top-3.5 text-slate-400 hover:text-slate-600">
                          {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                  </div>
              </div>

              <div className="pt-8">
                <button type="submit" disabled={profileLoading} className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-md transition-all disabled:opacity-50 flex items-center justify-center gap-2 text-sm cursor-pointer">
                  {profileLoading ? <Loader2 size={18} className="animate-spin" /> : <SaveIcon/>} Lưu Thay Đổi
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================== */}
      {/* MODAL: EDIT USER */}
      {/* ============================================================== */}
      {editingUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md overflow-hidden transform transition-all animate-in zoom-in-95 duration-200">
            
            <div className="p-6 sm:p-8">
              <div className="flex justify-between items-center mb-6">
                <div className="flex items-center gap-3">
                  <div className="p-2.5 bg-blue-50 text-blue-600 rounded-xl"><Pencil size={18}/></div>
                  <h3 className="text-lg font-bold text-slate-800">Hiệu chỉnh User</h3>
                </div>
                <button onClick={() => setEditingUser(null)} className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition cursor-pointer"><X size={20} /></button>
              </div>

              <form onSubmit={handleSaveEditedInfo} className="space-y-5">
                <div>
                  <label className="block mb-2 text-xs font-bold text-slate-500 uppercase tracking-wider">Email (Cố định)</label>
                  <input type="text" value={editingUser.email} disabled className="w-full px-4 py-3 border border-slate-200 rounded-xl bg-slate-50 text-slate-400 font-medium outline-none cursor-not-allowed" />
                </div>
                
                <div>
                  <label className="block mb-2 text-xs font-bold text-slate-500 uppercase tracking-wider">Họ và Tên</label>
                  <input 
                    type="text" 
                    value={editForm.fullName} 
                    onChange={e => setEditForm({...editForm, fullName: e.target.value})}
                    className="w-full px-4 py-3 border border-slate-200 rounded-xl outline-none focus:ring-2 focus:ring-slate-500/20 focus:border-slate-700 transition font-medium" 
                    disabled={!canEditUserTarget(editingUser)}
                  />
                </div>

                <div>
                  <label className="block mb-2 text-xs font-bold text-slate-500 uppercase tracking-wider">Ảnh đại diện</label>
                  <AvatarUploader
                    currentUrl={editAvatarRemoved ? null : editAvatarUrl}
                    name={editForm.fullName || editingUser.email}
                    disabled={loading || !canEditUserTarget(editingUser)}
                    onSelect={({ blob }) => { setEditAvatarBlob(blob); setEditAvatarRemoved(false); }}
                    onRemove={() => { setEditAvatarBlob(null); setEditAvatarRemoved(true); }}
                  />
                  <p className="text-xs text-slate-500 font-medium mt-2">Ảnh chỉ được tải lên khi bấm “Lưu”.</p>
                </div>

                {!canEditUserTarget(editingUser) && (
                  <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm font-bold text-red-700">
                    {hierarchyLockTitle}. Tài khoản Owner chỉ Owner tự sửa được.
                  </div>
                )}

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-sm font-medium text-slate-600">
                  Vai trò hiện tại: <span className="font-bold text-slate-800">{isOwnerUser(editingUser) ? 'Owner' : roleLabel(getUserRole(editingUser))}</span>
                  <span className="block text-xs text-slate-500 mt-1">Đổi vai trò / cấp quyền lẻ trong mục “Phân quyền tài khoản” ở tab Quản lý Users (chỉ Owner). Không đổi ở đây nữa.</span>
                </div>

              </form>
            </div>
            
            <div className="bg-slate-50 p-6 flex justify-end gap-3 border-t border-slate-100">
              <button type="button" onClick={() => setEditingUser(null)} className="px-5 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 text-sm font-bold transition cursor-pointer">Hủy</button>
              <button type="button" onClick={handleSaveEditedInfo} disabled={loading || !canEditUserTarget(editingUser)} title={canEditUserTarget(editingUser) ? 'Lưu' : hierarchyLockTitle} className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold transition shadow-sm cursor-pointer flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
                {loading ? <Loader2 size={16} className="animate-spin" /> : <SaveIcon/>} Lưu
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

// UI Helper Components
const SaveIcon = () => <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>;

const LockedFeature = ({ msg }) => (
  <div className="p-5 sm:p-6 bg-slate-50/80 border border-slate-200 rounded-2xl flex flex-col sm:flex-row items-center gap-4 text-slate-500 text-center sm:text-left">
    <div className="p-3 bg-white rounded-full shadow-sm"><Lock size={24} className="text-slate-400" /></div>
    <div>
      <p className="text-sm font-bold text-slate-700">Tính năng giới hạn</p>
      <p className="text-xs font-medium mt-1 leading-relaxed">{msg}</p>
    </div>
  </div>
);

const ToggleSwitch = ({ checked, onChange, color, small = false }) => (
  <div className="relative inline-flex items-center cursor-pointer" onClick={() => onChange(!checked)}>
    <div className={`${small ? 'w-9 h-5' : 'w-11 h-6'} rounded-full transition-colors ${checked ? color : 'bg-slate-200'}`}></div>
    <div className={`absolute bg-white border border-slate-200 rounded-full transition-transform ${small ? 'w-4 h-4 top-0.5 left-0.5' : 'w-5 h-5 top-0.5 left-0.5'} ${checked ? (small ? 'translate-x-4' : 'translate-x-5') : ''} shadow-sm`}></div>
  </div>
);