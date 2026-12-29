// Test logic extension v0.3.3 bang node:test (khong can Chrome that):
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
  const sandbox = { console, URL, TextEncoder, crypto: globalThis.crypto };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('shared.js'), sandbox);
  return sandbox.WMS_LINKER_SHARED;
}

test('shared: version + extract/sanitize capture', () => {
  const S = loadShared();
  assert.equal(S.VERSION, '0.3.3');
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
    console, URL, WeakMap, Date,
    location: {
      origin: 'https://nhanh.vn',
      href: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195',
    },
    postMessage: (msg) => posts.push(JSON.parse(JSON.stringify(msg))),
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    fetch: (...args) => { fetchCalls.push(args); return Promise.resolve({ ok: true }); },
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

// ---------- background voi chrome mock ----------
function loadBackground() {
  const store = new Map();
  const listeners = {};
  const tabMessages = [];
  const edgeCalls = [];
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const chrome = {
    runtime: {
      id: 'test-extension-id',
      onMessage: { addListener: (fn) => { listeners.internal = fn; } },
      onMessageExternal: { addListener: (fn) => { listeners.external = fn; } },
    },
    storage: {
      session: {
        get: async (key) => ({ [key]: clone(store.get(key)) }),
        set: async (obj) => { for (const [k, v] of Object.entries(obj)) store.set(k, clone(v)); },
        remove: async (key) => { store.delete(key); },
      },
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    alarms: {
      onAlarm: { addListener: (fn) => { listeners.alarm = fn; } },
      create: async () => {}, get: async () => undefined, clear: async () => {},
    },
    webRequest: {
      onBeforeSendHeaders: { addListener: (fn) => { listeners.beforeSend = fn; } },
      onSendHeaders: { addListener: (fn) => { listeners.sendHeaders = fn; } },
    },
    cookies: {
      onChanged: { addListener: (fn) => { listeners.cookieChanged = fn; } },
      getAll: async () => [{
        name: 'sess', value: 'cookie-secret-value', domain: '.nhanh.vn', path: '/',
        secure: true, httpOnly: true, hostOnly: false,
      }],
    },
    tabs: {
      onUpdated: { addListener: (fn) => { listeners.tabUpdated = fn; } },
      query: async () => [{
        id: 7, windowId: 1, active: true,
        url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195',
      }],
      update: async () => {}, create: async () => ({}), reload: async () => {},
      get: async () => ({ id: 7, url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8855' }),
      sendMessage: async (tabId, msg) => {
        tabMessages.push({ tabId, msg });
        if (msg.type === 'GET_PAGE_STATE') return { ok: true, hasPasswordField: false };
        if (msg.type === 'TRIGGER_READONLY_LOOKUP') return { ok: true, forwarded: true, hookReady: true };
        return { ok: true };
      },
    },
    windows: { update: async () => {} },
  };
  const sandbox = {
    console, URL, TextEncoder, crypto: globalThis.crypto, chrome,
    navigator: { userAgent: 'test-ua' },
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); if (t.unref) t.unref(); return t; },
    clearTimeout,
    fetch: async (url, opts) => {
      edgeCalls.push({ url, body: JSON.parse(opts.body) });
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
      listeners.external(message, { origin: 'https://wms.vinhstudio.io.vn' }, resolve)
    );
  return { listeners, store, tabMessages, edgeCalls, callExternal };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('background: webRequest 2 moc, tabId=-1 duoc nhan, extension bi loai', async () => {
  const bg = loadBackground();
  assert.equal(typeof bg.listeners.beforeSend, 'function');
  assert.equal(typeof bg.listeners.sendHeaders, 'function');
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
  assert.equal(status.diagnostics.webRequest.lastTabId, -1);
  assert.equal(status.hasCapturedCsrf, false);
  assert.equal(status.hasAppVersion, true);
});

test('background: LINK chua CSRF -> auto lookup -> PAGE_CAPTURE -> gui Edge', async () => {
  const bg = loadBackground();
  const link = await bg.callExternal({
    type: 'LINK',
    pairingCode: 'ABCD-EFGH-IJKL-MNOP',
    edgeUrl: 'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web',
    anonKey: 'anon-test-key',
  });
  assert.equal(link.state, 'waitingCsrf');
  assert.equal(link.pending, true);
  assert.equal(
    bg.tabMessages.filter((m) => m.msg.type === 'TRIGGER_READONLY_LOOKUP').length,
    1
  );
  let status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.diagnostics.autoLookup.attempts, 1);
  assert.equal(status.diagnostics.autoLookup.lastResult, 'sent');
  assert.equal(bg.edgeCalls.length, 0);

  // Trang bao ket qua lookup + ban bat CSRF qua hook.
  const sender = {
    id: 'test-extension-id',
    tab: { id: 7, url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023' },
    url: 'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023',
  };
  bg.listeners.internal(
    { type: 'PAGE_LOOKUP_RESULT', mechanism: 'jquery', result: 'ok', httpStatus: 200,
      hasJquery: true, hasAxios: false, counters: { xhrSeen: 1, xhrWithCsrf: 1 } },
    sender, () => {}
  );
  bg.listeners.internal(
    { type: 'PAGE_CAPTURE', via: 'xhr', path: '/ecommerce/manage/loadorderdata',
      csrfToken: 'csrf-captured-secret', appVersion: '3.1',
      hasJquery: true, hasAxios: false, counters: { xhrSeen: 1, xhrWithCsrf: 1 } },
    sender, () => {}
  );
  await sleep(1200); // debounce scheduleAttemptSoon 800ms
  assert.equal(bg.edgeCalls.length, 1);
  assert.equal(bg.edgeCalls[0].body.csrfToken, 'csrf-captured-secret');
  assert.equal(bg.edgeCalls[0].body.csrfSource, 'request-header');
  assert.equal(bg.edgeCalls[0].body.appVersion, '3.1');
  assert.equal(bg.edgeCalls[0].body.refererAppId, 8195);
  assert.equal(bg.edgeCalls[0].body.refererAppIdSource, 'tab');

  status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.state, 'linked');
  assert.equal(status.hasCapturedCsrf, false); // da xoa sau khi lien ket
  assert.equal(status.diagnostics.capture.source, 'page-hook-xhr');
  assert.equal(status.diagnostics.pageHook.hasJquery, true);
  assert.equal(status.diagnostics.autoLookup.lastResult, 'ok');
  const diagJson = JSON.stringify(status.diagnostics);
  assert.doesNotMatch(diagJson, /csrf-captured-secret|cookie-secret-value|anon-test-key/);
});

test('background: PAGE_CAPTURE tu tab khong phai Nhanh bi bo', async () => {
  const bg = loadBackground();
  bg.listeners.internal(
    { type: 'PAGE_CAPTURE', via: 'fetch', path: '/x', csrfToken: 'csrf-from-evil-tab' },
    { id: 'test-extension-id', tab: { id: 9, url: 'https://evil.example/' }, url: 'https://evil.example/' },
    () => {}
  );
  await sleep(50);
  const status = await bg.callExternal({ type: 'STATUS' });
  assert.equal(status.hasCapturedCsrf, false);
});


test('shared: giu cookie trung ten, sap path dai truoc, metadata khong value', () => {
  const S = loadShared();
  const ordered = S.orderCookiesForBrowser([
    { name: 'sess', value: 'root-secret', domain: '.nhanh.vn', path: '/' },
    { name: 'other', value: 'x', domain: 'nhanh.vn', path: '/ecommerce' },
    { name: 'sess', value: 'deep-secret', domain: 'nhanh.vn', path: '/ecommerce/manage' },
    { name: 'sess', value: 'mid-secret', domain: '.nhanh.vn', path: '/ecommerce' },
    { name: 'bad', value: 'no', domain: 'evil.example', path: '/' },
  ]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(ordered.map((c) => [c.name, c.domain, c.path, c.value]))),
    [
      ['sess', 'nhanh.vn', '/ecommerce/manage', 'deep-secret'],
      ['other', 'nhanh.vn', '/ecommerce', 'x'],
      ['sess', '.nhanh.vn', '/ecommerce', 'mid-secret'],
      ['sess', '.nhanh.vn', '/', 'root-secret'],
    ]
  );
  const meta = S.cookieMetadata(ordered);
  assert.equal(meta.filter((c) => c.name === 'sess').length, 3);
  assert.doesNotMatch(JSON.stringify(meta), /secret/);
  assert.notEqual(
    S.cookieFingerprintInput(ordered),
    S.cookieFingerprintInput([...ordered].reverse())
  );
});

test('shared: sanitize messages + Edge diagnostics whitelist', () => {
  const S = loadShared();
  const messages = S.sanitizeNhanhMessages([
    '<b>CSRF sai</b> token=abcdefghijklmnopqrstuvwxyz123456 https://nhanh.vn/x?secret=1',
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), ['CSRF sai token=[redacted] [url]']);
  const diag = S.sanitizeEdgeDiagnostics({
    httpStatus: 200,
    contentType: 'text/json',
    nhanhCode: 0,
    nhanhMessages: messages,
    cookieCount: 3,
    cookieMetadata: [{ name: 'sess', domain: '.nhanh.vn', path: '/', valueLength: 42, value: 'COOKIE-SECRET' }],
    csrfSource: 'request-header',
    csrfLength: 64,
    csrfHashShort: '0123456789ab',
    csrfToken: 'CSRF-SECRET',
    appVersion: '3',
    refererAppId: 8855,
  });
  assert.equal(diag.refererAppId, 8855);
  assert.equal(diag.cookieMetadata[0].valueLength, 42);
  assert.doesNotMatch(JSON.stringify(diag), /COOKIE-SECRET|CSRF-SECRET/);
  assert.equal(S.refererAppIdFromUrl('https://nhanh.vn/ecommerce/manage/addreturn?appId=8855'), 8855);
  assert.equal(S.refererAppIdFromUrl('https://nhanh.vn/x?appId=9999'), null);
});


test('popup: co nut tai lai extension / trang Nhanh / thu lien ket lai', () => {
  const html = read('popup.html');
  const js = read('popup.js');
  assert.match(html, /id="retryLinkBtn"[^>]*>Thử liên kết lại/);
  assert.match(html, /id="reloadNhanhBtn"[^>]*>Tải lại trang Nhanh/);
  assert.match(html, /id="reloadExtensionBtn"[^>]*>Tải lại extension/);
  assert.match(js, /POPUP_RETRY_LINK/);
  assert.match(js, /POPUP_RELOAD_NHANH/);
  assert.match(js, /chrome\.runtime\.reload\(\)/);
});
