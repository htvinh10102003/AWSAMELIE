// WMS Nhanh Session Linker — background service worker (MV3, v0.4.2).
//
// v0.4.2 TU TICK TRONG TRINH DUYET: extension KHONG con doc/gui cookie
// hay CSRF len Edge/WMS nua (bo quyen "cookies"). Edge nhanh-return-web
// chi gui job da ky; extension thuc thi same-origin trong tab Nhanh
// addreturn cua chinh nhan vien (cookie trinh duyet tu gan nho
// credentials:'include', CSRF bat tu header request that chi dung lam
// header trong trang).
//
// Contract Edge (du kien):
//   WMS -> extension (externally_connectable, chi wms.vinhstudio.io.vn):
//     {type:'WMS_PAIR_NHANH_DEVICE', pairingCode, edgeUrl, anonKey, deviceName?}
//     {type:'WMS_NHANH_WAKE', edgeUrl, anonKey}
//     PING/STATUS (tuong thich); LINK cu = alias pair, khong gui cookie.
//   Extension -> Edge POST {action, ...} (apikey + Bearer anonKey):
//     devicePair      {pairingCode, deviceToken, deviceName, extensionVersion}
//     deviceClaim     {deviceToken}            -> {ok, job|null} (chap nhan
//                                                ca {jobs:[...]} neu Edge tra mang)
//     deviceHeartbeat {deviceToken, extensionVersion, ready, hasNhanhTab,
//                      hasCapturedCsrf, refererAppId}
//     deviceJobResult {deviceToken, jobId, status:'succeeded'|'failed'|'unknown',
//                      result, error}
//   Job: {id, action, payload, payloadHash, signature, expiresAt};
//   verify HMAC-SHA256(deviceToken, "id|action|payloadHash|expiresAt") hex
//   + payloadHash = sha256 JSON chuan hoa cua payload + con han +
//   allowlist loadhandovers/lookup/histories/tick (shared.js verifyJob).
//
// deviceToken tu sinh (32 byte hex) luu chrome.storage.local cung
// edgeUrl/anonKey (anonKey la khoa cong khai) de alarm poll 30s song qua
// khoi dong lai Chrome. Ma ghep chi luu storage.session, han 5 phut.
//
// Tick an toan: truoc tick doc histories chan type 16 (da tick hoan);
// ghi journal "tick-sent" vao storage.local TRUOC khi gui tick de job bi
// claim lai khong tick trung; sau tick doc lai histories xac minh ban ghi
// moi/returnOrderId; timeout/mat mang khi tick -> 'unknown' (khong tu
// gui lai), ket qua chua gui duoc Edge thi luu pendingResult gui lai o
// vong poll sau truoc khi claim job moi.
//
// CSRF: bat header that Npos-Csrf-Token-V1 + App-Version bang webRequest
// (2 moc, khong loai tabId<0, loai request extension phat sinh) va
// page-hook MAIN world relay qua content script. Chua co CSRF khi chay
// job thi kich hoat tra cuu chi doc loadhandovers bang co che trang
// (jQuery/axios + interceptor gan CSRF) roi cho bat; van khong co thi
// page-hook thu dung co che trang, cuoi cung bao csrf_missing.
importScripts('config.js', 'shared.js');

const S = globalThis.WMS_LINKER_SHARED;
const DEFAULT_CFG = globalThis.WMS_LINKER_CONFIG || {};

const KEY_DEVICE = 'nhanhDevice'; // local: {deviceToken, deviceName, pairedAt}
const KEY_EDGE_CFG = 'edgeConfig'; // local: {edgeUrl, anonKey, savedAt}
const KEY_DEVICE_STATE = 'deviceState'; // local: moc heartbeat/claim/job gan nhat
const KEY_PENDING_RESULT = 'pendingJobResult'; // local: ket qua chua gui duoc Edge
const KEY_JOB_JOURNAL = 'jobJournal'; // local: {jobId: {phase, status, result, error, at}}
const KEY_PENDING_PAIR = 'pendingPair'; // session: ma ghep dang cho thu lai
const KEY_LAST_RESULT = 'lastResult'; // session: ket qua ghep gan nhat
const KEY_CAPTURE = 'capturedHeaders'; // session: CSRF/App-Version/appId da bat
const KEY_DIAG = 'diagnostics'; // session: metadata chan doan
const KEY_TAB_REPAIR = 'tabRepairAttempts'; // session: {tabId: at} chong reload lap
const ALARM_POLL = 'nhanh-device-poll';
const EDGE_TIMEOUT_MS = 15000;
const CSRF_WAIT_MS = 8000;
const CONTENT_PING_TIMEOUT_MS = 1200;
const TAB_READY_WAIT_MS = 15000;

let cycleInFlight = false;
let cycleQueued = false;
let cycleQueuedUrgent = false;
let lastAutoLookupAt = 0;
let createdTabId = null;

// ---------- storage helpers ----------
async function localGet(key) {
  const obj = await chrome.storage.local.get(key);
  return obj ? obj[key] : undefined;
}
async function localSet(key, value) {
  await chrome.storage.local.set({ [key]: value });
}
async function localRemove(key) {
  await chrome.storage.local.remove(key);
}
async function sessionGet(key) {
  const obj = await chrome.storage.session.get(key);
  return obj ? obj[key] : undefined;
}
async function sessionSet(key, value) {
  await chrome.storage.session.set({ [key]: value });
}
async function sessionRemove(key) {
  await chrome.storage.session.remove(key);
}

async function setBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text: text || '' });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  } catch (e) {
    /* badge la phu */
  }
}

async function setLastResult(result) {
  await sessionSet(KEY_LAST_RESULT, { ...result, at: Date.now() });
}

async function patchDeviceState(patch) {
  const current = (await localGet(KEY_DEVICE_STATE)) || {};
  const next = { ...current, ...patch };
  await localSet(KEY_DEVICE_STATE, next);
  return next;
}

// ---------- diagnostics metadata (khong gia tri nhay cam) ----------
let diagCache = null;
let diagDirty = false;
let diagChain = Promise.resolve();
let diagFlushTimer = null;

async function loadDiagnostics() {
  if (!diagCache) diagCache = S.sanitizeDiagnostics(await sessionGet(KEY_DIAG));
  return diagCache;
}
async function flushDiagnostics() {
  if (diagFlushTimer) {
    clearTimeout(diagFlushTimer);
    diagFlushTimer = null;
  }
  if (!diagDirty || !diagCache) return;
  diagDirty = false;
  await sessionSet(KEY_DIAG, diagCache);
}
function noteDiagnostics(mutator, force) {
  diagChain = diagChain
    .then(async () => {
      const current = await loadDiagnostics();
      diagCache = S.sanitizeDiagnostics(mutator(current));
      diagDirty = true;
      if (force) await flushDiagnostics();
      else if (!diagFlushTimer) {
        diagFlushTimer = setTimeout(() => {
          diagFlushTimer = null;
          flushDiagnostics().catch(() => {});
        }, 2000);
      }
    })
    .catch(() => {});
  return diagChain;
}
async function getDiagnostics() {
  await diagChain;
  const diag = await loadDiagnostics();
  if (diagDirty) await flushDiagnostics().catch(() => {});
  return S.sanitizeDiagnostics(diag);
}

// ---------- ban bat header that (CSRF + App-Version + appId) ----------
async function getCapture() {
  const rec = (await sessionGet(KEY_CAPTURE)) || null;
  const empty = {
    csrfToken: null, csrfAt: null, csrfSource: null,
    appVersion: null, appVersionAt: null,
    refererAppId: null, refererAppIdAt: null, refererAppIdSource: null,
  };
  if (!rec) return empty;
  const now = Date.now();
  const csrfFresh = rec.csrfToken && rec.csrfAt && now - rec.csrfAt <= S.CAPTURE_TTL_MS;
  const appFresh = rec.appVersion && rec.appVersionAt && now - rec.appVersionAt <= S.CAPTURE_TTL_MS;
  const refererAppId = S.validRefererAppId(rec.refererAppId);
  const refererFresh = refererAppId && rec.refererAppIdAt && now - rec.refererAppIdAt <= S.CAPTURE_TTL_MS;
  return {
    csrfToken: csrfFresh ? rec.csrfToken : null,
    csrfAt: csrfFresh ? rec.csrfAt : null,
    csrfSource: csrfFresh ? rec.csrfSource || null : null,
    appVersion: appFresh ? rec.appVersion : null,
    appVersionAt: appFresh ? rec.appVersionAt : null,
    refererAppId: refererFresh ? refererAppId : null,
    refererAppIdAt: refererFresh ? rec.refererAppIdAt : null,
    refererAppIdSource: refererFresh ? S.validRefererAppIdSource(rec.refererAppIdSource) : null,
  };
}

let captureChain = Promise.resolve();
function handleCapture(found, source) {
  if (!found) return Promise.resolve();
  captureChain = captureChain
    .then(async () => {
      const rec = (await sessionGet(KEY_CAPTURE)) || {};
      const now = Date.now();
      let changed = false;
      if (found.csrfToken && (rec.csrfToken !== found.csrfToken || now - (rec.csrfAt || 0) > 60000)) {
        rec.csrfToken = found.csrfToken;
        rec.csrfAt = now;
        rec.csrfSource = source;
        changed = true;
      }
      if (found.appVersion && (rec.appVersion !== found.appVersion || now - (rec.appVersionAt || 0) > 60000)) {
        rec.appVersion = found.appVersion;
        rec.appVersionAt = now;
        changed = true;
      }
      const refererAppId = S.validRefererAppId(found.refererAppId);
      const refererAppIdSource = refererAppId ? S.validRefererAppIdSource(found.refererAppIdSource) : null;
      if (refererAppId && (rec.refererAppId !== refererAppId || rec.refererAppIdSource !== refererAppIdSource || now - (rec.refererAppIdAt || 0) > 60000)) {
        rec.refererAppId = refererAppId;
        rec.refererAppIdAt = now;
        rec.refererAppIdSource = refererAppIdSource;
        changed = true;
      }
      if (found.csrfToken) {
        const csrfHashShort = (await S.sha256Hex(found.csrfToken)).slice(0, 12);
        const hashes = Array.isArray(rec.csrfHashShorts) ? rec.csrfHashShorts : [];
        if (!hashes.includes(csrfHashShort)) {
          hashes.push(csrfHashShort);
          rec.csrfHashShorts = hashes.slice(-20);
          changed = true;
        }
        noteDiagnostics(
          (diag) => S.recordCaptureHashDiag(diag, { csrfHashShort, csrfDistinctCount: rec.csrfHashShorts.length }),
          true
        );
      }
      if (changed) {
        await sessionSet(KEY_CAPTURE, rec);
        // Readiness co the vua doi (CSRF/appId moi): bao WMS ngay,
        // khong cho heartbeat dinh ky/throttle 60s.
        sendHeartbeat(false).catch(() => {});
      }
    })
    .catch(() => {});
  return captureChain;
}

function onWebRequestHeaders(eventName) {
  return (details) => {
    if (!S.shouldObserveWebRequest(details)) return;
    const found = S.extractCaptureFromHeaders(details.requestHeaders);
    const context = S.refererAppIdFromWebRequest(details);
    const capture = {
      ...(found || {}),
      refererAppId: context ? context.refererAppId : null,
      refererAppIdSource: context ? context.refererAppIdSource : null,
    };
    noteDiagnostics(
      (diag) => S.recordWebRequestDiag(diag, {
        at: Date.now(),
        event: eventName,
        method: details.method,
        url: details.url,
        tabId: typeof details.tabId === 'number' ? details.tabId : null,
        type: details.type,
        hasCsrf: Boolean(found && found.csrfToken),
        hasAppVersion: Boolean(found && found.appVersion),
        refererAppId: capture.refererAppId,
        refererAppIdSource: capture.refererAppIdSource,
      }),
      Boolean(found && found.csrfToken)
    );
    const isAddReturnPage =
      String(details.url || '').includes('/ecommerce/manage/addreturn') ||
      String(details.documentUrl || '').includes('/ecommerce/manage/addreturn');
    if (found || (capture.refererAppId && isAddReturnPage)) {
      handleCapture(capture, 'webrequest');
    }
    if (found && found.csrfToken && !capture.refererAppId && details.tabId >= 0) {
      chrome.tabs.get(details.tabId)
        .then((tab) => {
          const appId = S.refererAppIdFromUrl(tab && tab.url);
          if (appId) return handleCapture({ refererAppId: appId, refererAppIdSource: 'tab' }, 'webrequest-tab');
          return null;
        })
        .catch(() => {});
    }
  };
}

const WEBREQUEST_FILTER = { urls: ['https://nhanh.vn/*', 'https://*.nhanh.vn/*'] };
chrome.webRequest.onBeforeSendHeaders.addListener(
  onWebRequestHeaders('before-send-headers'), WEBREQUEST_FILTER, ['requestHeaders', 'extraHeaders']
);
chrome.webRequest.onSendHeaders.addListener(
  onWebRequestHeaders('send-headers'), WEBREQUEST_FILTER, ['requestHeaders', 'extraHeaders']
);

// ---------- tab Nhanh ----------
async function queryNhanhTabs() {
  try {
    return (await chrome.tabs.query({ url: ['https://nhanh.vn/*', 'https://*.nhanh.vn/*'] })) || [];
  } catch (e) {
    return [];
  }
}
function isAddReturnTab(tab) {
  return String((tab && tab.url) || '').includes('/ecommerce/manage/addreturn');
}

// Thu tu uu tien tab chay job: addreturn dung appId > addreturn active >
// addreturn khac > tab Nhanh active/khac. Chi tab ping duoc content
// script + page-hook moi duoc coi la san sang chay job.
function sortNhanhTabs(tabs, appId) {
  const score = (tab) => {
    const add = isAddReturnTab(tab);
    const exact = appId && S.refererAppIdFromUrl(tab.url) === appId;
    return (exact ? 0 : add ? 10 : 20) + (tab.active ? 0 : 1);
  };
  return [...(tabs || [])]
    .filter((t) => t && typeof t.id === 'number')
    .sort((a, b) => score(a) - score(b));
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    sleep(ms).then(() => { throw new Error('content_ping_timeout'); }),
  ]);
}

// Ping content script trong tab. Tab mo truoc khi cai/cap nhat extension
// se reject (khong co receiver); content co nhung hook chua cai thi
// hookReady=false. Ca hai deu chua san sang chay job.
async function pingContentScript(tab) {
  if (!tab || typeof tab.id !== 'number') return null;
  try {
    const resp = await withTimeout(
      chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATE' }),
      CONTENT_PING_TIMEOUT_MS
    );
    if (!resp || resp.ok !== true) return null;
    return { tab, hookReady: resp.hookReady === true, state: resp };
  } catch (e) {
    return null;
  }
}

async function pingNhanhTabs(tabs, appId) {
  const candidates = sortNhanhTabs(tabs, appId);
  const pings = await Promise.all(candidates.map((tab) => pingContentScript(tab)));
  return candidates.map((tab, i) => ({ tab, ping: pings[i] }));
}

// Ping song song nhung khong cho tab cu het timeout neu da co tab khac
// phan hoi: cho tab uu tien cao nhat them 200ms, sau do lay tab phan hoi
// tot nhat da thay. Tranh moi job cham 1,2s vi mot tab Nhanh cu.
async function pingNhanhTabsFast(tabs, appId) {
  const candidates = sortNhanhTabs(tabs, appId);
  if (!candidates.length) return [];
  const results = candidates.map((tab) => ({ tab, ping: undefined }));
  let settled = 0;
  let notify;
  const changed = new Promise((resolve) => { notify = resolve; });
  candidates.forEach((tab, i) => {
    pingContentScript(tab).then((ping) => {
      results[i].ping = ping;
      settled += 1;
      notify();
    });
  });
  const deadline = Date.now() + CONTENT_PING_TIMEOUT_MS + 100;
  while (settled < candidates.length && Date.now() < deadline) {
    const responsive = results.filter((x) => x.ping && x.ping.hookReady);
    if (responsive.length) {
      const best = responsive[0];
      const higherPending = results.some((x) => x.ping === undefined &&
        candidates.indexOf(x.tab) < candidates.indexOf(best.tab));
      if (!higherPending) break;
      await Promise.race([changed, sleep(200)]);
      break;
    }
    await Promise.race([changed, sleep(100)]);
  }
  return results.map((x) => ({ tab: x.tab, ping: x.ping || null }));
}

async function waitForResponsiveTab(tabId, appId) {
  const deadline = Date.now() + TAB_READY_WAIT_MS;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.status === 'complete') {
      const ping = await pingContentScript(tab);
      if (ping && ping.hookReady) return ping;
    }
    await sleep(500);
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const ping = tab ? await pingContentScript(tab) : null;
  return ping && ping.hookReady ? ping : null;
}

async function openAddReturnTab(appId, focus) {
  const capture = await getCapture();
  const created = await chrome.tabs.create({
    url: S.addReturnUrlForAppId(appId || capture.refererAppId),
    active: Boolean(focus),
  });
  createdTabId = created && typeof created.id === 'number' ? created.id : null;
  if (createdTabId == null) return null;
  return waitForResponsiveTab(createdTabId, appId);
}

// Tim tab chay duoc job: ping lan luot theo uu tien; khong tab nao phan
// hoi thi reload tab addreturn cu tot nhat MOT lan, van khong duoc thi
// mo tab addreturn moi. Tra {tab,ping} hoac null.
async function findResponsiveNhanhTab(appId, opts = {}) {
  const tabs = await queryNhanhTabs();
  const checked = await pingNhanhTabsFast(tabs, appId);
  const ready = checked.find((x) => x.ping && x.ping.hookReady);
  if (ready) return ready;
  if (opts.repair === false) return null;

  const oldAddReturn = checked.find((x) => isAddReturnTab(x.tab));
  if (oldAddReturn) {
    const attempts = (await sessionGet(KEY_TAB_REPAIR)) || {};
    const lastAttempt = Number(attempts[String(oldAddReturn.tab.id)] || 0);
    // Reload tab cu toi da 1 lan/2 phut: ghep/job lien tiep khong reload
    // lap; van khong phan hoi thi mo tab moi o duoi.
    if (Date.now() - lastAttempt >= 120000) {
      attempts[String(oldAddReturn.tab.id)] = Date.now();
      await sessionSet(KEY_TAB_REPAIR, attempts);
      try {
        await chrome.tabs.reload(oldAddReturn.tab.id, { bypassCache: true });
        const repaired = await waitForResponsiveTab(oldAddReturn.tab.id, appId);
        if (repaired) return repaired;
      } catch (e) { /* mo tab moi o duoi */ }
    }
  }
  try {
    return await openAddReturnTab(appId, false);
  } catch (e) {
    return null;
  }
}

// Giu ham cu cho popup/ghep: uu tien tab phan hoi duoc; chua co thi mo
// tab addreturn (findResponsiveNhanhTab tu reload/mo moi khi can).
async function ensureNhanhTab(appId, focus) {
  const found = await findResponsiveNhanhTab(appId);
  if (found && found.tab) {
    if (focus) {
      try {
        await chrome.tabs.update(found.tab.id, { active: true });
        if (typeof found.tab.windowId === 'number') await chrome.windows.update(found.tab.windowId, { focused: true });
      } catch (e) { /* tab vua dong */ }
    }
    return found.tab;
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Kich hoat tra cuu chi doc tren tab de trang tu gui request mang CSRF
// (toi da 1 lan/15s), roi cho ban bat toi da CSRF_WAIT_MS.
async function ensureCsrf(tab) {
  let capture = await getCapture();
  if (capture.csrfToken) return capture;
  if (!tab || typeof tab.id !== 'number') return capture;
  const now = Date.now();
  if (now - lastAutoLookupAt >= S.AUTO_LOOKUP_MIN_INTERVAL_MS) {
    lastAutoLookupAt = now;
    let resp = null;
    try {
      resp = await chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_READONLY_LOOKUP', reason: 'job' });
    } catch (e) {
      resp = null;
    }
    noteDiagnostics(
      (diag) => S.recordAutoLookupDiag(diag, {
        at: now,
        attempt: Boolean(resp && resp.ok),
        result: resp && resp.ok ? (resp.hookReady ? 'sent' : 'hook-not-ready') : 'no-content-script',
      }),
      true
    );
  }
  const deadline = Date.now() + CSRF_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(500);
    capture = await getCapture();
    if (capture.csrfToken) return capture;
  }
  return capture;
}

// Gui 1 action vao tab Nhanh thuc thi same-origin. Tra ban ghi tho tu
// content script: {transportOk, mechanism, errorCode, httpStatus, parsed}.
// Chi fallback sang tab khac/reload/mo moi khi sendMessage reject vi
// khong co receiver (request chua toi trang, an toan ca voi tick).
// Response timeout/no_response la mo ho (co the da gui) -> khong gui lai.
async function execInNhanhTab(action, payload) {
  const clean = S.validateJobPayload(action, payload);
  if (!clean) return { transportOk: false, errorCode: 'payload_invalid', httpStatus: null, parsed: null };

  async function executeOn(tab) {
    const capture = await ensureCsrf(tab);
    const resp = await chrome.tabs.sendMessage(tab.id, {
      type: 'EXECUTE_NHANH_JOB',
      requestId: S.generateDeviceToken().slice(0, 32),
      action,
      payload: clean,
      // CSRF chi di vao trang Nhanh (trang von nam CSRF cua chinh no),
      // khong gui Edge/WMS/log o bat ky dau.
      csrfToken: capture.csrfToken || null,
      appVersion: capture.appVersion || null,
    });
    if (!resp || typeof resp !== 'object') {
      return { transportOk: false, errorCode: 'no_response', httpStatus: null, parsed: null };
    }
    return resp;
  }

  const tabs = await queryNhanhTabs();
  const checked = await pingNhanhTabsFast(tabs, clean.appId || null);
  const responsive = checked.filter((x) => x.ping && x.ping.hookReady);
  for (const { tab } of responsive) {
    try {
      return await executeOn(tab);
    } catch (e) {
      // Tab vua dong/mat content script truoc khi nhan lenh: thu tab
      // phan hoi tiep theo, request chua duoc gui toi Nhanh.
    }
  }

  const repaired = await findResponsiveNhanhTab(clean.appId || null);
  if (repaired && repaired.tab) {
    try {
      return await executeOn(repaired.tab);
    } catch (e) { /* roi xuong loi cu the duoi */ }
  }
  return {
    transportOk: false,
    errorCode: tabs.length ? 'no_content_script' : 'no_nhanh_tab',
    httpStatus: null,
    parsed: null,
  };
}

// Chay 1 action + phan loai. Tra {kind:'ok'|'business_error'|
// 'session_expired'|'http_error'|'transport', messages, data, errorCode,
// httpStatus, mechanism}. data da loc truong theo action.
async function runNhanhAction(action, payload) {
  const resp = await execInNhanhTab(action, payload);
  if (!resp.transportOk) {
    return {
      kind: 'transport',
      errorCode: resp.errorCode || 'network_error',
      httpStatus: resp.httpStatus || null,
      mechanism: resp.mechanism || null,
      messages: [],
      data: null,
    };
  }
  const classified = S.classifyNhanhResponse(resp.httpStatus, resp.parsed);
  return {
    kind: classified.kind,
    errorCode: classified.kind === 'ok' ? null : classified.kind,
    httpStatus: resp.httpStatus || null,
    mechanism: resp.mechanism || null,
    messages: classified.messages,
    data: classified.kind === 'ok' ? S.sanitizeNhanhData(action, resp.parsed) : null,
  };
}

// ---------- Edge ----------
async function getEdgeConfig() {
  const cfg = (await localGet(KEY_EDGE_CFG)) || {};
  return {
    edgeUrl: S.validateEdgeUrl(cfg.edgeUrl || DEFAULT_CFG.edgeUrl),
    anonKey: String(cfg.anonKey || DEFAULT_CFG.anonKey || '').trim(),
  };
}

async function saveEdgeConfig(edgeUrl, anonKey) {
  const valid = S.validateEdgeUrl(edgeUrl || DEFAULT_CFG.edgeUrl);
  if (!valid) return null;
  const key = String(anonKey || '').trim();
  const current = await getEdgeConfig();
  const next = { edgeUrl: valid, anonKey: key || current.anonKey, savedAt: Date.now() };
  await localSet(KEY_EDGE_CFG, next);
  return next;
}

async function postEdge(action, fields) {
  const cfg = await getEdgeConfig();
  if (!cfg.edgeUrl) return { ok: false, status: 0, code: 'edge_url_not_allowed', data: null };
  if (!cfg.anonKey) return { ok: false, status: 0, code: 'missing_anon_key', data: null };
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => { try { controller.abort(); } catch (e) {} }, EDGE_TIMEOUT_MS) : null;
  try {
    const res = await fetch(cfg.edgeUrl, {
      method: 'POST',
      signal: controller ? controller.signal : undefined,
      headers: {
        'Content-Type': 'application/json',
        apikey: cfg.anonKey,
        Authorization: 'Bearer ' + cfg.anonKey,
      },
      body: JSON.stringify({ action, ...fields }),
    });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.ok && data && data.ok !== false) return { ok: true, status: res.status, code: null, data };
    return {
      ok: false,
      status: res.status,
      code: (data && data.code) || 'edge_error',
      error: (data && data.error) || null,
      data,
    };
  } catch (e) {
    return { ok: false, status: 0, code: 'network_error', data: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function getDevice() {
  const device = (await localGet(KEY_DEVICE)) || {};
  return {
    deviceToken: S.validDeviceToken(device.deviceToken),
    deviceName: S.sanitizeDeviceName(device.deviceName),
    pairedAt: device.pairedAt || null,
  };
}

// Token sinh 1 lan, luu local truoc khi gui devicePair de thu lai cung
// ma ghep la idempotent (Edge thay cung thiet bi).
async function ensureDeviceToken(deviceName) {
  const device = await getDevice();
  if (device.deviceToken) {
    if (deviceName && deviceName !== device.deviceName) {
      await localSet(KEY_DEVICE, { ...device, deviceName });
      return { ...device, deviceName };
    }
    return device;
  }
  const fresh = {
    deviceToken: S.generateDeviceToken(),
    deviceName: S.sanitizeDeviceName(deviceName),
    pairedAt: null,
  };
  await localSet(KEY_DEVICE, fresh);
  return fresh;
}

async function ensurePollAlarm() {
  try {
    const existing = await chrome.alarms.get(ALARM_POLL);
    if (!existing) {
      await chrome.alarms.create(ALARM_POLL, { periodInMinutes: S.POLL_PERIOD_MINUTES });
    }
  } catch (e) {
    /* alarm la phu; wake/popup van kich hoat vong poll */
  }
}

// ---------- ghep thiet bi ----------
async function getPendingPair() {
  const pending = await sessionGet(KEY_PENDING_PAIR);
  if (!pending) return null;
  if (Date.now() > pending.expiresAt) {
    await sessionRemove(KEY_PENDING_PAIR);
    await setLastResult({
      state: 'failed',
      code: 'pairing_expired',
      message: 'Mã ghép đã hết hạn 5 phút. Bấm lại nút ghép thiết bị trên WMS để tạo mã mới.',
    });
    return null;
  }
  return pending;
}

async function attemptPair(pending) {
  const device = await ensureDeviceToken(pending.deviceName);
  pending.sends = (pending.sends || 0) + 1;
  await sessionSet(KEY_PENDING_PAIR, pending);
  const result = await postEdge('devicePair', {
    pairingCode: pending.pairingCode,
    deviceToken: device.deviceToken,
    deviceName: device.deviceName,
    extensionVersion: S.VERSION,
  });
  if (result.ok) {
    await localSet(KEY_DEVICE, { ...device, pairedAt: Date.now() });
    await sessionRemove(KEY_PENDING_PAIR);
    await setLastResult({
      state: 'paired',
      code: null,
      message: 'Đã ghép thiết bị này với WMS. Extension sẽ tự nhận job tick khi có tab Nhanh đăng nhập.',
    });
    await setBadge('OK', '#047857');
    await ensurePollAlarm();
    // Mo san tab addreturn o nen + heartbeat/claim ngay de WMS thay san sang.
    ensureNhanhTab(null, false).catch(() => {});
    runCycle({ forceHeartbeat: true }).catch(() => {});
    return { ok: true, state: 'paired', code: null, pending: false, message: 'Đã ghép thiết bị này với WMS.' };
  }
  const retryable = result.status === 0 || result.status >= 500;
  if (retryable && pending.sends < S.MAX_SENDS) {
    await setLastResult({
      state: 'waitingPair',
      code: result.code,
      message: 'Chưa ghép được do mạng/Edge (sẽ tự thử lại trong hạn mã ghép). Bấm Thử lại trong popup để thử ngay.',
    });
    await setBadge('…', '#b45309');
    return { ok: false, state: 'waitingPair', code: result.code, pending: true, message: 'Chưa ghép được do mạng/Edge, extension sẽ tự thử lại trong hạn mã ghép.' };
  }
  await sessionRemove(KEY_PENDING_PAIR);
  await setLastResult({
    state: 'failed',
    code: result.code,
    message: result.error || 'Ghép thiết bị thất bại (mã ghép sai/hết hạn/đã dùng). Tạo mã mới trên WMS rồi thử lại.',
  });
  await setBadge('!', '#b91c1c');
  return { ok: false, state: 'failed', code: result.code, pending: false, message: result.error || 'Ghép thiết bị thất bại. Tạo mã mới trên WMS rồi thử lại.' };
}

async function startPair(input) {
  const pairingCode = S.normalizePairingCode(input.pairingCode);
  if (pairingCode.length < 12) {
    return { ok: false, state: 'failed', code: 'pairing_code_invalid', message: 'Mã ghép không hợp lệ. Tạo mã mới trong WMS rồi thử lại.' };
  }
  const cfg = await saveEdgeConfig(input.edgeUrl, input.anonKey);
  if (!cfg) {
    return { ok: false, state: 'failed', code: 'edge_url_not_allowed', message: 'Địa chỉ Edge Function không thuộc allowlist của extension. Đã từ chối gửi.' };
  }
  if (!cfg.anonKey) {
    return { ok: false, state: 'failed', code: 'missing_anon_key', message: 'Chưa có cấu hình từ WMS. Hãy bấm nút ghép thiết bị trên WMS để extension nhận cấu hình.' };
  }
  const now = Date.now();
  const pending = {
    pairingCode,
    deviceName: S.sanitizeDeviceName(input.deviceName || input.accountLabel),
    createdAt: now,
    expiresAt: now + S.PENDING_TTL_MS,
    sends: 0,
  };
  await sessionSet(KEY_PENDING_PAIR, pending);
  await ensurePollAlarm();
  const outcome = await attemptPair(pending);
  return { ...outcome, version: S.VERSION, expiresAt: pending.expiresAt };
}

// ---------- san sang / heartbeat / claim ----------
async function readiness() {
  const device = await getDevice();
  const tabs = await queryNhanhTabs();
  const capture = await getCapture();
  const addReturnTabs = tabs.filter(isAddReturnTab);
  const checked = await pingNhanhTabsFast(addReturnTabs, capture.refererAppId || null);
  const responsive = checked.find((x) => x.ping && x.ping.hookReady) || null;
  const hasContentScript = checked.some((x) => Boolean(x.ping));
  return {
    paired: Boolean(device.pairedAt && device.deviceToken),
    deviceName: device.deviceName,
    pairedAt: device.pairedAt,
    hasNhanhTab: tabs.length > 0,
    hasAddReturnTab: addReturnTabs.length > 0,
    hasContentScript,
    hookReady: Boolean(responsive),
    responsiveTabId: responsive ? responsive.tab.id : null,
    hasCapturedCsrf: Boolean(capture.csrfToken),
    refererAppId: capture.refererAppId,
    // San sang that: da ghep + co tab addreturn ping duoc content/hook
    // + da bat CSRF. Tab cu mo truoc khi cap nhat extension khong tinh.
    ready: Boolean(device.pairedAt && responsive && capture.csrfToken),
  };
}

function readinessSignature(ready) {
  return JSON.stringify([
    ready.ready, ready.hasNhanhTab, ready.hasAddReturnTab,
    ready.hasContentScript, ready.hookReady, ready.hasCapturedCsrf,
    ready.refererAppId || null,
  ]);
}

async function sendHeartbeat(force) {
  const device = await getDevice();
  if (!device.pairedAt || !device.deviceToken) return { ok: false, code: 'not_paired' };
  const state = (await localGet(KEY_DEVICE_STATE)) || {};
  const ready = await readiness();
  const signature = readinessSignature(ready);
  if (!force && state.lastHeartbeatAt && state.lastReadinessSignature === signature &&
      Date.now() - state.lastHeartbeatAt < S.HEARTBEAT_MIN_INTERVAL_MS) {
    return { ok: true, skipped: true };
  }
  const result = await postEdge('deviceHeartbeat', {
    deviceToken: device.deviceToken,
    extensionVersion: S.VERSION,
    ready: ready.ready,
    hasNhanhTab: ready.hasNhanhTab,
    hasAddReturnTab: ready.hasAddReturnTab,
    hasContentScript: ready.hasContentScript,
    hookReady: ready.hookReady,
    hasCapturedCsrf: ready.hasCapturedCsrf,
    hasContentScript: ready.hasContentScript,
    hookReady: ready.hookReady,
    refererAppId: ready.refererAppId || undefined,
  });
  if (result.ok) {
    await patchDeviceState({ lastHeartbeatAt: Date.now(), lastReadinessSignature: signature, lastError: null });
    await setBadge(ready.ready ? 'OK' : '…', ready.ready ? '#047857' : '#b45309');
  } else {
    await patchDeviceState({ lastError: result.code });
  }
  return result;
}

async function submitJobResult(jobId, status, result, error) {
  const device = await getDevice();
  const payload = { jobId, status, result: result || null, error: error || null };
  const resp = await postEdge('deviceJobResult', { deviceToken: device.deviceToken, ...payload });
  if (resp.ok) {
    const pending = await localGet(KEY_PENDING_RESULT);
    if (pending && pending.jobId === jobId) await localRemove(KEY_PENDING_RESULT);
    await patchDeviceState({ lastJobId: jobId, lastJobStatus: status, lastJobAt: Date.now(), lastError: null });
  } else {
    // Giu ket qua gui lai vong sau; job tick khong chay lai nho journal.
    await localSet(KEY_PENDING_RESULT, { ...payload, at: Date.now() });
    await patchDeviceState({ lastError: resp.code });
  }
  return resp;
}

async function getJournal() {
  return (await localGet(KEY_JOB_JOURNAL)) || {};
}
async function patchJournal(jobId, entry) {
  const journal = await getJournal();
  journal[jobId] = { ...(journal[jobId] || {}), ...entry, at: Date.now() };
  const ids = Object.keys(journal).sort((a, b) => (journal[b].at || 0) - (journal[a].at || 0));
  ids.slice(20).forEach((id) => delete journal[id]);
  await localSet(KEY_JOB_JOURNAL, journal);
}

const JOB_ERROR_MESSAGES = {
  no_content_script: 'Tab Nhập hoàn kho trên PC của bạn chưa nhận extension (thường do tab mở trước khi cập nhật). Extension đã thử các tab khác, tải lại tab cũ và mở tab mới nhưng vẫn chưa liên lạc được. Đóng bớt tab Nhanh cũ, tải lại trang Nhập hoàn kho rồi thử lại.',
  no_nhanh_tab: 'Không mở được tab Nhập hoàn kho trên Nhanh trong Chrome của PC chính chủ. Mở Chrome, đăng nhập Nhanh rồi thử lại.',
  csrf_missing: 'Extension chưa bắt được mã bảo mật CSRF từ trang Nhanh. Tải lại trang Nhập hoàn kho, bắn/tra cứu một mã trên Nhanh rồi thử lại.',
  timeout: 'Trang Nhanh không phản hồi kịp. Chưa rõ Nhanh đã xử lý hay chưa; kiểm tra lịch sử trước khi thử lại.',
  no_response: 'Tab Nhanh không trả kết quả cho extension. Chưa rõ Nhanh đã xử lý hay chưa; kiểm tra lịch sử trước khi thử lại.',
  network_error: 'Không gọi được Nhanh từ tab trên PC chính chủ. Kiểm tra mạng/đăng nhập Nhanh rồi thử lại.',
  nhanh_session_expired: 'Phiên Nhanh trên PC chính chủ đã hết hạn. Đăng nhập lại Nhanh trong Chrome rồi thử lại.',
  nhanh_rejected: 'Nhanh từ chối thao tác này.',
  return_history_check_failed: 'Không đọc được lịch sử hoàn trên Nhanh nên WMS dừng an toàn, chưa tick.',
};
function jobError(code, messages, extra) {
  const clean = S.sanitizeNhanhMessages(messages || []);
  return {
    code,
    messages: clean.length ? clean : (JOB_ERROR_MESSAGES[code] ? [JOB_ERROR_MESSAGES[code]] : []),
    ...(extra || {}),
  };
}

// Thuc thi 1 job da claim. Tra {status, result, error} de submit.
async function executeJob(job) {
  const device = await getDevice();
  const verified = await S.verifyJob(job, device.deviceToken);
  if (!verified.ok) {
    return { status: 'failed', result: null, error: jobError(verified.code) };
  }
  const action = verified.action;
  const payload = S.validateJobPayload(action, job.payload);
  if (!payload) {
    return { status: 'failed', result: null, error: jobError('payload_invalid') };
  }
  await patchDeviceState({ lastJobId: verified.id, lastJobAction: action, lastJobAt: Date.now() });

  const journal = (await getJournal())[verified.id];
  if (journal && journal.phase === 'done') {
    // Da chay xong nhung ket qua chua toi Edge: gui lai ket qua cu,
    // tuyet doi khong chay lai (dac biet tick).
    return { status: journal.status, result: journal.result || null, error: journal.error || null };
  }

  if (action !== 'tick') {
    const r = await runNhanhAction(action, payload);
    if (r.kind === 'ok') return { status: 'succeeded', result: r.data, error: null };
    return {
      status: 'failed',
      result: null,
      error: jobError(r.kind === 'transport' ? r.errorCode : r.kind, r.messages, { httpStatus: r.httpStatus }),
    };
  }

  // --- tick: histories truoc (chan type 16) -> tick -> histories sau ---
  if (journal && journal.phase === 'tick-sent') {
    // Lan truoc da gui tick nhung chua co ket qua (service worker bi tat
    // giua chung): chi doc lai lich su, khong gui tick lai.
    const after = await runNhanhAction('histories', { orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId });
    const records = after.kind === 'ok' ? after.data.records : [];
    const match = after.kind === 'ok' ? S.verifyTickHistories([], records, journal.returnOrderId || null) : null;
    const outcome = match
      ? { status: 'succeeded', result: { returnOrderId: match.id || journal.returnOrderId || null, records, verifiedRecordId: match.id }, error: null }
      : { status: 'unknown', result: { records }, error: jobError('tick_result_unknown') };
    await patchJournal(verified.id, { phase: 'done', ...outcome });
    return outcome;
  }

  const before = await runNhanhAction('histories', { orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId });
  if (before.kind !== 'ok') {
    // Khong doc duoc lich su thi dung an toan, chua tick.
    return {
      status: 'failed',
      result: null,
      error: jobError('return_history_check_failed', before.messages, { cause: before.kind === 'transport' ? before.errorCode : before.kind }),
    };
  }
  const beforeRecords = before.data.records;
  const type16 = S.findType16Record(beforeRecords);
  if (type16) {
    const outcome = {
      status: 'failed',
      result: { alreadyTicked: true, records: beforeRecords.filter((r) => [16, 17].includes(Number(r.typeId))) },
      error: jobError('already_ticked_on_nhanh'),
    };
    await patchJournal(verified.id, { phase: 'done', ...outcome });
    return outcome;
  }

  // Ghi journal TRUOC khi gui tick: tu day job nay khong bao gio tick lai.
  await patchJournal(verified.id, { phase: 'tick-sent', orderId: payload.orderId });
  const tick = await runNhanhAction('tick', payload);

  async function verifyAfter(returnOrderId) {
    const after = await runNhanhAction('histories', { orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId });
    if (after.kind !== 'ok') return { match: null, records: [] };
    return { match: S.verifyTickHistories(beforeRecords, after.data.records, returnOrderId), records: after.data.records };
  }

  let outcome;
  if (tick.kind === 'ok') {
    const returnOrderId = tick.data.returnOrderId;
    await patchJournal(verified.id, { phase: 'tick-sent', returnOrderId });
    const { match, records } = await verifyAfter(returnOrderId);
    outcome = match
      ? { status: 'succeeded', result: { returnOrderId: returnOrderId || match.id, records, verifiedRecordId: match.id }, error: null }
      : { status: 'unknown', result: { returnOrderId, records }, error: jobError('verify_not_found') };
  } else if (tick.kind === 'business_error' || tick.kind === 'session_expired') {
    // Nhanh tu choi ro rang / phien het han: chua ghi tick.
    outcome = {
      status: 'failed',
      result: null,
      error: jobError(tick.kind === 'session_expired' ? 'nhanh_session_expired' : 'nhanh_rejected', tick.messages, { httpStatus: tick.httpStatus }),
    };
  } else {
    // Timeout/mat mang/HTTP loi sau khi da gui: chua ro Nhanh da ghi
    // chua -> doc lai lich su, thay ban ghi moi thi succeeded, con lai
    // unknown (khong tu gui lai).
    const { match, records } = await verifyAfter(null);
    outcome = match
      ? { status: 'succeeded', result: { returnOrderId: match.id, records, verifiedRecordId: match.id }, error: null }
      : { status: 'unknown', result: { records }, error: jobError('tick_result_unknown', tick.messages, { cause: tick.kind === 'transport' ? tick.errorCode : tick.kind }) };
  }
  await patchJournal(verified.id, { phase: 'done', ...outcome });
  return outcome;
}

function extractClaimedJob(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.job && typeof data.job === 'object') return data.job;
  if (Array.isArray(data.jobs) && data.jobs.length) return data.jobs[0];
  if (data.id && data.action) return data;
  return null;
}

// Mot vong poll: thu lai pair dang cho -> gui pendingResult -> heartbeat
// -> claim + chay toi da MAX_JOBS_PER_CYCLE job.
async function runCycle(opts) {
  if (cycleInFlight) {
    cycleQueued = true;
    if (opts && opts.urgent) cycleQueuedUrgent = true;
    return { ok: true, queued: true };
  }
  cycleInFlight = true;
  try {
    const pendingPair = await getPendingPair();
    if (pendingPair) {
      const outcome = await attemptPair(pendingPair);
      if (!outcome.ok) return outcome;
    }
    const device = await getDevice();
    if (!device.pairedAt || !device.deviceToken) return { ok: false, code: 'not_paired' };

    const pendingResult = await localGet(KEY_PENDING_RESULT);
    if (pendingResult && pendingResult.jobId) {
      const resp = await submitJobResult(pendingResult.jobId, pendingResult.status, pendingResult.result, pendingResult.error);
      if (!resp.ok) return { ok: false, code: resp.code };
    }

    // Wake tu WMS khi tao job: claim ngay, heartbeat de sau job de khong
    // cong them thoi gian ping tab + Edge truoc khi chay viec.
    if (!(opts && opts.urgent)) {
      await sendHeartbeat(Boolean(opts && opts.forceHeartbeat));
    }

    let ran = 0;
    while (ran < S.MAX_JOBS_PER_CYCLE) {
      const claim = await postEdge('deviceClaim', { deviceToken: device.deviceToken });
      await patchDeviceState({ lastClaimAt: Date.now(), lastError: claim.ok ? null : claim.code });
      if (!claim.ok) return { ok: false, code: claim.code, ran };
      const job = extractClaimedJob(claim.data);
      if (!job) break;
      ran += 1;
      let outcome;
      try {
        outcome = await executeJob(job);
      } catch (e) {
        outcome = { status: job.action === 'tick' ? 'unknown' : 'failed', result: null, error: jobError('extension_internal_error') };
      }
      const jobId = String(job.id == null ? '' : job.id);
      if (jobId) {
        const resp = await submitJobResult(jobId, outcome.status, outcome.result, outcome.error);
        if (!resp.ok) break; // pendingResult se gui lai vong sau
      }
    }
    if (opts && opts.urgent) sendHeartbeat(false).catch(() => {});
    return { ok: true, ran };
  } finally {
    cycleInFlight = false;
    if (cycleQueued) {
      const urgent = cycleQueuedUrgent;
      cycleQueued = false;
      cycleQueuedUrgent = false;
      runCycle({ forceHeartbeat: true, urgent }).catch(() => {});
    }
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name !== ALARM_POLL) return;
  runCycle({}).catch(() => {});
});
if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    ensurePollAlarm().catch(() => {});
    runCycle({ forceHeartbeat: true }).catch(() => {});
  });
}
if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    ensurePollAlarm().catch(() => {});
  });
}
ensurePollAlarm().catch(() => {});

// ---------- trang thai tra WMS/popup (khong token/CSRF/cookie) ----------
async function buildStateResponse(extra) {
  const ready = await readiness();
  const last = await sessionGet(KEY_LAST_RESULT);
  const pendingPair = await getPendingPair();
  const deviceState = (await localGet(KEY_DEVICE_STATE)) || {};
  const capture = await getCapture();
  const cfg = await getEdgeConfig();
  return {
    ok: true,
    version: S.VERSION,
    paired: ready.paired,
    ready: ready.ready,
    deviceName: ready.deviceName,
    pairedAt: ready.pairedAt,
    hasNhanhTab: ready.hasNhanhTab,
    hasAddReturnTab: ready.hasAddReturnTab,
    hasContentScript: ready.hasContentScript,
    hookReady: ready.hookReady,
    hasCapturedCsrf: ready.hasCapturedCsrf,
    capturedCsrfAt: capture.csrfAt,
    capturedCsrfSource: capture.csrfSource,
    hasAppVersion: Boolean(capture.appVersion),
    appVersion: capture.appVersion,
    refererAppId: ready.refererAppId,
    refererAppIdSource: capture.refererAppIdSource,
    pendingPair: Boolean(pendingPair),
    pendingPairExpiresAt: pendingPair ? pendingPair.expiresAt : null,
    // Tuong thich WMS cu: pending/pendingLogin khi dang cho ghep.
    pending: Boolean(pendingPair),
    pendingLogin: Boolean(pendingPair),
    state: last ? last.state : ready.paired ? 'paired' : null,
    code: last ? last.code : null,
    message: last ? last.message : null,
    lastResult: last || null,
    lastHeartbeatAt: deviceState.lastHeartbeatAt || null,
    lastClaimAt: deviceState.lastClaimAt || null,
    lastJobAt: deviceState.lastJobAt || null,
    lastJobId: deviceState.lastJobId || null,
    lastJobAction: deviceState.lastJobAction || null,
    lastJobStatus: deviceState.lastJobStatus || null,
    lastError: deviceState.lastError || null,
    hasRuntimeConfig: Boolean(cfg.anonKey),
    diagnostics: await getDiagnostics(),
    ...(extra || {}),
  };
}

// ---------- message tu WMS (externally_connectable) ----------
function isFromWms(sender) {
  const origin = sender && sender.origin
    ? sender.origin
    : (() => {
        try { return new URL(sender.url).origin; } catch (e) { return null; }
      })();
  return origin === S.WMS_ORIGIN;
}

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  if (!isFromWms(sender)) {
    sendResponse({ ok: false, code: 'origin_not_allowed' });
    return false;
  }
  const type = message && message.type;
  if (type === 'PING' || type === 'WMS_NHANH_PING') {
    buildStateResponse()
      .then((state) => sendResponse({
        ok: true, version: S.VERSION, paired: state.paired, ready: state.ready,
        hasCapturedCsrf: state.hasCapturedCsrf, refererAppId: state.refererAppId,
      }))
      .catch(() => sendResponse({ ok: true, version: S.VERSION }));
    return true;
  }
  if (type === 'STATUS' || type === 'WMS_NHANH_STATUS') {
    buildStateResponse().then(sendResponse).catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  if (type === 'WMS_PAIR_NHANH_DEVICE' || type === 'WMS_NHANH_PAIR' || type === 'LINK' || type === 'WMS_LINK_NHANH') {
    startPair({
      pairingCode: message.pairingCode,
      edgeUrl: message.edgeUrl,
      anonKey: message.anonKey,
      deviceName: message.deviceName,
      accountLabel: message.accountLabel,
    })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, state: 'failed', code: 'internal_error', message: 'Extension gặp lỗi nội bộ khi ghép thiết bị. Thử lại sau.' }));
    return true;
  }
  if (type === 'WMS_NHANH_WAKE') {
    (async () => {
      const cfg = await saveEdgeConfig(message.edgeUrl, message.anonKey);
      if (!cfg) {
        sendResponse({ ok: false, code: 'edge_url_not_allowed', message: 'Địa chỉ Edge Function không thuộc allowlist của extension.' });
        return;
      }
      await ensurePollAlarm();
      const cycle = await runCycle({ forceHeartbeat: true, urgent: true });
      sendResponse(await buildStateResponse({ cycle }));
    })().catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  sendResponse({ ok: false, code: 'unknown_message' });
  return false;
});

// ---------- message noi bo tu popup + content script Nhanh ----------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const type = message && message.type;

  if (type === 'PAGE_HOOK_READY' || type === 'PAGE_CAPTURE' || type === 'PAGE_LOOKUP_RESULT') {
    const senderUrl = (sender.tab && sender.tab.url) || sender.url || '';
    if (!sender.tab || !S.isNhanhUrl(senderUrl)) return false;
    const at = Date.now();
    const senderAppId = S.refererAppIdFromUrl(senderUrl);
    const messageAppId = S.validRefererAppId(message.refererAppId);
    const refererAppId = senderAppId || messageAppId;
    const refererAppIdSource = senderAppId
      ? 'tab'
      : S.validRefererAppIdSource(message.refererAppIdSource) || (messageAppId ? 'content-script' : null);
    if (type === 'PAGE_HOOK_READY') {
      noteDiagnostics(
        (diag) => S.recordPageHookDiag(diag, {
          at, kind: 'ready', counters: message.counters,
          hasJquery: message.hasJquery === true, hasAxios: message.hasAxios === true,
          refererAppId, refererAppIdSource,
        }),
        true
      );
      if (refererAppId) handleCapture({ refererAppId, refererAppIdSource }, 'page-hook-ready');
      sendHeartbeat(false).catch(() => {});
    } else if (type === 'PAGE_CAPTURE') {
      const found = S.sanitizeCapture({ ...message, refererAppId, refererAppIdSource });
      const via = message.via === 'xhr' ? 'xhr' : 'fetch';
      noteDiagnostics(
        (diag) => S.recordPageHookDiag(diag, {
          at, kind: 'capture', via, path: message.path, counters: message.counters,
          hasJquery: message.hasJquery === true, hasAxios: message.hasAxios === true,
          hasCsrf: Boolean(found && found.csrfToken), refererAppId, refererAppIdSource,
        }),
        Boolean(found && found.csrfToken)
      );
      if (found) handleCapture(found, 'page-hook-' + via);
    } else {
      noteDiagnostics(
        (diag) => S.recordPageHookDiag(
          S.recordAutoLookupDiag(diag, {
            at, mechanism: message.mechanism, result: message.result, httpStatus: message.httpStatus,
          }),
          {
            at, kind: 'lookup-result', counters: message.counters,
            hasJquery: message.hasJquery === true, hasAxios: message.hasAxios === true,
            refererAppId, refererAppIdSource,
          }
        ),
        true
      );
    }
    return false;
  }

  if (type === 'POPUP_RELOAD_NHANH') {
    (async () => {
      const tabs = await queryNhanhTabs();
      const target =
        tabs.find((t) => t.active && isAddReturnTab(t)) ||
        tabs.find(isAddReturnTab) ||
        tabs.find((t) => t.active) ||
        tabs[0];
      if (target && typeof target.id === 'number') {
        await chrome.tabs.reload(target.id, { bypassCache: true });
        await chrome.tabs.update(target.id, { active: true });
        if (typeof target.windowId === 'number') await chrome.windows.update(target.windowId, { focused: true });
        sendResponse({ ok: true, reloaded: true });
        return;
      }
      await ensureNhanhTab(null, true);
      sendResponse({ ok: true, reloaded: false, opened: true });
    })().catch(() => sendResponse({ ok: false, code: 'reload_nhanh_failed' }));
    return true;
  }

  if (type === 'POPUP_RETRY') {
    (async () => {
      await ensurePollAlarm();
      const cycle = await runCycle({ forceHeartbeat: true, urgent: true });
      sendResponse(await buildStateResponse({ cycle }));
    })().catch(() => sendResponse({ ok: false, code: 'internal_error', message: 'Extension gặp lỗi nội bộ khi thử lại.' }));
    return true;
  }

  if (type === 'POPUP_PAIR') {
    (async () => {
      const cfg = await getEdgeConfig();
      const outcome = await startPair({
        pairingCode: message.pairingCode,
        edgeUrl: cfg.edgeUrl,
        anonKey: cfg.anonKey,
        deviceName: message.deviceName,
      });
      sendResponse(outcome);
    })().catch(() => sendResponse({ ok: false, state: 'failed', code: 'internal_error', message: 'Extension gặp lỗi nội bộ khi ghép thiết bị.' }));
    return true;
  }

  if (type === 'POPUP_STATE') {
    buildStateResponse().then(sendResponse).catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  return false;
});

// Tab Nhanh load xong: cap nhat appId kenh tu URL addreturn.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo || changeInfo.status !== 'complete') return;
  const url = (tab && tab.url) || '';
  if (!S.isNhanhUrl(url)) return;
  const appId = S.refererAppIdFromUrl(url);
  if (appId && url.includes('/ecommerce/manage/addreturn')) {
    handleCapture({ refererAppId: appId, refererAppIdSource: 'tab' }, 'tab-updated');
  }
  sendHeartbeat(false).catch(() => {});
});
if (chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener(() => { sendHeartbeat(false).catch(() => {}); });
}
if (chrome.tabs.onActivated) {
  chrome.tabs.onActivated.addListener(() => { sendHeartbeat(false).catch(() => {}); });
}
