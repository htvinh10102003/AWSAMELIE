export const REMEMBERED_ACCOUNTS_KEY = 'wms_remembered_accounts_v1';
const MAX_ACCOUNTS = 8;

function clean(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
export function normalizeRememberedAccount(input) {
  const email = clean(input?.email).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return {
    email,
    name: clean(input?.name || input?.full_name || email.split('@')[0], 120),
    avatarUrl: clean(input?.avatarUrl || input?.avatar_url, 1000) || null,
    lastLoginAt: Number(input?.lastLoginAt) || Date.now(),
  };
}
export function readRememberedAccounts(storage = globalThis.localStorage) {
  try {
    const rows = JSON.parse(storage?.getItem(REMEMBERED_ACCOUNTS_KEY) || '[]');
    if (!Array.isArray(rows)) return [];
    const seen = new Set();
    return rows.map(normalizeRememberedAccount).filter((row) => {
      if (!row || seen.has(row.email)) return false;
      seen.add(row.email); return true;
    }).sort((a,b)=>b.lastLoginAt-a.lastLoginAt).slice(0,MAX_ACCOUNTS);
  } catch { return []; }
}
export function rememberAccount(user, storage = globalThis.localStorage) {
  const account = normalizeRememberedAccount({
    email: user?.email,
    name: user?.user_metadata?.full_name || user?.user_metadata?.name,
    avatarUrl: user?.user_metadata?.avatar_url || user?.user_metadata?.picture,
    lastLoginAt: Date.now(),
  });
  if (!account) return readRememberedAccounts(storage);
  const rows = [account, ...readRememberedAccounts(storage).filter((r)=>r.email!==account.email)].slice(0,MAX_ACCOUNTS);
  try { storage?.setItem(REMEMBERED_ACCOUNTS_KEY, JSON.stringify(rows)); } catch { /* storage unavailable */ }
  return rows;
}
export function forgetRememberedAccount(email, storage = globalThis.localStorage) {
  const rows = readRememberedAccounts(storage).filter((r)=>r.email!==String(email||'').trim().toLowerCase());
  try { storage?.setItem(REMEMBERED_ACCOUNTS_KEY, JSON.stringify(rows)); } catch { /* storage unavailable */ }
  return rows;
}
export function findRememberedAccount(email, storage = globalThis.localStorage) {
  return readRememberedAccounts(storage).find((r)=>r.email===String(email||'').trim().toLowerCase()) || null;
}
