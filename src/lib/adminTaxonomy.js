export const ADMIN_GROUPS = [
  { id: 'overview', label: 'Tổng quan', desc: 'Trạng thái hệ thống', subs: [] },
  { id: 'connect', label: 'Kết nối & Dữ liệu', desc: 'Nhanh, Drive, Sheets', subs: [
    ['nhanh', 'Nhanh.vn'], ['drive', 'Google Drive'], ['sheets', 'Google Sheets'],
  ] },
  { id: 'operations', label: 'Vận hành đơn', desc: 'Đồng bộ, in, kho', subs: [
    ['sync', 'Đồng bộ'], ['print', 'Cài đặt in đơn'],
    ['reasons', 'Lý do chưa đóng'], ['restock', 'Check hàng giục về'], ['netpost', 'Netpost'],
  ] },
  { id: 'bots', label: 'Bot & Tự động hoá', desc: 'Zalo, AI, báo cáo', subs: [
    ['connect', 'Kết nối'], ['ai', 'Trợ lý AI'], ['members', 'Thành viên & Quyền bot'],
    ['data', 'Nguồn dữ liệu'], ['reports', 'Lịch báo cáo & Lịch lệnh'], ['telegram', 'Telegram'],
  ] },
  { id: 'notifications', label: 'Thông báo & Giao diện', desc: 'Banner, popup, giao diện lễ', subs: [
    ['banner', 'Dải chữ chạy'], ['popup', 'Popup thông báo'], ['themes', 'Giao diện lễ'],
  ] },
  { id: 'users', label: 'Người dùng & Phân quyền', desc: 'Tài khoản, quyền', subs: [
    ['profile', 'Tài khoản của tôi'], ['accounts', 'Nhân sự'], ['permissions', 'Phân quyền'], ['copy', 'Sao chép quyền'],
  ] },
  { id: 'monitor', label: 'Giám sát & Bảo trì', desc: 'Webhook, nhật ký, bảo trì', subs: [
    ['webhook', 'Webhook'], ['logs', 'Nhật ký thao tác'], ['database', 'Database'], ['maintenance', 'Bảo trì'],
  ] },
];

const LEGACY = {
  configs: ['connect', 'nhanh'],
  users_management: ['users', 'accounts'],
  profile: ['users', 'profile'],
  action_logs: ['monitor', 'logs'],
  webhook: ['monitor', 'webhook'],
};
const LEGACY_SUBS = {
  nhanh: ['connect', 'nhanh'], drive: ['connect', 'drive'], sheets: ['connect', 'sheets'],
  sync: ['operations', 'sync'], print: ['operations', 'print'], 'print-filter': ['operations', 'print'], reasons: ['operations', 'reasons'],
  restock: ['operations', 'restock'], netpost: ['operations', 'netpost'],
  tet: ['notifications', 'themes'], christmas: ['notifications', 'themes'], themes: ['notifications', 'themes'],
  database: ['monitor', 'database'], maintenance: ['monitor', 'maintenance'],
};

export function normalizeAdminLocation(tab, sub) {
  if (tab === 'configs' && LEGACY_SUBS[sub]) return { tab: LEGACY_SUBS[sub][0], sub: LEGACY_SUBS[sub][1] };
  if (LEGACY[tab]) return { tab: LEGACY[tab][0], sub: LEGACY[tab][1] };
  const group = ADMIN_GROUPS.find((g) => g.id === tab) || ADMIN_GROUPS[0];
  const validSub = group.subs.some(([id]) => id === sub) ? sub : (group.subs[0]?.[0] || '');
  return { tab: group.id, sub: validSub };
}

export function firstAllowedLocation(allowed) {
  for (const group of ADMIN_GROUPS.slice(1)) {
    const sub = group.subs.find(([id]) => allowed(group.id, id));
    if (sub) return { tab: group.id, sub: sub[0] };
  }
  return { tab: 'overview', sub: '' };
}
