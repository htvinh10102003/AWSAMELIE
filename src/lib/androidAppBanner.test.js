import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANDROID_APP_DISMISS_REMIND_MS,
  ANDROID_APP_DOWNLOAD_REMIND_MS,
  ANDROID_APP_RELEASE,
  parseAndroidMajorVersion,
  shouldShowAndroidAppBanner,
} from './androidAppBanner.js';

const androidChrome =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
const reducedAndroidChrome =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const now = Date.UTC(2026, 11, 28, 8, 0, 0);
const base = { pathname: '/mobile', userAgent: androidChrome, viewportWidth: 390, now };

test('Android Chrome shows on login and mobile', () => {
  assert.equal(shouldShowAndroidAppBanner(base), true);
  assert.equal(shouldShowAndroidAppBanner({ ...base, pathname: '/login' }), true);
});

test('desktop route only shows on narrow Android browser', () => {
  assert.equal(shouldShowAndroidAppBanner({ ...base, pathname: '/order-report' }), true);
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, pathname: '/order-report', viewportWidth: 1024 }),
    false,
  );
});

test('WMS Android app, bridge and installed PWA are hidden', () => {
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, userAgent: `${androidChrome} WMSAndroid/1.0` }),
    false,
  );
  assert.equal(shouldShowAndroidAppBanner({ ...base, hasWmsVoice: true }), false);
  assert.equal(shouldShowAndroidAppBanner({ ...base, standalone: true }), false);
});

test('iPhone and desktop are hidden', () => {
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' }),
    false,
  );
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }),
    false,
  );
});

test('auth and public lookup routes are excluded', () => {
  for (const pathname of ['/auth/callback', '/auth/set-password', '/tra-cuu-cuoc']) {
    assert.equal(shouldShowAndroidAppBanner({ ...base, pathname }), false);
  }
});

test('Android below 11 is hidden, unknown version still shows', () => {
  assert.equal(parseAndroidMajorVersion('Mozilla/5.0 (Linux; Android 10; SM-A105)'), 10);
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, userAgent: 'Mozilla/5.0 (Linux; Android 10; SM-A105)' }),
    false,
  );
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, userAgent: 'Mozilla/5.0 (Linux; Android; Mobile)' }),
    true,
  );
});

test('Chrome reduced Android 10 K UA is treated as unknown and shows', () => {
  assert.equal(parseAndroidMajorVersion(reducedAndroidChrome), null);
  assert.equal(shouldShowAndroidAppBanner({ ...base, userAgent: reducedAndroidChrome }), true);
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, pathname: '/login', userAgent: reducedAndroidChrome }),
    true,
  );
});

test('dismiss reminds after 7 days and download after 30 days', () => {
  const dismissed = { version: ANDROID_APP_RELEASE.version, action: 'dismiss', at: now };
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, storedState: dismissed, now: now + ANDROID_APP_DISMISS_REMIND_MS - 1 }),
    false,
  );
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, storedState: dismissed, now: now + ANDROID_APP_DISMISS_REMIND_MS }),
    true,
  );

  const downloaded = { version: ANDROID_APP_RELEASE.version, action: 'download', at: now };
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, storedState: downloaded, now: now + ANDROID_APP_DOWNLOAD_REMIND_MS - 1 }),
    false,
  );
  assert.equal(
    shouldShowAndroidAppBanner({ ...base, storedState: downloaded, now: now + ANDROID_APP_DOWNLOAD_REMIND_MS }),
    true,
  );
});

test('new release ignores old banner state', () => {
  assert.equal(
    shouldShowAndroidAppBanner({
      ...base,
      storedState: { version: '3.0', action: 'download', at: now },
    }),
    true,
  );
});
