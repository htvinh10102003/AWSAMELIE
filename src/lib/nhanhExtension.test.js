import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NHANH_EXTENSION_DOWNLOAD_URL,
  NHANH_EXTENSION_FALLBACK_DOWNLOAD_URL,
  NHANH_EXTENSION_FALLBACK_FILE_NAME,
  NHANH_EXTENSION_FALLBACK_SHA256,
  NHANH_EXTENSION_FILE_NAME,
  NHANH_EXTENSION_ID,
  NHANH_EXTENSION_IDS,
  NHANH_EXTENSION_STORE_ID,
  compareExtensionVersions,
  isExtensionUpdateAvailable,
  NHANH_EXTENSION_SHA256,
  NHANH_EXTENSION_SHA256_IS_PLACEHOLDER,
  NHANH_EXTENSION_JOB_POLL_DELAYS_MS,
  NHANH_EXTENSION_VERSION,
  NHANH_JOB_DONE_MESSAGE_FLAG,
  NHANH_PAIR_DEVICE_MESSAGE_TYPE,
  NHANH_PING_MESSAGE_TYPE,
  NHANH_WAKE_MESSAGE_TYPE,
  buildNhanhPairDeviceMessage,
  buildNhanhWakeMessage,
  classifyExtensionJobStatus,
  formatExtensionJobError,
  classifyNhanhPairResponse,
  getPendingExtensionJob,
  hasReadyNhanhDevice,
  isNhanhPairPollExpired,
  nhanhDeviceBaseline,
  normalizeNhanhDevice,
  pingNhanhExtension,
  pollExtensionJob,
  sendExtensionMessage,
  wakeNhanhExtension,
} from './nhanhExtension.js';

test('constants: fixed id, version 0.5.7, installer zip name, SHA zip, download url', () => {
  assert.equal(NHANH_EXTENSION_ID, 'bjajfiipokleiipgklnaomkocmmlfkee');
  assert.equal(NHANH_EXTENSION_VERSION, '0.5.7');
  assert.equal(NHANH_EXTENSION_FILE_NAME, 'Cai-WMS-Nhanh-Extension-v0.5.7.zip');
  // SHA ZIP v0.5.7 da dong goi
  // lai SHA cua ZIP v0.4.9.
  assert.equal(NHANH_EXTENSION_SHA256_IS_PLACEHOLDER, false);
  assert.match(NHANH_EXTENSION_SHA256, /^[a-f0-9]{64}$/);
  assert.equal(NHANH_EXTENSION_FALLBACK_FILE_NAME, 'WMS-Nhanh-Extension-v0.5.7-khong-exe.zip');
  assert.match(NHANH_EXTENSION_FALLBACK_SHA256, /^[a-f0-9]{64}$/);
  assert.equal(
    NHANH_EXTENSION_FALLBACK_DOWNLOAD_URL,
    'https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/WMS-Nhanh-Extension-v0.5.7-khong-exe.zip?download=WMS-Nhanh-Extension-v0.5.7-khong-exe.zip',
  );
  assert.equal(
    NHANH_EXTENSION_DOWNLOAD_URL,
    'https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/Cai-WMS-Nhanh-Extension-v0.5.7.zip?download=Cai-WMS-Nhanh-Extension-v0.5.7.zip',
  );
});

test('buildNhanhPairDeviceMessage gui WMS_PAIR_NHANH_DEVICE + edge url', () => {
  assert.deepEqual(
    buildNhanhPairDeviceMessage({ pairingCode: 'ABCD-EFGH', supabaseUrl: 'https://x.supabase.co/', anonKey: 'anon' }),
    {
      type: 'WMS_PAIR_NHANH_DEVICE',
      pairingCode: 'ABCD-EFGH',
      edgeUrl: 'https://x.supabase.co/functions/v1/nhanh-return-web',
      anonKey: 'anon',
    },
  );
  assert.equal(NHANH_PAIR_DEVICE_MESSAGE_TYPE, 'WMS_PAIR_NHANH_DEVICE');
  assert.equal(buildNhanhPairDeviceMessage({ pairingCode: '', supabaseUrl: 'https://x', anonKey: 'a' }), null);
  assert.equal(buildNhanhPairDeviceMessage({ pairingCode: 'c', supabaseUrl: '', anonKey: 'a' }), null);
  assert.equal(buildNhanhPairDeviceMessage({ pairingCode: 'c', supabaseUrl: 'https://x', anonKey: '' }), null);
});

test('buildNhanhWakeMessage gui WMS_NHANH_WAKE kem id job neu co', () => {
  assert.equal(NHANH_WAKE_MESSAGE_TYPE, 'WMS_NHANH_WAKE');
  assert.deepEqual(buildNhanhWakeMessage(), { type: 'WMS_NHANH_WAKE' });
  assert.deepEqual(
    buildNhanhWakeMessage({ extensionJobId: 'ext-1', jobId: 42 }),
    { type: 'WMS_NHANH_WAKE', extensionJobId: 'ext-1', jobId: 42 },
  );
  assert.deepEqual(buildNhanhWakeMessage({ extensionJobId: '', jobId: null }), { type: 'WMS_NHANH_WAKE' });
});

test('classifyNhanhPairResponse phan biet cho dang nhap / CSRF / ready / tu choi', () => {
  assert.equal(classifyNhanhPairResponse({ ok: true }).kind, 'ok');
  assert.equal(classifyNhanhPairResponse({ paired: true, ready: true }).kind, 'ok');
  assert.equal(classifyNhanhPairResponse({ state: 'device_ready' }).kind, 'ok');
  // Cho dang nhap Nhanh tren PC chinh chu.
  assert.equal(classifyNhanhPairResponse({ pendingLogin: true }).kind, 'pendingLogin');
  assert.equal(classifyNhanhPairResponse({ ok: false, code: 'login_required' }).kind, 'pendingLogin');
  assert.equal(classifyNhanhPairResponse({ state: 'notLoggedIn', pendingLogin: true }).kind, 'pendingLogin');
  // Cho bat CSRF / cho device ready: poll status tiep, khong ket luan that bai.
  assert.equal(classifyNhanhPairResponse({ state: 'waitingCsrf', pendingLogin: true }).kind, 'pendingCsrf');
  assert.equal(classifyNhanhPairResponse({ ok: false, code: 'csrf_missing' }).kind, 'pendingCsrf');
  assert.equal(classifyNhanhPairResponse({ paired: true, ready: false }).kind, 'pendingReady');
  assert.equal(classifyNhanhPairResponse({ ok: false, code: 'device_not_ready' }).kind, 'pendingReady');
  assert.equal(classifyNhanhPairResponse({ state: 'verifyRejected', pendingLogin: true }).kind, 'rejectedPending');
  // Nhanh tu choi phien: dung han, khong poll tiep.
  assert.equal(classifyNhanhPairResponse({ ok: false, code: 'nhanh_rejected' }).kind, 'rejected');
  assert.equal(classifyNhanhPairResponse({ ok: false, code: 'session_expired' }).kind, 'rejected');
  assert.equal(classifyNhanhPairResponse({ ok: false, error: 'hỏng' }).kind, 'error');
  assert.equal(classifyNhanhPairResponse(undefined).kind, 'error');
});

test('normalizeNhanhDevice doc contract status.device, fallback session cu', () => {
  assert.deepEqual(
    normalizeNhanhDevice({
      device: {
        paired: true,
        ready: true,
        lastSeenAt: '2026-12-29T03:00:00Z',
        extensionVersion: '0.4.9',
        deviceName: 'PC kho',
      },
    }),
    {
      paired: true,
      ready: true,
      lastSeenAt: '2026-12-29T03:00:00Z',
      extensionVersion: '0.4.9',
      deviceName: 'PC kho',
    },
  );
  assert.deepEqual(normalizeNhanhDevice({ device: { paired: true, ready: false } }), {
    paired: true, ready: false, lastSeenAt: null, extensionVersion: null, deviceName: '',
  });
  assert.deepEqual(normalizeNhanhDevice(null), {
    paired: false, ready: false, lastSeenAt: null, extensionVersion: null, deviceName: '',
  });
  // Backend cu chua co device: session linked + CSRF coi nhu ready tam thoi.
  assert.equal(normalizeNhanhDevice({ session: { linked: true, csrfPresent: true } }).ready, true);
  assert.equal(normalizeNhanhDevice({ session: { linked: true, csrfPresent: false } }).ready, false);
});

test('hasReadyNhanhDevice phan biet device ready moi voi device cu', () => {
  const oldDevice = {
    paired: true, ready: true, lastSeenAt: '2026-12-28T00:00:00Z',
    extensionVersion: '0.4.9', deviceName: 'PC kho',
  };
  const baseline = nhanhDeviceBaseline(oldDevice);
  assert.equal(hasReadyNhanhDevice(oldDevice, baseline), false);
  assert.equal(hasReadyNhanhDevice({ ...oldDevice, lastSeenAt: '2026-12-29T00:00:00Z' }, baseline), true);
  assert.equal(hasReadyNhanhDevice({ ...oldDevice, deviceName: 'PC moi' }, baseline), true);
  const emptyBaseline = nhanhDeviceBaseline({ paired: false, ready: false });
  assert.equal(hasReadyNhanhDevice(oldDevice, emptyBaseline), true);
  assert.equal(hasReadyNhanhDevice({ ...oldDevice, ready: false }, emptyBaseline), false);
  assert.equal(hasReadyNhanhDevice({ paired: false, ready: false }, emptyBaseline), false);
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
  const runtime = fakeRuntime((cb) => { cb({ ok: true, version: '0.4.9' }); });
  const res = await pingNhanhExtension({ runtime });
  assert.equal(res.installed, true);
  assert.deepEqual(runtime.calls, [{ id: NHANH_EXTENSION_ID, message: { type: NHANH_PING_MESSAGE_TYPE } }]);
});

test('wake sends WMS_NHANH_WAKE with job ids to fixed id', async () => {
  const runtime = fakeRuntime((cb) => { cb({ ok: true }); });
  const res = await wakeNhanhExtension({ extensionJobId: 'ext-9', jobId: 7, runtime });
  assert.equal(res.ok, true);
  assert.deepEqual(runtime.calls, [{
    id: NHANH_EXTENSION_ID,
    message: { type: 'WMS_NHANH_WAKE', extensionJobId: 'ext-9', jobId: 7 },
  }]);
  // Mobile/khong co extension: wake that bai nhanh, khong nem loi.
  assert.equal((await wakeNhanhExtension({ runtime: null })).ok, false);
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
  assert.deepEqual(promised, { ok: true, response: { ok: true }, extensionId: NHANH_EXTENSION_ID });
});

test('pair poll expiry at ~5 minutes', () => {
  const start = 1_000_000;
  assert.equal(isNhanhPairPollExpired(start, start + 4 * 60 * 1000), false);
  assert.equal(isNhanhPairPollExpired(start, start + 5 * 60 * 1000), true);
});

test('getPendingExtensionJob chi nhan pending:true va giu id/message', () => {
  assert.deepEqual(
    getPendingExtensionJob({ pending: true, extensionJobId: 'ext-1', jobId: 12, message: 'Cho PC' }),
    { extensionJobId: 'ext-1', jobId: 12, message: 'Cho PC' },
  );
  assert.equal(getPendingExtensionJob({ ok: true }), null);
  assert.equal(getPendingExtensionJob({ pending: false, extensionJobId: 'ext-1' }), null);
  assert.equal(getPendingExtensionJob(null), null);
});

test('classifyExtensionJobStatus: pending/succeeded/failed/unknown dung result nhu response cu', () => {
  const pendingJob = { extensionJobId: 'ext-1', jobId: 12 };
  assert.equal(classifyExtensionJobStatus({ status: 'running', message: 'Dang chay' }, pendingJob).state, 'pending');
  assert.equal(classifyExtensionJobStatus({ pending: true }, pendingJob).state, 'pending');

  const succeeded = classifyExtensionJobStatus(
    { ok: true, status: 'succeeded', result: { ok: true, order: { id: 99 } } },
    pendingJob,
  );
  assert.equal(succeeded.state, 'succeeded');
  assert.deepEqual(succeeded.result, { ok: true, order: { id: 99 }, extensionJobId: 'ext-1', jobId: 12 });

  const failed = classifyExtensionJobStatus(
    { status: 'failed', result: { ok: false, code: 'already_ticked_on_nhanh', error: 'Da tick' } },
    pendingJob,
  );
  assert.equal(failed.state, 'failed');
  assert.equal(failed.result.code, 'already_ticked_on_nhanh');

  const failedNoResult = classifyExtensionJobStatus(
    { status: 'failed', code: 'nhanh_rejected', error: 'Nhanh tu choi' },
    pendingJob,
  );
  assert.deepEqual(failedNoResult.result, {
    ok: false, code: 'nhanh_rejected', error: 'Nhanh tu choi', extensionJobId: 'ext-1', jobId: 12,
  });

  const unknown = classifyExtensionJobStatus({ status: 'unknown', message: 'Chua ro' }, pendingJob);
  assert.equal(unknown.state, 'unknown');
  assert.equal(unknown.result.ok, false);
  assert.equal(unknown.result.code, 'extension_job_unknown');
  assert.deepEqual(unknown.result.job, { id: 12, status: 'unknown' });

  // Loi transport khi poll chua phai ket luan cua job.
  assert.equal(classifyExtensionJobStatus({ ok: false, code: 'edge_error', error: 'mang' }, pendingJob).state, 'poll_error');
});

test('pollExtensionJob poll toi succeeded va bao pending cho UI', async () => {
  const statuses = [
    { status: 'pending', message: 'Cho PC chinh chu' },
    { status: 'running', message: 'PC dang xu ly' },
    { status: 'succeeded', result: { ok: true, handovers: [{ id: 1 }] } },
  ];
  const seenIds = [];
  const pendingNotes = [];
  const result = await pollExtensionJob(
    { pending: true, extensionJobId: 'ext-1', jobId: 5, message: 'Da tao job' },
    {
      fetchStatus: async (id) => { seenIds.push(id); return statuses.shift(); },
      onPending: (note) => pendingNotes.push(note),
      intervalMs: 1,
      timeoutMs: 1000,
      sleep: async () => {},
    },
  );
  assert.deepEqual(seenIds, ['ext-1', 'ext-1', 'ext-1']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.handovers, [{ id: 1 }]);
  assert.equal(result.extensionJobId, 'ext-1');
  assert.equal(result.jobId, 5);
  assert.equal(pendingNotes[0].message, 'Da tao job');
  assert.equal(pendingNotes.at(-1).message, 'PC dang xu ly');
});

test('pollExtensionJob tra failed/unknown result, khong poll response cu', async () => {
  const oldResponse = { ok: true, order: { id: 1 } };
  assert.equal(await pollExtensionJob(oldResponse, { fetchStatus: async () => { throw new Error('khong duoc goi'); } }), oldResponse);

  const failed = await pollExtensionJob(
    { pending: true, extensionJobId: 'ext-2' },
    {
      fetchStatus: async () => ({ status: 'failed', result: { ok: false, code: 'restricted_order', error: 'Han che' } }),
      sleep: async () => {},
    },
  );
  assert.equal(failed.code, 'restricted_order');

  const unknown = await pollExtensionJob(
    { pending: true, extensionJobId: 'ext-3', jobId: 8 },
    {
      fetchStatus: async () => ({ status: 'unknown', result: { ok: false, code: 'tick_unknown', job: { id: 8, status: 'unknown' } } }),
      sleep: async () => {},
    },
  );
  assert.equal(unknown.code, 'tick_unknown');
  assert.equal(unknown.job.status, 'unknown');
});

test('pollExtensionJob thieu id / het tran poll / loi status lap lai deu khong gia vo that bai', async () => {
  const missingId = await pollExtensionJob(
    { pending: true, jobId: 3 },
    { fetchStatus: async () => ({ status: 'succeeded', result: { ok: true } }) },
  );
  assert.equal(missingId.ok, false);
  assert.equal(missingId.pending, true);
  assert.equal(missingId.code, 'extension_job_missing_id');
  assert.equal(missingId.job.status, 'unknown');

  let clock = 0;
  const timedOut = await pollExtensionJob(
    { pending: true, extensionJobId: 'ext-4', jobId: 4, message: 'Cho PC bat' },
    {
      fetchStatus: async () => ({ status: 'pending', message: 'Cho PC bat' }),
      intervalMs: 100,
      timeoutMs: 250,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
    },
  );
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.pending, true);
  assert.equal(timedOut.code, 'extension_job_poll_timeout');
  assert.equal(timedOut.error, 'Cho PC bat');
  assert.equal(timedOut.job.status, 'unknown');

  const unavailable = await pollExtensionJob(
    { pending: true, extensionJobId: 'ext-5', jobId: 5 },
    {
      fetchStatus: async () => ({ ok: false, code: 'edge_error', error: 'Edge loi' }),
      maxPollErrors: 1,
      sleep: async () => {},
    },
  );
  assert.equal(unavailable.code, 'extension_job_status_unavailable');
  assert.equal(unavailable.pending, true);
});


test('formatExtensionJobError hien loi cu the thay vi job that bai chung chung', () => {
  assert.match(formatExtensionJobError({ code: 'no_content_script', error: 'Extension trên PC chính chủ báo job thất bại.' }), /chưa nhận extension/);
  assert.match(formatExtensionJobError({ code: 'csrf_missing' }), /CSRF/);
  assert.equal(formatExtensionJobError({ code: 'nhanh_rejected', messages: ['Bạn không có quyền truy cập trang này'] }), 'Bạn không có quyền truy cập trang này');
  const failed = classifyExtensionJobStatus(
    { status: 'failed', result: { ok: false, code: 'no_content_script', error: 'Extension trên PC chính chủ báo job thất bại.' } },
    { extensionJobId: 'ext-9' },
  );
  assert.match(failed.result.error, /chưa nhận extension/);
});


test('pollExtensionJob poll nhanh o dau, khong cho cung 1.5s moi lan', async () => {
  assert.deepEqual(NHANH_EXTENSION_JOB_POLL_DELAYS_MS, [200, 350, 500, 750, 1000, 1500]);
  const delays = [];
  const statuses = [{ status: 'pending' }, { status: 'pending' }, { status: 'succeeded', result: { ok: true } }];
  const result = await pollExtensionJob(
    { pending: true, extensionJobId: 'ext-fast' },
    {
      fetchStatus: async () => statuses.shift(),
      sleep: async (ms) => { delays.push(ms); },
      timeoutMs: 10000,
    },
  );
  assert.equal(result.ok, true);
  assert.deepEqual(delays, [200, 350, 500]);
});

function fakeEventTarget() {
  const listeners = new Set();
  return {
    listeners,
    addEventListener(type, fn) { if (type === 'message') listeners.add(fn); },
    removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn); },
    dispatch(data) { [...listeners].forEach((fn) => fn({ data })); },
  };
}

test('pollExtensionJob nghe __wmsNhanhJobDone dung job thi fetchStatus ngay, khong cho poll delay', async () => {
  const target = fakeEventTarget();
  const fetchedIds = [];
  let sleepCalls = 0;
  const pending = pollExtensionJob(
    { pending: true, extensionJobId: 'ext-done', jobId: 11 },
    {
      fetchStatus: async (id) => {
        fetchedIds.push(id);
        return { status: 'succeeded', result: { ok: true, order: { id: 99 } } };
      },
      // Sleep khong bao gio xong: chi tin hieu job-done moi cat ngang duoc.
      sleep: () => { sleepCalls += 1; return new Promise(() => {}); },
      eventTarget: target,
      timeoutMs: 60000,
    },
  );
  assert.equal(target.listeners.size, 1);
  // Message sai job / sai co khong duoc danh thuc fetch.
  target.dispatch({ __wmsNhanhJobDone: 1, extensionJobId: 'ext-khac' });
  target.dispatch({ extensionJobId: 'ext-done' });
  target.dispatch(null);
  await Promise.resolve();
  assert.deepEqual(fetchedIds, []);
  target.dispatch({ [NHANH_JOB_DONE_MESSAGE_FLAG]: 1, extensionJobId: 'ext-done' });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.deepEqual(result.order, { id: 99 });
  assert.deepEqual(fetchedIds, ['ext-done']);
  assert.equal(sleepCalls, 1);
  // Xong job thi go listener, khong ro ri.
  assert.equal(target.listeners.size, 0);
});

test('pollExtensionJob job-done den khi status con pending thi fetch lai ngay; khong tin hieu van poll fallback', async () => {
  const target = fakeEventTarget();
  const statuses = [
    { status: 'pending', message: 'Cho PC' },
    { status: 'succeeded', result: { ok: true, handovers: [{ id: 2 }] } },
  ];
  const delays = [];
  let firstSleepResolve;
  const pending = pollExtensionJob(
    { pending: true, extensionJobId: 777 },
    {
      fetchStatus: async () => statuses.shift(),
      sleep: (ms) => {
        delays.push(ms);
        // Nhip dau xong ngay (poll fallback), nhip sau treo de cho tin hieu.
        return delays.length === 1
          ? Promise.resolve()
          : new Promise((resolve) => { firstSleepResolve = resolve; });
      },
      eventTarget: target,
      timeoutMs: 60000,
    },
  );
  // Cho vong poll dau fetch pending + vao nhip ngu thu hai.
  for (let i = 0; i < 20 && delays.length < 2; i += 1) await Promise.resolve();
  assert.deepEqual(delays, [200, 350]);
  assert.equal(typeof firstSleepResolve, 'function');
  // extensionJobId dang so van khop message dang chuoi.
  target.dispatch({ __wmsNhanhJobDone: 1, extensionJobId: '777' });
  const result = await pending;
  assert.equal(result.ok, true);
  assert.deepEqual(result.handovers, [{ id: 2 }]);
  assert.equal(target.listeners.size, 0);
});


test('compareExtensionVersions + bao cap nhat extension', () => {
  assert.equal(compareExtensionVersions('0.4.6', '0.4.9'), -1);
  assert.equal(compareExtensionVersions('0.4.9', '0.4.9'), 0);
  assert.equal(compareExtensionVersions('0.5.7', '0.4.9'), 1);
  assert.equal(isExtensionUpdateAvailable('0.4.6', '0.4.9'), true);
  assert.equal(isExtensionUpdateAvailable('0.4.9', '0.4.9'), false);
  assert.equal(isExtensionUpdateAvailable(null, '0.4.9'), false);
  // Chua co ID Web Store: chi mot ID unpacked hien tai, khong pha ghep.
  assert.equal(NHANH_EXTENSION_STORE_ID, '');
  assert.deepEqual(NHANH_EXTENSION_IDS, [NHANH_EXTENSION_ID]);
});
