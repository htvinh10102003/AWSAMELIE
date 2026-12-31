// Test logic extension v0.5.0 bang node:test (khong can Chrome that):
//   node --test extension/nhanh-session-linker/linker.test.cjs
// File nay chi de test trong repo, KHONG dong goi vao ZIP phat hanh.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const DIR = __dirname;
const read = (f) => fs.readFileSync(path.join(DIR, f), 'utf8');

function loadShared() {
  const sandbox = { console, URL, URLSearchParams, TextEncoder, crypto: globalThis.crypto };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('shared.js'), sandbox);
  return sandbox.WMS_LINKER_SHARED;
}

test('shared: version + extract/sanitize capture', () => {
  const S = loadShared();
  assert.equal(S.VERSION, '0.5.7');
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        S.extractCaptureFromHeaders([
          { name: 'Npos-Csrf-Token-V1', value: ' token-123456 ' },
          { name: 'App-Version', value: '1.2.3' },
          { name: 'Cookie', value: 'secret' },
          { name: 'Referer', value: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8855' },
        ])
      )
    ),
    { csrfToken: 'token-123456', appVersion: '1.2.3', refererAppId: 8855, refererAppIdSource: 'request-header-referer' }
  );
  assert.equal(S.extractCaptureFromHeaders([{ name: 'Accept', value: '*/*' }]), null);
  assert.equal(S.sanitizeCapture({ csrfToken: 'short' }), null);
  assert.deepEqual(JSON.parse(JSON.stringify(S.sanitizeCapture({ csrfToken: 'token-123456', appVersion: 'bad<version>' }))), {
    csrfToken: 'token-123456',
    appVersion: null,
    refererAppId: null,
    refererAppIdSource: null,
  });
  assert.equal(S.ADDRETURN_URL.includes('appId='), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.refererAppIdFromWebRequest({
      url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023',
      documentUrl: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8855',
      requestHeaders: [],
    }))),
    { refererAppId: 8855, refererAppIdSource: 'document-url' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.refererAppIdFromWebRequest({
      url: 'https://nhanh.vn/ecommerce/manage/loadorderdata?businessId=176023',
      initiator: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8142',
      requestHeaders: [{ name: 'Referer', value: 'https://evil.example/?appId=8195' }],
    }))),
    { refererAppId: 8142, refererAppIdSource: 'initiator' }
  );
  assert.equal(S.refererAppIdFromWebRequest({
    url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023',
    requestHeaders: [],
  }), null);
});

test('shared: webRequest khong loai tabId<0, loai request extension', () => {
  const S = loadShared();
  const base = { url: 'https://nhanh.vn/ecommerce/manage/loadorderdata?x=1' };
  assert.equal(S.shouldObserveWebRequest({ ...base, tabId: -1 }), true);
  assert.equal(S.shouldObserveWebRequest({ ...base, tabId: 42 }), true);
  assert.equal(S.shouldObserveWebRequest({ ...base }), true);
  assert.equal(
    S.shouldObserveWebRequest({ ...base, tabId: -1, initiator: 'chrome-extension://abc' }),
    false
  );
  assert.equal(
    S.shouldObserveWebRequest({ url: 'https://evil.example/x', tabId: 1 }),
    false
  );
});

test('shared: auto lookup chi doc loadhandovers, khong tick addreturn', () => {
  const S = loadShared();
  assert.equal(
    S.buildReadonlyLookupBody(176023),
    'types%5B0%5D=1&mode=16&act=loadhandovers&businessId=176023'
  );
  assert.equal(S.validateBusinessId('abc'), 176023);
  assert.equal(S.validateBusinessId(123), 123);
  assert.match(S.buildReadonlyLookupUrl(176023), /loadorderdata\?act=loadhandovers/);
  assert.doesNotMatch(S.buildReadonlyLookupUrl(176023), /addreturn/);
});

test('shared: diagnostics whitelist khong lo gia tri nhay cam', () => {
  const S = loadShared();
  let diag = S.recordWebRequestDiag(null, {
    at: 1000,
    event: 'send-headers',
    method: 'POST',
    url: 'https://nhanh.vn/ecommerce/manage/loadorderdata?token=SECRETQUERY',
    tabId: -1,
    type: 'xmlhttprequest',
    hasCsrf: true,
    hasAppVersion: false,
  });
  diag = S.recordPageHookDiag(diag, {
    at: 2000, kind: 'capture', via: 'xhr', path: '/ecommerce/manage/loadorderdata',
    counters: { fetchSeen: 1, xhrSeen: 2, fetchWithCsrf: 0, xhrWithCsrf: 1 },
    hasJquery: true, hasAxios: false, hasCsrf: true,
  });
  diag = S.recordAutoLookupDiag(diag, {
    at: 3000, attempt: true, mechanism: 'jquery', result: 'ok', httpStatus: 200,
  });
  // Ban ghi bi nhiem truong nhay cam van bi whitelist bo sach.
  const polluted = JSON.parse(JSON.stringify(diag));
  polluted.csrfToken = 'CSRF-SECRET-VALUE';
  polluted.webRequest.cookie = 'COOKIE-SECRET-VALUE';
  polluted.autoLookup.body = 'RESPONSE-SECRET';
  const out = S.sanitizeDiagnostics(polluted);
  const json = JSON.stringify(out);
  assert.doesNotMatch(json, /SECRET/);
  assert.equal(out.webRequest.seen, 1);
  assert.equal(out.webRequest.withCsrf, 1);
  assert.equal(out.webRequest.lastTabId, -1);
  assert.equal(out.webRequest.lastPath, '/ecommerce/manage/loadorderdata');
  assert.equal(out.pageHook.xhrWithCsrf, 1);
  assert.equal(out.autoLookup.attempts, 1);
  assert.equal(out.capture.source, 'page-hook-xhr');
});

// ---------- page-hook trong trang gia lap ----------
function loadPageHook() {
  const posts = [];
  const listeners = [];
  const fetchCalls = [];
  class FakeXHR {
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send() { this.sent = true; }
  }
  const sandbox = {
    console, URL, URLSearchParams, WeakMap, Date, AbortController, setTimeout, clearTimeout,
    location: {
      origin: 'https://nhanh.vn',
      href: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195',
    },
    postMessage: (msg) => posts.push(JSON.parse(JSON.stringify(msg))),
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    fetch: (...args) => { fetchCalls.push(args); return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ code: 1, data: { returnOrderId: 999 } }) }); },
    XMLHttpRequest: FakeXHR,
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('page-hook.js'), sandbox);
  const pageWindow = vm.runInContext('window', sandbox);
  const dispatch = (data) =>
    listeners.forEach((fn) =>
      fn({ source: pageWindow, origin: 'https://nhanh.vn', data })
    );
  return { sandbox, posts, dispatch, fetchCalls, FakeXHR };
}

test('page-hook: hook fetch/XHR, relay capture, bo URL ngoai nhanh.vn', async () => {
  const { sandbox, posts, dispatch, fetchCalls, FakeXHR } = loadPageHook();
  // Chua content-ready: hook-ready bi dem, chua post.
  assert.equal(posts.length, 0);
  dispatch({ __wmsNhanhHook: 1, kind: 'content-ready' });
  assert.equal(posts.at(-1).kind, 'hook-ready');

  await sandbox.fetch('/ecommerce/manage/loadorderdata', {
    method: 'POST',
    headers: { 'Npos-Csrf-Token-V1': 'csrf-from-fetch-1', 'App-Version': '2.0' },
  });
  assert.equal(fetchCalls.length, 1);
  let cap = posts.filter((p) => p.kind === 'capture').at(-1);
  assert.equal(cap.via, 'fetch');
  assert.equal(cap.csrfToken, 'csrf-from-fetch-1');
  assert.equal(cap.appVersion, '2.0');
  assert.equal(cap.counters.fetchWithCsrf, 1);

  const xhr = new FakeXHR();
  xhr.open('POST', 'https://nhanh.vn/ecommerce/manage/loadorderdata?act=loadhandovers');
  xhr.setRequestHeader('npos-csrf-token-v1', 'csrf-from-xhr-1');
  xhr.send('x=1');
  assert.equal(xhr.sent, true);
  cap = posts.filter((p) => p.kind === 'capture').at(-1);
  assert.equal(cap.via, 'xhr');
  assert.equal(cap.csrfToken, 'csrf-from-xhr-1');
  assert.equal(cap.path, '/ecommerce/manage/loadorderdata');

  const before = posts.filter((p) => p.kind === 'capture').length;
  await sandbox.fetch('https://evil.example/collect', {
    headers: { 'Npos-Csrf-Token-V1': 'csrf-must-not-relay' },
  });
  assert.equal(posts.filter((p) => p.kind === 'capture').length, before);
});

test('page-hook: auto lookup qua jQuery cua trang, chi doc, rate-limit', () => {
  const { sandbox, posts, dispatch, FakeXHR } = loadPageHook();
  dispatch({ __wmsNhanhHook: 1, kind: 'content-ready' });
  const ajaxCalls = [];
  sandbox.jQuery = {
    ajax: (opts) => {
      ajaxCalls.push(opts);
      // Gia lap interceptor cua trang gan CSRF vao XHR that.
      const xhr = new FakeXHR();
      xhr.open(opts.method, opts.url);
      xhr.setRequestHeader('Npos-Csrf-Token-V1', 'csrf-from-jquery-lookup');
      xhr.send(opts.data);
      return {
        done: (fn) => fn({ code: 1 }, 'success', { status: 200 }),
        fail: () => {},
      };
    },
  };
  dispatch({ __wmsNhanhHook: 1, kind: 'trigger-lookup' });
  assert.equal(ajaxCalls.length, 1);
  assert.match(ajaxCalls[0].url, /loadorderdata\?act=loadhandovers&businessId=176023/);
  assert.doesNotMatch(ajaxCalls[0].url, /addreturn/);
  assert.equal(
    ajaxCalls[0].data,
    'types%5B0%5D=1&mode=16&act=loadhandovers&businessId=176023'
  );
  const cap = posts.filter((p) => p.kind === 'capture').at(-1);
  assert.equal(cap.csrfToken, 'csrf-from-jquery-lookup');
  const result = posts.filter((p) => p.kind === 'lookup-result').at(-1);
  assert.deepEqual(
    { mechanism: result.mechanism, result: result.result, httpStatus: result.httpStatus },
    { mechanism: 'jquery', result: 'ok', httpStatus: 200 }
  );
  assert.doesNotMatch(JSON.stringify(result), /code/);

  // Kich hoat lai ngay: bi rate-limit trong trang, khong goi them.
  dispatch({ __wmsNhanhHook: 1, kind: 'trigger-lookup' });
  assert.equal(ajaxCalls.length, 1);
  assert.equal(posts.filter((p) => p.kind === 'lookup-result').at(-1).result, 'rate-limited');
});

test('page-hook: khong co jQuery/axios thi bao no-mechanism, khong tu fetch', () => {
  const { posts, dispatch, fetchCalls } = loadPageHook();
  dispatch({ __wmsNhanhHook: 1, kind: 'content-ready' });
  dispatch({ __wmsNhanhHook: 1, kind: 'trigger-lookup' });
  assert.equal(fetchCalls.length, 0);
  assert.equal(posts.filter((p) => p.kind === 'lookup-result').at(-1).result, 'no-mechanism');
});

// ---------- v0.4.2: job/HMAC/payload ----------
const nodeCrypto = require('node:crypto');
const sha256 = (t) => nodeCrypto.createHash('sha256').update(t).digest('hex');
const hmac = (k, t) => nodeCrypto.createHmac('sha256', k).update(t).digest('hex');

function signJob(S, token, job) {
  job.payloadHash = sha256(S.canonicalJson(job.payload));
  job.signature = hmac(token, `${job.id}|${job.action}|${job.payloadHash}|${job.expiresAt}`);
  return job;
}

test('shared: verifyJob HMAC + payloadHash + han + allowlist', async () => {
  const S = loadShared();
  const token = 'a'.repeat(64);
  const job = signJob(S, token, {
    id: 'job-1', action: 'lookup',
    payload: { keyword: 'SPX123', appId: 8195, suggestType: 'trackingNumber', businessId: 176023 },
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  });
  assert.equal((await S.verifyJob(job, token)).ok, true);
  // payload bi sua sau khi ky -> payloadHash khong khop
  const tampered = { ...job, payload: { ...job.payload, keyword: 'EVIL' } };
  assert.equal((await S.verifyJob(tampered, token)).code, 'job_payload_hash_mismatch');
  // sai token -> chu ky sai
  assert.equal((await S.verifyJob(job, 'b'.repeat(64))).code, 'job_signature_mismatch');
  // het han
  const expired = signJob(S, token, { ...job, id: 'job-2', expiresAt: new Date(Date.now() - 1000).toISOString() });
  assert.equal((await S.verifyJob(expired, token)).code, 'job_expired');
  // action ngoai allowlist du chu ky dung van bi chan
  const evil = signJob(S, token, { id: 'job-3', action: 'deleteOrder', payload: {}, expiresAt: job.expiresAt });
  assert.equal((await S.verifyJob(evil, token)).code, 'job_action_not_allowed');
  // payloadHash tinh bang JSON.stringify thuong cung duoc chap nhan
  const plain = { id: 'job-4', action: 'loadhandovers', payload: { businessId: 176023 }, expiresAt: job.expiresAt };
  plain.payloadHash = sha256(JSON.stringify(plain.payload));
  plain.signature = hmac(token, `${plain.id}|${plain.action}|${plain.payloadHash}|${plain.expiresAt}`);
  assert.equal((await S.verifyJob(plain, token)).ok, true);
});

test('shared: validate payload + form body tung action', () => {
  const S = loadShared();
  assert.equal(S.validateJobPayload('lookup', { appId: 9999, suggestType: 'trackingNumber', keyword: 'x' }), null);
  assert.equal(S.validateJobPayload('lookup', { appId: 8195, suggestType: 'evil', keyword: 'x' }), null);
  assert.equal(S.validateJobPayload('tick', { appId: 8195, orderId: 1, lines: [] }), null);
  assert.equal(S.validateJobPayload('tick', {
    appId: 8195, orderId: 1,
    lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }],
  }).lines.length, 1);
  const tick = S.buildNhanhRequest('tick', {
    appId: 8855, orderId: 123, handoverId: 6962,
    lines: [{ orderProductId: 2, productId: 3, lost: 1, receipt: 2, price: 50000, status: 1 }],
  });
  assert.equal(tick.url, '/ecommerce/manage/addreturn?businessId=176023');
  const form = new URLSearchParams(tick.body);
  assert.equal(form.get('appId'), '8855');
  assert.equal(form.get('id'), '123');
  assert.equal(form.get('handoverId'), '6962');
  assert.equal(form.get('products[0][receipt]'), '2');
  assert.equal(form.get('products[0][lost]'), '1');
  const hist = S.buildNhanhRequest('histories', { orderId: 123, appId: 8195 });
  assert.equal(new URLSearchParams(hist.body).get('tab'), 'loadOrderReturnHistories');
  const hand = S.buildNhanhRequest('loadhandovers', {});
  assert.match(hand.url, /loadorderdata\?act=loadhandovers/);
  // v0.4.8: loadhandovers giu appId hop le de khoa tab/CSRF, appId la bi bo;
  // form KHONG mang appId (trung payload that da bat)
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.validateJobPayload('loadhandovers', { businessId: 176023, appId: 8855 }))),
    { businessId: 176023, appId: 8855 }
  );
  assert.equal(S.validateJobPayload('loadhandovers', { appId: 9999 }).appId, null);
  const handApp = S.buildNhanhRequest('loadhandovers', { businessId: 176023, appId: 8855 });
  assert.equal(new URLSearchParams(handApp.body).get('appId'), null);
  assert.equal(handApp.body, 'types%5B0%5D=1&mode=16&act=loadhandovers&businessId=176023');
  // meta an toan: whitelist cung, khong cookie/CSRF lot qua
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.sanitizeJobMeta({
      mechanism: 'jquery', httpStatus: 200, nhanhCode: 0, appId: 8855, tabAppId: 8855,
      csrfPresent: true, csrfToken: 'SECRET', cookie: 'SECRET2',
    }))),
    { mechanism: 'jquery', httpStatus: 200, nhanhCode: 0, appId: 8855, tabAppId: 8855, csrfPresent: true, durationMs: null, tabWaitMs: null, nhanhMs: null }
  );
  assert.equal(S.sanitizeJobMeta({ mechanism: 'evil', httpStatus: 9999, appId: 1 }).mechanism, null);
  assert.equal(S.buildNhanhRequest('evil', {}), null);
});

test('shared: classify + sanitize data + chan type16 + verify sau tick', () => {
  const S = loadShared();
  assert.equal(S.classifyNhanhResponse(200, { code: 1 }).kind, 'ok');
  assert.equal(S.classifyNhanhResponse(200, { code: 0, messages: ['loi'] }).kind, 'business_error');
  assert.equal(S.classifyNhanhResponse(200, null).kind, 'session_expired');
  const records = S.sanitizeNhanhData('histories', {
    data: [
      { id: 10, typeInfor: { id: 17, name: 'den bu' }, customerPhone: '0900' },
      { id: 11, typeInfor: { id: 16, name: 'hoan' }, handoverId: 6962 },
    ],
  }).records;
  assert.equal(records[0].typeId, 17);
  assert.doesNotMatch(JSON.stringify(records), /0900|customerPhone/);
  assert.equal(S.findType16Record(records).id, '11');
  assert.equal(S.findType16Record([{ id: '12', typeId: 17, handoverId: 6990 }]).id, '12');
  assert.equal(S.findType16Record([{ id: '13', typeId: 17, handoverId: null }]), null);
  assert.equal(S.isLostTickPayload({ lines: [{ received: 0, lost: 1 }] }), true);
  assert.equal(S.isLostTickPayload({ lines: [{ received: 1, lost: 1 }] }), false);
  // type17 cu khong phai bang chung tick moi; ban ghi moi type16 thi co
  assert.equal(S.verifyTickHistories(records.slice(0, 1), records.slice(0, 1), null), null);
  assert.equal(S.verifyTickHistories([], records, null).id, '11');
  assert.equal(S.verifyTickHistories(records, records, '10').id, '10');
  const originalDone = [{ id: '909448669', typeId: 1, statusId: 72 }];
  assert.equal(S.verifyTickHistories([], originalDone, null, 909448669).id, '909448669');
  assert.equal(S.verifyTickHistories(originalDone, originalDone, null, 909448669), null);
  const lookup = S.sanitizeNhanhData('lookup', {
    data: { id: 5, customerName: 'Khach', productInfor: [{ orderProductId: 1, productId: 2, name: 'Ao', quantity: 1, price: 10 }] },
  });
  assert.equal(lookup.order.id, 5);
  assert.doesNotMatch(JSON.stringify(lookup), /Khach/);
});

test('page-hook: execute-job fetch same-origin credentials include + CSRF header', async () => {
  const { posts, dispatch, fetchCalls } = loadPageHook();
  dispatch({ __wmsNhanhHook: 1, kind: 'content-ready' });
  dispatch({
    __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-1', action: 'tick',
    payload: { appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
      lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }] },
    csrfToken: 'csrf-captured-secret', appVersion: '3.1',
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchCalls.length, 1);
  const [url, init] = fetchCalls[0];
  assert.equal(url, '/ecommerce/manage/addreturn?businessId=176023');
  assert.equal(init.credentials, 'include');
  assert.equal(init.headers['Npos-Csrf-Token-V1'], 'csrf-captured-secret');
  assert.match(init.body, /products%5B0%5D%5Breceipt%5D=1/);
  const result = posts.filter((p) => p.kind === 'job-result').at(-1);
  assert.equal(result.requestId, 'req-1');
  assert.equal(result.transportOk, true);
  assert.equal(result.parsed.data.returnOrderId, 999);
  // action ngoai allowlist khong goi mang
  dispatch({ __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-2', action: 'evil', payload: {}, csrfToken: 'csrf-captured-secret' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(fetchCalls.length, 1);
  assert.equal(posts.filter((p) => p.kind === 'job-result').at(-1).errorCode, 'payload_invalid');
});

// ---------- background voi chrome mock ----------
function loadBackground(options = {}) {
  const localStore = new Map();
  const sessionStore = new Map();
  const listeners = {};
  const tabMessages = [];
  const edgeCalls = [];
  const alarmsCreated = [];
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const area = (store) => ({
    get: async (key) => ({ [key]: clone(store.get(key)) }),
    set: async (obj) => { for (const [k, v] of Object.entries(obj)) store.set(k, clone(v)); },
    remove: async (key) => { store.delete(key); },
  });
  // Kich ban mac dinh: Edge ok, claim khong job; tab Nhanh tra histories rong.
  const script = {
    claimJob: null,
    claimJobs: null, // batch: mang job tra trong {jobs:[...]} o 1 lan claim
    nhanhQueue: [], // [{transportOk, httpStatus, parsed} | {errorCode}]
    nhanhHandler: null, // async (action, msg, tabId) -> response EXECUTE
    submitDelayMs: 0,
    submitActive: 0,
    submitMaxActive: 0,
    tabQueries: [],
    edgeFailActions: new Set(),
    edgeDelayMs: {},
    edgeCallStarts: [],
    updateCheckCalls: 0,
    updateReloadCalls: 0,
    idleDetectionInterval: null,
    tabs: [...(options.tabs || []).some((t) => t.id === 1) ? [] : [{ id: 1, windowId: 1, active: true, status: 'complete', url: 'https://wms.vinhstudio.io.vn/process-returns' }], ...(options.tabs || [{
      id: 1, windowId: 1, active: true, status: 'complete',
      url: 'https://wms.vinhstudio.io.vn/process-returns',
    }, {
      id: 7, windowId: 1, active: true, status: 'complete',
      url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195',
    }])],
    responsiveTabIds: new Set(options.responsiveTabIds || [7]),
    reloadRepairsTabIds: new Set(options.reloadRepairsTabIds || []),
    createdTabResponsive: options.createdTabResponsive !== false,
    reloadCalls: [],
    createCalls: [],
    removeCalls: [],
    updateCalls: [],
    nextTabId: 99,
  };
  const chrome = {
    runtime: {
      id: 'test-extension-id',
      onMessage: { addListener: (fn) => { listeners.internal = fn; } },
      onMessageExternal: { addListener: (fn) => { listeners.external = fn; } },
      onStartup: { addListener: (fn) => { listeners.startup = fn; } },
      onInstalled: { addListener: (fn) => { listeners.installed = fn; } },
      onUpdateAvailable: { addListener: (fn) => { listeners.updateAvailable = fn; } },
      requestUpdateCheck: (cb) => {
        script.updateCheckCalls += 1;
        if (cb) cb('no_update');
        return Promise.resolve({ status: 'no_update' });
      },
      reload: () => { script.updateReloadCalls += 1; },
    },
    storage: { local: area(localStore), session: area(sessionStore) },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    alarms: {
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
      create: async (name, opts) => { alarmsCreated.push({ name, opts }); },
      get: async (name) => alarmsCreated.find((a) => a.name === name) ? { name } : undefined,
      clear: async () => {},
    },
    webRequest: {
      onBeforeSendHeaders: { addListener: (fn) => { listeners.beforeSend = fn; } },
      onSendHeaders: { addListener: (fn) => { listeners.sendHeaders = fn; } },
    },
    tabs: {
      onUpdated: { addListener: (fn) => { listeners.tabUpdated = fn; } },
      onRemoved: { addListener: (fn) => { listeners.tabRemoved = fn; } },
      onActivated: { addListener: (fn) => { listeners.tabActivated = fn; } },
      query: async (q) => { script.tabQueries.push(clone(q || {})); return clone(script.tabs); },
      update: async (tabId, opts) => {
        script.updateCalls.push({ tabId, opts: clone(opts) });
        const tab = script.tabs.find((t) => t.id === tabId);
        if (tab) Object.assign(tab, clone(opts));
        return clone(tab);
      },
      remove: async (tabId) => {
        script.removeCalls.push(tabId);
        script.tabs = script.tabs.filter((t) => t.id !== tabId);
        script.responsiveTabIds.delete(tabId);
      },
      create: async (opts) => {
        script.createCalls.push(clone(opts));
        const tab = { id: script.nextTabId++, windowId: 1, active: Boolean(opts.active), status: 'complete', url: opts.url };
        script.tabs.push(tab);
        if (script.createdTabResponsive) script.responsiveTabIds.add(tab.id);
        return clone(tab);
      },
      reload: async (tabId) => {
        script.reloadCalls.push(tabId);
        if (script.reloadRepairsTabIds.has(tabId)) script.responsiveTabIds.add(tabId);
      },
      get: async (tabId) => { const tab = script.tabs.find((t) => t.id === tabId); if (!tab) throw new Error('No tab'); return clone(tab); },
      group: async ({ tabIds }) => { script.groupCalls = script.groupCalls || []; script.groupCalls.push(tabIds); return 55; },
      sendMessage: async (tabId, msg) => {
        tabMessages.push({ tabId, msg: clone(msg) });
        if (!script.responsiveTabIds.has(tabId)) throw new Error('Could not establish connection. Receiving end does not exist.');
        if (msg.type === 'GET_PAGE_STATE') return { ok: true, hasPasswordField: false, hookReady: true };
        if (msg.type === 'TRIGGER_READONLY_LOOKUP') return { ok: true, forwarded: true, hookReady: true };
        if (msg.type === 'EXECUTE_NHANH_JOB') {
          if (script.nhanhHandler) return { ok: true, ...(await script.nhanhHandler(msg.action, msg, tabId)) };
          const next = script.nhanhQueue.shift();
          if (!next) return { ok: true, transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } };
          return { ok: true, ...next };
        }
        return { ok: true };
      },
    },
    tabGroups: { update: async (id, opts) => { script.groupUpdates = script.groupUpdates || []; script.groupUpdates.push({ id, opts }); } },
    windows: {
      WINDOW_ID_NONE: -1,
      update: async () => {},
      onFocusChanged: { addListener: (fn) => { listeners.windowFocus = fn; } },
    },
    idle: {
      setDetectionInterval: (seconds) => { script.idleDetectionInterval = seconds; },
      onStateChanged: { addListener: (fn) => { listeners.idle = fn; } },
    },
  };
  if (options.managedTabs) sessionStore.set('managedNhanhTabs', clone(options.managedTabs));
  const sandbox = {
    console, URL, URLSearchParams, TextEncoder, crypto: globalThis.crypto, chrome,
    navigator: { userAgent: 'test-ua' },
    AbortController,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
    clearTimeout,
    fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      edgeCalls.push({ url, body });
      script.edgeCallStarts.push({ action: body.action, at: Date.now() });
      if (script.edgeDelayMs[body.action]) {
        await new Promise((r) => setTimeout(r, script.edgeDelayMs[body.action]));
      }
      if (script.edgeFailActions.has(body.action)) {
        return { ok: false, status: 500, json: async () => ({ ok: false, code: 'boom' }) };
      }
      if (body.action === 'deviceClaim') {
        if (script.claimJobs) {
          const jobs = script.claimJobs;
          script.claimJobs = null;
          return { ok: true, status: 200, json: async () => ({ ok: true, job: jobs[0] || null, jobs }) };
        }
        const job = script.claimJob;
        script.claimJob = null;
        return { ok: true, status: 200, json: async () => ({ ok: true, job }) };
      }
      if (body.action === 'deviceJobResult' && script.submitDelayMs) {
        script.submitActive += 1;
        script.submitMaxActive = Math.max(script.submitMaxActive, script.submitActive);
        await new Promise((r) => setTimeout(r, script.submitDelayMs));
        script.submitActive -= 1;
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  sandbox.importScripts = (...files) =>
    files.forEach((f) => vm.runInContext(read(f), sandbox));
  vm.runInContext(read('background.js'), sandbox);
  const callExternal = (message) =>
    new Promise((resolve) =>
      listeners.external(message, { origin: 'https://wms.vinhstudio.io.vn', url: 'https://wms.vinhstudio.io.vn/process-returns', tab: { id: 1, url: 'https://wms.vinhstudio.io.vn/process-returns' } }, resolve)
    );
  const callInternal = (message) =>
    new Promise((resolve) =>
      listeners.internal(message, { id: 'test-extension-id' }, resolve)
    );
  return { listeners, localStore, sessionStore, tabMessages, edgeCalls, alarmsCreated, script, callExternal, callInternal };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EDGE_URL = 'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web';

async function pairAndCapture(bg) {
  const pair = await bg.callExternal({
    type: 'WMS_PAIR_NHANH_DEVICE',
    pairingCode: 'ABCD-EFGH-IJKL-MNOP',
    edgeUrl: EDGE_URL,
    anonKey: 'anon-test-key',
    deviceName: 'Chrome kho test',
  });
  assert.equal(pair.state, 'paired');
  await sleep(50); // vong heartbeat/claim sau ghep
  // Ban CSRF tu page-hook nhu that
  bg.listeners.internal(
    { type: 'PAGE_CAPTURE', via: 'xhr', path: '/ecommerce/manage/loadorderdata',
      csrfToken: 'csrf-captured-secret', appVersion: '3.1',
      hasJquery: true, hasAxios: false, counters: { xhrSeen: 1, xhrWithCsrf: 1 } },
    { id: 'test-extension-id',
      tab: { id: 7, url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
      url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
    () => {}
  );
  await sleep(50);
  return bg.localStore.get('nhanhDevice').deviceToken;
}

test('background: pair sinh deviceToken, khong gui cookie/CSRF, alarm 30s', async () => {
  const bg = loadBackground();
  const token = await pairAndCapture(bg);
  assert.match(token, /^[0-9a-f]{64}$/);
  const pairCall = bg.edgeCalls.find((c) => c.body.action === 'devicePair');
  assert.equal(pairCall.body.deviceToken, token);
  assert.equal(pairCall.body.deviceName, 'Chrome kho test');
  assert.equal(pairCall.body.extensionVersion, '0.5.7');
  assert.equal(pairCall.body.pairingCode, 'ABCDEFGHIJKLMNOP');
  const edgeJson = JSON.stringify(bg.edgeCalls);
  assert.doesNotMatch(edgeJson, /csrf-captured-secret|cookie/i);
  assert.ok(bg.alarmsCreated.some((a) => a.opts && a.opts.periodInMinutes === 0.5));
  const status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.paired, true);
  assert.equal(status.ready, true);
  assert.equal(status.hasCapturedCsrf, true);
  assert.doesNotMatch(JSON.stringify(status), new RegExp(token));
  assert.doesNotMatch(JSON.stringify(status), /csrf-captured-secret/);
});

test('background: wake claim job tick -> histories chan type16 -> tick -> verify -> succeeded', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-tick-1', action: 'tick',
    payload: { appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
      lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }] },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }, // histories truoc: chua tick
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: { returnOrderId: 999 } } }, // tick
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [
      { id: 999, typeInfor: { id: 16, name: 'hoan' }, handoverId: 6962 },
    ] } }, // histories sau
  ];
  const wake = await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.equal(wake.ok, true);
  const execActions = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.msg.action);
  assert.deepEqual(execActions, ['histories', 'tick', 'histories']);
  // CSRF chi di vao tab Nhanh
  assert.ok(bg.tabMessages.every((m) => m.msg.type !== 'EXECUTE_NHANH_JOB' || m.msg.csrfToken === 'csrf-captured-secret'));
  const result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.jobId, 'job-tick-1');
  assert.equal(result.body.status, 'succeeded');
  assert.equal(result.body.result.returnOrderId, '999');
  assert.ok(bg.edgeCalls.some((c) => c.body.action === 'deviceHeartbeat'));
  assert.ok(bg.edgeCalls.some((c) => c.body.action === 'deviceClaim' && c.body.deviceToken === token));
  assert.doesNotMatch(JSON.stringify(bg.edgeCalls), /csrf-captured-secret|cookie/i);
});

test('background: da co type16 thi chan tick, job sai chu ky khong chay', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  const payload = { appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
    lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }] };
  bg.script.claimJob = signJob(S, token, {
    id: 'job-tick-2', action: 'tick', payload,
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [
      { id: 555, typeInfor: { id: 16, name: 'hoan' }, handoverId: 6962 },
    ] } },
  ];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  let execActions = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.msg.action);
  assert.deepEqual(execActions, ['histories']); // khong tick
  let result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'failed');
  assert.equal(result.body.error.code, 'already_ticked_on_nhanh');
  assert.equal(result.body.result.alreadyTicked, true);

  const bad = signJob(S, 'c'.repeat(64), {
    id: 'job-bad', action: 'tick', payload,
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.claimJob = bad;
  const before = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').length;
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.equal(bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').length, before);
  result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'failed');
  assert.equal(result.body.error.code, 'job_signature_mismatch');
});

test('background: tick timeout -> unknown, khong gui lai; result gui loi thi gui lai vong sau', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-tick-3', action: 'tick',
    payload: { appId: 8195, orderId: 124, handoverId: null, businessId: 176023,
      lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }] },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } },
    { transportOk: false, errorCode: 'timeout', httpStatus: null, parsed: null },
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }, // verify: chua thay
  ];
  bg.script.edgeFailActions.add('deviceJobResult');
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  let execActions = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.msg.action);
  assert.deepEqual(execActions, ['histories', 'tick', 'histories']);
  assert.ok(bg.localStore.get('pendingJobResult'));
  assert.equal(bg.localStore.get('pendingJobResult').status, 'unknown');
  // Vong sau: gui lai pendingResult, khong chay lai tick du Edge claim lai cung job
  bg.script.edgeFailActions.delete('deviceJobResult');
  bg.script.claimJob = signJob(S, token, {
    id: 'job-tick-3', action: 'tick',
    payload: { appId: 8195, orderId: 124, handoverId: null, businessId: 176023,
      lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }] },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  execActions = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.msg.action);
  assert.deepEqual(execActions, ['histories', 'tick', 'histories']); // journal chan chay lai
  const results = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult' && c.body.jobId === 'job-tick-3');
  assert.equal(results.at(-1).body.status, 'unknown');
});

test('background: webRequest chi bat khi da kich hoat o Xu ly don hoan', async () => {
  const bg = loadBackground();
  await pairAndCapture(bg);
  const details = {
    url: 'https://nhanh.vn/ecommerce/manage/loadorderdata?act=loadhandovers',
    method: 'POST', tabId: -1, type: 'xmlhttprequest',
    requestHeaders: [{ name: 'App-Version', value: '3.1' }],
  };
  bg.listeners.beforeSend(details);
  bg.listeners.sendHeaders(details);
  bg.listeners.sendHeaders({
    ...details,
    initiator: 'chrome-extension://test-extension-id',
    requestHeaders: [{ name: 'Npos-Csrf-Token-V1', value: 'csrf-from-extension' }],
  });
  await sleep(50);
  const status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.diagnostics.webRequest.seen, 2);
  assert.equal(status.diagnostics.webRequest.withCsrf, 0);
  assert.equal(status.hasCapturedCsrf, true);
});

test('manifest/popup: WMS - Nhanh link v0.5.7, popup chi trang thai truc quan, tu ket noi lai', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.version, '0.5.7');
  assert.equal(manifest.name, 'WMS - Nhanh link');
  assert.equal(manifest.action.default_title, 'WMS - Nhanh link');
  assert.ok(!manifest.permissions.includes('cookies'));
  const wmsScript = manifest.content_scripts.find((c) => c.js.includes('wms-content.js'));
  assert.deepEqual(wmsScript.matches, ['https://wms.vinhstudio.io.vn/*']);
  assert.ok(manifest.host_permissions.includes('https://wms.vinhstudio.io.vn/*'));
  assert.deepEqual(manifest.permissions.sort(), ['alarms', 'idle', 'storage', 'tabGroups', 'webRequest']);
  const html = read('popup.html');
  const js = read('popup.js');
  assert.doesNotMatch(html, /<button|Thử lại|Tải lại trang Nhanh|Tải lại extension/);
  assert.match(html, /data-state="connecting"/);
  assert.match(html, /Đã ghép|Đang kiểm tra kết nối/);
  assert.match(js, /POPUP_STATE', reconnect: reconnect/);
  assert.match(html, /id="enabledToggle"/);
  assert.match(js, /POPUP_SET_ENABLED/);
  assert.match(read('background.js'), /KEY_MANUAL_ENABLED/);
  assert.doesNotMatch(js, /POPUP_RETRY|POPUP_RELOAD_NHANH|chrome\.runtime\.reload/);
  assert.doesNotMatch(read('background.js'), /POPUP_RETRY|POPUP_RELOAD_NHANH/);
  assert.doesNotMatch(read('background.js'), /reconnectNow\('popup-open'/);
  assert.match(read('background.js'), /inactive_outside_returns/);
  assert.match(read('background.js'), /chrome\.tabGroups\.update/);
  assert.match(html, /<h1>WMS - Nhanh link<\/h1>/);
  assert.doesNotMatch(html, /pairingCode|pairBtn|deviceName|Mã ghép thủ công/);
  assert.doesNotMatch(js, /POPUP_PAIR|pairingCode|pairBtn/);
  assert.doesNotMatch(read('background.js'), /POPUP_PAIR/);
  // Khong con duong doc/gui cookie o bat ky file chay nao
  for (const f of ['background.js', 'shared.js', 'content.js', 'page-hook.js', 'popup.js']) {
    assert.doesNotMatch(read(f), /chrome\.cookies|collectCookies|sendLinkToEdge/, f);
  }
});


test('background v0.5.7: popup khong tu reconnect, alarm chi retry khi trang hoan con mo', async () => {
  const bg = loadBackground();
  bg.script.edgeFailActions.add('devicePair');
  const waiting = await bg.callExternal({
    type: 'WMS_PAIR_NHANH_DEVICE', pairingCode: 'ABCD-EFGH-IJKL-MNOP',
    edgeUrl: EDGE_URL, anonKey: 'anon-test-key', deviceName: 'Chrome kho test',
  });
  assert.equal(waiting.state, 'waitingPair');
  bg.script.edgeFailActions.delete('devicePair');
  const state = await bg.callInternal({ type: 'POPUP_STATE', reconnect: true });
  assert.equal(state.ok, true);
  await sleep(50);
  assert.equal(bg.edgeCalls.filter((c) => c.body.action === 'devicePair').length, 1);
  bg.listeners.alarm({ name: 'nhanh-device-poll' });
  await sleep(150);
  assert.ok(bg.edgeCalls.filter((c) => c.body.action === 'devicePair').length >= 2);
  const after = await bg.callInternal({ type: 'POPUP_STATE' });
  assert.equal(after.paired, true);
  assert.notEqual(after.lastReconnectReason, 'popup-open');
});


test('background v0.5.7: nut bat/tat chan claim moi, bat lai thi chay tiep', async () => {
  const bg = loadBackground();
  const pair = await bg.callExternal({
    type: 'WMS_PAIR_NHANH_DEVICE', pairingCode: 'ABCD-EFGH-IJKL-MNOP',
    edgeUrl: EDGE_URL, anonKey: 'anon-test-key', deviceName: 'Chrome kho test',
  });
  assert.equal(pair.state, 'paired');
  await sleep(80);
  const off = await bg.callInternal({ type: 'POPUP_SET_ENABLED', enabled: false });
  assert.equal(off.manualEnabled, false);
  assert.equal(off.ready, false);
  const claimsBefore = bg.edgeCalls.filter((c) => c.body.action === 'deviceClaim').length;
  const heartbeatsBefore = bg.edgeCalls.filter((c) => c.body.action === 'deviceHeartbeat').length;
  bg.listeners.alarm({ name: 'nhanh-device-poll' });
  await sleep(120);
  assert.equal(bg.edgeCalls.filter((c) => c.body.action === 'deviceClaim').length, claimsBefore);
  assert.equal(bg.edgeCalls.filter((c) => c.body.action === 'deviceHeartbeat').length, heartbeatsBefore);
  const on = await bg.callInternal({ type: 'POPUP_SET_ENABLED', enabled: true });
  assert.equal(on.manualEnabled, true);
  await sleep(120);
  assert.ok(bg.edgeCalls.filter((c) => c.body.action === 'deviceClaim').length > claimsBefore);
});


test('background v0.4.8: tab cu khong ping duoc thi chua ready, heartbeat ngay khi CSRF doi', async () => {
  const bg = loadBackground({ responsiveTabIds: [] });
  const pair = await bg.callExternal({
    type: 'WMS_PAIR_NHANH_DEVICE', pairingCode: 'ABCD-EFGH-IJKL-MNOP',
    edgeUrl: EDGE_URL, anonKey: 'anon-test-key', deviceName: 'Chrome kho test',
  });
  assert.equal(pair.state, 'paired');
  await sleep(50);
  let status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.hasAddReturnTab, true);
  assert.equal(status.hasContentScript, true); // TikTok/Lazada da prewarm
  assert.equal(status.ready, false);
  const heartbeatsBefore = bg.edgeCalls.filter((c) => c.body.action === 'deviceHeartbeat').length;
  bg.script.responsiveTabIds.add(7);
  bg.listeners.internal(
    { type: 'PAGE_CAPTURE', via: 'xhr', path: '/ecommerce/manage/loadorderdata',
      csrfToken: 'csrf-new-secret', appVersion: '3.1', counters: { xhrSeen: 1, xhrWithCsrf: 1 } },
    { id: 'test-extension-id', tab: { id: 7, url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
      url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
    () => {}
  );
  await sleep(80);
  const heartbeats = bg.edgeCalls.filter((c) => c.body.action === 'deviceHeartbeat');
  assert.ok(heartbeats.length > heartbeatsBefore);
  assert.equal(heartbeats.at(-1).body.ready, true);
  assert.equal(heartbeats.at(-1).body.hookReady, true);
  status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.ready, true);
});

test('background v0.5.7: ghep xong prewarm song song 3 kenh va bat CSRF', async () => {
  const bg = loadBackground({
    tabs: [{ id: 7, windowId: 1, active: true, status: 'complete',
      url: 'https://nhanh.vn/ecommerce/manage/order?businessId=176023&appId=8855' }],
    responsiveTabIds: [7],
  });
  const pair = await bg.callExternal({
    type: 'WMS_PAIR_NHANH_DEVICE', pairingCode: 'ABCD-EFGH-IJKL-MNOP',
    edgeUrl: EDGE_URL, anonKey: 'anon-test-key', deviceName: 'Chrome kho test',
  });
  assert.equal(pair.state, 'paired');
  await sleep(80);
  assert.equal(bg.script.createCalls.length, 3);
  assert.ok(bg.script.createCalls.every((c) => c.active === false));
  assert.deepEqual(bg.script.createCalls.map((c) => new URL(c.url).searchParams.get('appId')).sort(), ['8142', '8195', '8855']);
  assert.equal(bg.tabMessages.filter((m) => m.msg.type === 'TRIGGER_READONLY_LOOKUP').length, 3);
  bg.listeners.internal(
    { type: 'PAGE_CAPTURE', via: 'xhr', path: '/ecommerce/manage/loadorderdata',
      csrfToken: 'csrf-auto-secret', appVersion: '3.1', counters: { xhrSeen: 1, xhrWithCsrf: 1 } },
    { id: 'test-extension-id', tab: { id: bg.script.tabs.find((t) => t.url.includes('appId=8855')).id, url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8855' },
      url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8855' },
    () => {}
  );
  await sleep(400);
  const status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.ready, true);
  assert.equal(status.refererAppId, 8855);
  assert.equal(bg.edgeCalls.filter((c) => c.body.action === 'deviceHeartbeat').at(-1).body.ready, true);
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.equal(bg.script.createCalls.length, 3);
});

test('background v0.4.8: mot tab/kenh, tab cu reload tai dung khong mo trung', async () => {
  const tabs = [
    { id: 7, windowId: 1, active: true, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
    { id: 8, windowId: 1, active: false, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
  ];
  const bg = loadBackground({ tabs, responsiveTabIds: [8] });
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-handovers-tabs', action: 'loadhandovers', payload: { businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.deepEqual(bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.tabId), [8]);
  assert.deepEqual(bg.script.reloadCalls, []);

  const bg2 = loadBackground({ responsiveTabIds: [], reloadRepairsTabIds: [7] });
  const token2 = await pairAndCapture(bg2);
  bg2.script.claimJob = signJob(S, token2, {
    id: 'job-handovers-reload', action: 'loadhandovers', payload: { businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg2.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  await bg2.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.deepEqual(bg2.script.reloadCalls, [7]);
  assert.deepEqual(bg2.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.tabId), [7]);

  const bg3 = loadBackground({ responsiveTabIds: [], reloadRepairsTabIds: [] });
  const token3 = await pairAndCapture(bg3);
  bg3.script.claimJob = signJob(S, token3, {
    id: 'job-handovers-open', action: 'loadhandovers', payload: { businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg3.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  await bg3.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.deepEqual(bg3.script.reloadCalls, [7]);
  assert.equal(bg3.script.createCalls.length, 2); // TikTok + Lazada prewarm
  assert.equal(bg3.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').length, 1); // job khong appId dung tab prewarm
});

test('background v0.4.8: khong tab nao phan hoi thi loi cu the no_content_script', async () => {
  const bg = loadBackground({ tabs: [], responsiveTabIds: [], createdTabResponsive: false });
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-handovers-none', action: 'loadhandovers', payload: { businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'failed');
  assert.equal(result.body.error.code, 'no_content_script');
  assert.match(result.body.error.messages[0], /chưa nhận extension/);
  assert.equal(bg.script.createCalls.length, 3);
  assert.ok(bg.script.createCalls.every((c) => c.active === false));
});


test('background v0.4.8: wake claim job ngay, heartbeat sau job', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  const mark = bg.edgeCalls.length;
  bg.script.claimJob = signJob(S, token, {
    id: 'job-fast-wake', action: 'loadhandovers', payload: { businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key', extensionJobId: 'job-fast-wake' });
  const actions = bg.edgeCalls.slice(mark).map((c) => c.body.action);
  assert.equal(actions[0], 'deviceClaim');
  assert.ok(actions.includes('deviceJobResult')); // heartbeat readiness co the chay song song o nen
});

// ---------- v0.4.8: co che trang, khoa kenh, batch, tra truc tiep ----------
test('page-hook v0.4.8: uu tien jQuery > axios > fetch+CSRF, meta day du', async () => {
  const { sandbox, posts, dispatch, fetchCalls } = loadPageHook();
  dispatch({ __wmsNhanhHook: 1, kind: 'content-ready' });
  const ajaxCalls = [];
  const axiosCalls = [];
  sandbox.jQuery = {
    ajax: (opts) => {
      ajaxCalls.push(opts);
      return {
        done: (fn) => fn(JSON.stringify({ code: 1, data: [] }), 'success', { status: 200 }),
        fail: () => {},
      };
    },
  };
  sandbox.axios = { post: async (...args) => { axiosCalls.push(args); return { status: 200, data: '{"code":1,"data":[]}' }; } };
  // Co ca CSRF da bat van dung jQuery cua trang truoc.
  dispatch({
    __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-jq', action: 'loadhandovers',
    payload: { businessId: 176023, appId: 8855 }, csrfToken: 'csrf-captured-secret',
  });
  await sleep(20);
  assert.equal(ajaxCalls.length, 1);
  assert.equal(axiosCalls.length, 0);
  assert.equal(fetchCalls.length, 0);
  // Form loadhandovers KHONG appId (trung payload that); CSRF da bat duoc
  // gan tuong minh rieng cho endpoint nay.
  assert.equal(new URLSearchParams(ajaxCalls[0].data).get('appId'), null);
  assert.equal(ajaxCalls[0].headers['Npos-Csrf-Token-V1'], 'csrf-captured-secret');
  let result = posts.filter((p) => p.kind === 'job-result').at(-1);
  assert.deepEqual(result.meta, {
    mechanism: 'jquery', httpStatus: 200, nhanhCode: 1,
    appId: 8855, tabAppId: 8195, csrfPresent: true,
  });
  assert.doesNotMatch(JSON.stringify(result.meta), /csrf-captured-secret/);

  // Khong jQuery thi axios, van truoc fetch+CSRF.
  delete sandbox.jQuery;
  dispatch({
    __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-ax', action: 'histories',
    payload: { orderId: 123, appId: 8195, businessId: 176023 }, csrfToken: 'csrf-captured-secret',
  });
  await sleep(20);
  assert.equal(axiosCalls.length, 1);
  assert.equal(fetchCalls.length, 0);
  result = posts.filter((p) => p.kind === 'job-result').at(-1);
  assert.equal(result.mechanism, 'axios');
  assert.equal(result.meta.mechanism, 'axios');
  assert.equal(result.meta.nhanhCode, 1);
});

test('background v0.4.8: khoa kenh appId, capture dung kenh, khong cho CSRF', async () => {
  // Chi co tab Shopee 8195 phan hoi + CSRF bat o 8195; job TikTok 8855
  // khong duoc chay o tab 8195, phai mo tab 8855 va khong muon CSRF 8195.
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-handovers-8855', action: 'loadhandovers',
    payload: { businessId: 176023, appId: 8855 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  const started = Date.now();
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.ok(Date.now() - started < 4000, 'khong cho CSRF 8s');
  assert.equal(bg.script.createCalls.length, 2); // TikTok + Lazada da prewarm luc ghep
  const tiktokTabId = bg.script.tabs.find((t) => t.url.includes('appId=8855')).id;
  const execs = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB');
  assert.deepEqual(execs.map((m) => m.tabId), [tiktokTabId]);
  assert.equal(execs[0].msg.csrfToken, null); // khong muon CSRF kenh 8195
  assert.equal(execs[0].msg.payload.appId, 8855);
  assert.ok(bg.tabMessages.some((m) => m.tabId === tiktokTabId && m.msg.type === 'TRIGGER_READONLY_LOOKUP'));
  const result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'succeeded');
  assert.equal(result.body.result.meta.appId, 8855);
  // Tra truc tiep tab WMS sau submit thanh cong.
  assert.ok(bg.script.tabQueries.some((q) => JSON.stringify(q).includes('wms.vinhstudio.io.vn')));
  assert.ok(bg.tabMessages.some((m) => m.msg.type === 'WMS_NHANH_JOB_DONE' &&
    m.msg.extensionJobId === 'job-handovers-8855' && m.msg.status === 'succeeded'));
});

test('background v0.4.8: claim batch 1 lan, doc song song, tick tuan tu sau, submit song song', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  const expiresAt = new Date(Date.now() + 120000).toISOString();
  bg.script.claimJobs = [
    signJob(S, token, { id: 'job-read-1', action: 'loadhandovers', payload: { businessId: 176023, appId: 8195 }, expiresAt }),
    signJob(S, token, {
      id: 'job-tick-batch', action: 'tick',
      payload: { appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
        lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }] },
      expiresAt,
    }),
    signJob(S, token, { id: 'job-read-2', action: 'histories', payload: { orderId: 555, appId: 8195, businessId: 176023 }, expiresAt }),
  ];
  const starts = [];
  let activeReads = 0;
  let maxActiveReads = 0;
  let tickHistoriesCalls = 0;
  bg.script.nhanhHandler = async (action, msg) => {
    starts.push(`${action}:${msg.payload.orderId || '-'}`);
    if (action === 'loadhandovers' || (action === 'histories' && msg.payload.orderId === 555)) {
      activeReads += 1;
      maxActiveReads = Math.max(maxActiveReads, activeReads);
      await sleep(50);
      activeReads -= 1;
      return { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } };
    }
    if (action === 'histories') {
      tickHistoriesCalls += 1;
      return {
        transportOk: true, httpStatus: 200,
        parsed: { code: 1, data: tickHistoriesCalls === 1 ? [] : [{ id: 999, typeInfor: { id: 16, name: 'hoan' }, handoverId: 6962 }] },
      };
    }
    return { transportOk: true, httpStatus: 200, parsed: { code: 1, data: { returnOrderId: 999 } } };
  };
  bg.script.submitDelayMs = 40;
  const mark = bg.edgeCalls.length;
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const claims = bg.edgeCalls.slice(mark).filter((c) => c.body.action === 'deviceClaim');
  assert.equal(claims.length, 1); // claim 1 lan cho ca batch
  assert.equal(claims[0].body.limit, 5);
  assert.equal(maxActiveReads, 2); // job doc chay song song
  // Tick (histories don 123 + tick) chi bat dau sau khi job doc xong.
  assert.ok(starts.indexOf('histories:123') > starts.indexOf('loadhandovers:-'));
  assert.ok(starts.indexOf('tick:123') > starts.indexOf('histories:555'));
  const results = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult');
  assert.deepEqual(results.map((c) => c.body.jobId).sort(), ['job-read-1', 'job-read-2', 'job-tick-batch']);
  assert.ok(results.every((c) => c.body.status === 'succeeded'));
  assert.ok(bg.script.submitMaxActive >= 2, 'submit song song');
});

test('background v0.4.8: jobError kem meta an toan, khong lo CSRF', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-lookup-fail', action: 'lookup',
    payload: { appId: 8195, suggestType: 'trackingNumber', keyword: 'SPX1', businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [{
    transportOk: true, mechanism: 'jquery', httpStatus: 200,
    parsed: { code: 0, messages: ['Khong tim thay don'] },
    meta: {
      mechanism: 'jquery', httpStatus: 200, nhanhCode: 0, appId: 8195, tabAppId: 8195,
      csrfPresent: true, csrfToken: 'SECRET-CSRF', cookie: 'SECRET-COOKIE',
    },
  }];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'failed');
  assert.deepEqual(result.body.error.meta, {
    mechanism: 'jquery', httpStatus: 200, nhanhCode: 0,
    appId: 8195, tabAppId: 8195, csrfPresent: true,
    durationMs: 0, tabWaitMs: 0, nhanhMs: 0,
  });
  assert.doesNotMatch(JSON.stringify(bg.edgeCalls), /SECRET-CSRF|SECRET-COOKIE|csrf-captured-secret/);
});

test('wms-content v0.4.8: relay WMS_NHANH_JOB_DONE thanh postMessage', () => {
  const posts = [];
  let listener = null;
  const sandbox = {
    console,
    chrome: {
      runtime: {
        id: 'test-extension-id',
        onMessage: { addListener: (fn) => { listener = fn; } },
      },
    },
    window: {
      location: { origin: 'https://wms.vinhstudio.io.vn' },
      postMessage: (msg, origin) => posts.push({ msg, origin }),
    },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('wms-content.js'), sandbox);
  listener(
    { type: 'WMS_NHANH_JOB_DONE', extensionJobId: 'job-1', status: 'succeeded', result: { secret: 1 } },
    { id: 'test-extension-id' }
  );
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{
    msg: { __wmsNhanhJobDone: 1, extensionJobId: 'job-1', status: 'succeeded' },
    origin: 'https://wms.vinhstudio.io.vn',
  }]);
  // Status la / sender la bi bo.
  listener({ type: 'WMS_NHANH_JOB_DONE', extensionJobId: 'job-2', status: 'evil' }, { id: 'test-extension-id' });
  listener({ type: 'WMS_NHANH_JOB_DONE', extensionJobId: 'job-3', status: 'failed' }, { id: 'other' });
  assert.equal(posts.length, 1);
});

test('background v0.4.8: dong tab extension tao thua, giu tab nguoi dung', async () => {
  const tabs = [
    { id: 7, windowId: 1, active: true, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
    { id: 8, windowId: 1, active: false, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
    { id: 9, windowId: 1, active: false, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
  ];
  const bg = loadBackground({
    tabs, responsiveTabIds: [7, 8, 9],
    managedTabs: { 8195: [{ tabId: 8, createdAt: 1 }, { tabId: 9, createdAt: 2 }] },
  });
  await pairAndCapture(bg);
  await sleep(80);
  assert.deepEqual(bg.script.removeCalls.sort(), [8, 9]);
  assert.equal(bg.script.tabs.filter((t) => t.url.includes('appId=8195')).length, 1);
  assert.equal(bg.script.createCalls.length, 2); // TikTok + Lazada prewarm
});


test('background v0.4.8: idle active reconnect ngay, heartbeat+claim song song', async () => {
  const bg = loadBackground();
  await pairAndCapture(bg);
  assert.equal(bg.script.idleDetectionInterval, 15);
  bg.script.edgeDelayMs.deviceHeartbeat = 80;
  const mark = bg.script.edgeCallStarts.length;
  const started = Date.now();
  bg.listeners.idle('active');
  await sleep(30);
  const starts = bg.script.edgeCallStarts.slice(mark);
  assert.ok(starts.some((x) => x.action === 'deviceHeartbeat'));
  assert.ok(starts.some((x) => x.action === 'deviceClaim'),
    'claim phai bat dau truoc khi heartbeat cham xong');
  assert.ok(Date.now() - started < 1000);
  await sleep(150);
  const status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.lastReconnectReason, 'idle-active');
  assert.ok(status.lastHeartbeatDurationMs >= 80);
  assert.ok(status.lastClaimDurationMs != null);
  assert.ok(bg.script.updateCheckCalls >= 1);
});

test('background v0.4.8: window focus/tab activated chi reconnect khi claim da cu', async () => {
  const bg = loadBackground();
  await pairAndCapture(bg);
  const state = bg.localStore.get('deviceState') || {};
  bg.localStore.set('deviceState', { ...state, lastClaimAt: Date.now() });
  let mark = bg.edgeCalls.length;
  bg.listeners.windowFocus(1);
  bg.listeners.tabActivated({ tabId: 7, windowId: 1 });
  await sleep(50);
  assert.equal(bg.edgeCalls.slice(mark).filter((c) => c.body.action === 'deviceClaim').length, 0);

  bg.localStore.set('deviceState', {
    ...(bg.localStore.get('deviceState') || {}), lastClaimAt: Date.now() - 60000,
  });
  mark = bg.edgeCalls.length;
  bg.listeners.windowFocus(-1); // WINDOW_ID_NONE: bo qua
  await sleep(30);
  assert.equal(bg.edgeCalls.slice(mark).filter((c) => c.body.action === 'deviceClaim').length, 0);
  bg.listeners.windowFocus(1);
  await sleep(80);
  assert.ok(bg.edgeCalls.slice(mark).some((c) => c.body.action === 'deviceClaim'));
});

test('background v0.4.8: cache tab phan hoi, job sau khong ping lai', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  const expiresAt = new Date(Date.now() + 120000).toISOString();
  bg.script.claimJob = signJob(S, token, {
    id: 'job-cache-1', action: 'loadhandovers',
    payload: { businessId: 176023, appId: 8195 }, expiresAt,
  });
  bg.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });

  const mark = bg.tabMessages.length;
  bg.script.claimJob = signJob(S, token, {
    id: 'job-cache-2', action: 'loadhandovers',
    payload: { businessId: 176023, appId: 8195 }, expiresAt,
  });
  bg.script.nhanhQueue = [{ transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } }];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const second = bg.tabMessages.slice(mark);
  assert.ok(second.some((m) => m.msg.type === 'EXECUTE_NHANH_JOB'));
  assert.equal(second.filter((m) => m.msg.type === 'GET_PAGE_STATE').length, 0);
});

test('background v0.4.8: update Web Store/policy ap dung khi khong chay job', async () => {
  const bg = loadBackground();
  await pairAndCapture(bg);
  bg.listeners.updateAvailable({ version: '0.4.9' });
  assert.equal(bg.script.updateReloadCalls, 1);
});

// ---------- v0.4.8: inspect composite, breaker, tai dung histories ----------
test('shared v0.4.8: inspect payload, histories tuoi, loi quyen, tick beforeRecords', () => {
  const S = loadShared();
  assert.equal(S.isJobAction('inspect'), true);
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.validateJobPayload('inspect', {
      appId: 8195, suggestType: 'trackingNumber', keyword: 'SPX1', orderId: 123, businessId: 176023,
    }))),
    { appId: 8195, suggestType: 'trackingNumber', keyword: 'SPX1', orderId: 123, businessId: 176023 }
  );
  assert.equal(S.validateJobPayload('inspect', { appId: 8195, suggestType: 'trackingNumber', keyword: 'x' }), null);
  assert.equal(S.isHandoversPermissionError(['Bạn không có quyền truy cập trang này']), true);
  assert.equal(S.isHandoversPermissionError(['Không tìm thấy đơn']), false);
  const now = Date.now();
  assert.equal(S.historiesReusable(now - 10000, now), true);
  assert.equal(S.historiesReusable(now - 10001, now), false);
  const tickBase = {
    appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
    lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }],
  };
  const fresh = S.validateJobPayload('tick', {
    ...tickBase, beforeRecords: [{ id: '1', typeId: 1, statusId: 74 }],
    historiesAt: now, beforeRecordsOrderId: 123,
  });
  assert.equal(fresh.beforeRecords.length, 1);
  const stale = S.validateJobPayload('tick', {
    ...tickBase, beforeRecords: [], historiesAt: now - 60000, beforeRecordsOrderId: 123,
  });
  assert.equal(stale.beforeRecords, undefined);
  const wrongOrder = S.validateJobPayload('tick', {
    ...tickBase, beforeRecords: [], historiesAt: now, beforeRecordsOrderId: 999,
  });
  assert.equal(wrongOrder.beforeRecords, undefined);
});

test('background v0.4.8: circuit-breaker loadhandovers loi quyen 1 lan/phien/appId', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  const expiresAt = new Date(Date.now() + 120000).toISOString();
  bg.script.nhanhHandler = async () => ({
    transportOk: true, httpStatus: 200,
    parsed: { code: 0, messages: ['Bạn không có quyền truy cập trang này'] },
  });
  bg.script.claimJob = signJob(S, token, {
    id: 'job-hand-1', action: 'loadhandovers',
    payload: { businessId: 176023, appId: 8195 }, expiresAt,
  });
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  let result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'failed');
  assert.equal(result.body.error.code, 'business_error');
  const execsAfterFirst = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').length;
  assert.equal(execsAfterFirst, 1);
  // Job thu hai cung appId trong cung phien: fail nhanh, khong goi Nhanh.
  bg.script.claimJob = signJob(S, token, {
    id: 'job-hand-2', action: 'loadhandovers',
    payload: { businessId: 176023, appId: 8195 }, expiresAt,
  });
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.jobId, 'job-hand-2');
  assert.equal(result.body.error.code, 'handovers_permission_circuit_open');
  assert.equal(
    bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').length,
    execsAfterFirst
  );
});

test('background v0.4.8: inspect lookup+histories song song, 1 submit', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-inspect-1', action: 'inspect',
    payload: { appId: 8195, suggestType: 'trackingNumber', keyword: 'SPX1', orderId: 123, businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  let active = 0;
  let maxActive = 0;
  bg.script.nhanhHandler = async (action) => {
    active += 1; maxActive = Math.max(maxActive, active);
    await sleep(40);
    active -= 1;
    if (action === 'lookup') {
      return { transportOk: true, httpStatus: 200, parsed: { code: 1, data: { id: 123, productInfor: [] } } };
    }
    return { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } };
  };
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  assert.equal(maxActive, 2);
  const results = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult' && c.body.jobId === 'job-inspect-1');
  assert.equal(results.length, 1);
  assert.equal(results[0].body.status, 'succeeded');
  assert.equal(results[0].body.result.order.id, 123);
  assert.deepEqual(results[0].body.result.records, []);
  assert.ok(Number.isFinite(results[0].body.result.historiesAt));
  assert.equal(results[0].body.result.lookupError, null);
  assert.equal(results[0].body.result.historiesError, null);
});

test('background v0.4.8: tick tai dung histories tuoi + bao progress som, verify giu', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-tick-reuse', action: 'tick',
    payload: {
      appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
      lines: [{ orderProductId: 2, productId: 3, lost: 0, receipt: 1, price: 100, status: 1 }],
      beforeRecords: [{ id: '123', typeId: 1, statusId: 74 }],
      historiesAt: Date.now(), beforeRecordsOrderId: 123,
    },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: { returnOrderId: 999 } } },
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [
      { id: 999, typeInfor: { id: 16, name: 'hoan' }, handoverId: 6962 },
    ] } },
  ];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const execActions = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB').map((m) => m.msg.action);
  assert.deepEqual(execActions, ['tick', 'histories']); // bo histories truoc, giu verify sau
  const progress = bg.edgeCalls.find((c) => c.body.action === 'deviceJobProgress');
  assert.ok(progress);
  assert.equal(progress.body.jobId, 'job-tick-reuse');
  assert.equal(progress.body.progress.code, 'ticked_unverified');
  assert.equal(progress.body.progress.returnOrderId, '999');
  assert.ok(bg.tabMessages.some((m) => m.msg.type === 'WMS_NHANH_JOB_DONE'
    && m.msg.extensionJobId === 'job-tick-reuse' && m.msg.status === 'ticked_unverified'));
  const result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'succeeded');
  assert.equal(result.body.result.historiesReused, true);
});


test('shared v0.4.9: amendment removeLines + cumulative match', () => {
  const S = loadShared();
  const payload = S.validateJobPayload('tick', {
    appId: 8195, orderId: 123, handoverId: null, businessId: 176023,
    lines: [{ orderProductId: 2, productId: 3, quantity: 3, received: 2, lost: 1, receipt: 0, price: 100, status: 2 }],
    amendment: { removeLines: [{ orderProductId: 2, productId: 3, quantity: 3, received: 0, lost: 0, receipt: 3, price: 100, status: 0 }] },
  });
  assert.ok(payload);
  assert.equal(payload.amendment.removeLines[0].receipt, 3);
  assert.equal(S.validateJobPayload('tick', {
    appId: 8195, orderId: 123, handoverId: 6962, businessId: 176023,
    lines: payload.lines, amendment: payload.amendment,
  }).handoverId, 6962);
  assert.equal(S.amendmentRemoved([{ id: '1', typeId: 1 }]), true);
  assert.equal(S.amendmentRemoved([{ id: '2', typeId: 16, totalQuantity: 1 }]), false);
  const match = S.amendmentCumulativeMatch([
    { id: '9', typeId: 16, totalQuantity: 2 },
    { id: '10', typeId: 17, totalQuantity: 1 },
  ], payload.lines);
  assert.equal(match.id, '9');
  assert.equal(S.amendmentCumulativeMatch([{ id: '9', typeId: 16, totalQuantity: 1 }], payload.lines), null);
  assert.equal(S.amendmentCumulativeMatch([
    { id: '9', typeId: 16, totalQuantity: 3 },
    { id: '10', typeId: 17, totalQuantity: 1 },
  ], [{ quantity: 3, received: 3, lost: 0, receipt: 0 }], 123), null);
  assert.equal(S.amendmentCumulativeMatch([
    { id: 123, typeId: 1, statusId: 72 },
  ], [{ quantity: 3, received: 3, lost: 0, receipt: 0 }], 123).id, 123);
});

test('background v0.4.9: tick bo sung bo cu roi them tong luy ke', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-amendment-1', action: 'tick',
    payload: {
      appId: 8195, orderId: 123, handoverId: 7015, businessId: 176023,
      lines: [{ orderProductId: 2, productId: 3, quantity: 3, received: 2, lost: 1, receipt: 0, price: 100, status: 2 }],
      amendment: { expectedBaseline: { returnQty: 1, lostQty: 2 }, removeLines: [{ orderProductId: 2, productId: 3, quantity: 3, received: 0, lost: 0, receipt: 3, price: 100, status: 0 }] },
    },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [
      { id: 8, typeInfor: { id: 16 }, totalQuantity: 1 },
      { id: 7, typeInfor: { id: 17 }, totalQuantity: 2 },
    ] } },
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: { returnOrderId: 0 } } },
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [] } },
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: { returnOrderId: 9 } } },
    { transportOk: true, httpStatus: 200, parsed: { code: 1, data: [
      { id: 9, typeInfor: { id: 16 }, totalQuantity: 2 },
      { id: 10, typeInfor: { id: 17 }, totalQuantity: 1 },
    ] } },
  ];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const exec = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB');
  assert.deepEqual(exec.map((m) => m.msg.action), ['histories', 'tick', 'histories', 'tick', 'histories']);
  assert.equal(exec[1].msg.payload.lines[0].receipt, 3);
  assert.equal(exec[1].msg.payload.lines[0].lost, 0);
  assert.equal(exec[1].msg.payload.handoverId, null);
  assert.equal(exec[3].msg.payload.handoverId, 7015);
  assert.equal(exec[3].msg.payload.lines[0].received, 2);
  assert.equal(exec[3].msg.payload.lines[0].lost, 1);
  const result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'succeeded');
  assert.equal(result.body.result.amendmentPhase, 'done');
});

// ---------- v0.5.0: sentinel ecomOrderId doc option that tren trang ----------
test('shared v0.5.0: sentinel ecomOrderId qua validate, khong dung form, resolve option', () => {
  const S = loadShared();
  assert.equal(S.ECOM_SUGGEST_SENTINEL, 'ecomOrderId');
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.validateJobPayload('lookup', {
      appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023,
    }))),
    { appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023 }
  );
  assert.equal(S.validateJobPayload('inspect', {
    appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', orderId: 123,
  }).suggestType, 'ecomOrderId');
  assert.equal(S.validateJobPayload('lookup', { appId: 8195, suggestType: 'ecom', keyword: 'x' }), null);
  // Khong DOM thi khong dung form: sentinel tuyet doi khong len Nhanh.
  assert.equal(S.buildNhanhRequest('lookup', {
    appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC',
  }), null);

  const known = [
    { value: 'returnIdOrReturnTrackingNumber', label: 'ID đơn trả / mã vận đơn trả' },
    { value: 'trackingNumber', label: 'Mã vận đơn gốc' },
  ];
  // Label TMĐT / sàn / ecom deu giai duoc value that.
  assert.equal(S.resolveEcomSuggestType([
    ...known, { value: 'ecommerceOrderId', label: 'ID đơn hàng sàn TMĐT' },
  ]).value, 'ecommerceOrderId');
  assert.equal(S.resolveEcomSuggestType([
    ...known, { value: 'platformOrderId', label: 'Mã đơn trên sàn' },
  ]).value, 'platformOrderId');
  assert.equal(S.resolveEcomSuggestType([
    ...known, { value: 'ecomId', label: 'E-commerce order ID' },
  ]).value, 'ecomId');
  // "Sản phẩm" khong phai ma don san; 2 enum da biet khong bao gio bi lay
  // ke ca khi label chua "sàn"; option disabled/value co khoang trang bi bo.
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.resolveEcomSuggestType([
      { value: 'productCode', label: 'Mã sản phẩm' },
      { value: 'trackingNumber', label: 'Mã vận đơn sàn giao' },
      { value: 'ecommerceOrderId', label: 'ID đơn sàn', disabled: true },
      { value: 'co khoang trang', label: 'ID đơn TMĐT' },
      { value: 'ecomOrderId', label: 'ID đơn sàn' },
    ]))),
    { ok: false, code: 'ecom_suggest_type_not_found' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(S.resolveEcomSuggestType(known))),
    { ok: false, code: 'ecom_suggest_type_not_found' }
  );
  // Nhieu value khac nhau cung khop manh nhat: ambiguous, khong chon bua.
  // TMĐT (diem 3) thang "sàn" don thuan (diem 2) thi chon TMĐT.
  assert.equal(S.resolveEcomSuggestType([
    { value: 'aId', label: 'ID đơn TMĐT' },
    { value: 'bId', label: 'Mã đơn ecom' },
  ]).code, 'ecom_suggest_type_ambiguous');
  assert.equal(S.resolveEcomSuggestType([
    { value: 'aId', label: 'ID đơn trên sàn' },
    { value: 'bId', label: 'ID đơn TMĐT' },
  ]).value, 'bId');
});

test('page-hook v0.5.0: sentinel doc option that select loai ma, khong gui sentinel', async () => {
  const { sandbox, posts, dispatch } = loadPageHook();
  dispatch({ __wmsNhanhHook: 1, kind: 'content-ready' });
  const ajaxCalls = [];
  sandbox.jQuery = {
    ajax: (opts) => {
      ajaxCalls.push(opts);
      return {
        done: (fn) => fn(JSON.stringify({ code: 1, data: { id: 123 } }), 'success', { status: 200 }),
        fail: () => {},
      };
    },
  };
  // Select loai ma neo bang 2 enum da biet (khong can name suggest);
  // select loc kenh chua label "sàn" phai bi bo qua.
  sandbox.document = {
    querySelectorAll: () => [
      { name: 'channel', options: [{ value: 'shopee', label: 'Đơn sàn Shopee' }] },
      {
        name: '',
        options: [
          { value: 'returnIdOrReturnTrackingNumber', label: 'ID đơn trả' },
          { value: 'trackingNumber', label: 'Mã vận đơn gốc' },
          { value: 'ecommerceOrderId', label: 'ID đơn hàng sàn TMĐT' },
        ],
      },
    ],
  };
  dispatch({
    __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-ecom', action: 'lookup',
    payload: { appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023 },
    csrfToken: 'csrf-captured-secret',
  });
  await sleep(20);
  assert.equal(ajaxCalls.length, 1);
  const form = new URLSearchParams(ajaxCalls[0].data);
  assert.equal(form.get('suggestType'), 'ecommerceOrderId');
  assert.equal(form.get('keyword'), '250101ABC');
  assert.doesNotMatch(ajaxCalls[0].data, /suggestType=ecomOrderId/);
  assert.equal(posts.filter((p) => p.kind === 'job-result').at(-1).transportOk, true);

  // Khong co option don san: loi ro, khong goi Nhanh, khong doan enum.
  sandbox.document = {
    querySelectorAll: () => [{
      name: 'suggestType',
      options: [
        { value: 'returnIdOrReturnTrackingNumber', label: 'ID đơn trả' },
        { value: 'trackingNumber', label: 'Mã vận đơn gốc' },
        { value: 'productCode', label: 'Mã sản phẩm' },
      ],
    }],
  };
  dispatch({
    __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-ecom-none', action: 'lookup',
    payload: { appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023 },
    csrfToken: 'csrf-captured-secret',
  });
  await sleep(20);
  assert.equal(ajaxCalls.length, 1);
  let result = posts.filter((p) => p.kind === 'job-result').at(-1);
  assert.equal(result.transportOk, false);
  assert.equal(result.errorCode, 'ecom_suggest_type_not_found');

  // Chi co select khong neo chua label san: van not_found (khong lay nham).
  sandbox.document = {
    querySelectorAll: () => [
      { name: 'channel', options: [{ value: 'shopee', label: 'Đơn sàn Shopee' }] },
    ],
  };
  dispatch({
    __wmsNhanhHook: 1, kind: 'execute-job', requestId: 'req-ecom-unanchored', action: 'lookup',
    payload: { appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023 },
    csrfToken: 'csrf-captured-secret',
  });
  await sleep(20);
  assert.equal(ajaxCalls.length, 1);
  result = posts.filter((p) => p.kind === 'job-result').at(-1);
  assert.equal(result.errorCode, 'ecom_suggest_type_not_found');
});

test('background v0.5.0: lookup sentinel qua allowlist, loi not_found ro rang', async () => {
  const bg = loadBackground();
  const S = loadShared();
  const token = await pairAndCapture(bg);
  bg.script.claimJob = signJob(S, token, {
    id: 'job-lookup-ecom', action: 'lookup',
    payload: { appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg.script.nhanhQueue = [{
    transportOk: true, httpStatus: 200,
    parsed: { code: 1, data: { id: 123, productInfor: [] } },
  }];
  await bg.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  const execs = bg.tabMessages.filter((m) => m.msg.type === 'EXECUTE_NHANH_JOB');
  assert.equal(execs.at(-1).msg.action, 'lookup');
  assert.equal(execs.at(-1).msg.payload.suggestType, 'ecomOrderId');
  let result = bg.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'succeeded');
  assert.equal(result.body.result.order.id, 123);

  // Page-hook bao khong thay option: job failed kem code + thong diep ro.
  const bg2 = loadBackground();
  const token2 = await pairAndCapture(bg2);
  bg2.script.claimJob = signJob(S, token2, {
    id: 'job-lookup-ecom-none', action: 'lookup',
    payload: { appId: 8195, suggestType: 'ecomOrderId', keyword: '250101ABC', businessId: 176023 },
    expiresAt: new Date(Date.now() + 120000).toISOString(),
  });
  bg2.script.nhanhQueue = [{ transportOk: false, errorCode: 'ecom_suggest_type_not_found', httpStatus: null, parsed: null }];
  await bg2.callExternal({ type: 'WMS_NHANH_WAKE', edgeUrl: EDGE_URL, anonKey: 'anon-test-key' });
  result = bg2.edgeCalls.filter((c) => c.body.action === 'deviceJobResult').at(-1);
  assert.equal(result.body.status, 'failed');
  assert.equal(result.body.error.code, 'ecom_suggest_type_not_found');
  assert.match(result.body.error.messages[0], /loại mã đơn sàn\/TMĐT/);
});

test('background: tat dong nhom tab, bat reload tab san co + mo kenh thieu', async () => {
  const tabs = [
    { id: 1, windowId: 1, active: true, status: 'complete', url: 'https://wms.vinhstudio.io.vn/process-returns' },
    { id: 7, windowId: 1, active: false, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195' },
    { id: 8, windowId: 1, active: false, status: 'complete', url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8855' },
    { id: 9, windowId: 1, active: false, status: 'complete', url: 'https://nhanh.vn/order/manage' },
  ];
  const managedTabs = { 8195: [{ tabId: 7 }], 8855: [{ tabId: 8 }] };
  const bg = loadBackground({ tabs, responsiveTabIds: [7, 8], managedTabs });
  await bg.callInternal({ type: 'POPUP_SET_ENABLED', enabled: false });
  await sleep(50);
  assert.deepEqual([...bg.script.removeCalls].sort(), [7, 8]);
  assert.ok(bg.script.tabs.some((t) => t.id === 9), 'tab Nhanh ngoai nhom khong bi dong');

  const bg2 = loadBackground({ tabs, responsiveTabIds: [7, 8], managedTabs });
  await bg2.callInternal({ type: 'POPUP_SET_ENABLED', enabled: true });
  await sleep(300);
  assert.deepEqual([...bg2.script.reloadCalls].sort(), [7, 8]);
  assert.equal(bg2.script.createCalls.length, 1);
  assert.match(bg2.script.createCalls[0].url, /appId=8142/);
});
