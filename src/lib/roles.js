// Phan quyen AWSAMELIE - 1 cho duy nhat de khoi lech nhau giua cac trang.
// CANON: src/lib/permissions.js — file nay chi la lop tuong thich mo rong
// (re-export + cac boolean helper cu) de cac file hien co khong phai sua
// het import. Mọi quyet dinh quyen deu doc tu app_metadata (xem
// permissions.js); user_metadata KHONG duoc dung de quyet dinh quyen nua
// (user tu sua duoc qua auth.updateUser).
// - user: nhan vien, chi vao cac trang FeatureGuard cho phep.
// - admin: vao duoc cac trang ProtectedRoute, Admin, KPI, cap nhat...
// - super_admin: giong het admin, CONG THEM quyen config.edit_sensitive
//   (thay doi lien ket Nhanh.vn, link Google Sheet don in / don di, va
//   cai dat in) — xem ROLE_PACKAGES trong permissions.js.
// - manager (moi): gan full tru 3 viec chi Owner + users.manage_roles.
// - owner: email super owner hoac app_metadata.role === 'owner'.
//   Owner giu nguyen cac quyen rieng khac: don dep DB, cap/xoa tai khoan,
//   thong bao global, dong bo hoan... Super admin KHONG co cac quyen
//   owner do.
import {
  getRole as getRoleFromPermissions,
  roleLabel as roleLabelFromPermissions,
  isOwnerUser as isOwnerUserFromPermissions,
  ROLE_USER as _ROLE_USER,
  ROLE_ADMIN as _ROLE_ADMIN,
  ROLE_SUPER_ADMIN as _ROLE_SUPER_ADMIN,
  ROLE_MANAGER as _ROLE_MANAGER,
  ROLE_OWNER as _ROLE_OWNER,
} from './permissions';

export const ROLE_USER = _ROLE_USER;
export const ROLE_ADMIN = _ROLE_ADMIN;
export const ROLE_SUPER_ADMIN = _ROLE_SUPER_ADMIN;
export const ROLE_MANAGER = _ROLE_MANAGER;
export const ROLE_OWNER = _ROLE_OWNER;

export function getUserRole(user) {
  return getRoleFromPermissions(user);
}

export function isOwnerUser(user) {
  return isOwnerUserFromPermissions(user);
}

// "Admin tro len": admin / super_admin / manager / owner. Quan ly gan
// full nen di qua moi gate admin cu; Owner cung qua (truoc day Owner di
// qua nho check isOwner rieng o tung cho — gio gom chung vao day).
export function isAdminRole(role) {
  return role === ROLE_ADMIN || role === ROLE_SUPER_ADMIN || role === ROLE_MANAGER || role === ROLE_OWNER;
}

// "Super Admin tro len": super_admin / manager / owner. Quan ly co
// config.edit_sensitive trong goi nen cung qua gate cau hinh nhay cam.
export function isSuperAdminRole(role) {
  return role === ROLE_SUPER_ADMIN || role === ROLE_MANAGER || role === ROLE_OWNER;
}

export function roleLabel(role) {
  return roleLabelFromPermissions(role);
}
