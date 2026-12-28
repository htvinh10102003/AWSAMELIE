export const ANDROID_APP_RELEASE = {
  version: '3.1',
  sizeLabel: '322 KB',
  fileName: 'wms-v3.1.apk',
  downloadUrl:
    'https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/wms-v3.1.apk?download=wms-v3.1.apk',
};

export const ANDROID_APP_BANNER_STORAGE_KEY = 'wms_android_app_banner_v3.1';
export const ANDROID_APP_DISMISS_REMIND_MS = 7 * 24 * 60 * 60 * 1000;
export const ANDROID_APP_DOWNLOAD_REMIND_MS = 30 * 24 * 60 * 60 * 1000;

const EXCLUDED_PREFIXES = ['/auth/', '/tra-cuu-cuoc'];

export function parseAndroidMajorVersion(userAgent = '') {
  const match = String(userAgent).match(/Android\s+(\d+)(?:\.\d+)*(?:;\s*([^;)]+))?/i);
  if (!match) return null;

  const major = Number(match[1]);
  const model = String(match[2] || '').trim();
  // Chrome's reduced UA freezes the platform at "Android 10; K" on newer
  // Android versions too, so that exact placeholder does not reveal the OS.
  if (major === 10 && model === 'K') return null;
  return major;
}

export function isAndroidBrowser({ userAgent = '', hasWmsVoice = false, standalone = false } = {}) {
  const ua = String(userAgent);
  if (!/Android/i.test(ua)) return false;
  if (/WMSAndroid\//i.test(ua) || hasWmsVoice || standalone) return false;
  const major = parseAndroidMajorVersion(ua);
  return major === null || major >= 11;
}

export function isBannerRoute(pathname = '/', viewportWidth = 0) {
  const path = String(pathname || '/');
  if (EXCLUDED_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix))) return false;
  if (path === '/login' || path === '/mobile') return true;
  return Number(viewportWidth) > 0 && Number(viewportWidth) <= 768;
}

export function shouldShowAndroidAppBanner({
  pathname = '/',
  userAgent = '',
  hasWmsVoice = false,
  standalone = false,
  viewportWidth = 0,
  storedState = null,
  now = Date.now(),
} = {}) {
  if (!isAndroidBrowser({ userAgent, hasWmsVoice, standalone })) return false;
  if (!isBannerRoute(pathname, viewportWidth)) return false;
  if (!storedState || storedState.version !== ANDROID_APP_RELEASE.version) return true;

  const at = Number(storedState.at);
  if (!Number.isFinite(at) || at <= 0) return true;
  const remindMs =
    storedState.action === 'download'
      ? ANDROID_APP_DOWNLOAD_REMIND_MS
      : storedState.action === 'dismiss'
        ? ANDROID_APP_DISMISS_REMIND_MS
        : 0;
  return remindMs === 0 || now - at >= remindMs;
}

export function readAndroidAppBannerState(storage) {
  try {
    const raw = storage?.getItem(ANDROID_APP_BANNER_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeAndroidAppBannerState(storage, action, now = Date.now()) {
  try {
    storage?.setItem(
      ANDROID_APP_BANNER_STORAGE_KEY,
      JSON.stringify({ version: ANDROID_APP_RELEASE.version, action, at: now }),
    );
  } catch {
    // Banner vẫn ẩn trong phiên hiện tại kể cả khi trình duyệt chặn localStorage.
  }
}
