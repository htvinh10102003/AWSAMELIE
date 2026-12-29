// WMS Nhanh Session Linker — background service worker (MV3, v0.2.0).
//
// Luong 1 nut: WMS (https://wms.vinhstudio.io.vn) gui message ngoai
//   PING   -> {ok, version}
//   LINK   -> {pairingCode, edgeUrl, anonKey, accountLabel}
//   STATUS -> trang thai lan lien ket gan nhat (de WMS poll sau pendingLogin)
// Background tu thu cookie nhanh.vn + CSRF; du thi gui Edge action "link";
// chua dang nhap/khong CSRF thi mo tab addreturn, luu pending vao
// chrome.storage.session (han 5 phut, KHONG luu cookie/CSRF) va tu thu lai
// khi cookie Nhanh doi hoac tab addreturn load xong (toi da 3 lan gui Edge,
// chi gui khi co CSRF).
//
// Bao mat: chi nhan message ngoai tu dung origin WMS; edgeUrl phai khop
// allowlist cung; khong log gia tri cookie/CSRF/ma ghep/anonKey.
importScripts('config.js', 'shared.js');

const S = globalThis.WMS_LINKER_SHARED;
const DEFAULT_CFG = globalThis.WMS_LINKER_CONFIG || {};

const KEY_PENDING = 'pendingLink';
const KEY_RUNTIME_CFG = 'runtimeConfig';
const KEY_LAST_RESULT = 'lastResult';

let attemptInFlight = false;
let retryTimer = null;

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

async function getPending() {
  const pending = await sessionGet(KEY_PENDING);
  if (!pending) return null;
  if (Date.now() > pending.expiresAt) {
    await clearPending();
    await setLastResult({
      state: 'failed',
      code: 'pending_expired',
      message:
        'Mã ghép đã hết hạn 5 phút trước khi hoàn tất đăng nhập Nhanh. Bấm lại nút Liên kết Nhanh trên WMS.',
    });
    await setBadge('!', '#b91c1c');
    return null;
  }
  return pending;
}

async function clearPending() {
  await sessionRemove(KEY_PENDING);
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

async function setLastResult(result) {
  await sessionSet(KEY_LAST_RESULT, { ...result, at: Date.now() });
}

async function setBadge(text, color) {
  try {
    await chrome.action.setBadgeText({ text: text || '' });
    if (color) await chrome.action.setBadgeBackgroundColor({ color });
  } catch (e) {
    /* badge la phu, loi thi bo qua */
  }
}

// ---------- CSRF ----------
async function askContentScriptForCsrf() {
  let tabs = [];
  try {
    // host_permissions nhanh.vn cho phep query theo URL + doc tab.url cua
    // tab Nhanh ma khong can quyen "tabs" rong hon.
    tabs = await chrome.tabs.query({
      url: ['https://nhanh.vn/*', 'https://*.nhanh.vn/*'],
    });
  } catch (e) {
    return null;
  }
  // Uu tien tab addreturn, sau do tab dang active.
  const sorted = (tabs || []).slice().sort((a, b) => {
    const score = (t) =>
      (String(t.url || '').includes('/ecommerce/manage/addreturn') ? 2 : 0) +
      (t.active ? 1 : 0);
    return score(b) - score(a);
  });
  for (const tab of sorted) {
    if (typeof tab.id !== 'number') continue;
    try {
      const resp = await chrome.tabs.sendMessage(tab.id, { type: 'GET_CSRF' });
      if (resp && resp.ok && resp.csrfToken) return String(resp.csrfToken);
    } catch (e) {
      /* tab chua co content script (mo truoc khi cai ext) -> thu tab khac */
    }
  }
  return null;
}

async function collectCsrf(cookies, manualCsrf) {
  if (manualCsrf) return manualCsrf;
  const fromCookie = S.findCsrfInCookies(cookies);
  if (fromCookie) return fromCookie;
  const fromPage = await askContentScriptForCsrf();
  if (fromPage) return fromPage;
  return S.fetchCsrfFromAddReturnHtml();
}

// ---------- mo tab dang nhap / addreturn ----------
async function openAddReturnTab() {
  try {
    const existing = await chrome.tabs.query({
      url: 'https://nhanh.vn/ecommerce/manage/addreturn*',
    });
    if (existing && existing.length && typeof existing[0].id === 'number') {
      await chrome.tabs.update(existing[0].id, { active: true });
      if (typeof existing[0].windowId === 'number') {
        await chrome.windows.update(existing[0].windowId, { focused: true });
      }
      return;
    }
  } catch (e) {
    /* roi xuong tao tab moi */
  }
  await chrome.tabs.create({ url: S.ADDRETURN_URL, active: true });
}

// ---------- mot lan thu lien ket ----------
// Tra ve {state: 'linked'|'pendingLogin'|'failed', ...}.
// Chi gui Edge khi co ca cookie lan CSRF; moi lan gui tinh vao MAX_SENDS.
async function attemptLink(pending, manualCsrf) {
  const cookies = await S.collectCookies();
  if (!cookies.length) {
    return {
      state: 'pendingLogin',
      code: 'no_nhanh_cookies',
      message:
        'Chưa thấy cookie nhanh.vn. Đăng nhập tài khoản Nhanh dịch vụ ở tab vừa mở, extension sẽ tự gửi tiếp trong 5 phút.',
    };
  }
  const csrfToken = await collectCsrf(cookies, manualCsrf);
  if (!csrfToken) {
    return {
      state: 'pendingLogin',
      code: 'csrf_not_found',
      message:
        'Chưa tìm thấy CSRF token trên web Nhanh. Mở/đăng nhập trang Nhanh ở tab vừa mở, extension sẽ tự thử lại; vẫn không được thì dán CSRF trong popup extension.',
    };
  }
  if (pending.sends >= S.MAX_SENDS) {
    return {
      state: 'failed',
      code: 'max_sends_reached',
      message:
        'Đã thử gửi ' + S.MAX_SENDS + ' lần chưa thành công. Tạo mã ghép mới trên WMS rồi bấm liên kết lại.',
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
    userAgent: navigator.userAgent,
    cookies,
  });

  if (result.ok) {
    return {
      state: 'linked',
      code: null,
      message: 'Đã liên kết phiên Nhanh vào WMS.',
    };
  }
  // Phien chua dang nhap/het han: giu pending de dang nhap xong tu gui lai
  // (van con han ma ghep + chua het luot gui). Loi khac la chung cuoc.
  if (result.code === 'session_verify_failed' && pending.sends < S.MAX_SENDS) {
    return {
      state: 'pendingLogin',
      code: result.code,
      message:
        'Phiên Nhanh chưa hợp lệ (chưa đăng nhập hoặc đã hết hạn). Đăng nhập lại ở tab Nhanh, extension sẽ tự gửi tiếp trong thời hạn mã ghép.',
    };
  }
  return { state: 'failed', code: result.code, message: result.error };
}

async function finishAttempt(outcome) {
  await setLastResult(outcome);
  if (outcome.state === 'linked') {
    await clearPending();
    await setBadge('OK', '#047857');
  } else if (outcome.state === 'failed') {
    await clearPending();
    await setBadge('!', '#b91c1c');
  } else {
    await setBadge('…', '#b45309');
  }
  return outcome;
}

async function runAttempt(manualCsrf) {
  if (attemptInFlight) return null;
  const pending = await getPending();
  if (!pending) return null;
  attemptInFlight = true;
  try {
    const outcome = await attemptLink(pending, manualCsrf);
    return await finishAttempt(outcome);
  } finally {
    attemptInFlight = false;
  }
}

function scheduleRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    runAttempt(null).catch(() => {});
  }, 1500);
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
  };
  // Luu pending + config runtime vao storage.session (mat khi dong Chrome).
  // Khong luu cookie/CSRF o day.
  await sessionSet(KEY_PENDING, pending);
  await sessionSet(KEY_RUNTIME_CFG, { edgeUrl, anonKey, savedAt: now });
  await setBadge('…', '#b45309');

  const outcome = await runAttempt(input.manualCsrf || null);
  if (outcome && outcome.state === 'pendingLogin') {
    await openAddReturnTab();
  }
  return {
    ok: Boolean(outcome && outcome.state !== 'failed'),
    state: outcome ? outcome.state : 'pendingLogin',
    code: outcome ? outcome.code : null,
    message: outcome ? outcome.message : 'Đang chờ đăng nhập Nhanh.',
    pendingLogin: Boolean(outcome && outcome.state === 'pendingLogin'),
    expiresAt: pending.expiresAt,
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
    sendResponse({ ok: true, version: S.VERSION });
    return false;
  }
  if (type === 'STATUS' || type === 'WMS_NHANH_STATUS') {
    (async () => {
      const pending = await getPending();
      const last = await sessionGet(KEY_LAST_RESULT);
      sendResponse({
        ok: true,
        version: S.VERSION,
        pending: Boolean(pending),
        pendingExpiresAt: pending ? pending.expiresAt : null,
        lastResult: last || null,
      });
    })();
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

// ---------- message noi bo tu popup ----------
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  const type = message && message.type;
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
      const pending = await getPending();
      const last = await sessionGet(KEY_LAST_RESULT);
      sendResponse({
        ok: true,
        version: S.VERSION,
        hasRuntimeConfig: Boolean(runtimeCfg.anonKey),
        pending: Boolean(pending),
        pendingExpiresAt: pending ? pending.expiresAt : null,
        lastResult: last || null,
      });
    })();
    return true;
  }
  return false;
});

// ---------- tu thu lai khi dang nhap Nhanh xong ----------
// Cookie Nhanh thay doi (dang nhap xong thuong set cookie phien moi).
chrome.cookies.onChanged.addListener((changeInfo) => {
  const cookie = changeInfo && changeInfo.cookie;
  if (!cookie || changeInfo.removed) return;
  if (!S.isNhanhDomain(cookie.domain)) return;
  getPending()
    .then((pending) => {
      if (pending) scheduleRetry();
    })
    .catch(() => {});
});

// Tab Nhanh (dac biet addreturn) load xong sau dang nhap.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo || changeInfo.status !== 'complete') return;
  const url = (tab && tab.url) || '';
  if (!S.isNhanhUrl(url)) return;
  getPending()
    .then((pending) => {
      if (pending) scheduleRetry();
    })
    .catch(() => {});
});
