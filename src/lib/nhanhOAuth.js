export const NHANH_OAUTH_CALLBACK_PATH = '/auth/nhanh/callback';
export const NHANH_OAUTH_CALLBACK_URL = `https://wms.vinhstudio.io.vn${NHANH_OAUTH_CALLBACK_PATH}`;
export const NHANH_VERIFY_CODE_STORAGE_KEY = 'nhanh_verify_code';
export const NHANH_PENDING_ACCESS_CODE_KEY = 'nhanh_pending_access_code';
export const NHANH_PENDING_TTL_MS = 15 * 60 * 1000;

const VERIFY_CODE_RE = /^[A-Za-z0-9]{12,64}$/;

export function isValidNhanhVerifyCode(value) {
  return typeof value === 'string' && VERIFY_CODE_RE.test(value);
}

export function parseNhanhAccessCode(search = '') {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const accessCode = params.get('accessCode') || params.get('access_code') || params.get('code') || '';
  const error = params.get('error') || params.get('error_code') || '';
  return {
    accessCode: accessCode.trim(),
    error: error.trim(),
  };
}

export function buildNhanhAuthLink(appId, verifyCode) {
  const params = new URLSearchParams({
    appId: String(appId || 'YOUR_APPID'),
    service: 'pos',
    verifyCode: String(verifyCode || 'YOUR_VERIFY_CODE'),
    returnLink: NHANH_OAUTH_CALLBACK_URL,
  });
  return `https://pos.nhanh.vn/oauth?${params.toString()}`;
}

export function savePendingNhanhAccessCode(storage, accessCode, verifyCode, now = Date.now()) {
  if (!storage || !accessCode) return false;
  try {
    storage.setItem(NHANH_PENDING_ACCESS_CODE_KEY, JSON.stringify({
      accessCode,
      verifyCode: isValidNhanhVerifyCode(verifyCode) ? verifyCode : '',
      createdAt: now,
    }));
    return true;
  } catch {
    return false;
  }
}

export function loadPendingNhanhAccessCode(storage, now = Date.now()) {
  if (!storage) return null;
  try {
    const raw = storage.getItem(NHANH_PENDING_ACCESS_CODE_KEY);
    if (!raw) return null;
    const pending = JSON.parse(raw);
    if (!pending?.accessCode || !Number.isFinite(pending.createdAt) || now - pending.createdAt > NHANH_PENDING_TTL_MS) {
      storage.removeItem(NHANH_PENDING_ACCESS_CODE_KEY);
      return null;
    }
    return {
      accessCode: String(pending.accessCode),
      verifyCode: isValidNhanhVerifyCode(pending.verifyCode) ? pending.verifyCode : '',
      createdAt: pending.createdAt,
    };
  } catch {
    try { storage.removeItem(NHANH_PENDING_ACCESS_CODE_KEY); } catch { /* ignore */ }
    return null;
  }
}

export function clearPendingNhanhAccessCode(storage) {
  try { storage?.removeItem(NHANH_PENDING_ACCESS_CODE_KEY); } catch { /* ignore */ }
}

// Link cu dang ky returnLink la root: Nhanh tra ve /?accessCode=...,
// Layout/Login se redirect va lam mat query. Bat code ngay truoc khi
// React render, cat khoi URL roi dua sang callback rieng.
export function rescueNhanhRootCallback(win = window) {
  if (!win?.location || win.location.pathname !== '/') return false;
  const { accessCode, error } = parseNhanhAccessCode(win.location.search);
  if (!accessCode && !error) return false;

  let verifyCode = '';
  try { verifyCode = win.localStorage.getItem(NHANH_VERIFY_CODE_STORAGE_KEY) || ''; } catch { /* ignore */ }
  if (accessCode) savePendingNhanhAccessCode(win.sessionStorage, accessCode, verifyCode);
  win.history.replaceState(null, '', NHANH_OAUTH_CALLBACK_PATH);
  return true;
}
