// Cache quyen cho man hinh khoi dong + gate quyen trang (cache-first).
// - Ve menu/layout ngay lap tuc tu lan load truoc, trong khi cho du lieu
//   tuoi tu server ve (revalidate nen).
// - Gate quyen trang (FeatureGuard / ProtectedRoute) quyet dinh tu cache
//   nay truoc (khong doi getUser() moi lan mo trang), roi revalidate ngam
//   bang getUser() tuoi: neu quyen doi thi cap nhat cache + danh gia lai
//   gate ngay (bi tat quyen -> bi day ra man "khong co quyen" luon).
// - CHI luu du lieu quyen SUY RA (permission IDs, role, flags, thoi
//   diem) — KHONG BAO GIO luu JWT/token/secret o day.
// - Cache co the bi sua bang devtools (localStorage la cua user): ID la
//   ngoai catalog bi loai khi doc; ID trong catalog bi sua them thi chi
//   qua duoc gate cache cho toi khi background revalidation sua lai
//   (cua so nay ngan: revalidation chay moi lan mo trang + Layout kiem
//   tra phien moi 60s + kick khi doi quyen). Ghi (edge function) van
//   kiem tra quyen bang getUser() tuoi phia server nen khong bi anh
//   huong; doc qua PostgREST thi von da mo (RLS dang tam OFF).
// - Key theo user id: doi tai khoan thi khong dung nham cache nguoi khac.
// - Role/isOwner/isAdmin/isSuperAdmin/permissions/grants/revoked ghi vao
//   day PHAI tinh tu app_metadata (qua permissions.js / roles.js) —
//   KHONG doc user_metadata (user tu sua duoc).
// - version: cache cu (truoc khi co permissions) khong co version hoac
//   version khac -> coi nhu miss, tai tuoi lai (tu dong migrate).
// - Xoa khi dang xuat / bi kick (xem cac cho goi clearPermCache /
//   clearAllPermCaches).

import {
  getRole,
  isOwnerUser,
  effectivePermissions,
  getExtraGrants,
  getRevokedPermissions,
} from './permissions';
import { isAdminRole, isSuperAdminRole } from './roles';

export const PERM_CACHE_PREFIX = 'wms_perm_cache_';
export const PERM_CACHE_VERSION = 1;

// Marker phien trinh duyet (sessionStorage): ton tai trong ca phien
// lam viec cua tab, mat khi dong trinh duyet (hoac mo tab moi). Dung de
// phat hien "mo trinh duyet lai" -> bo qua cache, tai cung quyen 1 lan.
export const PERM_SESSION_MARKER_KEY = 'wms_perm_session_started';

// Nguong tuoi cache cho safety net khi quay lai tab: cu hon 5 phut thi
// tai lai quyen/locks ngam; moi hon thi giu nguyen, tranh spam server.
export const FOCUS_REVALIDATE_MS = 5 * 60 * 1000;

export function permCacheKey(userId) {
  return `${PERM_CACHE_PREFIX}${userId}`;
}

function isStringArray(value) {
  return Array.isArray(value) && value.every((p) => typeof p === 'string');
}

function isValidCache(value) {
  return (
    value &&
    typeof value === 'object' &&
    value.version === PERM_CACHE_VERSION &&
    typeof value.userId === 'string' &&
    value.userId.length > 0 &&
    typeof value.cachedAt === 'number' &&
    (!value.featureLocks || typeof value.featureLocks === 'object')
  );
}

// Doc cache day du (hien thi + gate): phai co danh sach quyen hieu luc.
// Cache cu (thieu version / thieu permissions) -> null = miss.
export function readGateCache(userId) {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(permCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!isValidCache(parsed) || parsed.userId !== userId) return null;
    if (!isStringArray(parsed.permissions)) return null;
    // grants / revoked thieu thi coi nhu rong (cache cu trong cung version).
    if (parsed.grants !== undefined && !isStringArray(parsed.grants)) return null;
    if (parsed.revoked !== undefined && !isStringArray(parsed.revoked)) return null;
    return parsed;
  } catch (e) {
    return null;
  }
}

export function readPermCache(userId) {
  return readGateCache(userId);
}

// Ghi cache gate day du tu 1 user object tuoi (lay tu server). extra
// co the bo sung featureLocks / maintenance; khong truyen thi giu lai
// gia tri cu trong cache (tranh ghi de mat ban do khoa khi chi cap nhat
// quyen). Chi ghi permission IDs + role + flags — khong ghi token.
export function writeGateCache(userId, user, extra) {
  if (!userId || !user) return;
  try {
    const existing = readGateCache(userId);
    const role = getRole(user);
    const entry = {
      version: PERM_CACHE_VERSION,
      userId,
      role,
      isOwner: isOwnerUser(user) === true,
      isAdmin: isAdminRole(role) === true,
      isSuperAdmin: isSuperAdminRole(role) === true,
      permissions: [...effectivePermissions(user)],
      grants: [...getExtraGrants(user)],
      revoked: [...getRevokedPermissions(user)],
      featureLocks:
        extra && typeof extra.featureLocks === 'object' && extra.featureLocks !== null
          ? extra.featureLocks
          : existing?.featureLocks || {},
      maintenance: extra && extra.maintenance !== undefined ? extra.maintenance === true : existing?.maintenance === true,
      cachedAt: Date.now(),
    };
    localStorage.setItem(permCacheKey(userId), JSON.stringify(entry));
  } catch (e) {}
}

export function writePermCache(userId, perm) {
  if (!userId) return;
  try {
    const existing = readGateCache(userId);
    const entry = {
      version: PERM_CACHE_VERSION,
      userId,
      role: perm?.role || existing?.role || 'user',
      isOwner: perm?.isOwner === true,
      isAdmin: perm?.isAdmin === true,
      isSuperAdmin: perm?.isSuperAdmin === true,
      // Quyen hieu luc: uu tien gia tri goi ham truyen vao; khong co thi
      // giu lai cache cu (vd chi cap nhat locks) — khong bao gio ghi de
      // bang rong, tranh bien cache gate thanh miss oan.
      permissions: Array.isArray(perm?.permissions)
        ? [...perm.permissions]
        : existing?.permissions || [],
      grants: Array.isArray(perm?.grants) ? [...perm.grants] : existing?.grants || [],
      revoked: Array.isArray(perm?.revoked) ? [...perm.revoked] : existing?.revoked || [],
      featureLocks: perm?.featureLocks || existing?.featureLocks || {},
      maintenance: perm?.maintenance !== undefined ? perm.maintenance === true : existing?.maintenance === true,
      cachedAt: Date.now(),
    };
    localStorage.setItem(permCacheKey(userId), JSON.stringify(entry));
  } catch (e) {}
}

// Cap nhat 1 phan cache hien co (vd realtime doi 1 khoa): giu cac truong
// con lai, chi doi thoi diem luu. Khong co cache san thi khong tao moi
// (tranh luu ban cache thieu truong tu 1 su kien realtime don le).
export function updatePermCache(userId, patch) {
  if (!userId) return;
  const current = readGateCache(userId);
  if (!current) return;
  writePermCache(userId, { ...current, ...patch });
}

export function isPermCacheStale(cache, maxAgeMs = FOCUS_REVALIDATE_MS) {
  if (!cache || typeof cache.cachedAt !== 'number') return true;
  return Date.now() - cache.cachedAt > maxAgeMs;
}

// Danh dau cache da cu (vd background revalidation loi mang): giu lai
// du lieu de trang hien tai khong bi bat ra oan, nhung lan mo trang sau
// se coi nhu miss va tai tuoi lai (blocking). Khong xoa han de tranh
// truong hop loi mang nhat thoi lam mat cache tot.
export function markStaleGateCache(userId) {
  if (!userId) return;
  try {
    const current = readGateCache(userId);
    if (!current) return;
    localStorage.setItem(
      permCacheKey(userId),
      JSON.stringify({ ...current, cachedAt: 0 }),
    );
  } catch (e) {}
}

export function clearPermCache(userId) {
  try {
    if (!userId) {
      clearAllPermCaches();
      return;
    }
    localStorage.removeItem(permCacheKey(userId));
  } catch (e) {}
}

// Quet sach moi cache quyen (khi khong biet user id, vd phien da mat).
export function clearAllPermCaches() {
  try {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(PERM_CACHE_PREFIX)) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
  } catch (e) {}
}

// --- Marker phien trinh duyet ---
// true = tab/phien moi (chua co marker): bo qua cache, tai cung quyen.
// sessionStorage ton tai qua reload nhung mat khi dong trinh duyet / mo
// tab moi — dung hanh vi "mo trinh duyet lai thi tai cung cache".
export function isFreshBrowserSession() {
  try {
    return sessionStorage.getItem(PERM_SESSION_MARKER_KEY) === null;
  } catch (e) {
    return true;
  }
}

export function markBrowserSessionStarted() {
  try {
    sessionStorage.setItem(PERM_SESSION_MARKER_KEY, '1');
  } catch (e) {}
}
