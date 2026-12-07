// Che do bao tri: khi bat, moi nguoi (tru Owner) chi thay man hinh xam 404 Not Found.
// Luu trong system_configs, key maintenance_mode, value 'true' / 'false' (dang string).
// Che do bao tri: khi bat, moi nguoi (tru Owner) chi thay man hinh xam 404 Not Found.
// Luu trong system_configs, key maintenance_mode, value 'true' / 'false' (dang string).
// Owner duoc nhan dien theo permissions.js: email super owner hoac
// app_metadata.role === 'owner' (xem src/lib/permissions.js — KHONG doc
// user_metadata.is_owner nua, vi user tu sua duoc).
import { supabase } from './supabase';
import { isOwnerUser as isOwnerUserFromPermissions, SUPER_OWNER_EMAIL } from './permissions';

export const MAINTENANCE_KEY = 'maintenance_mode';
export { SUPER_OWNER_EMAIL };

export function isOwnerUser(user) {
  return isOwnerUserFromPermissions(user);
}

export async function getMaintenanceMode() {
  try {
    const { data, error } = await supabase
      .from('system_configs')
      .select('value')
      .eq('key', MAINTENANCE_KEY)
      .maybeSingle();
    if (error || !data) return false;
    return data.value === 'true' || data.value === true;
  } catch (e) {
    // Doc loi thi mac dinh TAT, tranh khoa ca web vi loi mang / RLS.
    return false;
  }
}

export async function setMaintenanceMode(on) {
  const { error } = await supabase
    .from('system_configs')
    .upsert({ key: MAINTENANCE_KEY, value: on ? 'true' : 'false' }, { onConflict: 'key' });
  if (error) throw error;
}

// Mã khôi phục bảo trì (Google Authenticator): sau khi nhập đúng mã ở
// trang 404, cờ này cho qua tới trang đăng nhập. Chỉ có hiệu lực khi
// CHƯA đăng nhập, hết hạn sau 10 phút; đăng nhập xong cờ tự xóa.
// Mã không tự đăng nhập — vẫn cần mật khẩu mới vào được app.
export const MAINTENANCE_RECOVERY_KEY = 'wms_maintenance_recovery_until';
const RECOVERY_VALID_MS = 10 * 60 * 1000;

export function readRecoveryUntil() {
  try {
    const v = Number(localStorage.getItem(MAINTENANCE_RECOVERY_KEY));
    return Number.isFinite(v) ? v : 0;
  } catch (e) {
    return 0;
  }
}

export function hasValidRecovery() {
  return readRecoveryUntil() > Date.now();
}

export function setRecoveryValid() {
  try {
    localStorage.setItem(MAINTENANCE_RECOVERY_KEY, String(Date.now() + RECOVERY_VALID_MS));
  } catch (e) {}
}

export function clearRecovery() {
  try {
    localStorage.removeItem(MAINTENANCE_RECOVERY_KEY);
  } catch (e) {}
}
