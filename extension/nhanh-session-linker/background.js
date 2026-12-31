// WMS - Nhanh link — background service worker (MV3, v0.5.4).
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
//     deviceClaim     {deviceToken, limit<=5}  -> {ok, jobs:[...], job}
//                                                (tuong thich job don cu:
//                                                Edge cu tra {job} van chay)
//     deviceHeartbeat {deviceToken, extensionVersion, ready, hasNhanhTab,
//                      hasCapturedCsrf, refererAppId}
//     deviceJobResult {deviceToken, jobId, status:'succeeded'|'failed'|'unknown',
//                      result, error}
//   Job: {id, action, payload, payloadHash, signature, expiresAt};
//   verify HMAC-SHA256(deviceToken, "id|action|payloadHash|expiresAt") hex
//   + payloadHash = sha256 JSON chuan hoa cua payload + con han +
//   allowlist loadhandovers/lookup/histories/tick/inspect (verifyJob).
//   Lookup/inspect suggestType nhan 2 enum that + sentinel noi bo
//   'ecomOrderId' (v0.5.0): background chi cho sentinel di qua
//   validateJobPayload vao tab, page-hook doc option that cua select
//   loai ma tren trang addreturn de thay enum that truoc khi gui
//   Nhanh; khong thay option thi fail ecom_suggest_type_not_found.
//   inspect = lookup+histories song song trong 1 job/1 submit. Tick tai
//   dung beforeRecords khi histories tuoi <=10s; verify sau tick giu.
//   Tick ok co ma hoan ro: bao progress ticked_unverified len Edge + tab
//   WMS ngay, verify histories chay tiep o nen roi moi submit ket qua cuoi.
//   loadhandovers loi quyen: circuit-breaker 1 lan/phien Chrome/appId.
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
// page-hook MAIN world relay qua content script; luu theo appId kenh
// (map), job chi dung ban bat dung appId cua tab/job. Chua co CSRF khi
// chay job thi kich hoat tra cuu chi doc loadhandovers de bat bo sung
// nhung KHONG cho: job chay ngay bang co che trang (jQuery > axios >
// fetch+CSRF trong page-hook), cuoi cung bao csrf_missing.
// Claim 1 lan toi da 5 job: job doc chay song song, tick tuan tu sau,
// submit song song. Submit thanh cong thi bao cac tab WMS qua
// wms-content.js (WMS_NHANH_JOB_DONE) de FE khoi poll.
importScripts('config.js', 'shared.js');

const S = globalThis.WMS_LINKER_SHARED;
const DEFAULT_CFG = globalThis.WMS_LINKER_CONFIG || {};

const KEY_DEVICE = 'nhanhDevice'; // local: {deviceToken, deviceName, pairedAt}
const KEY_EDGE_CFG = 'edgeConfig'; // local: {edgeUrl, anonKey, savedAt}
const KEY_DEVICE_STATE = 'deviceState'; // local: moc heartbeat/claim/job gan nhat
const KEY_PENDING_RESULT = 'pendingJobResult'; // local: ket qua chua gui duoc Edge (tuong thich cu)
const KEY_PENDING_RESULTS = 'pendingJobResults'; // local: danh sach ket qua chua gui duoc Edge (batch)
const KEY_JOB_JOURNAL = 'jobJournal'; // local: {jobId: {phase, status, result, error, at}}
const KEY_PENDING_PAIR = 'pendingPair'; // session: ma ghep dang cho thu lai
const KEY_LAST_RESULT = 'lastResult'; // session: ket qua ghep gan nhat
const KEY_CAPTURE = 'capturedHeaders'; // session: CSRF/App-Version/appId da bat
const KEY_DIAG = 'diagnostics'; // session: metadata chan doan
const KEY_TAB_REPAIR = 'tabRepairAttempts'; // session: {tabId: at} chong reload lap
const KEY_MANAGED_TABS = 'managedNhanhTabs'; // session: {appId: [{tabId,createdAt}]} tab extension tu tao
const KEY_READY_KICK = 'readyKickAttempts'; // session: {appId|'any': at} chong mo/reload tab lap khi chua dang nhap
const KEY_READY_BOOTSTRAP_TAB = 'readyBootstrapTab';
const KEY_PREWARM_ATTEMPTS = 'prewarmAttempts'; // session: {appId: at}
const KEY_ACTIVE_RETURNS_TAB = 'activeReturnsTab'; // session: chi hoat dong khi tab Xu ly don hoan da bam Ghep PC con mo
const KEY_MANUAL_ENABLED = 'manualEnabled'; // local: nut bat/tat chu dong trong popup, mac dinh bat
const KEY_HANDOVERS_BREAKER = 'handoversPermissionBreaker'; // session: {appId|'any': {at}} // session: tab addreturn khong ro appId do extension mo
const ALARM_POLL = 'nhanh-device-poll';
const EDGE_TIMEOUT_MS = 15000;
const CONTENT_PING_TIMEOUT_MS = 800;
const TAB_READY_WAIT_MS = 15000;

let cycleInFlight = false;
let cycleQueued = false;
let cycleQueuedUrgent = false;
let cycleQueuedReconnect = false;
let reconnectInFlight = null;
let lastReconnectStartedAt = 0;
let pendingExtensionReload = false;
let captureRecordCache = null;
let captureRecordCacheAt = 0;
const responsiveTabCache = new Map(); // appId|'any' -> {tabId,url,appId,at}
const lastAutoLookupAtByAppId = {}; // appId|'unknown' -> moc kich hoat bat CSRF gan nhat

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

function isProcessReturnsUrl(value) {
  try {
    const url = new URL(value || '');
    return url.origin === S.WMS_ORIGIN && ['/process-returns', '/ban-hang-hoan', '/xu-ly-don-hoan'].includes(url.pathname.replace(/\/+$/, ''));
  } catch (e) { return false; }
}
async function activateFromReturnsTab(sender) {
  const tabId = sender && sender.tab && sender.tab.id;
  const url = (sender && sender.tab && sender.tab.url) || (sender && sender.url) || '';
  if (typeof tabId !== 'number' || !isProcessReturnsUrl(url)) return false;
  await sessionSet(KEY_ACTIVE_RETURNS_TAB, { tabId, at: Date.now() });
  // Bam Ghep PC la hanh dong chu dong: bat lai neu truoc do nguoi dung tat tay.
  await localSet(KEY_MANUAL_ENABLED, true);
  manualEnabledCache = { at: Date.now(), value: true };
  activeCheckCache = { at: Date.now(), value: true };
  return true;
}
let activeCheckCache = { at: 0, value: false };
let manualEnabledCache = { at: 0, value: true };
async function isManualEnabled() {
  if (Date.now() - manualEnabledCache.at < 1000) return manualEnabledCache.value;
  const stored = await localGet(KEY_MANUAL_ENABLED);
  const value = stored !== false;
  manualEnabledCache = { at: Date.now(), value };
  return value;
}
async function isReturnsTabActive() {
  try {
    const active = await sessionGet(KEY_ACTIVE_RETURNS_TAB);
    if (active && typeof active.tabId === 'number') {
      const tab = await chrome.tabs.get(active.tabId);
      const value = Boolean(tab && isProcessReturnsUrl(tab.url));
      if (!value) await sessionRemove(KEY_ACTIVE_RETURNS_TAB);
      return value;
    }
  } catch (e) { /* tab da dong */ }
  return false;
}
async function isExtensionActive() {
  if (Date.now() - activeCheckCache.at < 1000) return activeCheckCache.value;
  const value = (await isManualEnabled()) && (await isReturnsTabActive());
  activeCheckCache = { at: Date.now(), value };
  return value;
}
let pendingCloseManagedTabs = false;
async function setManualEnabled(enabled) {
  const value = enabled !== false;
  await localSet(KEY_MANUAL_ENABLED, value);
  manualEnabledCache = { at: Date.now(), value };
  activeCheckCache = { at: 0, value: false };
  if (!value) {
    await setBadge('OFF', '#64748b');
    // Tat: dong nhom tab WMS - Nhanh. Giua job thi khong kill ngang:
    // job da claim chay not + gui ket qua, runCycle xong moi dong tab.
    if (cycleInFlight) pendingCloseManagedTabs = true;
    else closeManagedTabGroup().catch(() => {});
  } else {
    pendingCloseManagedTabs = false;
    if (!cycleInFlight) await setBadge('', null);
    // Bat: tab Nhanh co san thi reload, kenh nao chua co thi mo luon,
    // xong moi reconnect/prewarm de bat CSRF moi cho nhanh.
    refreshChannelTabsOnManualOn()
      .then(() => reconnectNow('manual-on', { force: true, forceReady: true }))
      .catch(() => {});
  }
  return value;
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

let deviceStateChain = Promise.resolve();
function patchDeviceState(patch) {
  const run = deviceStateChain.then(async () => {
    const current = (await localGet(KEY_DEVICE_STATE)) || {};
    const next = { ...current, ...patch };
    await localSet(KEY_DEVICE_STATE, next);
    return next;
  });
  deviceStateChain = run.catch(() => {});
  return run;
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
function captureBucketKey(appId) {
  const valid = S.validRefererAppId(appId);
  return valid ? String(valid) : 'unknown';
}

// Ban ghi cu (phang, 1 CSRF chung) duoc nang cap thanh map theo appId:
// CSRF bat o kenh nao chi dung cho job/tab dung kenh do, khong tron kenh.
function normalizeCaptureRecord(rec) {
  if (!rec || typeof rec !== 'object') return { byAppId: {} };
  if (rec.byAppId && typeof rec.byAppId === 'object') return rec;
  const byAppId = {};
  if (rec.csrfToken || rec.appVersion) {
    byAppId[captureBucketKey(rec.refererAppId)] = {
      csrfToken: rec.csrfToken || null, csrfAt: rec.csrfAt || null,
      csrfSource: rec.csrfSource || null,
      appVersion: rec.appVersion || null, appVersionAt: rec.appVersionAt || null,
    };
  }
  return { ...rec, byAppId };
}

// getCapture(appId): chi ban bat dung appId do. getCapture() khong appId:
// ban bat moi nhat (cho readiness/heartbeat/status). opts.allowLatest=false
// (khi chay job ma ca job lan tab deu khong ro kenh): chi bucket 'unknown',
// khong muon CSRF cua kenh khac.
async function loadCaptureRecord() {
  if (captureRecordCache && Date.now() - captureRecordCacheAt < S.CAPTURE_RECORD_CACHE_MS) {
    return captureRecordCache;
  }
  captureRecordCache = normalizeCaptureRecord(await sessionGet(KEY_CAPTURE));
  captureRecordCacheAt = Date.now();
  return captureRecordCache;
}

function captureFromRecord(rec, appId, opts = {}) {
  const now = Date.now();
  const validAppId = S.validRefererAppId(appId);
  let bucket = null;
  let bucketAppId = null;
  if (validAppId) {
    bucket = rec.byAppId[String(validAppId)] || null;
    bucketAppId = validAppId;
  } else if (opts.allowLatest === false) {
    bucket = rec.byAppId.unknown || null;
  } else {
    const freshCsrf = (b) => Boolean(b.csrfToken && b.csrfAt && now - b.csrfAt <= S.CAPTURE_TTL_MS);
    const entries = Object.entries(rec.byAppId)
      .filter(([, b]) => b && (b.csrfToken || b.appVersion))
      .sort((a, b) =>
        (freshCsrf(b[1]) ? 1 : 0) - (freshCsrf(a[1]) ? 1 : 0) ||
        Math.max(b[1].csrfAt || 0, b[1].appVersionAt || 0) -
          Math.max(a[1].csrfAt || 0, a[1].appVersionAt || 0));
    if (entries.length) {
      bucket = entries[0][1];
      bucketAppId = S.validRefererAppId(entries[0][0]);
    }
  }
  const b = bucket || {};
  const csrfFresh = b.csrfToken && b.csrfAt && now - b.csrfAt <= S.CAPTURE_TTL_MS;
  const appFresh = b.appVersion && b.appVersionAt && now - b.appVersionAt <= S.CAPTURE_TTL_MS;
  const recAppId = S.validRefererAppId(rec.refererAppId);
  const recAppFresh = recAppId && rec.refererAppIdAt && now - rec.refererAppIdAt <= S.CAPTURE_TTL_MS;
  const refererAppId = validAppId || bucketAppId || (recAppFresh ? recAppId : null);
  return {
    csrfToken: csrfFresh ? b.csrfToken : null,
    csrfAt: csrfFresh ? b.csrfAt : null,
    csrfSource: csrfFresh ? b.csrfSource || null : null,
    appVersion: appFresh ? b.appVersion : null,
    appVersionAt: appFresh ? b.appVersionAt : null,
    refererAppId,
    refererAppIdAt: refererAppId && refererAppId === recAppId && recAppFresh ? rec.refererAppIdAt : null,
    refererAppIdSource: refererAppId && refererAppId === recAppId && recAppFresh
      ? S.validRefererAppIdSource(rec.refererAppIdSource) : null,
    captureAppId: bucketAppId,
  };
}

async function getCapture(appId, opts = {}) {
  return captureFromRecord(await loadCaptureRecord(), appId, opts);
}

let captureChain = Promise.resolve();
function handleCapture(found, source) {
  if (!found) return Promise.resolve();
  return isExtensionActive().then((active) => active ? handleCaptureActive(found, source) : null);
}
function handleCaptureActive(found, source) {
  captureChain = captureChain
    .then(async () => {
      const rec = await loadCaptureRecord();
      // Bo truong phang cu sau khi da nang cap len map.
      delete rec.csrfToken; delete rec.csrfAt; delete rec.csrfSource;
      delete rec.appVersion; delete rec.appVersionAt;
      const now = Date.now();
      let changed = false;
      const refererAppId = S.validRefererAppId(found.refererAppId);
      const refererAppIdSource = refererAppId ? S.validRefererAppIdSource(found.refererAppIdSource) : null;
      const key = captureBucketKey(refererAppId);
      const bucket = rec.byAppId[key] || (rec.byAppId[key] = {});
      if (found.csrfToken && (bucket.csrfToken !== found.csrfToken || now - (bucket.csrfAt || 0) > 60000)) {
        bucket.csrfToken = found.csrfToken;
        bucket.csrfAt = now;
        bucket.csrfSource = source;
        changed = true;
      }
      if (found.appVersion && (bucket.appVersion !== found.appVersion || now - (bucket.appVersionAt || 0) > 60000)) {
        bucket.appVersion = found.appVersion;
        bucket.appVersionAt = now;
        changed = true;
      }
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
      captureRecordCache = rec;
      captureRecordCacheAt = Date.now();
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
    isExtensionActive().then((active) => { if (active) onWebRequestHeadersActive(eventName, details); }).catch(() => {});
  };
}
function onWebRequestHeadersActive(eventName, details) {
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
function sortNhanhTabs(tabs, appId, managedTabIds) {
  const managed = managedTabIds instanceof Set ? managedTabIds : new Set(managedTabIds || []);
  const score = (tab) => {
    const add = isAddReturnTab(tab);
    const exact = appId && S.refererAppIdFromUrl(tab.url) === appId;
    return (exact ? 0 : add ? 10 : 20) + (tab.active ? 0 : 2) + (managed.has(tab.id) ? 0 : 1);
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

function rememberResponsiveTab(tab) {
  if (!tab || typeof tab.id !== 'number' || !isAddReturnTab(tab)) return;
  const appId = S.refererAppIdFromUrl(tab.url);
  const entry = { tabId: tab.id, url: tab.url, appId, at: Date.now() };
  responsiveTabCache.set(appId ? String(appId) : 'any', entry);
  responsiveTabCache.set('any', entry);
}
function forgetResponsiveTab(tabId) {
  for (const [key, entry] of responsiveTabCache.entries()) {
    if (entry.tabId === tabId) responsiveTabCache.delete(key);
  }
}
function cachedResponsiveTab(tabs, appId) {
  const validAppId = S.validRefererAppId(appId);
  const entry = responsiveTabCache.get(validAppId ? String(validAppId) : 'any');
  if (!entry || Date.now() - entry.at > S.RESPONSIVE_TAB_CACHE_MS) return null;
  const tab = (tabs || []).find((t) => t.id === entry.tabId);
  if (!tab || tab.url !== entry.url || tab.status !== 'complete' || tab.discarded || tab.frozen) {
    forgetResponsiveTab(entry.tabId);
    return null;
  }
  if (validAppId && S.refererAppIdFromUrl(tab.url) !== validAppId) return null;
  return { tab, ping: { tab, hookReady: true, cached: true } };
}

async function pingNhanhTabs(tabs, appId, managedTabIds) {
  const candidates = sortNhanhTabs(tabs, appId, managedTabIds);
  const pings = await Promise.all(candidates.map((tab) => pingContentScript(tab)));
  return candidates.map((tab, i) => ({ tab, ping: pings[i] }));
}

// Ping song song nhung khong cho tab cu het timeout neu da co tab khac
// phan hoi: cho tab uu tien cao nhat them 200ms, sau do lay tab phan hoi
// tot nhat da thay. Tranh moi job cham 1,2s vi mot tab Nhanh cu.
async function pingNhanhTabsFast(tabs, appId, managedTabIds) {
  const candidates = sortNhanhTabs(tabs, appId, managedTabIds);
  if (!candidates.length) return [];
  const results = candidates.map((tab) => ({ tab, ping: undefined }));
  let settled = 0;
  let notify;
  const changed = new Promise((resolve) => { notify = resolve; });
  candidates.forEach((tab, i) => {
    pingContentScript(tab).then((ping) => {
      if (ping && ping.hookReady) rememberResponsiveTab(tab);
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
      await Promise.race([changed, sleep(100)]);
      break;
    }
    await Promise.race([changed, sleep(100)]);
  }
  return results.map((x) => ({ tab: x.tab, ping: x.ping || null }));
}

// Tab do extension tu tao, luu session de service worker khoi dong lai
// van biet tab nao duoc phep dong khi trung. Tab nguoi dung tu mo khong
// bao gio bi dong.
async function getManagedTabs() {
  const raw = (await sessionGet(KEY_MANAGED_TABS)) || {};
  const out = {};
  for (const [appId, rows] of Object.entries(raw)) {
    if (!S.validRefererAppId(Number(appId)) || !Array.isArray(rows)) continue;
    out[appId] = rows.filter((r) => r && typeof r.tabId === 'number');
  }
  return out;
}
async function managedTabIdSet() {
  const managed = await getManagedTabs();
  return new Set(Object.values(managed).flat().map((r) => r.tabId));
}
let managedTabsChain = Promise.resolve();
function mutateManagedTabs(mutator) {
  const run = managedTabsChain.then(async () => {
    const managed = await getManagedTabs();
    const result = await mutator(managed);
    await sessionSet(KEY_MANAGED_TABS, managed);
    return result;
  });
  managedTabsChain = run.catch(() => {});
  return run;
}
async function registerManagedTab(appId, tabId) {
  if (!appId || typeof tabId !== 'number') return;
  await mutateManagedTabs((managed) => {
    const key = String(appId);
    managed[key] = [...(managed[key] || []).filter((r) => r.tabId !== tabId),
      { tabId, createdAt: Date.now() }];
  });
}
let groupManagedTabsChain = Promise.resolve();
function groupManagedTabs() {
  const run = groupManagedTabsChain.then(async () => {
    if (!chrome.tabs?.group || !chrome.tabGroups?.update) return;
    const [managed, tabs] = await Promise.all([getManagedTabs(), queryNhanhTabs()]);
    const managedIds = new Set(Object.values(managed).flat().map((r) => r.tabId));
    const byWindow = new Map();
    for (const tab of tabs) {
      if (!managedIds.has(tab.id) || typeof tab.windowId !== 'number') continue;
      if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
      byWindow.get(tab.windowId).push(tab);
    }
    for (const rows of byWindow.values()) {
      try {
        const groupId = await chrome.tabs.group({ tabIds: rows.map((t) => t.id) });
        await chrome.tabGroups.update(groupId, {
          title: 'WMS - Nhanh',
          color: 'green',
          collapsed: !rows.some((t) => t.active),
        });
      } catch (e) { /* tab vua dong/cua so khong ho tro group */ }
    }
  });
  groupManagedTabsChain = run.catch(() => {});
  return run;
}
// Tat extension: dong toan bo nhom tab "WMS - Nhanh" (tab extension
// quan ly + tab nam trong nhom do). Tab Nhanh nguoi dung tu mo ngoai
// nhom khong bi dong.
async function closeManagedTabGroup() {
  const [tabs, managed] = await Promise.all([queryNhanhTabs(), getManagedTabs()]);
  const ids = new Set(Object.values(managed).flat().map((r) => r.tabId));
  if (chrome.tabGroups?.query) {
    try {
      const groups = await chrome.tabGroups.query({ title: 'WMS - Nhanh' });
      const groupIds = new Set((groups || []).map((g) => g.id));
      for (const tab of tabs) if (groupIds.has(tab.groupId)) ids.add(tab.id);
    } catch (e) { /* khong ho tro query nhom */ }
  }
  const alive = tabs.filter((t) => ids.has(t.id)).map((t) => t.id);
  for (const tabId of alive) forgetResponsiveTab(tabId);
  await Promise.all(alive.map((tabId) =>
    chrome.tabs.remove(tabId).catch(() => { /* tab vua dong */ })));
  await sessionSet(KEY_MANAGED_TABS, {});
  return alive.length;
}

// Bat extension: moi kenh co tab addreturn san thi reload chinh tab do
// (uu tien tab extension quan ly), chua co thi mo tab nen moi. Ca 3
// kenh song song, xong gom nhom + prewarm bat CSRF.
async function refreshChannelTabsOnManualOn() {
  const [tabs, managed] = await Promise.all([queryNhanhTabs(), getManagedTabs()]);
  const managedIds = new Set(Object.values(managed).flat().map((r) => r.tabId));
  await Promise.allSettled(S.CHANNEL_APP_IDS.map(async (appId) => {
    const candidates = tabs.filter((t) =>
      isAddReturnTab(t) && S.refererAppIdFromUrl(t.url) === appId);
    const existing = candidates.find((t) => managedIds.has(t.id))
      || candidates.find((t) => t.active) || candidates[0];
    if (existing) {
      await registerManagedTab(appId, existing.id);
      forgetResponsiveTab(existing.id);
      await chrome.tabs.reload(existing.id, { bypassCache: true });
      await waitForResponsiveTab(existing.id, appId);
    } else {
      await openAddReturnTab(appId);
    }
  }));
  await groupManagedTabs().catch(() => {});
  // Khong cho prewarm/CSRF o day: reconnectNow chay prewarm song song
  // voi claim de bat lai la nhan job ngay.
}

async function forgetManagedTab(tabId) {
  await mutateManagedTabs((managed) => {
    for (const key of Object.keys(managed)) {
      managed[key] = managed[key].filter((r) => r.tabId !== tabId);
    }
  });
}
// Moi kenh chi giu mot tab extension tao. keepByAppId: {appId: tabId} tab
// dang dung; khong co thi giu tab active/moi nhat, dong cac tab thua.
function pruneManagedTabs(tabs, keepByAppId = {}) {
  return mutateManagedTabs((managed) => pruneManagedTabsInner(tabs, keepByAppId, managed));
}
async function pruneManagedTabsInner(tabs, keepByAppId = {}, managed) {
  const byId = new Map((tabs || []).map((t) => [t.id, t]));
  let changed = false;
  for (const [appId, rows] of Object.entries(managed)) {
    const alive = rows.filter((r) => byId.has(r.tabId));
    if (alive.length !== rows.length) changed = true;
    if (alive.length <= 1 && !keepByAppId[appId]) { managed[appId] = alive; continue; }
    const keepId = keepByAppId[appId]
      || (alive.find((r) => byId.get(r.tabId)?.active) || alive[alive.length - 1])?.tabId;
    const excess = alive.filter((r) => r.tabId !== keepId);
    for (const row of excess) {
      try { await chrome.tabs.remove(row.tabId); } catch (e) { /* tab vua dong */ }
    }
    if (excess.length) changed = true;
    managed[appId] = alive.filter((r) => r.tabId === keepId);
  }
  void changed;
  return managed;
}

async function waitForResponsiveTab(tabId, appId) {
  const startedAt = Date.now();
  let firstCompleteAt = null;
  while (Date.now() - startedAt < TAB_READY_WAIT_MS ||
      (firstCompleteAt && Date.now() - firstCompleteAt < 3000 && Date.now() - startedAt < TAB_READY_WAIT_MS + 5000)) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return null;
    if (tab.status === 'complete') {
      if (!firstCompleteAt) firstCompleteAt = Date.now();
      const ping = await pingContentScript(tab);
      if (ping && ping.hookReady) return ping;
      // Content/page-hook chay document_start: trang da complete ma 3s
      // van khong ping duoc thi tab cu/thieu hook, bo som de mo tab moi
      // thay vi cho du 15s chan job.
      if (Date.now() - firstCompleteAt >= 3000) return null;
    }
    await sleep(Date.now() - startedAt < 2000 ? 100 : 250);
  }
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const ping = tab ? await pingContentScript(tab) : null;
  return ping && ping.hookReady ? ping : null;
}

async function openAddReturnTab(appId) {
  // Chi mo khi chua co tab nao cua kenh. Luon mo nen, khong cuop focus.
  const capture = appId ? null : await getCapture();
  const targetAppId = appId || (capture && capture.refererAppId);
  const created = await chrome.tabs.create({
    url: S.addReturnUrlForAppId(targetAppId),
    active: false,
  });
  if (!created || typeof created.id !== 'number') return null;
  await registerManagedTab(targetAppId, created.id);
  groupManagedTabs().catch(() => {});
  const ready = await waitForResponsiveTab(created.id, targetAppId);
  if (ready) await pruneManagedTabs(await queryNhanhTabs(), { [targetAppId]: created.id });
  return ready;
}

// Tim tab chay duoc job: tai dung mot tab/kenh. Da co tab kenh ma chua
// phan hoi thi reload chinh tab do mot lan/2 phut, tuyet doi khong mo
// them tab trung. Chi mo tab nen khi kenh chua co tab nao. Job song
// song cung kenh dung chung mot lan repair/mo tab.
const repairInFlight = new Map();
async function findResponsiveNhanhTab(appId, opts = {}) {
  const validAppId = S.validRefererAppId(appId);
  async function search(repair) {
    const tabs = await queryNhanhTabs();
    const managedIds = await managedTabIdSet();
    const candidates = validAppId
      ? tabs.filter((t) => isAddReturnTab(t) && S.refererAppIdFromUrl(t.url) === validAppId)
      : tabs.filter(isAddReturnTab);
    const cached = cachedResponsiveTab(candidates, validAppId);
    if (cached) return cached;
    const checked = await pingNhanhTabsFast(candidates, validAppId, managedIds);
    const ready = checked.find((x) => x.ping && x.ping.hookReady);
    if (ready) {
      const readyAppId = validAppId || S.refererAppIdFromUrl(ready.tab.url);
      if (readyAppId) await pruneManagedTabs(tabs, { [readyAppId]: ready.tab.id });
      return ready;
    }
    if (!repair) return null;

    const existing = checked[0];
    if (existing) {
      const attempts = (await sessionGet(KEY_TAB_REPAIR)) || {};
      const lastAttempt = Number(attempts[String(existing.tab.id)] || 0);
      if (Date.now() - lastAttempt >= 120000) {
        attempts[String(existing.tab.id)] = Date.now();
        await sessionSet(KEY_TAB_REPAIR, attempts);
        try {
          await chrome.tabs.reload(existing.tab.id, { bypassCache: true });
          const repaired = await waitForResponsiveTab(existing.tab.id, validAppId);
          if (repaired) {
            const repairedAppId = validAppId || S.refererAppIdFromUrl(repaired.tab.url);
            if (repairedAppId) await pruneManagedTabs(await queryNhanhTabs(), { [repairedAppId]: repaired.tab.id });
            return repaired;
          }
        } catch (e) { /* giu nguyen tab, khong mo trung */ }
      }
      return null;
    }

    // Tab extension tao cua kenh nay da bi dieu huong sang trang khac:
    // dua chinh tab do ve Nhap hoan kho o nen thay vi mo tab moi.
    if (validAppId) {
      const managed = await getManagedTabs();
      const managedTab = (managed[String(validAppId)] || [])
        .map((r) => tabs.find((t) => t.id === r.tabId)).find(Boolean);
      if (managedTab) {
        try {
          await chrome.tabs.update(managedTab.id, {
            url: S.addReturnUrlForAppId(validAppId), active: false,
          });
          const reused = await waitForResponsiveTab(managedTab.id, validAppId);
          if (reused) await pruneManagedTabs(await queryNhanhTabs(), { [validAppId]: managedTab.id });
          return reused;
        } catch (e) {
          return null;
        }
      }
    }
    try {
      return await openAddReturnTab(validAppId);
    } catch (e) {
      return null;
    }
  }
  if (opts.repair === false) return search(false);
  const key = validAppId ? String(validAppId) : 'any';
  if (!repairInFlight.has(key)) {
    const promise = search(true).finally(() => repairInFlight.delete(key));
    repairInFlight.set(key, promise);
  }
  return repairInFlight.get(key);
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
// (toi da 1 lan/15s/appId) de bat bo sung cho job sau. KHONG CHO: job
// hien tai chay ngay bang co che trang (jQuery/axios tu gan CSRF).
function triggerCaptureNonBlocking(tab, appId) {
  if (!tab || typeof tab.id !== 'number') return;
  const key = captureBucketKey(appId);
  const now = Date.now();
  if (now - (lastAutoLookupAtByAppId[key] || 0) < S.AUTO_LOOKUP_MIN_INTERVAL_MS) return;
  lastAutoLookupAtByAppId[key] = now;
  chrome.tabs.sendMessage(tab.id, { type: 'TRIGGER_READONLY_LOOKUP', reason: 'job' })
    .then((resp) => {
      noteDiagnostics(
        (diag) => S.recordAutoLookupDiag(diag, {
          at: now,
          attempt: Boolean(resp && resp.ok),
          result: resp && resp.ok ? (resp.hookReady ? 'sent' : 'hook-not-ready') : 'no-content-script',
        }),
        true
      );
    })
    .catch(() => {
      noteDiagnostics(
        (diag) => S.recordAutoLookupDiag(diag, { at: now, attempt: false, result: 'no-content-script' }),
        true
      );
    });
}

// Gui 1 action vao tab Nhanh thuc thi same-origin. Tra ban ghi tho tu
// content script: {transportOk, mechanism, errorCode, httpStatus,
// parsed, meta}. Payload co appId thi KHOA KENH: chi tab addreturn dung
// appId do; khong co tab phan hoi thi repair/mo tab dung appId, khong
// dung tab kenh khac. Chi fallback sang tab khac/reload/mo moi khi
// sendMessage reject vi khong co receiver (request chua toi trang, an
// toan ca voi tick). Response timeout/no_response la mo ho (co the da
// gui) -> khong gui lai.
async function execInNhanhTab(action, payload) {
  const startedAt = Date.now();
  const clean = S.validateJobPayload(action, payload);
  if (!clean) {
    return {
      transportOk: false, errorCode: 'payload_invalid', httpStatus: null, parsed: null,
      meta: S.sanitizeJobMeta({ appId: S.validRefererAppId(payload && payload.appId) }),
    };
  }

  async function executeOn(tab) {
    const tabAppId = S.refererAppIdFromUrl(tab.url);
    const captureAppId = clean.appId || tabAppId || null;
    // Capture dung appId cua job/tab; ca hai khong ro kenh thi chi
    // bucket unknown, khong muon CSRF kenh khac.
    const capture = await getCapture(captureAppId, { allowLatest: false });
    if (!capture.csrfToken) triggerCaptureNonBlocking(tab, captureAppId);
    const tabWaitMs = Date.now() - startedAt;
    const nhanhStartedAt = Date.now();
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
      return {
        transportOk: false, errorCode: 'no_response', httpStatus: null, parsed: null,
        meta: S.sanitizeJobMeta({
          appId: clean.appId, tabAppId, csrfPresent: Boolean(capture.csrfToken),
          durationMs: Date.now() - startedAt, tabWaitMs, nhanhMs: Date.now() - nhanhStartedAt,
        }),
      };
    }
    const respMeta = resp.meta && typeof resp.meta === 'object' ? resp.meta : {};
    return {
      ...resp,
      meta: S.sanitizeJobMeta({
        mechanism: respMeta.mechanism || resp.mechanism || null,
        httpStatus: respMeta.httpStatus != null ? respMeta.httpStatus : resp.httpStatus,
        nhanhCode: respMeta.nhanhCode != null
          ? respMeta.nhanhCode
          : resp.parsed && typeof resp.parsed.code === 'number' ? resp.parsed.code : null,
        appId: respMeta.appId != null ? respMeta.appId : clean.appId,
        tabAppId: respMeta.tabAppId != null ? respMeta.tabAppId : tabAppId,
        csrfPresent: respMeta.csrfPresent != null ? respMeta.csrfPresent : Boolean(capture.csrfToken),
        durationMs: Date.now() - startedAt, tabWaitMs, nhanhMs: Date.now() - nhanhStartedAt,
      }),
    };
  }

  const tabs = await queryNhanhTabs();
  const candidates = clean.appId
    ? tabs.filter((t) => isAddReturnTab(t) && S.refererAppIdFromUrl(t.url) === clean.appId)
    : tabs.filter(isAddReturnTab);
  const cached = cachedResponsiveTab(candidates, clean.appId || null);
  if (cached) {
    try {
      return await executeOn(cached.tab);
    } catch (e) {
      forgetResponsiveTab(cached.tab.id);
    }
  }
  const checked = await pingNhanhTabsFast(candidates, clean.appId || null, await managedTabIdSet());
  const responsive = checked.filter((x) => x.ping && x.ping.hookReady && (!cached || x.tab.id !== cached.tab.id));
  for (const { tab } of responsive) {
    try {
      return await executeOn(tab);
    } catch (e) {
      forgetResponsiveTab(tab.id);
      // Tab vua dong/mat content script truoc khi nhan lenh: thu tab
      // phan hoi tiep theo (van dung kenh neu payload co appId).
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
    errorCode: (await queryNhanhTabs()).length ? 'no_content_script' : 'no_nhanh_tab',
    httpStatus: null,
    parsed: null,
    meta: S.sanitizeJobMeta({
      appId: clean.appId, csrfPresent: false,
      durationMs: Date.now() - startedAt, tabWaitMs: Date.now() - startedAt, nhanhMs: 0,
    }),
  };
}

// Chay 1 action + phan loai. Tra {kind:'ok'|'business_error'|
// 'session_expired'|'http_error'|'transport', messages, data, errorCode,
// httpStatus, mechanism, meta}. data da loc truong theo action; meta an
// toan (khong cookie/CSRF) kem ca khi loi.
async function runNhanhAction(action, payload) {
  const resp = await execInNhanhTab(action, payload);
  const meta = S.sanitizeJobMeta(resp.meta || {
    mechanism: resp.mechanism || null,
    httpStatus: resp.httpStatus || null,
    nhanhCode: resp.parsed && typeof resp.parsed.code === 'number' ? resp.parsed.code : null,
    appId: S.validRefererAppId(payload && payload.appId),
  });
  if (!resp.transportOk) {
    return {
      kind: 'transport',
      errorCode: resp.errorCode || 'network_error',
      httpStatus: resp.httpStatus || null,
      mechanism: resp.mechanism || meta.mechanism,
      messages: [],
      data: null,
      meta,
    };
  }
  const classified = S.classifyNhanhResponse(resp.httpStatus, resp.parsed);
  return {
    kind: classified.kind,
    errorCode: classified.kind === 'ok' ? null : classified.kind,
    httpStatus: resp.httpStatus || null,
    mechanism: resp.mechanism || meta.mechanism,
    messages: classified.messages,
    data: classified.kind === 'ok' ? S.sanitizeNhanhData(action, resp.parsed) : null,
    meta,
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
    /* alarm la phu; wake/mo popup van kich hoat tu ket noi lai */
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
    // Tu san sang ngay sau ghep: tai dung/mo dung mot tab addreturn o
    // nen, kich hoat request chi doc de bat CSRF roi heartbeat lai.
    ensureReadyFast('pair', true).catch(() => {});
    runCycle({ forceHeartbeat: true }).catch(() => {});
    return { ok: true, state: 'paired', code: null, pending: false, message: 'Đã ghép thiết bị này với WMS.' };
  }
  const retryable = result.status === 0 || result.status >= 500;
  if (retryable && pending.sends < S.MAX_SENDS) {
    await setLastResult({
      state: 'waitingPair',
      code: result.code,
      message: 'Chưa ghép được do mạng/Edge. Extension sẽ tự thử lại trong hạn mã ghép.',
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

async function startPair(input, sender) {
  if (!(await activateFromReturnsTab(sender))) return { ok: false, state: 'failed', code: 'returns_page_required', message: 'Chỉ ghép/kích hoạt extension tại trang Xử lý đơn hoàn.' };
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
  const [device, tabs, captureRecord, managed] = await Promise.all([
    getDevice(), queryNhanhTabs(), loadCaptureRecord(), getManagedTabs(),
  ]);
  const latestCapture = captureFromRecord(captureRecord);
  const addReturnTabs = tabs.filter(isAddReturnTab);
  if (Object.values(managed).some((rows) => rows.length > 1)) {
    await pruneManagedTabs(tabs);
  }
  const managedIds = new Set(Object.values(managed).flat().map((r) => r.tabId));
  const cached = cachedResponsiveTab(addReturnTabs, latestCapture.refererAppId || null);
  const checked = cached
    ? [cached]
    : await pingNhanhTabsFast(addReturnTabs, latestCapture.refererAppId || null, managedIds);
  const responsiveTabs = checked.filter((x) => x.ping && x.ping.hookReady);
  // CSRF phai dung appId cua tab phan hoi; khong lay ban bat moi nhat cua
  // kenh khac de bao ready gia. Tab khong ro appId chi dung bucket unknown.
  let responsive = null;
  let capture = latestCapture;
  for (const candidate of responsiveTabs) {
    const candidateAppId = S.refererAppIdFromUrl(candidate.tab.url);
    const candidateCapture = candidateAppId
      ? captureFromRecord(captureRecord, candidateAppId)
      : captureFromRecord(captureRecord, null, { allowLatest: false });
    if (!responsive) { responsive = candidate; capture = candidateCapture; }
    if (candidateCapture.csrfToken) { responsive = candidate; capture = candidateCapture; break; }
  }
  if (responsive) {
    rememberResponsiveTab(responsive.tab);
    const responsiveAppId = S.refererAppIdFromUrl(responsive.tab.url);
    if (responsiveAppId && (managed[String(responsiveAppId)] || []).length > 1) {
      await pruneManagedTabs(tabs, { [responsiveAppId]: responsive.tab.id });
    }
  }
  const hasContentScript = checked.some((x) => Boolean(x.ping));
  const responsiveAppId = responsive ? S.refererAppIdFromUrl(responsive.tab.url) : null;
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
    refererAppId: responsiveAppId || capture.refererAppId,
    // San sang that: da ghep + co tab addreturn ping duoc content/hook
    // (cache toi da 15s, qua sleep cache het han nen ping lai) + CSRF dung kenh.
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
  if (!(await isExtensionActive())) return { ok: false, code: 'inactive_outside_returns', ready: null };
  const startedAt = Date.now();
  const [device, state, ready] = await Promise.all([
    getDevice(), localGet(KEY_DEVICE_STATE).then((v) => v || {}), readiness(),
  ]);
  if (!device.pairedAt || !device.deviceToken) return { ok: false, code: 'not_paired', ready };
  const signature = readinessSignature(ready);
  if (!force && state.lastHeartbeatAt && state.lastReadinessSignature === signature &&
      Date.now() - state.lastHeartbeatAt < S.HEARTBEAT_MIN_INTERVAL_MS) {
    return { ok: true, skipped: true, ready, durationMs: Date.now() - startedAt };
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
    refererAppId: ready.refererAppId || undefined,
  });
  const durationMs = Date.now() - startedAt;
  if (result.ok) {
    await patchDeviceState({
      lastHeartbeatAt: Date.now(), lastReadinessSignature: signature,
      lastHeartbeatDurationMs: durationMs, lastError: null,
    });
    await setBadge(ready.ready ? 'OK' : '…', ready.ready ? '#047857' : '#b45309');
  } else {
    await patchDeviceState({ lastHeartbeatDurationMs: durationMs, lastError: result.code });
  }
  return { ...result, ready, durationMs };
}

// Tu chuan bi san sang song song ca 3 kenh Shopee/TikTok/Lazada, khong
// bat nhan vien mo san tab: moi kenh giu mot tab addreturn nen + CSRF
// dung appId. Kenh da san thi bo qua; kenh thieu tab/CSRF moi mo/reload
// va kich hoat tra cuu chi doc, ca 3 chay Promise.allSettled. Chua dang
// nhap thi throttle 5 phut/kenh (pair/retry thu cong force) de khong
// reload lien tuc. Prewarm chay nen, khong chan claim job hien tai.
let readyKickInFlight = null;
let prewarmAttemptsChain = Promise.resolve();
function claimPrewarmAttempt(appId, force) {
  const run = prewarmAttemptsChain.then(async () => {
    const attempts = (await sessionGet(KEY_PREWARM_ATTEMPTS)) || {};
    const last = Number(attempts[String(appId)] || 0);
    if (!force && Date.now() - last < S.PREWARM_MIN_INTERVAL_MS) return false;
    attempts[String(appId)] = Date.now();
    await sessionSet(KEY_PREWARM_ATTEMPTS, attempts);
    return true;
  });
  prewarmAttemptsChain = run.catch(() => {});
  return run;
}

async function prewarmChannel(appId, force, snapshot) {
  const candidates = snapshot.tabs.filter((t) =>
    isAddReturnTab(t) && S.refererAppIdFromUrl(t.url) === appId);
  const cached = cachedResponsiveTab(candidates, appId);
  const checked = cached ? [cached]
    : await pingNhanhTabsFast(candidates, appId, snapshot.managedIds);
  let responsive = checked.find((x) => x.ping && x.ping.hookReady) || null;
  if (responsive?.tab?.id) await registerManagedTab(appId, responsive.tab.id);
  let capture = captureFromRecord(snapshot.captureRecord, appId);
  if (responsive && capture.csrfToken) {
    if ((snapshot.managed[String(appId)] || []).length > 1) {
      await pruneManagedTabs(snapshot.tabs, { [appId]: responsive.tab.id });
    }
    return { appId, ready: true, skipped: true };
  }
  if (!(await claimPrewarmAttempt(appId, force))) {
    return { appId, ready: false, skipped: true, code: 'prewarm_throttled' };
  }
  if (!responsive) responsive = await findResponsiveNhanhTab(appId);
  const tab = responsive && responsive.tab;
  if (!tab || typeof tab.id !== 'number') {
    return { appId, ready: false, code: 'no_responsive_addreturn_tab' };
  }
  rememberResponsiveTab(tab);
  capture = await getCapture(appId);
  if (!capture.csrfToken) {
    triggerCaptureNonBlocking(tab, appId);
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await sleep(100);
      capture = await getCapture(appId);
      if (capture.csrfToken) break;
    }
  }
  if (capture.csrfToken && (snapshot.managed[String(appId)] || []).length > 1) {
    await pruneManagedTabs(await queryNhanhTabs(), { [appId]: tab.id });
  }
  return { appId, ready: Boolean(capture.csrfToken), csrfPresent: Boolean(capture.csrfToken) };
}

async function prewarmAllChannels(force) {
  const [tabs, captureRecord, managed] = await Promise.all([
    queryNhanhTabs(), loadCaptureRecord(), getManagedTabs(),
  ]);
  const snapshot = {
    tabs,
    captureRecord,
    managed,
    managedIds: new Set(Object.values(managed).flat().map((r) => r.tabId)),
  };
  const settled = await Promise.allSettled(
    S.CHANNEL_APP_IDS.map((appId) => prewarmChannel(appId, force, snapshot))
  );
  await groupManagedTabs().catch(() => {});
  // Tat giua luc prewarm: dong tab vua mo de khong con nhom tab treo.
  if (!(await isManualEnabled()) && !cycleInFlight) {
    await closeManagedTabGroup().catch(() => {});
  }
  return settled.map((x, i) => x.status === 'fulfilled'
    ? x.value
    : { appId: S.CHANNEL_APP_IDS[i], ready: false, code: 'prewarm_failed' });
}

async function ensureReadyFast(reason, force) {
  if (!(await isExtensionActive())) return { ok: false, code: 'inactive_outside_returns' };
  if (readyKickInFlight) return readyKickInFlight;
  const run = (async () => {
    const device = await getDevice();
    if (!device.pairedAt || !device.deviceToken) return { ok: false, code: 'not_paired' };
    const channels = await prewarmAllChannels(Boolean(force));
    const heartbeat = await sendHeartbeat(true).catch(() => null);
    const after = (heartbeat && heartbeat.ready) || await readiness();
    return {
      ok: after.ready,
      ready: after.ready,
      reason: reason || null,
      channels,
      channelsReady: channels.filter((x) => x.ready).length,
    };
  })();
  readyKickInFlight = run.finally(() => { readyKickInFlight = null; });
  return readyKickInFlight;
}

async function getPendingResults() {
  const list = await localGet(KEY_PENDING_RESULTS);
  if (Array.isArray(list)) return list.filter((x) => x && x.jobId);
  const legacy = await localGet(KEY_PENDING_RESULT);
  return legacy && legacy.jobId ? [legacy] : [];
}

let pendingResultChain = Promise.resolve();
function mutatePendingResults(mutator) {
  const run = pendingResultChain.then(async () => {
    const next = mutator(await getPendingResults());
    await localSet(KEY_PENDING_RESULTS, next);
    // Giu ban don cu cho tuong thich (popup/test/doc trang thai).
    if (next.length) await localSet(KEY_PENDING_RESULT, next[next.length - 1]);
    else await localRemove(KEY_PENDING_RESULT);
    return next;
  });
  pendingResultChain = run.catch(() => {});
  return run;
}

// Tra truc tiep cho tab WMS dang mo (wms-content.js relay thanh
// window.postMessage) de FE khoi poll extensionJobStatus. Chi id +
// status, khong du lieu job. Loi (tab dong/chua co content script) bo qua.
async function notifyWmsJobDone(jobId, status) {
  try {
    const tabs = await chrome.tabs.query({ url: 'https://wms.vinhstudio.io.vn/*' });
    await Promise.allSettled(
      (tabs || [])
        .filter((t) => t && typeof t.id === 'number')
        .map((t) => chrome.tabs.sendMessage(t.id, {
          type: 'WMS_NHANH_JOB_DONE',
          extensionJobId: String(jobId),
          status,
        }))
    );
  } catch (e) { /* FE van poll duoc nhu cu */ }
}

async function submitJobResult(jobId, status, result, error) {
  const device = await getDevice();
  const payload = { jobId, status, result: result || null, error: error || null };
  const resp = await postEdge('deviceJobResult', { deviceToken: device.deviceToken, ...payload });
  if (resp.ok) {
    await mutatePendingResults((list) => list.filter((x) => x.jobId !== jobId));
    await patchDeviceState({ lastJobId: jobId, lastJobStatus: status, lastJobAt: Date.now(), lastError: null });
    await notifyWmsJobDone(jobId, status);
  } else {
    // Giu ket qua gui lai vong sau; job tick khong chay lai nho journal.
    await mutatePendingResults((list) => [
      ...list.filter((x) => x.jobId !== jobId),
      { ...payload, at: Date.now() },
    ]);
    await patchDeviceState({ lastError: resp.code });
  }
  return resp;
}

// Bao tien do giua job (tick da co ma hoan, dang verify): Edge ghi
// progress + tick job 'verifying', extensionJobStatus tra pending kem
// message de UI bao som; ket qua cuoi van qua deviceJobResult sau verify.
// Edge cu khong co action nay thi loi duoc bo qua, khong chan verify.
async function submitJobProgress(jobId, progress) {
  const device = await getDevice();
  const resp = await postEdge('deviceJobProgress', {
    deviceToken: device.deviceToken, jobId, progress,
  }).catch(() => null);
  // Danh thuc tab WMS poll status ngay (lay message progress tu Edge).
  await notifyWmsJobDone(jobId, 'ticked_unverified');
  return resp;
}

async function getJournal() {
  return (await localGet(KEY_JOB_JOURNAL)) || {};
}
let journalChain = Promise.resolve();
function patchJournal(jobId, entry) {
  const run = journalChain.then(async () => {
    const journal = await getJournal();
    journal[jobId] = { ...(journal[jobId] || {}), ...entry, at: Date.now() };
    const ids = Object.keys(journal).sort((a, b) => (journal[b].at || 0) - (journal[a].at || 0));
    ids.slice(20).forEach((id) => delete journal[id]);
    await localSet(KEY_JOB_JOURNAL, journal);
  });
  journalChain = run.catch(() => {});
  return run;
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
  ecom_suggest_type_not_found: 'Không tìm thấy loại mã đơn sàn/TMĐT trong ô chọn loại mã trên trang Nhập hoàn kho của Nhanh nên chưa tra cứu được theo mã đơn sàn. Mở/tải lại trang Nhập hoàn kho trên PC chính chủ rồi thử lại; nếu vẫn lỗi, báo quản trị kèm ảnh ô chọn loại mã.',
  ecom_suggest_type_ambiguous: 'Ô chọn loại mã trên trang Nhập hoàn kho của Nhanh có nhiều loại mã đơn sàn/TMĐT khác nhau nên extension không tự chọn để tránh tra sai. Báo quản trị kèm ảnh ô chọn loại mã.',
  handovers_permission_circuit_open: 'Nhanh đã từ chối quyền xem danh sách biên bản trong phiên Chrome này nên WMS tạm dừng hỏi lại để tránh spam lỗi. Đăng nhập lại Nhanh/kiểm tra quyền tài khoản, đóng mở lại Chrome rồi thử lấy biên bản; tick vẫn dùng mapping biên bản hôm nay đã có (nếu có).',
};
// Loi job gui Edge: code + thong diep da lam sach + meta an toan
// (mechanism/httpStatus/nhanhCode/appId/tabAppId/csrfPresent). Whitelist
// cung truong phu — khong bao gio cookie/CSRF/token lot qua extra.
function jobError(code, messages, extra) {
  const clean = S.sanitizeNhanhMessages(messages || []);
  const e = extra && typeof extra === 'object' ? extra : {};
  const out = {
    code,
    messages: clean.length ? clean : (JOB_ERROR_MESSAGES[code] ? [JOB_ERROR_MESSAGES[code]] : []),
  };
  if ('httpStatus' in e) {
    out.httpStatus = Number.isInteger(e.httpStatus) ? e.httpStatus : null;
  }
  if (typeof e.cause === 'string' && e.cause) out.cause = e.cause.slice(0, 64);
  if (e.meta) out.meta = S.sanitizeJobMeta(e.meta);
  return out;
}


// Tick bo sung hai pha (Vinh chot 30/12/2026): bo don cu
// (receipt=SL san pham, lost=0, hoan=0) -> xac minh sach ban ghi
// 16/17 -> them tong luy ke phien truoc + moi. Pha bo cu khong bien ban;
// pha them moi giu handoverId Edge chon (cung ngay = bien ban hom nay,
// khac ngay = null).
// Journal ghi TRUOC moi pha; unknown chi doc lich su, khong gui mu.
async function executeAmendmentTick(jobId, payload, journal) {
  const histories = async () => {
    const r = await runNhanhAction('histories', {
      orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId,
    });
    return r.kind === 'ok'
      ? { ok: true, records: r.data.records || [], meta: r.meta }
      : { ok: false, records: [], meta: r.meta, messages: r.messages || [], kind: r.kind, errorCode: r.errorCode };
  };
  const finish = async (outcome) => {
    await patchJournal(jobId, { phase: 'done', ...outcome });
    return outcome;
  };
  const unknown = (phase, records, meta, code = 'amendment_unknown') => finish({
    status: 'unknown',
    result: { records, meta, amendmentPhase: phase },
    error: jobError(code, [], { meta }),
  });

  let phase = journal?.phase || '';
  if (phase === 'amendment-add-sent') {
    const after = await histories();
    const match = after.ok ? S.amendmentCumulativeMatch(after.records, payload.lines, payload.orderId) : null;
    if (match) {
      return finish({
        status: 'succeeded',
        result: { returnOrderId: match.id, records: after.records, verifiedRecordId: match.id, meta: after.meta, amendmentPhase: 'done' },
        error: null,
      });
    }
    return unknown('add_sent', after.records, after.meta);
  }
  if (phase === 'amendment-remove-sent') {
    const after = await histories();
    if (!after.ok || !S.amendmentRemoved(after.records)) {
      return unknown('remove_sent', after.records, after.meta);
    }
    phase = 'amendment-removed';
    await patchJournal(jobId, { phase, orderId: payload.orderId });
  }

  if (phase !== 'amendment-removed') {
    const before = await histories();
    if (!before.ok) {
      return {
        status: 'failed', result: null,
        error: jobError('return_history_check_failed', before.messages, { meta: before.meta }),
      };
    }
    const beforeTotals = S.amendmentTotals(before.records);
    const expectedBaseline = payload.amendment.expectedBaseline || { returnQty: 0, lostQty: 0 };
    const cleanBaseline = beforeTotals.rows.length === 0
      && expectedBaseline.returnQty === 0 && expectedBaseline.lostQty === 0;
    if (!beforeTotals.rows.length && payload.amendment.allowRemovedBaseline && !payload.amendment.removeWhenClean) {
      // Retry sau khi da bo cu: khong gui lai pha bo, tranh cham don da hoan du.
      await patchJournal(jobId, { phase: 'amendment-removed', orderId: payload.orderId });
    } else if (!beforeTotals.rows.length && !cleanBaseline) {
      return finish({
        status: 'failed',
        result: { records: before.records, meta: before.meta, amendmentPhase: 'unknown' },
        error: jobError('amendment_baseline_changed', ['Không còn bản ghi hoàn/mất cũ trên Nhanh để bỏ. Mở lại đơn để đối chiếu, chưa tick bổ sung.'], { meta: before.meta }),
      });
    } else if (beforeTotals.returnQty !== expectedBaseline.returnQty
      || beforeTotals.lostQty !== expectedBaseline.lostQty) {
      return finish({
        status: 'failed',
        result: { records: before.records, meta: before.meta, amendmentPhase: 'unknown' },
        error: jobError('amendment_baseline_changed', ['Số hoàn/mất hiện tại trên Nhanh đã khác lần tick trước. Mở lại đơn để đối chiếu, chưa tick bổ sung.'], { meta: before.meta }),
      });
    } else {
    await patchJournal(jobId, { phase: 'amendment-remove-sent', orderId: payload.orderId });
    const remove = await runNhanhAction('tick', {
      ...payload, handoverId: null, lines: payload.amendment.removeLines, amendment: undefined,
    });
    const afterRemove = await histories();
    if (!afterRemove.ok || !S.amendmentRemoved(afterRemove.records)) {
      const afterTotals = afterRemove.ok ? S.amendmentTotals(afterRemove.records) : null;
      const unchanged = afterTotals
        && afterTotals.returnQty === beforeTotals.returnQty
        && afterTotals.lostQty === beforeTotals.lostQty
        && afterTotals.rows.map((r) => String(r.id)).sort().join(',')
          === beforeTotals.rows.map((r) => String(r.id)).sort().join(',');
      if (unchanged && (remove.kind === 'business_error' || remove.kind === 'session_expired')) {
        return finish({
          status: 'failed',
          result: { records: afterRemove.records, meta: remove.meta, amendmentPhase: 'unknown' },
          error: jobError(remove.kind === 'session_expired' ? 'nhanh_session_expired' : 'nhanh_rejected', remove.messages, { httpStatus: remove.httpStatus, meta: remove.meta }),
        });
      }
      return unknown('remove_sent', afterRemove.records, remove.meta);
    }
    await patchJournal(jobId, { phase: 'amendment-removed', orderId: payload.orderId });
    }
  }

  await patchJournal(jobId, { phase: 'amendment-add-sent', orderId: payload.orderId });
  const add = await runNhanhAction('tick', { ...payload, amendment: undefined });
  const afterAdd = await histories();
  const match = afterAdd.ok ? S.amendmentCumulativeMatch(afterAdd.records, payload.lines, payload.orderId) : null;
  if (match) {
    return finish({
      status: 'succeeded',
      result: {
        returnOrderId: add.kind === 'ok' ? (add.data.returnOrderId || match.id) : match.id,
        records: afterAdd.records, verifiedRecordId: match.id, meta: add.meta, amendmentPhase: 'done',
      },
      error: null,
    });
  }
  // Da bo cu ma them moi chua xac minh: unknown + khoa, khong bao loi
  // thuong de tranh retry mu khi Nhanh dang o trang thai da bo cu.
  return unknown('add_sent', afterAdd.records, add.meta,
    add.kind === 'business_error' ? 'amendment_add_failed_after_remove' : 'amendment_unknown');
}

// Thuc thi 1 job da claim. Tra {status, result, error} de submit.
async function executeJob(job) {
  const device = await getDevice();
  const verified = await S.verifyJob(job, device.deviceToken);
  if (!verified.ok) {
    return {
      status: 'failed', result: null,
      error: jobError(verified.code, [], { meta: { appId: S.validRefererAppId(job.payload && job.payload.appId) } }),
    };
  }
  const action = verified.action;
  const payload = S.validateJobPayload(action, job.payload);
  if (!payload) {
    return {
      status: 'failed', result: null,
      error: jobError('payload_invalid', [], { meta: { appId: S.validRefererAppId(job.payload && job.payload.appId) } }),
    };
  }
  await patchDeviceState({ lastJobId: verified.id, lastJobAction: action, lastJobAt: Date.now() });

  const journal = (await getJournal())[verified.id];
  if (journal && journal.phase === 'done') {
    // Da chay xong nhung ket qua chua toi Edge: gui lai ket qua cu,
    // tuyet doi khong chay lai (dac biet tick).
    return { status: journal.status, result: journal.result || null, error: journal.error || null };
  }

  if (action === 'inspect') {
    // Composite: lookup + histories song song cung tab/kenh, 1 submit.
    // Tung nhanh loi rieng duoc bao rieng; Edge quyet dinh ok/partial.
    const [lookup, historiesDone] = await Promise.all([
      runNhanhAction('lookup', {
        appId: payload.appId, suggestType: payload.suggestType,
        keyword: payload.keyword, businessId: payload.businessId,
      }),
      runNhanhAction('histories', {
        orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId,
      }).then((r) => ({ r, at: Date.now() })),
    ]);
    const histories = historiesDone.r;
    const branchError = (r) => (r.kind === 'ok' ? null : {
      code: r.kind === 'transport' ? r.errorCode : r.kind,
      messages: S.sanitizeNhanhMessages(r.messages || []),
      httpStatus: r.httpStatus || null,
    });
    const result = {
      order: lookup.kind === 'ok' ? lookup.data.order : null,
      records: histories.kind === 'ok' ? histories.data.records : null,
      historiesAt: histories.kind === 'ok' ? historiesDone.at : null,
      lookupError: branchError(lookup),
      historiesError: branchError(histories),
      meta: lookup.meta,
      lookupMeta: lookup.meta,
      historiesMeta: histories.meta,
    };
    if (lookup.kind === 'ok' || histories.kind === 'ok') {
      return { status: 'succeeded', result, error: null };
    }
    return {
      status: 'failed', result,
      error: jobError(result.lookupError.code, result.lookupError.messages,
        { httpStatus: lookup.httpStatus, meta: lookup.meta }),
    };
  }

  if (action !== 'tick') {
    // Circuit-breaker loadhandovers loi quyen: toi da 1 lan goi Nhanh /
    // phien Chrome / appId. Job sau fail nhanh tai cho, khong spam Nhanh
    // (108 job loi/ngay truoc day). Dong mo Chrome / cap nhat extension
    // (storage.session sach) la duoc thu lai.
    const breakerKey = payload.appId ? String(payload.appId) : 'any';
    if (action === 'loadhandovers') {
      const breaker = (await sessionGet(KEY_HANDOVERS_BREAKER)) || {};
      if (breaker[breakerKey]) {
        return {
          status: 'failed', result: null,
          error: jobError('handovers_permission_circuit_open', [],
            { meta: { appId: payload.appId || null } }),
        };
      }
    }
    const r = await runNhanhAction(action, payload);
    if (action === 'loadhandovers') {
      if (r.kind === 'business_error' && S.isHandoversPermissionError(r.messages)) {
        const breaker = (await sessionGet(KEY_HANDOVERS_BREAKER)) || {};
        breaker[breakerKey] = { at: Date.now() };
        await sessionSet(KEY_HANDOVERS_BREAKER, breaker);
      } else if (r.kind === 'ok') {
        const breaker = (await sessionGet(KEY_HANDOVERS_BREAKER)) || {};
        if (breaker[breakerKey]) {
          delete breaker[breakerKey];
          await sessionSet(KEY_HANDOVERS_BREAKER, breaker);
        }
      }
    }
    if (r.kind === 'ok') {
      return {
        status: 'succeeded',
        result: {
          ...r.data, meta: r.meta,
          // Moc doc histories de Edge/extension tai dung khi tick (<=10s).
          ...(action === 'histories' ? { historiesAt: Date.now() } : {}),
        },
        error: null,
      };
    }
    return {
      status: 'failed',
      result: null,
      error: jobError(r.kind === 'transport' ? r.errorCode : r.kind, r.messages, { httpStatus: r.httpStatus, meta: r.meta }),
    };
  }

  // --- tick: histories truoc (chan type 16) -> tick -> histories sau ---
  if (payload.amendment) return executeAmendmentTick(verified.id, payload, journal);
  if (journal && journal.phase === 'tick-sent') {
    // Lan truoc da gui tick nhung chua co ket qua (service worker bi tat
    // giua chung): chi doc lai lich su, khong gui tick lai.
    const after = await runNhanhAction('histories', { orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId });
    const records = after.kind === 'ok' ? after.data.records : [];
    const match = after.kind === 'ok' ? S.verifyTickHistories([], records, journal.returnOrderId || null, payload.orderId) : null;
    const outcome = match
      ? { status: 'succeeded', result: { returnOrderId: match.id || journal.returnOrderId || null, records, verifiedRecordId: match.id, meta: after.meta }, error: null }
      : { status: 'unknown', result: { records, meta: after.meta }, error: jobError('tick_result_unknown', [], { meta: after.meta }) };
    await patchJournal(verified.id, { phase: 'done', ...outcome });
    return outcome;
  }

  // Tai dung histories tuoi <=10s tu job inspect/histories (Edge gui kem
  // beforeRecords da doi chieu dung don): bo 1 vong doc histories truoc
  // tick. Qua han/lech don thi doc lai nhu cu. Chan type 16 van ap dung
  // tren ban ghi tai dung; verify sau tick khong doi.
  const historiesReused = Boolean(payload.beforeRecords
    && S.historiesReusable(payload.historiesAt));
  const tickTimings = { beforeMs: historiesReused ? 0 : null, tickMs: null, verifyMs: null, historiesReused };
  let before = null;
  let beforeRecords;
  if (historiesReused) {
    beforeRecords = payload.beforeRecords;
  } else {
    before = await runNhanhAction('histories', { orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId });
    if (before.kind !== 'ok') {
      // Khong doc duoc lich su thi dung an toan, chua tick.
      return {
        status: 'failed',
        result: null,
        error: jobError('return_history_check_failed', before.messages, { cause: before.kind === 'transport' ? before.errorCode : before.kind, httpStatus: before.httpStatus, meta: before.meta }),
      };
    }
    beforeRecords = before.data.records;
    tickTimings.beforeMs = before.meta?.durationMs ?? null;
  }
  const beforeMeta = before ? before.meta : { appId: payload.appId, tabAppId: payload.appId, csrfPresent: null };
  const type16 = S.findType16Record(beforeRecords);
  if (type16) {
    const outcome = {
      status: 'failed',
      result: { alreadyTicked: true, records: beforeRecords.filter((r) => [16, 17].includes(Number(r.typeId))), meta: beforeMeta, historiesReused },
      error: jobError('already_ticked_on_nhanh', [], { meta: beforeMeta }),
    };
    await patchJournal(verified.id, { phase: 'done', ...outcome });
    return outcome;
  }

  // Ghi journal TRUOC khi gui tick: tu day job nay khong bao gio tick lai.
  await patchJournal(verified.id, { phase: 'tick-sent', orderId: payload.orderId });
  const tick = await runNhanhAction('tick', payload);
  tickTimings.tickMs = tick.meta?.durationMs ?? null;

  async function verifyAfter(returnOrderId) {
    const after = await runNhanhAction('histories', { orderId: payload.orderId, appId: payload.appId, businessId: payload.businessId });
    tickTimings.verifyMs = after.meta?.durationMs ?? null;
    if (after.kind !== 'ok') return { match: null, records: [] };
    return { match: S.verifyTickHistories(beforeRecords, after.data.records, returnOrderId, payload.orderId), records: after.data.records };
  }

  let outcome;
  if (tick.kind === 'ok') {
    const returnOrderId = tick.data.returnOrderId;
    await patchJournal(verified.id, { phase: 'tick-sent', returnOrderId });
    // Ma hoan da ro: bao UI som (progress) song song verify nen. Verify
    // van la ket luan cuoi; progress khong thay the succeeded/unknown.
    const progressPromise = returnOrderId
      ? submitJobProgress(verified.id, {
        code: 'ticked_unverified', returnOrderId: String(returnOrderId), at: Date.now(),
      }).catch(() => null)
      : null;
    const { match, records } = await verifyAfter(returnOrderId);
    if (progressPromise) await progressPromise;
    outcome = match
      ? { status: 'succeeded', result: { returnOrderId: returnOrderId || match.id, records, verifiedRecordId: match.id, meta: tick.meta, historiesReused, timings: tickTimings }, error: null }
      : { status: 'unknown', result: { returnOrderId, records, meta: tick.meta, historiesReused, timings: tickTimings }, error: jobError('verify_not_found', [], { meta: tick.meta }) };
  } else if (tick.kind === 'business_error' || tick.kind === 'session_expired') {
    // Tick mat kem bien ban: Nhanh co the da ghi don mat type 17 roi moi
    // bao "Don hang hoan 1 phan da duoc them vao bien ban khac"
    // (904680981). Doc lai lich su: co ban ghi moi thi day la
    // "Don tick mat hang" thanh cong, khong hien nhu loi chua ghi.
    const { match, records } = tick.kind === 'business_error'
      ? await verifyAfter(null)
      : { match: null, records: [] };
    if (match) {
      const lostTick = S.isLostTickPayload(payload) || Number(match.typeId) === 17;
      outcome = {
        status: 'succeeded',
        result: {
          returnOrderId: match.id, records, verifiedRecordId: match.id, meta: tick.meta, timings: tickTimings,
          code: lostTick ? 'lost_ticked' : 'ticked',
          note: lostTick ? 'Đơn tick mất hàng' : undefined,
          nhanhMessages: tick.messages,
        },
        error: null,
      };
    } else {
      outcome = {
        status: 'failed',
        result: records.length ? { records, meta: tick.meta, timings: tickTimings } : { timings: tickTimings },
        error: jobError(tick.kind === 'session_expired' ? 'nhanh_session_expired' : 'nhanh_rejected', tick.messages, { httpStatus: tick.httpStatus, meta: tick.meta }),
      };
    }
  } else {
    // Timeout/mat mang/HTTP loi sau khi da gui: chua ro Nhanh da ghi
    // chua -> doc lai lich su, thay ban ghi moi thi succeeded, con lai
    // unknown (khong tu gui lai).
    const { match, records } = await verifyAfter(null);
    outcome = match
      ? { status: 'succeeded', result: { returnOrderId: match.id, records, verifiedRecordId: match.id, meta: tick.meta, timings: tickTimings }, error: null }
      : { status: 'unknown', result: { records, meta: tick.meta, timings: tickTimings }, error: jobError('tick_result_unknown', tick.messages, { cause: tick.kind === 'transport' ? tick.errorCode : tick.kind, httpStatus: tick.httpStatus, meta: tick.meta }) };
  }
  await patchJournal(verified.id, { phase: 'done', ...outcome });
  return outcome;
}

// Edge moi tra {jobs:[...]}; Edge cu tra {job} don hoac job tran — ca
// ba dang deu nhan de tuong thich hai chieu khi deploy lech phien ban.
function extractClaimedJobs(data) {
  if (!data || typeof data !== 'object') return [];
  if (Array.isArray(data.jobs)) return data.jobs.filter((j) => j && typeof j === 'object');
  if (data.job && typeof data.job === 'object') return [data.job];
  if (data.id && data.action) return [data];
  return [];
}
function extractClaimedJob(data) {
  return extractClaimedJobs(data)[0] || null;
}

// Mot vong poll: thu lai pair dang cho -> gui pendingResults ->
// heartbeat+claim (song song khi reconnect; claim truoc khi WMS wake
// co job) -> job doc song song, tick tuan tu sau, submit song song.
async function runCycle(opts) {
  if (!(await isExtensionActive())) return { ok: false, code: 'inactive_outside_returns', ran: 0 };
  if (cycleInFlight) {
    cycleQueued = true;
    if (opts && opts.urgent) cycleQueuedUrgent = true;
    if (opts && opts.reconnect) cycleQueuedReconnect = true;
    return { ok: true, queued: true };
  }
  cycleInFlight = true;
  try {
    const [pendingPair, device] = await Promise.all([getPendingPair(), getDevice()]);
    if (pendingPair) {
      const outcome = await attemptPair(pendingPair);
      if (!outcome.ok) return outcome;
    }
    if (!device.pairedAt || !device.deviceToken) return { ok: false, code: 'not_paired' };
    // Alarm/wake deu tu chuan bi tab+CSRF o nen; khong chan claim job.
    ensureReadyFast((opts && opts.reason) || (opts && opts.urgent ? 'wake' : 'poll'),
      Boolean(opts && opts.forceReady)).catch(() => {});

    const pendingResults = await getPendingResults();
    if (pendingResults.length) {
      const resps = await Promise.all(
        pendingResults.map((pending) =>
          submitJobResult(pending.jobId, pending.status, pending.result, pending.error))
      );
      const failed = resps.find((r) => !r.ok);
      if (failed) return { ok: false, code: failed.code };
    }

    // Reconnect sau sleep/focus: heartbeat va claim cung luc, khong
    // xep hang. Wake tu WMS khi tao job: claim ngay, heartbeat sau job.
    // Poll thuong: heartbeat truoc nhu cu (throttle 60s neu khong doi).
    let heartbeatPromise = null;
    if (opts && opts.reconnect) {
      heartbeatPromise = sendHeartbeat(true).catch(() => null);
    } else if (!(opts && opts.urgent)) {
      await sendHeartbeat(Boolean(opts && opts.forceHeartbeat));
    }

    const claimStartedAt = Date.now();
    const claim = await postEdge('deviceClaim', {
      deviceToken: device.deviceToken,
      limit: S.MAX_JOBS_PER_CYCLE,
    });
    await patchDeviceState({
      lastClaimAt: Date.now(), lastClaimDurationMs: Date.now() - claimStartedAt,
      lastError: claim.ok ? null : claim.code,
    });
    if (!claim.ok) {
      if (heartbeatPromise) await heartbeatPromise;
      return { ok: false, code: claim.code, ran: 0 };
    }
    const jobs = extractClaimedJobs(claim.data).slice(0, S.MAX_JOBS_PER_CYCLE);
    const ran = jobs.length;
    if (jobs.length) {
      const submitPromises = [];
      const runOne = async (job) => {
        let outcome;
        try {
          outcome = await executeJob(job);
        } catch (e) {
          outcome = {
            status: job.action === 'tick' ? 'unknown' : 'failed',
            result: null,
            error: jobError('extension_internal_error', [], {
              meta: { appId: S.validRefererAppId(job.payload && job.payload.appId) },
            }),
          };
        }
        const jobId = String(job.id == null ? '' : job.id);
        // Submit ngay khi job xong, khong cho cac job con lai; tat ca
        // submit chay song song va duoc cho o cuoi vong.
        if (jobId) {
          submitPromises.push(submitJobResult(jobId, outcome.status, outcome.result, outcome.error));
        }
      };
      // Job doc (lookup/histories/loadhandovers) song song; tick ghi du
      // lieu nen chay tuan tu SAU khi job doc xong.
      await Promise.all(jobs.filter((j) => j.action !== 'tick').map(runOne));
      for (const job of jobs.filter((j) => j.action === 'tick')) {
        await runOne(job);
      }
      const submits = await Promise.all(submitPromises);
      if (submits.some((r) => !r.ok)) {
        if (heartbeatPromise) await heartbeatPromise;
        // pendingResults se gui lai vong sau; journal chan tick lai.
        return { ok: false, code: 'job_result_submit_failed', ran };
      }
    }
    if (heartbeatPromise) await heartbeatPromise;
    if (opts && opts.urgent) sendHeartbeat(false).catch(() => {});
    return { ok: true, ran };
  } finally {
    cycleInFlight = false;
    if (pendingCloseManagedTabs) {
      pendingCloseManagedTabs = false;
      // Job xong moi dong nhom tab; bat lai trong luc cho thi giu tab.
      isManualEnabled()
        .then((enabled) => (enabled ? null : closeManagedTabGroup()))
        .catch(() => {});
    }
    if (cycleQueued) {
      const urgent = cycleQueuedUrgent;
      const reconnect = cycleQueuedReconnect;
      cycleQueued = false;
      cycleQueuedUrgent = false;
      cycleQueuedReconnect = false;
      runCycle({ forceHeartbeat: true, urgent, reconnect }).catch(() => {});
    } else if (pendingExtensionReload) {
      pendingExtensionReload = false;
      try { chrome.runtime.reload(); } catch (e) { /* ban unpacked khong tu update */ }
    }
  }
}

// Ban Web Store/policy: xin Chrome kiem tra update ngay khi reconnect
// (toi da 6 gio/lan). Ban unpacked khong co update host thi loi nay
// duoc bo qua; WMS van bao phien ban cu de tai zip thu cong.
async function requestExtensionUpdateCheck() {
  try {
    if (!chrome.runtime.requestUpdateCheck) return;
    const state = (await localGet(KEY_DEVICE_STATE)) || {};
    if (state.lastUpdateCheckAt && Date.now() - state.lastUpdateCheckAt < S.UPDATE_CHECK_MIN_INTERVAL_MS) return;
    await patchDeviceState({ lastUpdateCheckAt: Date.now() });
    const maybePromise = chrome.runtime.requestUpdateCheck(() => {
      void (chrome.runtime && chrome.runtime.lastError);
    });
    if (maybePromise && typeof maybePromise.catch === 'function') maybePromise.catch(() => {});
  } catch (e) { /* unpacked/khong ho tro */ }
}

// Reconnect tuc thi khi may wake/Chrome active/focus/startup. Cac event
// den cung luc (idle active + focus + tab activated) duoc gop trong 3s;
// event focus thuong chi chay khi claim da cu hon 10s de khong spam.
function reconnectNow(reason, opts = {}) {
  // Ngoai trang Xu ly don hoan da kich hoat: khong heartbeat/claim/prewarm.
  return isExtensionActive().then((active) => active ? reconnectNowActive(reason, opts) : { ok: false, code: 'inactive_outside_returns', reason });
}
function reconnectNowActive(reason, opts = {}) {
  const now = Date.now();
  if (reconnectInFlight && now - lastReconnectStartedAt < S.RECONNECT_COALESCE_MS) {
    return reconnectInFlight;
  }
  lastReconnectStartedAt = now;
  const run = (async () => {
    const startedAt = Date.now();
    const [device, state, pendingPair] = await Promise.all([
      getDevice(), localGet(KEY_DEVICE_STATE).then((v) => v || {}), getPendingPair(),
    ]);
    if (!pendingPair && (!device.pairedAt || !device.deviceToken)) {
      return { ok: false, code: 'not_paired', reason };
    }
    const staleMs = opts.staleMs == null ? S.RECONNECT_STALE_MS : opts.staleMs;
    const lastClaimAt = Number(state.lastClaimAt || 0);
    if (!pendingPair && !opts.force && lastClaimAt && now - lastClaimAt < staleMs) {
      return { ok: true, skipped: true, reason };
    }
    await patchDeviceState({ lastReconnectAt: now, lastReconnectReason: String(reason || 'reconnect') });
    const alarmPromise = ensurePollAlarm().catch(() => {});
    const readyPromise = ensureReadyFast(reason, Boolean(opts.forceReady)).catch(() => null);
    const cyclePromise = runCycle({
      forceHeartbeat: true, reconnect: true, reason, forceReady: Boolean(opts.forceReady),
    });
    requestExtensionUpdateCheck().catch(() => {});
    const [, , cycle] = await Promise.all([alarmPromise, readyPromise, cyclePromise]);
    await patchDeviceState({ lastReconnectDurationMs: Date.now() - startedAt });
    return { ok: Boolean(cycle && cycle.ok), cycle, reason, durationMs: Date.now() - startedAt };
  })();
  const tracked = run.finally(() => {
    if (reconnectInFlight === tracked) reconnectInFlight = null;
  });
  reconnectInFlight = tracked;
  return reconnectInFlight;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name !== ALARM_POLL) return;
  runCycle({}).catch(() => {});
});
if (chrome.runtime.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    reconnectNow('startup', { force: true, forceReady: true }).catch(() => {});
  });
}
if (chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    // Cap nhat extension lam mat capture/session va content script tab cu:
    // tu repair/mo mot tab nen + bat CSRF ngay neu da ghep truoc do.
    reconnectNow('installed', { force: true, forceReady: true }).catch(() => {});
  });
}
if (chrome.runtime.onUpdateAvailable) {
  chrome.runtime.onUpdateAvailable.addListener(() => {
    // Chi ban Web Store/policy moi co event nay. Khong reload giua job;
    // runCycle xong se reload de ap ban moi, storage/ghep giu nguyen.
    if (cycleInFlight) pendingExtensionReload = true;
    else {
      try { chrome.runtime.reload(); } catch (e) { /* bo qua */ }
    }
  });
}
if (chrome.idle && chrome.idle.onStateChanged) {
  try { chrome.idle.setDetectionInterval(S.IDLE_DETECTION_SECONDS); } catch (e) { /* bo qua */ }
  chrome.idle.onStateChanged.addListener((state) => {
    // active sau idle/locked la tin hieu may vua wake/mo khoa dang tin
    // nhat Chrome cap cho extension; reconnect ngay, khong cho alarm.
    if (state === 'active') {
      reconnectNow('idle-active', { force: true }).catch(() => {});
    }
  });
}
if (chrome.windows && chrome.windows.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener((windowId) => {
    const none = chrome.windows.WINDOW_ID_NONE == null ? -1 : chrome.windows.WINDOW_ID_NONE;
    if (windowId !== none) reconnectNow('window-focus').catch(() => {});
  });
}
// Service worker vua duoc danh thuc boi bat ky event nao sau sleep:
// neu claim da cu hon 45s thi reconnect ngay thay vi cho alarm ke tiep.
reconnectNow('worker-start', { staleMs: 45000 }).catch(() => {});

// ---------- trang thai tra WMS/popup (khong token/CSRF/cookie) ----------
async function buildStateResponse(extra) {
  const ready = await readiness();
  const last = await sessionGet(KEY_LAST_RESULT);
  const pendingPair = await getPendingPair();
  const deviceState = (await localGet(KEY_DEVICE_STATE)) || {};
  const capture = await getCapture();
  const cfg = await getEdgeConfig();
  const manualEnabled = await isManualEnabled();
  const returnsTabActive = await isReturnsTabActive();
  return {
    ok: true,
    manualEnabled,
    returnsTabActive,
    active: manualEnabled && returnsTabActive,
    draining: !manualEnabled && cycleInFlight,
    version: S.VERSION,
    paired: ready.paired,
    ready: manualEnabled && returnsTabActive && ready.ready,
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
    lastHeartbeatDurationMs: deviceState.lastHeartbeatDurationMs ?? null,
    lastClaimAt: deviceState.lastClaimAt || null,
    lastClaimDurationMs: deviceState.lastClaimDurationMs ?? null,
    lastReconnectAt: deviceState.lastReconnectAt || null,
    lastReconnectReason: deviceState.lastReconnectReason || null,
    lastReconnectDurationMs: deviceState.lastReconnectDurationMs ?? null,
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
    }, sender)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, state: 'failed', code: 'internal_error', message: 'Extension gặp lỗi nội bộ khi ghép thiết bị. Thử lại sau.' }));
    return true;
  }
  if (type === 'WMS_NHANH_WAKE') {
    (async () => {
      if (!(await isExtensionActive()) || !isProcessReturnsUrl((sender.tab && sender.tab.url) || sender.url)) {
        sendResponse({ ok: false, code: 'inactive_outside_returns' });
        return;
      }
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
      // Tab vua load/cap nhat extension: tu phat sinh request chi doc de
      // bat CSRF, khong cho nhan vien ban ma tren Nhanh.
      if (sender.tab && isAddReturnTab(sender.tab)) {
        isExtensionActive().then((active) => {
          if (!active) return;
          return getCapture(refererAppId).then((cap) => {
            if (!cap.csrfToken) triggerCaptureNonBlocking(sender.tab, refererAppId);
          });
        }).catch(() => {});
      }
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

  if (type === 'POPUP_SET_ENABLED') {
    setManualEnabled(message.enabled !== false)
      .then(() => buildStateResponse())
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  if (type === 'POPUP_STATE') {
    // Mo popup la tin hieu nguoi dung dang kiem tra: tu ket noi lai o
    // nen (ghep dang cho/prewarm/heartbeat/claim), popup chi doc trang
    // thai va cap nhat truc quan. Khong co nut thu lai/tai lai.
    // Popup chi doc trang thai; khong tu kich hoat ngoai Xu ly don hoan.
    buildStateResponse().then(sendResponse).catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  return false;
});

// Tab Nhanh load xong: cap nhat appId kenh tu URL addreturn.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo && (changeInfo.url || changeInfo.status === 'loading' || changeInfo.discarded)) {
    forgetResponsiveTab(tabId);
  }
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
  chrome.tabs.onRemoved.addListener((tabId) => {
    forgetResponsiveTab(tabId);
    forgetManagedTab(tabId).catch(() => {});
    sendHeartbeat(false).catch(() => {});
  });
}
if (chrome.tabs.onActivated) {
  chrome.tabs.onActivated.addListener(() => { reconnectNow('tab-activated').catch(() => {}); });
}
