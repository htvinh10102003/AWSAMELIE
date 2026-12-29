// WMS Nhanh Session Linker — background service worker (MV3, v0.3.3).
//
// Luong 1 nut: WMS (https://wms.vinhstudio.io.vn) gui message ngoai
//   PING   -> {ok, version, hasCapturedCsrf}
//   LINK   -> {pairingCode, edgeUrl, anonKey, accountLabel}
//   STATUS -> trang thai lan lien ket gan nhat (de WMS poll khi dang cho)
// Moi nhan vien tu lien ket phien Nhanh cua minh tren Chrome cua ho.
//
// CSRF: KHONG doan tu cookie/meta/storage/HTML nua (v0.2.0 doan sai nen
// Nhanh tu choi verify, WMS bao nham "cho dang nhap"). Chi bat header
// that Npos-Csrf-Token-V1 + App-Version cua request trang Nhanh gui di,
// bang 2 duong song song (v0.3.3):
//   1. webRequest onBeforeSendHeaders + onSendHeaders (chi quan sat,
//      khong chan/sua) tren dung host nhanh.vn. KHONG loai tabId < 0
//      (request qua service worker cua trang/prerender co tabId=-1);
//      chi loai request do extension phat sinh (initiator
//      chrome-extension://...).
//   2. page-hook.js MAIN world document_start hook fetch/XHR, relay qua
//      content script isolated (PAGE_CAPTURE) ve day.
// Ban bat luu tam chrome.storage.session (mat khi dong Chrome, han dung
// 30 phut, xoa sau khi lien ket xong hoac bi Nhanh tu choi de buoc bat
// request moi). Du phong duy nhat: dan tay CSRF trong popup
// (csrfSource='manual-popup'; duong bat that van bao Edge
// csrfSource='request-header', chi tiet duong bat nam o diagnostics).
//
// Auto read-only lookup (v0.3.3): LINK ma chua co CSRF (da co cookie)
// thi background nho tab Nhanh kich hoat lookup CHI DOC loadhandovers
// bang co che cua trang (jQuery/axios + interceptor gan CSRF) de phat
// sinh request that cho 2 duong bat tren. Khong tick addreturn. Toi da
// 3 lan/ma ghep, cach nhau >=15s; trang khong co co che thi bao
// metadata no-mechanism va cho thao tac tay nhu cu.
//
// Diagnostics (v0.3.3): chi metadata (dem/thoi diem/host/path khong
// query/co-khong CSRF/co che) luu storage.session, hien popup + STATUS.
// Khong bao gio chua gia tri cookie/CSRF/ma ghep (whitelist o shared.js).
//
// Trang thai phan biet ro (state + code + badge + popup):
//   notLoggedIn    chua dang nhap Nhanh (khong cookie addreturn, hoac
//                  tab Nhanh dang o trang dang nhap/co o mat khau)
//   waitingCsrf    da co cookie nhung chua bat duoc CSRF tu request that
//                  -> mo/focus tab addreturn, huong dan tai lai trang
//                  hoac thao tac nhe tren Nhanh de phat sinh request
//   verifyRejected Nhanh tu choi kiem chung phien da gui; con luot thi
//                  cho request moi (CSRF/cookie phai doi moi gui lai),
//                  het luot thi failed voi code session_verify_failed
//   linked         thanh cong
//   failed         loi chung cuoc (ma ghep sai/het han, mang, het luot)
// Cac trang thai dang cho deu tra pendingLogin=true de WMS (ban cu) tiep
// tuc poll phien moi, kem state/code de WMS moi hien dung thong diep.
//
// Retry trong han ma ghep 5 phut: su kien bat duoc CSRF / cookie doi /
// tab Nhanh load xong kich hoat thu lai ngay (debounce), dong thoi alarm
// backoff 30s -> 60s -> 120s kiem tra lai + alarm het han ma ghep. Alarm
// song qua viec service worker bi Chrome tat; setTimeout chi de debounce.
// Toi da 3 lan gui Edge cho mot ma ghep, chi gui khi co CSRF that/dan tay.
//
// Bao mat: chi nhan message ngoai tu dung origin WMS; edgeUrl phai khop
// allowlist cung; khong log gia tri cookie/CSRF/ma ghep/anonKey o bat ky
// dau; pending chi luu dau van tay SHA-256 cua CSRF/cookie bi tu choi.
importScripts('config.js', 'shared.js');

const S = globalThis.WMS_LINKER_SHARED;
const DEFAULT_CFG = globalThis.WMS_LINKER_CONFIG || {};

const KEY_PENDING = 'pendingLink';
const KEY_RUNTIME_CFG = 'runtimeConfig';
const KEY_LAST_RESULT = 'lastResult';
const KEY_CAPTURE = 'capturedHeaders';
const KEY_DIAG = 'diagnostics';
const ALARM_RETRY = 'nhanh-link-retry';
const ALARM_EXPIRE = 'nhanh-link-expire';
// Backoff kiem tra lai khi chua co CSRF that (giay). Alarm Chrome toi
// thieu ~30s nen buoc dau tien la 30; su kien that (bat CSRF, dang nhap
// xong) van kich hoat thu lai ngay, khong phai cho alarm.
const RETRY_BACKOFF_SEC = [30, 60, 120, 120];

const MSG_GUIDE_REQUEST =
  'Extension đã tự thử kích hoạt tra cứu chỉ đọc trên trang Nhanh để bắt ' +
  'CSRF; nếu vẫn đang chờ, hãy tải lại trang Nhanh vừa mở hoặc thao tác ' +
  'nhẹ trên Nhanh (mở danh sách, lọc, chuyển mục) để trang gửi request ' +
  '— extension sẽ tự bắt CSRF từ request thật và tự gửi tiếp trong hạn ' +
  'mã ghép.';

let attemptInFlight = false;
let attemptQueued = false;
let debounceTimer = null;

// ---------- storage.session helpers (chi phien trinh duyet) ----------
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
    /* badge la phu, loi thi bo qua */
  }
}

function badgeForOutcome(outcome) {
  switch (outcome.state) {
    case 'linked':
      return setBadge('OK', '#047857');
    case 'notLoggedIn':
      return setBadge('…', '#b45309');
    case 'waitingCsrf':
      return setBadge('CSRF', '#b45309');
    case 'waitingAppId':
      return setBadge('APP', '#b45309');
    case 'verifyRejected':
      return setBadge('!', '#c2410c');
    default:
      return setBadge('!', '#b91c1c');
  }
}

async function setLastResult(result) {
  await sessionSet(KEY_LAST_RESULT, { ...result, at: Date.now() });
}

// ---------- diagnostics metadata (khong gia tri nhay cam) ----------
// Cache trong bo nho service worker + ghi storage.session co throttle:
// webRequest thay moi request nhanh.vn (anh/font/HTML...) nen ghi storage
// tung request la phi va de cham quota ghi. Su kien quan trong (bat
// CSRF, hook-ready, lookup) ghi ngay (force). Moi cap nhat xep hang noi
// tiep de khong de len nhau. Dau ra luon qua S.sanitizeDiagnostics().
let diagCache = null;
let diagDirty = false;
let diagChain = Promise.resolve();
let diagFlushTimer = null;

async function loadDiagnostics() {
  if (!diagCache) {
    diagCache = S.sanitizeDiagnostics(await sessionGet(KEY_DIAG));
  }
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
      if (force) {
        await flushDiagnostics();
      } else if (!diagFlushTimer) {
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

// ---------- ban bat header that (CSRF + App-Version) ----------
// Ban ghi: {csrfToken?, csrfAt?, csrfSource?, appVersion?,
// appVersionAt?} o storage.session. Tung phan co han dung rieng
// CAPTURE_TTL_MS. csrfSource o day la duong bat chi tiet
// ('webrequest' | 'page-hook-fetch' | 'page-hook-xhr') chi de chan
// doan; payload Edge van dung csrfSource='request-header' nhu cu.
async function getCapture() {
  const rec = (await sessionGet(KEY_CAPTURE)) || null;
  if (!rec) {
    return {
      csrfToken: null, csrfAt: null, csrfSource: null,
      appVersion: null, appVersionAt: null,
      refererAppId: null, refererAppIdAt: null, refererAppIdSource: null,
    };
  }
  const now = Date.now();
  const csrfFresh =
    rec.csrfToken && rec.csrfAt && now - rec.csrfAt <= S.CAPTURE_TTL_MS;
  const appFresh =
    rec.appVersion && rec.appVersionAt && now - rec.appVersionAt <= S.CAPTURE_TTL_MS;
  const refererAppId = S.validRefererAppId(rec.refererAppId);
  const refererFresh =
    refererAppId && rec.refererAppIdAt && now - rec.refererAppIdAt <= S.CAPTURE_TTL_MS;
  return {
    csrfToken: csrfFresh ? rec.csrfToken : null,
    csrfAt: csrfFresh ? rec.csrfAt : null,
    csrfSource: csrfFresh ? rec.csrfSource || null : null,
    appVersion: appFresh ? rec.appVersion : null,
    appVersionAt: appFresh ? rec.appVersionAt : null,
    refererAppId: refererFresh ? refererAppId : null,
    refererAppIdAt: refererFresh ? rec.refererAppIdAt : null,
    refererAppIdSource: refererFresh
      ? S.validRefererAppIdSource(rec.refererAppIdSource)
      : null,
  };
}

function clearCapturedCsrf() {
  // Xep hang cung captureChain (khai bao ben duoi) de ban bat den muon
  // khong ghi de len viec xoa sau khi lien ket xong/bi tu choi.
  captureChain = captureChain
    .then(async () => {
      const rec = (await sessionGet(KEY_CAPTURE)) || {};
      delete rec.csrfToken;
      delete rec.csrfAt;
      delete rec.csrfSource;
      await sessionSet(KEY_CAPTURE, rec);
    })
    .catch(() => {});
  return captureChain;
}

// Ghi mot ban bat (tu webRequest hoac page-hook) vao storage.session +
// diagnostics, roi kich hoat thu lien ket neu dang cho. Cung token trong
// 60s thi khoi ghi lai ban bat (trang goi API lien tuc), nhung van kich
// hoat thu neu dang cho.
let captureChain = Promise.resolve();
function handleCapture(found, source) {
  if (!found) return Promise.resolve();
  captureChain = captureChain
    .then(async () => {
      const rec = (await sessionGet(KEY_CAPTURE)) || {};
      const now = Date.now();
      let changed = false;
      if (found.csrfToken) {
        if (rec.csrfToken !== found.csrfToken || now - (rec.csrfAt || 0) > 60000) {
          rec.csrfToken = found.csrfToken;
          rec.csrfAt = now;
          rec.csrfSource = source;
          changed = true;
        }
      }
      if (found.appVersion) {
        if (rec.appVersion !== found.appVersion || now - (rec.appVersionAt || 0) > 60000) {
          rec.appVersion = found.appVersion;
          rec.appVersionAt = now;
          changed = true;
        }
      }
      const refererAppId = S.validRefererAppId(found.refererAppId);
      const refererAppIdSource = refererAppId
        ? S.validRefererAppIdSource(found.refererAppIdSource)
        : null;
      if (refererAppId) {
        if (
          rec.refererAppId !== refererAppId ||
          rec.refererAppIdSource !== refererAppIdSource ||
          now - (rec.refererAppIdAt || 0) > 60000
        ) {
          rec.refererAppId = refererAppId;
          rec.refererAppIdAt = now;
          rec.refererAppIdSource = refererAppIdSource;
          changed = true;
        }
      } else if (found.csrfToken && rec.refererAppIdAt && now - rec.refererAppIdAt > 5 * 60 * 1000) {
        // CSRF moi ma khong kem ngu canh kenh: appId cu qua 5 phut co the
        // la kenh khac, bo di de attemptLink lay lai tu tab dang mo.
        delete rec.refererAppId;
        delete rec.refererAppIdAt;
        delete rec.refererAppIdSource;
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
          (diag) => S.recordCaptureHashDiag(diag, {
            csrfHashShort,
            csrfDistinctCount: rec.csrfHashShorts.length,
          }),
          true
        );
      }
      if (changed) await sessionSet(KEY_CAPTURE, rec);
      if (found.csrfToken || refererAppId) {
        const pending = await getPending();
        if (pending) scheduleAttemptSoon();
      }
    })
    .catch(() => {});
  return captureChain;
}

// Nghe request that toi nhanh.vn o CA hai moc: onBeforeSendHeaders
// (header trang/extension khac gan truoc) va onSendHeaders (header cuoi
// cung thuc su gui di, ke ca header do service worker cua trang chen
// vao). Chi quan sat, khong chan/sua (khong xin webRequestBlocking).
// Khong loai tabId < 0; chi loai request extension phat sinh
// (S.shouldObserveWebRequest). Diagnostics ghi metadata moi request
// quan sat duoc (throttle ghi storage o noteDiagnostics).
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
      (diag) =>
        S.recordWebRequestDiag(diag, {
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
    // Request CSRF khong kem Referer/document appId: hoi dung tab phat
    // sinh request. attemptLink con doi chieu lai tab truoc khi gui.
    if (found && found.csrfToken && !capture.refererAppId && details.tabId >= 0) {
      chrome.tabs.get(details.tabId)
        .then((tab) => {
          const appId = S.refererAppIdFromUrl(tab && tab.url);
          if (appId) {
            return handleCapture(
              { refererAppId: appId, refererAppIdSource: 'tab' },
              'webrequest-tab'
            );
          }
          return null;
        })
        .catch(() => {});
    }
  };
}

const WEBREQUEST_FILTER = { urls: ['https://nhanh.vn/*', 'https://*.nhanh.vn/*'] };
chrome.webRequest.onBeforeSendHeaders.addListener(
  onWebRequestHeaders('before-send-headers'),
  WEBREQUEST_FILTER,
  ['requestHeaders', 'extraHeaders']
);
chrome.webRequest.onSendHeaders.addListener(
  onWebRequestHeaders('send-headers'),
  WEBREQUEST_FILTER,
  ['requestHeaders', 'extraHeaders']
);

// ---------- pending + alarm retry/backoff ----------
async function getPending() {
  const pending = await sessionGet(KEY_PENDING);
  if (!pending) return null;
  if (Date.now() > pending.expiresAt) {
    const last = await sessionGet(KEY_LAST_RESULT);
    await clearPending();
    const waitingWhat =
      last && last.state === 'waitingCsrf'
        ? 'khi đang chờ request thật trên Nhanh để bắt CSRF'
        : last && last.state === 'verifyRejected'
          ? 'sau khi Nhanh từ chối kiểm chứng phiên'
          : 'trước khi hoàn tất đăng nhập Nhanh';
    await setLastResult({
      state: 'failed',
      code: 'pending_expired',
      pending: false,
      message:
        'Mã ghép đã hết hạn 5 phút ' + waitingWhat +
        '. Bấm lại nút Liên kết Nhanh trên WMS để tạo mã mới.',
    });
    await setBadge('!', '#b91c1c');
    return null;
  }
  return pending;
}

async function clearPending() {
  await sessionRemove(KEY_PENDING);
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  try {
    await chrome.alarms.clear(ALARM_RETRY);
    await chrome.alarms.clear(ALARM_EXPIRE);
  } catch (e) {
    /* alarm la phu, loi thi bo qua */
  }
}

// Dat alarm kiem tra lai theo backoff + alarm het han ma ghep. Goi lai
// nhieu lan khong day lui lich: chi dat khi chua co lich hoac lich da qua.
async function ensureRetryAlarms(pending) {
  try {
    await chrome.alarms.create(ALARM_EXPIRE, { when: pending.expiresAt + 1000 });
    const existing = await chrome.alarms.get(ALARM_RETRY);
    if (existing && existing.scheduledTime > Date.now()) return;
    const step = Math.min(pending.retryStep || 0, RETRY_BACKOFF_SEC.length - 1);
    const when = Math.min(
      Date.now() + RETRY_BACKOFF_SEC[step] * 1000,
      pending.expiresAt
    );
    await chrome.alarms.create(ALARM_RETRY, { when });
  } catch (e) {
    /* alarm la phu; su kien bat CSRF/cookie/tab van kich hoat thu lai */
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm) return;
  if (alarm.name === ALARM_EXPIRE) {
    getPending().catch(() => {}); // getPending tu danh dau het han
    return;
  }
  if (alarm.name !== ALARM_RETRY) return;
  (async () => {
    const pending = await getPending();
    if (!pending) return;
    pending.retryStep = (pending.retryStep || 0) + 1;
    await sessionSet(KEY_PENDING, pending);
    const outcome = await runAttempt(null);
    if (outcome && outcome.pending) {
      // Dang cho ma khong con tab Nhanh nao (nhan vien lo dong): mo lai
      // tab addreturn o nen, khong cuop focus cua tab dang dung.
      await ensureAddReturnTab(false);
      // Van chua co CSRF thi thu kich hoat lookup chi doc tren trang
      // (tran 3 lan/ma ghep + khoang cach o maybeTriggerAutoLookup).
      await maybeTriggerAutoLookup('alarm');
      const still = await getPending();
      if (still) await ensureRetryAlarms(still);
    }
  })().catch(() => {});
});

function scheduleAttemptSoon() {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    runAttempt(null).catch(() => {});
  }, 800);
}

// ---------- tab Nhanh / trang thai dang nhap ----------
async function queryNhanhTabs() {
  try {
    // host_permissions nhanh.vn cho phep query theo URL + doc tab.url cua
    // tab Nhanh ma khong can quyen "tabs" rong hon.
    return (
      (await chrome.tabs.query({
        url: ['https://nhanh.vn/*', 'https://*.nhanh.vn/*'],
      })) || []
    );
  } catch (e) {
    return [];
  }
}

// Lay appId kenh tu tab Nhap hoan kho dang mo khi ban bat CSRF chua kem
// ngu canh. Uu tien tab active; nhieu tab khac kenh ma khong tab nao
// active thi tra null (khong doan). Content script la du phong khi URL
// tab bi rut gon nhung location trang van con appId.
async function resolveRefererAppIdFromTabs() {
  const tabs = await queryNhanhTabs();
  const candidates = [];
  for (const tab of tabs) {
    if (!String(tab.url || '').includes('/ecommerce/manage/addreturn')) continue;
    let appId = S.refererAppIdFromUrl(tab.url);
    let source = appId ? 'tab' : null;
    if (!appId && typeof tab.id === 'number') {
      try {
        const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATE' });
        appId = S.validRefererAppId(resp && resp.refererAppId);
        source = appId ? S.validRefererAppIdSource(resp.refererAppIdSource) || 'content-script' : null;
      } catch (e) {
        /* tab mo truoc khi cap nhat extension */
      }
    }
    if (appId) candidates.push({ appId, source, active: Boolean(tab.active), lastAccessed: tab.lastAccessed || 0 });
  }
  if (!candidates.length) return null;
  const active = candidates.find((c) => c.active);
  if (active) return active;
  const distinct = [...new Set(candidates.map((c) => c.appId))];
  if (distinct.length !== 1) return null;
  return candidates.sort((a, b) => b.lastAccessed - a.lastAccessed)[0];
}

// Mo tab addreturn neu chua co; focus=true thi dua tab len truoc.
// Tra true neu sau khi goi da co tab Nhanh.
async function ensureAddReturnTab(focus) {
  const tabs = await queryNhanhTabs();
  const addReturn = tabs.find((t) =>
    String(t.url || '').includes('/ecommerce/manage/addreturn')
  );
  const target = addReturn || tabs[0];
  if (target && typeof target.id === 'number') {
    if (focus) {
      try {
        await chrome.tabs.update(target.id, { active: true });
        if (typeof target.windowId === 'number') {
          await chrome.windows.update(target.windowId, { focused: true });
        }
      } catch (e) {
        /* tab vua dong, roi xuong tao moi ben duoi neu can */
        return ensureAddReturnTab(false);
      }
    }
    return true;
  }
  try {
    const capture = await getCapture();
    await chrome.tabs.create({
      url: S.addReturnUrlForAppId(capture.refererAppId),
      active: Boolean(focus),
    });
    return true;
  } catch (e) {
    return false;
  }
}

// Phan biet "chua dang nhap" voi "da dang nhap, cho request that":
// tab Nhanh o URL dang nhap hoac co o mat khau (content script bao) thi
// chua dang nhap. Khong co tab/khong hoi duoc thi tra 'unknown' — ben
// goi mac dinh coi la waitingCsrf kem huong dan dang nhap neu bi hoi.
async function detectLoginState() {
  const tabs = await queryNhanhTabs();
  if (!tabs.length) return 'unknown';
  if (tabs.some((t) => S.isLoginUrl(t.url))) return 'notLoggedIn';
  const sorted = tabs.slice().sort((a, b) => {
    const score = (t) =>
      (String(t.url || '').includes('/ecommerce/manage/addreturn') ? 2 : 0) +
      (t.active ? 1 : 0);
    return score(b) - score(a);
  });
  for (const tab of sorted) {
    if (typeof tab.id !== 'number') continue;
    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_PAGE_STATE' });
      if (resp && resp.ok) {
        return resp.hasPasswordField ? 'notLoggedIn' : 'loggedIn';
      }
    } catch (e) {
      /* tab mo truoc khi cai/cap nhat extension -> thu tab khac */
    }
  }
  return 'unknown';
}

// ---------- auto read-only lookup khi LINK ma chua co CSRF ----------
// Nho tab Nhanh (uu tien tab addreturn) kich hoat lookup CHI DOC
// loadhandovers bang co che cua trang (page-hook MAIN world dung
// jQuery/axios + interceptor gan CSRF cua trang). Muc dich duy nhat la
// phat sinh request that mang CSRF cho hook/webRequest bat; extension
// khong nhan body phan hoi, khong tick addreturn, khong ghi gi len
// Nhanh. Chi chay khi: dang co pending, chua bat duoc CSRF, da co
// cookie Nhanh (da dang nhap), chua vuot tran lan va du khoang cach.
// Lan gui lenh khong toi duoc tab/content (tab vua mo dang load, tab mo
// tu truoc khi cap nhat extension) khong tinh vao tran; tabs.onUpdated
// complete se thu lai. Ket qua metadata ve qua PAGE_LOOKUP_RESULT.
async function maybeTriggerAutoLookup(reason) {
  const pending = await getPending();
  if (!pending) return { triggered: false, reason: 'no-pending' };
  const capture = await getCapture();
  if (capture.csrfToken) return { triggered: false, reason: 'has-csrf' };
  const al = pending.autoLookup || { attempts: 0, lastAt: 0, lastTryAt: 0 };
  if ((al.attempts || 0) >= S.MAX_AUTO_LOOKUP_ATTEMPTS) {
    return { triggered: false, reason: 'max-attempts' };
  }
  const now = Date.now();
  if (now - (al.lastTryAt || 0) < S.AUTO_LOOKUP_MIN_INTERVAL_MS) {
    return { triggered: false, reason: 'too-soon' };
  }
  const cookies = await S.collectCookies();
  if (!cookies.length) return { triggered: false, reason: 'no-cookies' };

  const tabs = await queryNhanhTabs();
  const target =
    tabs.find((t) => String(t.url || '').includes('/ecommerce/manage/addreturn')) ||
    tabs.find((t) => typeof t.id === 'number');
  if (!target || typeof target.id !== 'number') {
    noteDiagnostics(
      (diag) => S.recordAutoLookupDiag(diag, { at: now, result: 'no-tab' }),
      true
    );
    return { triggered: false, reason: 'no-tab' };
  }

  // Ghi lastTryAt truoc khi gui de cac kich hoat trung nhau (LINK +
  // tab-complete + alarm) khong ban lenh lien tuc; doc lai pending moi
  // nhat khi ghi de khong de len sends/lastRejected cua attemptLink.
  const fresh = (await getPending()) || pending;
  const freshAl = fresh.autoLookup || { attempts: 0, lastAt: 0, lastTryAt: 0 };
  freshAl.lastTryAt = now;
  fresh.autoLookup = freshAl;
  await sessionSet(KEY_PENDING, fresh);

  let resp = null;
  try {
    resp = await chrome.tabs.sendMessage(target.id, {
      type: 'TRIGGER_READONLY_LOOKUP',
      reason: reason || 'link',
    });
  } catch (e) {
    resp = null;
  }
  if (!resp || !resp.ok) {
    noteDiagnostics(
      (diag) =>
        S.recordAutoLookupDiag(diag, { at: Date.now(), result: 'no-content-script' }),
      true
    );
    return { triggered: false, reason: 'no-content-script' };
  }

  const after = (await getPending()) || fresh;
  const afterAl = after.autoLookup || { attempts: 0, lastAt: 0, lastTryAt: now };
  afterAl.attempts = (afterAl.attempts || 0) + 1;
  afterAl.lastAt = Date.now();
  after.autoLookup = afterAl;
  await sessionSet(KEY_PENDING, after);
  noteDiagnostics(
    (diag) =>
      S.recordAutoLookupDiag(diag, {
        at: afterAl.lastAt,
        attempt: true,
        result: resp.hookReady ? 'sent' : 'hook-not-ready',
      }),
    true
  );
  return { triggered: true, hookReady: Boolean(resp.hookReady) };
}

// ---------- mot lan thu lien ket ----------
// Tra outcome {state, code, message, pending}. Chi gui Edge khi co ca
// cookie lan CSRF (that hoac dan tay); moi lan gui tinh vao MAX_SENDS.
async function attemptLink(pending, manualCsrf) {
  const cookies = await S.collectCookies();
  if (!cookies.length) {
    return {
      state: 'notLoggedIn',
      code: 'no_nhanh_cookies',
      pending: true,
      message:
        'Chưa đăng nhập Nhanh trên Chrome này (chưa có cookie cho trang ' +
        'addreturn). Đăng nhập tài khoản Nhanh của bạn ở tab vừa mở, ' +
        'extension sẽ tự gửi tiếp trong hạn mã ghép.',
    };
  }

  const capture = await getCapture();
  const csrfToken = manualCsrf || capture.csrfToken;
  const csrfSource = manualCsrf ? 'manual-popup' : 'request-header';

  if (!csrfToken) {
    if (pending.lastRejected) {
      return {
        state: 'verifyRejected',
        code: 'session_verify_failed',
        pending: true,
        message:
          'Nhanh đã từ chối kiểm chứng phiên vừa gửi. ' + MSG_GUIDE_REQUEST +
          ' Nếu trang Nhanh đòi đăng nhập lại thì đăng nhập xong tải lại trang.',
      };
    }
    const login = await detectLoginState();
    if (login === 'notLoggedIn') {
      return {
        state: 'notLoggedIn',
        code: 'not_logged_in',
        pending: true,
        message:
          'Chưa đăng nhập Nhanh. Đăng nhập tài khoản Nhanh của bạn ở tab ' +
          'vừa mở; đăng nhập xong extension sẽ tự bắt CSRF từ request thật ' +
          'và tự gửi tiếp trong hạn mã ghép.',
      };
    }
    return {
      state: 'waitingCsrf',
      code: 'waiting_csrf_capture',
      pending: true,
      message:
        'Đã có cookie Nhanh nhưng chưa bắt được CSRF từ request thật. ' +
        MSG_GUIDE_REQUEST,
    };
  }

  let refererAppId = capture.refererAppId;
  let refererAppIdSource = capture.refererAppIdSource;
  if (!refererAppId) {
    const fromTab = await resolveRefererAppIdFromTabs();
    if (fromTab) {
      refererAppId = fromTab.appId;
      refererAppIdSource = fromTab.source;
      await handleCapture(
        { refererAppId, refererAppIdSource },
        'tab-resolve'
      );
    }
  }
  if (!refererAppId) {
    return {
      state: 'waitingAppId',
      code: 'waiting_referer_app_id',
      pending: true,
      message:
        'Đã bắt CSRF nhưng chưa xác định được kênh Shopee/TikTok/Lazada ' +
        'đang mở trên Nhanh nên extension chưa gửi phiên (không đoán kênh). ' +
        'Mở trang Nhập hoàn kho đúng kênh, tải lại trang hoặc thao tác nhẹ ' +
        'để extension bắt appId từ Referer/tab rồi tự gửi tiếp.',
    };
  }

  // Khong gui lai dung cap CSRF+cookie vua bi Nhanh tu choi (ket qua se
  // y het, chi ton luot gui + attempt cua ma ghep). Cho CSRF moi hoac
  // cookie doi (dang nhap lai) roi moi gui tiep.
  const csrfHash = await S.sha256Hex(csrfToken);
  const cookieHash = await S.sha256Hex(S.cookieFingerprintInput(cookies));
  if (
    pending.lastRejected &&
pending.lastRejected.csrfHash === csrfHash &&
    pending.lastRejected.cookieHash === cookieHash &&
    pending.lastRejected.refererAppId === refererAppId
  ) {
    return {
      state: 'verifyRejected',
      code: 'session_verify_failed',
      pending: true,
      message:
        'Nhanh đã từ chối kiểm chứng đúng phiên này nên extension chưa gửi ' +
        'lại. ' + MSG_GUIDE_REQUEST +
        ' Nếu vẫn bị từ chối, đăng nhập lại Nhanh rồi tải lại trang.',
    };
  }

  if (pending.sends >= S.MAX_SENDS) {
    return {
      state: 'failed',
      code: pending.lastRejected ? 'session_verify_failed' : 'max_sends_reached',
      pending: false,
      message: pending.lastRejected
        ? 'Nhanh đã từ chối kiểm chứng phiên sau ' + S.MAX_SENDS +
          ' lần gửi. Đăng nhập lại Nhanh, tải lại trang addreturn rồi tạo ' +
          'mã ghép mới trên WMS và bấm liên kết lại.'
        : 'Đã thử gửi ' + S.MAX_SENDS +
          ' lần chưa thành công. Tạo mã ghép mới trên WMS rồi bấm liên kết lại.',
    };
  }

  pending.sends += 1;
  await sessionSet(KEY_PENDING, pending);

  const result = await S.sendLinkToEdge({
    edgeUrl: pending.edgeUrl,
    anonKey: pending.anonKey,
    pairingCode: pending.pairingCode,
    accountLabel: pending.accountLabel,
    csrfToken,
    csrfSource,
    appVersion: capture.appVersion || undefined,
    refererAppId,
    refererAppIdSource: refererAppIdSource || undefined,
    userAgent: navigator.userAgent,
    cookies,
  });

  if (result.ok) {
    // Lien ket xong thi xoa CSRF da bat, khong giu lai trong phien.
    await clearCapturedCsrf();
    return {
      state: 'linked',
      code: null,
      pending: false,
      message: 'Đã liên kết phiên Nhanh vào WMS.',
    };
  }

  if (result.code === 'session_verify_failed') {
    // Ghi dau van tay cap vua bi tu choi + xoa CSRF da bat de buoc bat
    // request moi; con luot gui thi giu pending cho request/cookie moi.
    pending.lastRejected = { csrfHash, cookieHash, refererAppId, at: Date.now() };
    await sessionSet(KEY_PENDING, pending);
    if (csrfSource === 'request-header') await clearCapturedCsrf();
    if (pending.sends < S.MAX_SENDS) {
      return {
        state: 'verifyRejected',
        code: result.code,
        pending: true,
        nhanhMessages: result.messages || [],
        edgeDiagnostics: result.diagnostics || null,
        message:
          'Nhanh từ chối kiểm chứng phiên vừa gửi (phiên hết hạn, CSRF ' +
          'không khớp cookie, hoặc chưa đăng nhập đúng tài khoản). ' +
          MSG_GUIDE_REQUEST +
          ' Nếu trang Nhanh đòi đăng nhập lại thì đăng nhập xong tải lại trang.',
      };
    }
    return {
      state: 'failed',
      code: result.code,
      pending: false,
      nhanhMessages: result.messages || [],
      edgeDiagnostics: result.diagnostics || null,
      message:
        'Nhanh đã từ chối kiểm chứng phiên sau ' + pending.sends +
        ' lần gửi. Đăng nhập lại Nhanh, tải lại trang addreturn rồi tạo ' +
        'mã ghép mới trên WMS và bấm liên kết lại.',
    };
  }

  return {
    state: 'failed',
    code: result.code,
    pending: false,
    message: result.error,
    nhanhMessages: result.messages || [],
    edgeDiagnostics: result.diagnostics || null,
  };
}

async function finishAttempt(outcome, prevState) {
  await setLastResult(outcome);
  await badgeForOutcome(outcome);
  if (outcome.pending) {
    const pending = await getPending();
    if (pending) await ensureRetryAlarms(pending);
    // Vua chuyen sang bi tu choi: dua tab Nhanh len truoc mot lan de nhan
    // vien tai lai/thao tac ngay, cac lan sau khong cuop focus nua.
    if (outcome.state === 'verifyRejected' && prevState !== 'verifyRejected') {
      await ensureAddReturnTab(true);
    }
  } else {
    await clearPending();
  }
  return outcome;
}

async function runAttempt(manualCsrf) {
  if (attemptInFlight) {
    // Co su kien moi (vd vua bat CSRF) trong luc dang gui: chay lai mot
    // luot sau khi luot hien tai xong, khong bo sot.
    attemptQueued = true;
    return null;
  }
  const pending = await getPending();
  if (!pending) return null;
  attemptInFlight = true;
  try {
    const prev = await sessionGet(KEY_LAST_RESULT);
    const outcome = await attemptLink(pending, manualCsrf);
    return await finishAttempt(outcome, prev && prev.state);
  } finally {
    attemptInFlight = false;
    if (attemptQueued) {
      attemptQueued = false;
      scheduleAttemptSoon();
    }
  }
}

// ---------- bat dau mot phien lien ket (tu WMS hoac popup) ----------
async function startLink(input) {
  const pairingCode = S.normalizePairingCode(input.pairingCode);
  if (pairingCode.length < 12) {
    return {
      ok: false,
      state: 'failed',
      code: 'pairing_code_invalid',
      message: 'Mã ghép không hợp lệ. Tạo mã mới trong WMS rồi thử lại.',
    };
  }
  const edgeUrl = S.validateEdgeUrl(input.edgeUrl || DEFAULT_CFG.edgeUrl);
  if (!edgeUrl) {
    return {
      ok: false,
      state: 'failed',
      code: 'edge_url_not_allowed',
      message: 'Địa chỉ Edge Function không thuộc allowlist của extension. Đã từ chối gửi.',
    };
  }
  const anonKey = String(input.anonKey || '').trim();
  if (!anonKey) {
    return {
      ok: false,
      state: 'failed',
      code: 'missing_anon_key',
      message:
        'Chưa có cấu hình từ WMS. Hãy bấm nút Liên kết Nhanh trên WMS để extension nhận cấu hình, rồi thử lại.',
    };
  }

  const now = Date.now();
  const pending = {
    pairingCode,
    edgeUrl,
    anonKey,
    accountLabel: String(input.accountLabel || '').trim().slice(0, 64) || undefined,
    createdAt: now,
    expiresAt: now + S.PENDING_TTL_MS,
    sends: 0,
    retryStep: 0,
    lastRejected: null,
    autoLookup: { attempts: 0, lastAt: 0, lastTryAt: 0 },
  };
  // Luu pending + config runtime vao storage.session (mat khi dong Chrome).
  // Khong luu cookie o day; CSRF bat duoc nam o ban ghi rieng, han 30 phut.
  await sessionSet(KEY_PENDING, pending);
  await sessionSet(KEY_RUNTIME_CFG, { edgeUrl, anonKey, savedAt: now });
  await setBadge('…', '#b45309');
  await ensureRetryAlarms(pending);

  const outcome = await runAttempt(input.manualCsrf || null);
  if (outcome && outcome.pending) {
    // Dang cho dang nhap / cho request that / cho request moi sau tu choi:
    // mo hoac focus tab addreturn de nhan vien thao tac ngay.
    await ensureAddReturnTab(true);
    // Chua co CSRF (da co cookie): tu kich hoat lookup chi doc bang co
    // che cua trang de phat sinh request that, khong cho nhan vien thao
    // tac tay truoc. Tab vua mo dang load thi lenh chua toi content
    // script; tabs.onUpdated complete se kich hoat lai. Dan tay CSRF
    // thi khong can lookup.
    if (!input.manualCsrf) await maybeTriggerAutoLookup('link');
  }
  return {
    ok: Boolean(outcome && outcome.state !== 'failed'),
    state: outcome ? outcome.state : 'waitingCsrf',
    code: outcome ? outcome.code : 'waiting_csrf_capture',
    message: outcome ? outcome.message : 'Đang chờ request thật trên Nhanh để bắt CSRF.',
    // pendingLogin giu cho WMS ban cu tiep tuc poll; state/code phan biet
    // ro chua dang nhap / cho CSRF / bi tu choi cho WMS ban moi + popup.
    pendingLogin: Boolean(outcome && outcome.pending),
    pending: Boolean(outcome && outcome.pending),
    expiresAt: pending.expiresAt,
  };
}

async function buildStateResponse(extra) {
  const pending = await getPending();
  const last = await sessionGet(KEY_LAST_RESULT);
  const capture = await getCapture();
  if (pending) await ensureRetryAlarms(pending);
  return {
    ok: true,
    version: S.VERSION,
    pending: Boolean(pending),
    pendingExpiresAt: pending ? pending.expiresAt : null,
    state: last ? last.state : null,
    code: last ? last.code : null,
    message: last ? last.message : null,
    lastResult: last || null,
    // Chi bao co/khong + thoi diem/duong bat, khong bao gio tra gia tri CSRF.
    hasCapturedCsrf: Boolean(capture.csrfToken),
    capturedCsrfAt: capture.csrfAt,
    capturedCsrfSource: capture.csrfSource || null,
    hasAppVersion: Boolean(capture.appVersion),
    refererAppId: capture.refererAppId || null,
    refererAppIdSource: capture.refererAppIdSource || null,
    appVersion: capture.appVersion || null,
    // Diagnostics chi metadata (dem/thoi diem/host/path khong query/co
    // che), da qua whitelist sanitizeDiagnostics — popup + WMS STATUS
    // dung de chan doan khi khong bat duoc CSRF.
    diagnostics: await getDiagnostics(),
    ...(extra || {}),
  };
}

// ---------- message tu WMS (externally_connectable) ----------
function isFromWms(sender) {
  const origin =
    sender && sender.origin
      ? sender.origin
      : (() => {
          try {
            return new URL(sender.url).origin;
          } catch (e) {
            return null;
          }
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
    getCapture()
      .then((capture) =>
        sendResponse({
          ok: true,
          version: S.VERSION,
          hasCapturedCsrf: Boolean(capture.csrfToken),
          hasAppVersion: Boolean(capture.appVersion),
    refererAppId: capture.refererAppId || null,
          refererAppIdSource: capture.refererAppIdSource || null,
        })
      )
      .catch(() => sendResponse({ ok: true, version: S.VERSION }));
    return true;
  }
  if (type === 'STATUS' || type === 'WMS_NHANH_STATUS') {
    buildStateResponse()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  if (type === 'LINK' || type === 'WMS_LINK_NHANH') {
    startLink({
      pairingCode: message.pairingCode,
      edgeUrl: message.edgeUrl,
      anonKey: message.anonKey,
      accountLabel: message.accountLabel,
    })
      .then(sendResponse)
      .catch(() =>
        sendResponse({
          ok: false,
          state: 'failed',
          code: 'internal_error',
          message: 'Extension gặp lỗi nội bộ khi liên kết. Thử lại sau.',
        })
      );
    return true;
  }
  sendResponse({ ok: false, code: 'unknown_message' });
  return false;
});

// ---------- message noi bo tu popup + content script Nhanh ----------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const type = message && message.type;

  // Relay tu content script tren tab Nhanh (page-hook MAIN world ->
  // content isolated -> day). Chi nhan khi sender la tab nhanh.vn that;
  // gia tri header van qua S.sanitizeCapture truoc khi luu.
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
        (diag) =>
          S.recordPageHookDiag(diag, {
            at,
            kind: 'ready',
            counters: message.counters,
            hasJquery: message.hasJquery === true,
            hasAxios: message.hasAxios === true,
            refererAppId,
            refererAppIdSource,
          }),
        true
      );
      if (refererAppId) handleCapture({ refererAppId, refererAppIdSource }, 'page-hook-ready');
    } else if (type === 'PAGE_CAPTURE') {
      const found = S.sanitizeCapture({ ...message, refererAppId, refererAppIdSource });
      const via = message.via === 'xhr' ? 'xhr' : 'fetch';
      noteDiagnostics(
        (diag) =>
          S.recordPageHookDiag(diag, {
            at,
            kind: 'capture',
            via,
            path: message.path,
            counters: message.counters,
            hasJquery: message.hasJquery === true,
            hasAxios: message.hasAxios === true,
            hasCsrf: Boolean(found && found.csrfToken),
            refererAppId,
            refererAppIdSource,
          }),
        Boolean(found && found.csrfToken)
      );
      if (found) handleCapture(found, 'page-hook-' + via);
    } else {
      // Ket qua auto lookup: chi metadata co che/HTTP status, trang
      // khong relay body phan hoi. Ban bat CSRF (neu co) da den rieng
      // qua PAGE_CAPTURE/webRequest truoc khi lookup xong.
      noteDiagnostics(
        (diag) =>
          S.recordPageHookDiag(
            S.recordAutoLookupDiag(diag, {
              at,
              mechanism: message.mechanism,
              result: message.result,
              httpStatus: message.httpStatus,
            }),
            {
              at,
              kind: 'lookup-result',
              counters: message.counters,
              hasJquery: message.hasJquery === true,
              hasAxios: message.hasAxios === true,
              refererAppId,
              refererAppIdSource,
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
        tabs.find((t) => t.active && String(t.url || '').includes('/ecommerce/manage/addreturn')) ||
        tabs.find((t) => String(t.url || '').includes('/ecommerce/manage/addreturn')) ||
        tabs.find((t) => t.active) ||
        tabs[0];
      if (target && typeof target.id === 'number') {
        await chrome.tabs.reload(target.id, { bypassCache: true });
        await chrome.tabs.update(target.id, { active: true });
        if (typeof target.windowId === 'number') {
          await chrome.windows.update(target.windowId, { focused: true });
        }
        sendResponse({ ok: true, reloaded: true });
        return;
      }
      await ensureAddReturnTab(true);
      sendResponse({ ok: true, reloaded: false, opened: true });
    })().catch(() => sendResponse({ ok: false, code: 'reload_nhanh_failed' }));
    return true;
  }

  if (type === 'POPUP_RETRY_LINK') {
    (async () => {
      const pending = await getPending();
      if (!pending) {
        sendResponse({
          ok: false,
          state: 'failed',
          code: 'no_pending_link',
          message: 'Chưa có mã ghép đang chờ. Bấm Liên kết Nhanh trên WMS để tạo mã mới, hoặc dán mã ghép thủ công bên dưới.',
        });
        return;
      }
      const outcome = await runAttempt(null);
      if (!outcome || outcome.pending) {
        await ensureAddReturnTab(true);
        await maybeTriggerAutoLookup('popup-retry');
      }
      sendResponse(outcome || {
        ok: true,
        state: 'waitingCsrf',
        code: 'waiting_csrf_capture',
        pending: true,
        message: 'Đang thử liên kết lại, extension sẽ tự gửi khi bắt đủ CSRF và appId kênh.',
      });
    })().catch(() => sendResponse({ ok: false, state: 'failed', code: 'internal_error', message: 'Extension gặp lỗi nội bộ khi thử lại.' }));
    return true;
  }

  if (type === 'POPUP_LINK') {
    (async () => {
      // Uu tien config WMS da truyen trong phien nay; config.js chi la
      // mac dinh edgeUrl (anonKey trong file de trong co chu dich).
      const runtimeCfg = (await sessionGet(KEY_RUNTIME_CFG)) || {};
      const outcome = await startLink({
        pairingCode: message.pairingCode,
        edgeUrl: runtimeCfg.edgeUrl || DEFAULT_CFG.edgeUrl,
        anonKey: runtimeCfg.anonKey || DEFAULT_CFG.anonKey,
        accountLabel: message.accountLabel,
        manualCsrf: String(message.csrfToken || '').trim() || null,
      });
      sendResponse(outcome);
    })().catch(() =>
      sendResponse({
        ok: false,
        state: 'failed',
        code: 'internal_error',
        message: 'Extension gặp lỗi nội bộ khi liên kết. Thử lại sau.',
      })
    );
    return true;
  }
  if (type === 'POPUP_STATE') {
    (async () => {
      const runtimeCfg = (await sessionGet(KEY_RUNTIME_CFG)) || {};
      sendResponse(
        await buildStateResponse({ hasRuntimeConfig: Boolean(runtimeCfg.anonKey) })
      );
    })().catch(() => sendResponse({ ok: false, code: 'internal_error' }));
    return true;
  }
  return false;
});

// ---------- kich hoat thu lai theo su kien that ----------
// Cookie Nhanh thay doi (dang nhap xong thuong set cookie phien moi; cung
// la dau hieu cookie da doi sau khi bi tu choi).
chrome.cookies.onChanged.addListener((changeInfo) => {
  const cookie = changeInfo && changeInfo.cookie;
  if (!cookie || changeInfo.removed) return;
  if (!S.isNhanhDomain(cookie.domain)) return;
  getPending()
    .then((pending) => {
      if (pending) scheduleAttemptSoon();
    })
    .catch(() => {});
});

// Tab Nhanh (dac biet addreturn) load xong sau dang nhap/tai lai trang:
// cap nhat trang thai dang nhap va thu lai neu da co CSRF bat duoc. Neu
// van chua co CSRF thi kich hoat lookup chi doc tren trang vua load (ke
// ca tab extension vua mo luc LINK, luc do content script chua kip nghe
// lenh; tran lan + khoang cach o maybeTriggerAutoLookup).
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo || changeInfo.status !== 'complete') return;
  const url = (tab && tab.url) || '';
  if (!S.isNhanhUrl(url)) return;
  const appId = S.refererAppIdFromUrl(url);
  if (appId && url.includes('/ecommerce/manage/addreturn')) {
    handleCapture({ refererAppId: appId, refererAppIdSource: 'tab' }, 'tab-updated');
  }
  getPending()
    .then(async (pending) => {
      if (!pending) return;
      scheduleAttemptSoon();
      await maybeTriggerAutoLookup('tab-complete');
    })
    .catch(() => {});
});
