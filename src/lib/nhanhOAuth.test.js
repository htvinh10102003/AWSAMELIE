import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NHANH_OAUTH_CALLBACK_PATH,
  NHANH_OAUTH_CALLBACK_URL,
  buildNhanhAuthLink,
  loadPendingNhanhAccessCode,
  parseNhanhAccessCode,
  rescueNhanhRootCallback,
  savePendingNhanhAccessCode,
} from './nhanhOAuth.js';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

test('link cấp quyền dùng callback riêng và encode returnLink', () => {
  const url = new URL(buildNhanhAuthLink('78788', 'VerifyCode123456'));
  assert.equal(url.searchParams.get('appId'), '78788');
  assert.equal(url.searchParams.get('service'), 'pos');
  assert.equal(url.searchParams.get('verifyCode'), 'VerifyCode123456');
  assert.equal(url.searchParams.get('returnLink'), NHANH_OAUTH_CALLBACK_URL);
});

test('parse accessCode các dạng Nhanh có thể trả', () => {
  assert.equal(parseNhanhAccessCode('?accessCode=abc').accessCode, 'abc');
  assert.equal(parseNhanhAccessCode('?access_code=def').accessCode, 'def');
  assert.equal(parseNhanhAccessCode('?code=ghi').accessCode, 'ghi');
});

test('pending access code giữ trong tab và hết hạn sau TTL', () => {
  const storage = memoryStorage();
  assert.equal(savePendingNhanhAccessCode(storage, 'access', 'VerifyCode123456', 1000), true);
  assert.deepEqual(loadPendingNhanhAccessCode(storage, 2000), {
    accessCode: 'access',
    verifyCode: 'VerifyCode123456',
    createdAt: 1000,
  });
  assert.equal(loadPendingNhanhAccessCode(storage, 1000 + 16 * 60 * 1000), null);
});

test('root callback cũ được cứu sang popup callback, code bị cắt khỏi URL', () => {
  const sessionStorage = memoryStorage();
  const localStorage = memoryStorage();
  localStorage.setItem('nhanh_verify_code', 'VerifyCode123456');
  let replaced = '';
  const win = {
    location: { pathname: '/', search: '?accessCode=root-access' },
    sessionStorage,
    localStorage,
    history: { replaceState: (_state, _title, url) => { replaced = url; } },
  };
  assert.equal(rescueNhanhRootCallback(win), true);
  assert.equal(replaced, NHANH_OAUTH_CALLBACK_PATH);
  assert.equal(loadPendingNhanhAccessCode(sessionStorage).accessCode, 'root-access');
});
