import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NHANH_EXTENSION_DOWNLOAD_URL,
  NHANH_EXTENSION_FILE_NAME,
  NHANH_EXTENSION_ID,
  NHANH_EXTENSION_SHA256,
  NHANH_EXTENSION_VERSION,
  NHANH_LINK_MESSAGE_TYPE,
  NHANH_PING_MESSAGE_TYPE,
  buildNhanhLinkMessage,
  classifyNhanhLinkResponse,
  hasNewNhanhSession,
  isNhanhLinkPollExpired,
  nhanhSessionBaseline,
  pingNhanhExtension,
  sendExtensionMessage,
} from './nhanhExtension.js';

test('constants: fixed id, version 0.3.3, zip name, SHA pinned, download url', () => {
  assert.equal(NHANH_EXTENSION_ID, 'bjajfiipokleiipgklnaomkocmmlfkee');
  assert.equal(NHANH_EXTENSION_VERSION, '0.3.3');
  assert.equal(NHANH_EXTENSION_FILE_NAME, 'nhanh-session-linker-v0.3.3.zip');
  // Coordinator cap nhat hash that sau khi dong zip; truoc do phai la
  // placeholder ro rang, khong de hash cu cua v0.2.0 gay hieu nham.
  assert.equal(NHANH_EXTENSION_SHA256, '79dc3a9c4ef4236ac9c1140bdbaf65c324b1926e8a97391eb4d51e632b7d9ddc');
  assert.equal(
    NHANH_EXTENSION_DOWNLOAD_URL,
    'https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/nhanh-session-linker-v0.3.3.zip?download=nhanh-session-linker-v0.3.3.zip',
  );
});

test('buildNhanhLinkMessage builds edge url and trims trailing slash', () => {
  assert.deepEqual(
    buildNhanhLinkMessage({ pairingCode: 'ABCD-EFGH', supabaseUrl: 'https://x.supabase.co/', anonKey: 'anon' }),
    {
      type: NHANH_LINK_MESSAGE_TYPE,
      pairingCode: 'ABCD-EFGH',
      edgeUrl: 'https://x.supabase.co/functions/v1/nhanh-return-web',
      anonKey: 'anon',
    },
  );
  assert.equal(buildNhanhLinkMessage({ pairingCode: '', supabaseUrl: 'https://x', anonKey: 'a' }), null);
  assert.equal(buildNhanhLinkMessage({ pairingCode: 'c', supabaseUrl: '', anonKey: 'a' }), null);
  assert.equal(buildNhanhLinkMessage({ pairingCode: 'c', supabaseUrl: 'https://x', anonKey: '' }), null);
});

test('classifyNhanhLinkResponse phan biet cho dang nhap / cho CSRF / Nhanh tu choi', () => {
  assert.equal(classifyNhanhLinkResponse({ ok: true }).kind, 'ok');
  // Cho dang nhap Nhanh.
  assert.equal(classifyNhanhLinkResponse({ pendingLogin: true }).kind, 'pendingLogin');
  assert.equal(classifyNhanhLinkResponse({ ok: false, code: 'pending_login' }).kind, 'pendingLogin');
  assert.equal(classifyNhanhLinkResponse({ ok: false, status: 'pendingLogin' }).kind, 'pendingLogin');
  assert.equal(classifyNhanhLinkResponse({ ok: false, code: 'login_required' }).kind, 'pendingLogin');
  // Cho bat CSRF tu request that (csrf_missing ban cu cung la cho, khong phai loi cuoi).
  assert.equal(classifyNhanhLinkResponse({ pendingCsrf: true }).kind, 'pendingCsrf');
  assert.equal(classifyNhanhLinkResponse({ ok: false, code: 'pending_csrf' }).kind, 'pendingCsrf');
  assert.equal(classifyNhanhLinkResponse({ ok: false, code: 'csrf_missing' }).kind, 'pendingCsrf');
  // Extension v0.3.3: state cu the thang pendingLogin chung.
  assert.equal(classifyNhanhLinkResponse({ state: 'notLoggedIn', pendingLogin: true }).kind, 'pendingLogin');
  assert.equal(classifyNhanhLinkResponse({ state: 'waitingCsrf', pendingLogin: true }).kind, 'pendingCsrf');
  assert.equal(classifyNhanhLinkResponse({ state: 'waitingAppId', pendingLogin: true }).kind, 'pendingCsrf');
  assert.equal(classifyNhanhLinkResponse({ state: 'verifyRejected', pendingLogin: true }).kind, 'rejectedPending');
  // Nhanh tu choi phien: dung han, khong poll tiep.
  assert.equal(classifyNhanhLinkResponse({ ok: false, code: 'nhanh_rejected' }).kind, 'rejected');
  assert.equal(classifyNhanhLinkResponse({ ok: false, code: 'session_expired' }).kind, 'rejected');
  assert.equal(classifyNhanhLinkResponse({ rejected: true }).kind, 'rejected');
  assert.equal(classifyNhanhLinkResponse({ ok: false, error: 'hỏng' }).kind, 'error');
  assert.equal(classifyNhanhLinkResponse({ ok: false, error: 'hỏng' }).message, 'hỏng');
  assert.equal(classifyNhanhLinkResponse(undefined).kind, 'error');
  assert.equal(classifyNhanhLinkResponse(null).kind, 'error');
});

function fakeRuntime(handler) {
  const calls = [];
  return {
    calls,
    lastError: undefined,
    sendMessage(id, message, callback) {
      calls.push({ id, message });
      return handler(callback, this);
    },
  };
}

test('ping sends WMS_NHANH_PING to fixed id and reports installed', async () => {
  const runtime = fakeRuntime((cb) => { cb({ ok: true, version: '0.3.3' }); });
  const res = await pingNhanhExtension({ runtime });
  assert.equal(res.installed, true);
  assert.deepEqual(runtime.calls, [{ id: NHANH_EXTENSION_ID, message: { type: NHANH_PING_MESSAGE_TYPE } }]);
});

test('ping reports missing on lastError, empty response, no runtime', async () => {
  const lastErrorRuntime = fakeRuntime((cb, self) => {
    self.lastError = { message: 'Could not establish connection.' };
    cb(undefined);
  });
  assert.equal((await pingNhanhExtension({ runtime: lastErrorRuntime })).installed, false);

  const emptyRuntime = fakeRuntime((cb) => cb(undefined));
  const empty = await pingNhanhExtension({ runtime: emptyRuntime });
  assert.equal(empty.installed, false);
  assert.equal(empty.reason, 'no_response');

  assert.equal((await pingNhanhExtension({ runtime: null })).installed, false);
  assert.equal((await pingNhanhExtension({ runtime: {} })).installed, false);
});

test('sendExtensionMessage times out instead of hanging', async () => {
  const runtime = fakeRuntime(() => { /* never calls back */ });
  const res = await sendExtensionMessage({ type: 'X' }, { runtime, timeoutMs: 20 });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'timeout');
});

test('sendExtensionMessage survives sync throw and promise form', async () => {
  const throwing = { sendMessage() { throw new Error('boom'); } };
  const thrown = await sendExtensionMessage({ type: 'X' }, { runtime: throwing, timeoutMs: 100 });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.reason, 'thrown');

  const promiseRuntime = { sendMessage: async () => ({ ok: true }) };
  const promised = await sendExtensionMessage({ type: 'X' }, { runtime: promiseRuntime, timeoutMs: 100 });
  assert.deepEqual(promised, { ok: true, response: { ok: true } });
});

test('hasNewNhanhSession distinguishes fresh link from old session', () => {
  const oldSession = { linked: true, csrfPresent: true, linkedAt: '2026-12-28T00:00:00Z', fingerprint: 'aaa' };
  const baseline = nhanhSessionBaseline(oldSession);
  // Poll thấy đúng phiên cũ -> chưa xong, không báo thành công giả.
  assert.equal(hasNewNhanhSession(oldSession, baseline), false);
  assert.equal(hasNewNhanhSession({ ...oldSession, linkedAt: '2026-12-29T00:00:00Z' }, baseline), true);
  assert.equal(hasNewNhanhSession({ ...oldSession, fingerprint: 'bbb' }, baseline), true);
  // Chưa từng linked -> linked+CSRF là mới; thiếu CSRF thì chưa tính.
  const emptyBaseline = nhanhSessionBaseline({ linked: false });
  assert.equal(hasNewNhanhSession(oldSession, emptyBaseline), true);
  assert.equal(hasNewNhanhSession({ ...oldSession, csrfPresent: false }, emptyBaseline), false);
  assert.equal(hasNewNhanhSession({ linked: false }, emptyBaseline), false);
  assert.equal(hasNewNhanhSession(null, emptyBaseline), false);
});

test('poll expiry at ~5 minutes', () => {
  const start = 1_000_000;
  assert.equal(isNhanhLinkPollExpired(start, start + 4 * 60 * 1000), false);
  assert.equal(isNhanhLinkPollExpired(start, start + 5 * 60 * 1000), true);
});
