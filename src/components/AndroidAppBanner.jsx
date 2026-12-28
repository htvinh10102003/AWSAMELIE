import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  ANDROID_APP_RELEASE,
  parseAndroidMajorVersion,
  readAndroidAppBannerState,
  shouldShowAndroidAppBanner,
  writeAndroidAppBannerState,
} from '../lib/androidAppBanner';

function isStandalone() {
  try {
    return (
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      window.navigator?.standalone === true
    );
  } catch {
    return false;
  }
}

export default function AndroidAppBanner() {
  const location = useLocation();
  const [visible, setVisible] = useState(false);
  const [androidVersionKnown, setAndroidVersionKnown] = useState(true);

  useEffect(() => {
    const evaluate = () => {
      const userAgent = window.navigator?.userAgent || '';
      setAndroidVersionKnown(parseAndroidMajorVersion(userAgent) !== null);
      setVisible(
        shouldShowAndroidAppBanner({
          pathname: location.pathname,
          userAgent,
          hasWmsVoice: Boolean(window.WmsVoice),
          standalone: isStandalone(),
          viewportWidth: window.innerWidth,
          storedState: readAndroidAppBannerState(window.localStorage),
        }),
      );
    };

    evaluate();
    window.addEventListener('resize', evaluate);
    return () => window.removeEventListener('resize', evaluate);
  }, [location.pathname]);

  if (!visible) return null;

  const isMobileRoute = location.pathname === '/mobile';
  const bottom = isMobileRoute
    ? 'calc(84px + env(safe-area-inset-bottom))'
    : 'calc(12px + env(safe-area-inset-bottom))';

  const dismiss = () => {
    writeAndroidAppBannerState(window.localStorage, 'dismiss');
    setVisible(false);
  };

  const download = () => {
    writeAndroidAppBannerState(window.localStorage, 'download');
    setVisible(false);
  };

  return (
    <div
      className="fixed left-3 right-3 z-[900] mx-auto max-w-[480px] rounded-2xl border border-emerald-100 bg-white/95 p-3 shadow-[0_12px_36px_rgba(15,23,42,0.18)] backdrop-blur"
      style={{ bottom }}
      role="complementary"
      aria-label="Đề xuất tải ứng dụng WMS Android"
    >
      <div className="flex items-center gap-3">
        <img
          src="/icon-192.png"
          alt=""
          className="h-11 w-11 shrink-0 rounded-xl border border-slate-100 object-cover"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-extrabold text-slate-900">
            Dùng app WMS cho ổn định hơn
          </div>
          <div className="mt-0.5 text-xs font-medium text-slate-500">
            Bản Android v{ANDROID_APP_RELEASE.version} · {ANDROID_APP_RELEASE.sizeLabel}
            {!androidVersionKnown ? ' · Android 11 trở lên' : ''}
          </div>
        </div>
        <a
          href={ANDROID_APP_RELEASE.downloadUrl}
          download={ANDROID_APP_RELEASE.fileName}
          onClick={download}
          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 px-4 text-sm font-extrabold text-white shadow-sm transition hover:bg-emerald-700 active:scale-[0.98]"
        >
          Tải app
        </a>
        <button
          type="button"
          onClick={dismiss}
          aria-label="Đóng đề xuất tải app"
          className="inline-flex h-11 w-8 shrink-0 items-center justify-center rounded-xl text-lg font-bold text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
        >
          ×
        </button>
      </div>
    </div>
  );
}
