// Logic dung chung cho background service worker va popup (v0.3.3).
// Nap bang importScripts() trong service worker va <script> trong popup.
// KHONG log gia tri cookie/CSRF/ma ghep/anonKey o bat ky dau.
//
// CSRF KHONG doan tu cookie/meta/storage/HTML (v0.2.0 doan sai nen Nhanh
// tu choi verify). Chi lay tu header that Npos-Csrf-Token-V1 (+
// App-Version) cua request trang Nhanh gui di, bat bang 2 duong song song:
//   1. webRequest onBeforeSendHeaders + onSendHeaders (background);
//   2. page-hook.js o MAIN world document_start hook fetch/XHR, relay qua
//      content script isolated ve background (v0.3.3).
// Du phong duy nhat con lai: Owner dan tay CSRF trong popup.
//
// v0.3.3 them diagnostics CHI metadata (dem/thoi diem/host/path khong
// query/co-khong CSRF/co che lookup) de chan doan khi khong bat duoc
// CSRF. sanitizeDiagnostics() la whitelist cung: du ban ghi trong storage
// co bi nhiem truong la (vd csrfToken) thi dau ra popup/STATUS cung
// khong bao gio chua gia tri nhay cam.
(function () {
  'use strict';

  var VERSION = '0.3.3';
  var WMS_ORIGIN = 'https://wms.vinhstudio.io.vn';
  // Allowlist cung: chi dung mot Edge Function nay, ke ca khi WMS gui
  // edgeUrl khac trong message LINK.
  var EDGE_URL_ALLOWLIST =
    'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web';
  var ADDRETURN_URL =
    'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023';
  var ADDRETURN_HOST = 'nhanh.vn';
  var BUSINESS_ID_DEFAULT = 176023;
  var PENDING_TTL_MS = 5 * 60 * 1000; // khop han ma ghep 5 phut phia Edge
  var MAX_SENDS = 3; // toi da 3 lan gui Edge cho mot pending (ke ca lan dau)
  // CSRF/App-Version bat duoc chi dung trong 30 phut ke tu request that;
  // qua han coi nhu chua bat, cho request moi. Ban ghi nam o
  // chrome.storage.session nen dong Chrome la mat, khong luu lau dai.
  var CAPTURE_TTL_MS = 30 * 60 * 1000;
  // Auto read-only lookup (v0.3.3): khi LINK ma chua co CSRF, nho trang
  // Nhanh tu goi endpoint CHI DOC loadhandovers bang co che cua trang
  // (jQuery/axios + interceptor gan CSRF cua trang) de phat sinh request
  // that cho hook/webRequest bat. KHONG tick addreturn, khong ghi gi.
  // Toi da 3 lan cho mot ma ghep, cach nhau it nhat 15 giay.
  var MAX_AUTO_LOOKUP_ATTEMPTS = 3;
  var AUTO_LOOKUP_MIN_INTERVAL_MS = 15 * 1000;

  function isNhanhDomain(domain) {
    var d = String(domain || '').toLowerCase().replace(/^\./, '');
    return d === 'nhanh.vn' || d.endsWith('.nhanh.vn');
  }

  function isNhanhUrl(url) {
    try {
      var u = new URL(String(url || ''));
      return u.protocol === 'https:' && isNhanhDomain(u.hostname);
    } catch (e) {
      return false;
    }
  }

  function isLoginUrl(url) {
    try {
      var u = new URL(String(url || ''));
      return /login|signin|sign-in|dang-nhap/i.test(u.pathname);
    } catch (e) {
      return false;
    }
  }

  // Chi chap nhan dung Edge Function trong allowlist (cho phep "/" cuoi).
  function validateEdgeUrl(edgeUrl) {
    try {
      var u = new URL(String(edgeUrl || ''));
      var normalized = u.origin + u.pathname.replace(/\/+$/, '');
      return normalized === EDGE_URL_ALLOWLIST ? EDGE_URL_ALLOWLIST : null;
    } catch (e) {
      return null;
    }
  }

  function normalizePairingCode(code) {
    return String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  }

  // --- validate tung gia tri bat duoc (dung chung webRequest/page-hook) ---
  function validCsrfToken(value) {
    if (typeof value !== 'string') return null;
    var v = value.trim();
    return v.length >= 8 && v.length <= 4096 ? v : null;
  }

  function validAppVersion(value) {
    if (typeof value !== 'string') return null;
    var v = value.trim();
    // App-Version chi la chuoi phien ban, khong phai bi mat; van gioi han
    // do dai/ky tu de khong chuyen rac vao payload Edge.
    return v && v.length <= 128 && /^[A-Za-z0-9._\-+ ]+$/.test(v) ? v : null;
  }

  // Chuan hoa ban bat tu page-hook relay ({csrfToken, appVersion} tho).
  // Tra null khi khong co phan nao hop le.
  var REFERER_APP_IDS = { 8195: true, 8855: true, 8142: true };
  function validRefererAppId(value) {
    var n = Number(value);
    return REFERER_APP_IDS[n] ? n : null;
  }
  function refererAppIdFromUrl(url) {
    if (!isNhanhUrl(url)) return null;
    try {
      return validRefererAppId(new URL(String(url || '')).searchParams.get('appId'));
    } catch (e) {
      return null;
    }
  }

  var REFERER_APP_ID_SOURCES = {
    'request-header-referer': true,
    'document-url': true,
    initiator: true,
    'request-url': true,
    tab: true,
    'page-hook': true,
    'content-script': true,
  };
  function validRefererAppIdSource(value) {
    var v = String(value || '').toLowerCase();
    return REFERER_APP_ID_SOURCES[v] ? v : null;
  }

  // appId cua kenh dang mo nam o Referer/document/initiator/tab, KHONG
  // nam o URL API addreturn/loadhandovers (chi co businessId). Chi nhan
  // URL nhanh.vn + appId allowlist; khong bao gio mac dinh Shopee.
  function refererAppIdFromWebRequest(details) {
    if (!details || typeof details !== 'object') return null;
    var headers = Array.isArray(details.requestHeaders) ? details.requestHeaders : [];
    for (var i = 0; i < headers.length; i++) {
      var h = headers[i];
      if (h && String(h.name || '').toLowerCase() === 'referer') {
        var fromHeader = refererAppIdFromUrl(h.value);
        if (fromHeader) {
          return { refererAppId: fromHeader, refererAppIdSource: 'request-header-referer' };
        }
      }
    }
    var candidates = [
      [details.documentUrl, 'document-url'],
      [details.initiator, 'initiator'],
      [details.url, 'request-url'],
    ];
    for (var j = 0; j < candidates.length; j++) {
      var appId = refererAppIdFromUrl(candidates[j][0]);
      if (appId) return { refererAppId: appId, refererAppIdSource: candidates[j][1] };
    }
    return null;
  }

  function addReturnUrlForAppId(appId) {
    var valid = validRefererAppId(appId);
    return ADDRETURN_URL + (valid ? '&appId=' + valid : '');
  }

  function sanitizeCapture(input) {
    if (!input || typeof input !== 'object') return null;
    var csrfToken = validCsrfToken(input.csrfToken);
    var appVersion = validAppVersion(input.appVersion);
    var refererAppId = validRefererAppId(input.refererAppId);
    var refererAppIdSource = refererAppId
      ? validRefererAppIdSource(input.refererAppIdSource)
      : null;
    if (!csrfToken && !appVersion && !refererAppId) return null;
    return {
      csrfToken: csrfToken,
      appVersion: appVersion,
      refererAppId: refererAppId,
      refererAppIdSource: refererAppIdSource,
    };
  }

  // Rut CSRF + App-Version tu header cua mot request that toi nhanh.vn.
  // Ten header khong phan biet hoa/thuong. Tra null khi request khong mang
  // ca hai header (da so request tinh/HTML la vay) de background bo qua.
  function extractCaptureFromHeaders(headers) {
    var csrfToken = null;
    var appVersion = null;
    var refererAppId = null;
    var list = Array.isArray(headers) ? headers : [];
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      if (!h || typeof h.name !== 'string') continue;
      var name = h.name.toLowerCase();
      if (name === 'npos-csrf-token-v1') {
        csrfToken = validCsrfToken(h.value) || csrfToken;
      } else if (name === 'app-version' || name === 'x-app-version') {
        if (!appVersion) appVersion = validAppVersion(h.value);
      } else if (name === 'referer' && !refererAppId) {
        refererAppId = refererAppIdFromUrl(h.value);
      }
    }
    if (!csrfToken && !appVersion && !refererAppId) return null;
    return {
      csrfToken: csrfToken,
      appVersion: appVersion,
      refererAppId: refererAppId,
      refererAppIdSource: refererAppId ? 'request-header-referer' : null,
    };
  }

  // --- webRequest: request nao duoc quan sat (v0.3.3) ---
  // KHONG loai tabId < 0 nua: request trang Nhanh di qua service worker
  // cua trang / prerender co tabId = -1, v0.3.0 loai thang nen co the hut
  // dung request mang CSRF. Chi loai request do extension phat sinh
  // (initiator chrome-extension://...), ke ca extension khac: CSRF trong
  // request do extension tu tao khong phai header trang Nhanh gan.
  function isExtensionInitiator(initiator) {
    return /^(chrome|moz|safari-web)-extension:\/\//i.test(String(initiator || ''));
  }

  function shouldObserveWebRequest(details) {
    if (!details || !isNhanhUrl(details.url)) return false;
    if (isExtensionInitiator(details.initiator)) return false;
    return true;
  }

  // --- auto read-only lookup: payload loadhandovers (chi doc) ---
  // Trung mau Edge nhanh-return-web buildHandoversForm (types[0]=1,
  // mode=16, act=loadhandovers). page-hook.js lap lai chuoi nay o MAIN
  // world (khong nap duoc shared.js) — sua o day thi sua ca ben do.
  function validateBusinessId(value) {
    var n = Number(value);
    return Number.isInteger(n) && n > 0 && n <= 999999999
      ? n
      : BUSINESS_ID_DEFAULT;
  }

  function buildReadonlyLookupBody(businessId) {
    return (
      'types%5B0%5D=1&mode=16&act=loadhandovers&businessId=' +
      validateBusinessId(businessId)
    );
  }

  function buildReadonlyLookupUrl(businessId) {
    return (
      'https://nhanh.vn/ecommerce/manage/loadorderdata' +
      '?act=loadhandovers&businessId=' +
      validateBusinessId(businessId)
    );
  }

  // --- diagnostics metadata (whitelist, khong gia tri nhay cam) ---
  function diagCount(v) {
    var n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1000000) : 0;
  }
  function diagTime(v) {
    var n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
  }
  function diagEnum(v) {
    var s = String(v || '').toLowerCase();
    return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(s) ? s : null;
  }
  function diagPath(urlOrPath) {
    var raw = String(urlOrPath || '');
    var path = raw;
    try {
      path = new URL(raw).pathname;
    } catch (e) {
      path = raw.split(/[?#]/)[0];
    }
    if (!path || path.charAt(0) !== '/') return null;
    // Chi pathname, bo query/fragment (query co the chua ma don/token).
    return path.slice(0, 160);
  }
  function diagHost(url) {
    try {
      var h = new URL(String(url || '')).hostname.toLowerCase();
      return isNhanhDomain(h) ? h : null;
    } catch (e) {
      return null;
    }
  }
  function diagBool(v) {
    return v === true ? true : v === false ? false : null;
  }

  function emptyDiagnostics() {
    return {
      webRequest: {
        seen: 0, withCsrf: 0, withAppVersion: 0,
        lastAt: null, lastEvent: null, lastMethod: null, lastHost: null,
        lastPath: null, lastTabId: null, lastType: null,
        lastHasCsrf: null, lastHasAppVersion: null,
        lastCsrfAt: null, lastCsrfEvent: null, lastCsrfPath: null,
        lastRefererAppId: null, lastRefererAppIdSource: null,
      },
      pageHook: {
        readyAt: null, lastSeenAt: null,
        fetchSeen: 0, xhrSeen: 0, fetchWithCsrf: 0, xhrWithCsrf: 0,
        lastCaptureAt: null, lastCaptureVia: null, lastCapturePath: null,
        hasJquery: null, hasAxios: null,
        refererAppId: null, refererAppIdSource: null,
      },
      autoLookup: {
        attempts: 0, lastAt: null, lastMechanism: null,
        lastResult: null, lastHttpStatus: null, lastResultAt: null,
      },
      capture: {
        source: null, at: null, csrfHashShort: null, csrfDistinctCount: 0,
        refererAppId: null, refererAppIdSource: null,
      },
    };
  }

  // Whitelist cung dau ra diagnostics: chi cac truong metadata tren, ep
  // kieu tung truong. Moi truong la (ke ca csrfToken/cookie neu lo nam
  // trong storage) deu bi bo.
  function sanitizeDiagnostics(input) {
    var out = emptyDiagnostics();
    if (!input || typeof input !== 'object') return out;
    var wr = input.webRequest || {};
    out.webRequest.seen = diagCount(wr.seen);
    out.webRequest.withCsrf = diagCount(wr.withCsrf);
    out.webRequest.withAppVersion = diagCount(wr.withAppVersion);
    out.webRequest.lastAt = diagTime(wr.lastAt);
    out.webRequest.lastEvent = diagEnum(wr.lastEvent);
    out.webRequest.lastMethod = diagEnum(wr.lastMethod);
    out.webRequest.lastHost =
      wr.lastHost && isNhanhDomain(wr.lastHost) ? String(wr.lastHost).toLowerCase() : null;
    out.webRequest.lastPath = diagPath(wr.lastPath);
    out.webRequest.lastTabId =
      Number.isInteger(wr.lastTabId) && wr.lastTabId >= -1 && wr.lastTabId < 100000000
        ? wr.lastTabId
        : null;
    out.webRequest.lastType = diagEnum(wr.lastType);
    out.webRequest.lastHasCsrf = diagBool(wr.lastHasCsrf);
    out.webRequest.lastHasAppVersion = diagBool(wr.lastHasAppVersion);
    out.webRequest.lastCsrfAt = diagTime(wr.lastCsrfAt);
    out.webRequest.lastCsrfEvent = diagEnum(wr.lastCsrfEvent);
    out.webRequest.lastCsrfPath = diagPath(wr.lastCsrfPath);
    out.webRequest.lastRefererAppId = validRefererAppId(wr.lastRefererAppId);
    out.webRequest.lastRefererAppIdSource = out.webRequest.lastRefererAppId
      ? validRefererAppIdSource(wr.lastRefererAppIdSource)
      : null;

    var ph = input.pageHook || {};
    out.pageHook.readyAt = diagTime(ph.readyAt);
    out.pageHook.lastSeenAt = diagTime(ph.lastSeenAt);
    out.pageHook.fetchSeen = diagCount(ph.fetchSeen);
    out.pageHook.xhrSeen = diagCount(ph.xhrSeen);
    out.pageHook.fetchWithCsrf = diagCount(ph.fetchWithCsrf);
    out.pageHook.xhrWithCsrf = diagCount(ph.xhrWithCsrf);
    out.pageHook.lastCaptureAt = diagTime(ph.lastCaptureAt);
    out.pageHook.lastCaptureVia = diagEnum(ph.lastCaptureVia);
    out.pageHook.lastCapturePath = diagPath(ph.lastCapturePath);
    out.pageHook.hasJquery = diagBool(ph.hasJquery);
    out.pageHook.hasAxios = diagBool(ph.hasAxios);
    out.pageHook.refererAppId = validRefererAppId(ph.refererAppId);
    out.pageHook.refererAppIdSource = out.pageHook.refererAppId
      ? validRefererAppIdSource(ph.refererAppIdSource)
      : null;

    var al = input.autoLookup || {};
    out.autoLookup.attempts = diagCount(al.attempts);
    out.autoLookup.lastAt = diagTime(al.lastAt);
    out.autoLookup.lastMechanism = diagEnum(al.lastMechanism);
    out.autoLookup.lastResult = diagEnum(al.lastResult);
    out.autoLookup.lastHttpStatus =
      Number.isInteger(al.lastHttpStatus) && al.lastHttpStatus >= 100 && al.lastHttpStatus <= 599
        ? al.lastHttpStatus
        : null;
    out.autoLookup.lastResultAt = diagTime(al.lastResultAt);

    var cap = input.capture || {};
    out.capture.source = diagEnum(cap.source);
    out.capture.at = diagTime(cap.at);
    out.capture.csrfHashShort =
      typeof cap.csrfHashShort === 'string' && /^[0-9a-f]{12}$/.test(cap.csrfHashShort)
        ? cap.csrfHashShort
        : null;
    out.capture.csrfDistinctCount = diagCount(cap.csrfDistinctCount);
    out.capture.refererAppId = validRefererAppId(cap.refererAppId);
    out.capture.refererAppIdSource = out.capture.refererAppId
      ? validRefererAppIdSource(cap.refererAppIdSource)
      : null;
    return out;
  }

  // Ghi 1 request webRequest vao diagnostics. meta chi metadata:
  // {at,event,method,url,tabId,type,hasCsrf,hasAppVersion}.
  function recordWebRequestDiag(diag, meta) {
    var out = sanitizeDiagnostics(diag);
    var m = meta || {};
    var at = diagTime(m.at) || Date.now();
    var wr = out.webRequest;
    wr.seen += 1;
    if (m.hasCsrf) wr.withCsrf += 1;
    if (m.hasAppVersion) wr.withAppVersion += 1;
    wr.lastAt = at;
    wr.lastEvent = diagEnum(m.event);
    wr.lastMethod = diagEnum(String(m.method || '').toLowerCase());
    wr.lastHost = diagHost(m.url);
    wr.lastPath = diagPath(m.url);
    wr.lastTabId = Number.isInteger(m.tabId) ? m.tabId : null;
    wr.lastType = diagEnum(m.type);
    wr.lastHasCsrf = Boolean(m.hasCsrf);
    wr.lastHasAppVersion = Boolean(m.hasAppVersion);
    var wrAppId = validRefererAppId(m.refererAppId);
    if (wrAppId) {
      wr.lastRefererAppId = wrAppId;
      wr.lastRefererAppIdSource = validRefererAppIdSource(m.refererAppIdSource);
    }
    if (m.hasCsrf) {
      wr.lastCsrfAt = at;
      wr.lastCsrfEvent = diagEnum(m.event);
      wr.lastCsrfPath = diagPath(m.url);
      out.capture = {
        ...out.capture,
        source: 'webrequest',
        at: at,
        refererAppId: wrAppId,
        refererAppIdSource: wrAppId ? validRefererAppIdSource(m.refererAppIdSource) : null,
      };
    }
    return sanitizeDiagnostics(out);
  }

  // Ghi su kien page-hook. meta: {at,kind:'ready'|'capture',via,url|path,
  // counters:{fetchSeen,xhrSeen,fetchWithCsrf,xhrWithCsrf},
  // hasJquery,hasAxios,hasCsrf}. counters la so luy ke trong trang nen
  // lay max, khong cong don (tranh dem trung khi relay lai).
  function recordPageHookDiag(diag, meta) {
    var out = sanitizeDiagnostics(diag);
    var m = meta || {};
    var at = diagTime(m.at) || Date.now();
    var ph = out.pageHook;
    ph.lastSeenAt = at;
    if (m.kind === 'ready' && !ph.readyAt) ph.readyAt = at;
    var c = m.counters || {};
    ph.fetchSeen = Math.max(ph.fetchSeen, diagCount(c.fetchSeen));
    ph.xhrSeen = Math.max(ph.xhrSeen, diagCount(c.xhrSeen));
    ph.fetchWithCsrf = Math.max(ph.fetchWithCsrf, diagCount(c.fetchWithCsrf));
    ph.xhrWithCsrf = Math.max(ph.xhrWithCsrf, diagCount(c.xhrWithCsrf));
    if (typeof m.hasJquery === 'boolean') ph.hasJquery = m.hasJquery;
    if (typeof m.hasAxios === 'boolean') ph.hasAxios = m.hasAxios;
    var phAppId = validRefererAppId(m.refererAppId);
    if (phAppId) {
      ph.refererAppId = phAppId;
      ph.refererAppIdSource = validRefererAppIdSource(m.refererAppIdSource);
    }
    if (m.kind === 'capture') {
      ph.lastCaptureAt = at;
      ph.lastCaptureVia = diagEnum(m.via);
      ph.lastCapturePath = diagPath(m.url || m.path);
      if (m.hasCsrf) {
        out.capture = {
          ...out.capture,
          source: 'page-hook-' + (diagEnum(m.via) || 'unknown'),
          at: at,
          refererAppId: phAppId,
          refererAppIdSource: phAppId ? validRefererAppIdSource(m.refererAppIdSource) : null,
        };
      }
    }
    return sanitizeDiagnostics(out);
  }

  // Ghi auto lookup. meta: {at,attempt:boolean,mechanism,result,httpStatus}.
  // attempt=true khi da gui lenh vao tab (dem luot); result la ket qua
  // metadata trang bao ve (khong kem body phan hoi).
  function recordAutoLookupDiag(diag, meta) {
    var out = sanitizeDiagnostics(diag);
    var m = meta || {};
    var at = diagTime(m.at) || Date.now();
    var al = out.autoLookup;
    if (m.attempt) {
      al.attempts += 1;
      al.lastAt = at;
    }
    if (m.mechanism) al.lastMechanism = diagEnum(m.mechanism);
    if (m.result) {
      al.lastResult = diagEnum(m.result);
      al.lastResultAt = at;
      al.lastHttpStatus =
        Number.isInteger(m.httpStatus) ? m.httpStatus : null;
    }
    return sanitizeDiagnostics(out);
  }

  // Ghi hash rut gon CSRF + so token khac nhau da thay trong phien
  // Chrome. Chi hash, khong bao gio ghi gia tri token.
  function recordCaptureHashDiag(diag, meta) {
    var out = sanitizeDiagnostics(diag);
    var m = meta || {};
    if (typeof m.csrfHashShort === 'string' && /^[0-9a-f]{12}$/.test(m.csrfHashShort)) {
      out.capture.csrfHashShort = m.csrfHashShort;
    }
    out.capture.csrfDistinctCount = diagCount(m.csrfDistinctCount);
    return sanitizeDiagnostics(out);
  }

  // KHONG dedupe theo ten: trinh duyet co the gui nhieu cookie cung ten
  // o domain/path khac nhau va Nhanh co the doc dung ban bi dedupe lam
  // mat. Sap xep on dinh theo quy tac header Cookie: path dai truoc;
  // cung do dai path thi giu nguyen thu tu chrome.cookies.getAll tra ve.
  function orderCookiesForBrowser(cookies) {
    return (cookies || [])
      .map(function (c, index) { return { cookie: c, index: index }; })
      .filter(function (x) {
        return x.cookie && x.cookie.name && isNhanhDomain(x.cookie.domain);
      })
      .sort(function (a, b) {
        var byPath =
          String(b.cookie.path || '/').length - String(a.cookie.path || '/').length;
        return byPath || a.index - b.index;
      })
      .map(function (x) { return x.cookie; });
  }

  // Metadata cookie an toan: khong value, giu thu tu/trung ten.
  function cookieMetadata(cookies) {
    return (cookies || []).slice(0, 60).map(function (c) {
      return {
        name: String(c.name || '').slice(0, 200),
        domain: String(c.domain || '').toLowerCase().slice(0, 200),
        path: String(c.path || '/').slice(0, 200),
        valueLength: String(c.value || '').length,
        secure: c.secure === true,
        httpOnly: c.httpOnly === true,
        hostOnly: c.hostOnly === true,
        sameSite: typeof c.sameSite === 'string' ? c.sameSite.slice(0, 32) : null,
        expirationDate:
          typeof c.expirationDate === 'number' ? c.expirationDate : null,
      };
    });
  }

  // Chi doc cookie trinh duyet se gui kem dung URL addreturn (getAll theo
  // url loc san domain/path/secure khop), giu trung ten + thu tu header.
  async function collectCookies() {
    var all = await chrome.cookies.getAll({ url: ADDRETURN_URL });
    return orderCookiesForBrowser(all || []).map(function (c) {
      return {
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path || '/',
        expirationDate:
          typeof c.expirationDate === 'number' ? c.expirationDate : null,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        hostOnly: Boolean(c.hostOnly),
        sameSite: c.sameSite || null,
      };
    });
  }

  // Bam SHA-256 (hex) de ghi dau van tay CSRF/cookie da bi Nhanh tu choi
  // ma khong luu gia tri that vao pending.
  async function sha256Hex(text) {
    var digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(String(text || ''))
    );
    return Array.from(new Uint8Array(digest))
      .map(function (b) { return b.toString(16).padStart(2, '0'); })
      .join('');
  }

  function cookieFingerprintInput(cookies) {
    // Giu thu tu gui + domain/path: doi thu tu hoac mat cookie trung ten
    // deu la goi phien khac, khong duoc coi la cung cap da bi tu choi.
    return (cookies || [])
      .map(function (c) {
        return [c.name, c.domain || '', c.path || '/', c.value].join('\u0000');
      })
      .join('\n');
  }

  // Thong diep Nhanh/Edge da lam sach de hien popup: bo HTML/URL/token dai.
  function sanitizeNhanhMessages(messages) {
    if (!Array.isArray(messages)) return [];
    return messages
      .map(function (m) {
        return String(m == null ? '' : m)
          .replace(/<[^>]*>/g, ' ')
          .replace(/https?:\/\/[^\s]+/gi, '[url]')
          .replace(/\b(cookie|csrf|token|authorization|password|passwd|secret)\b\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]')
          .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
          .replace(/[A-Za-z0-9._~+/=-]{32,}/g, '[redacted]')
          .replace(/[\u0000-\u001f\u007f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 300);
      })
      .filter(Boolean)
      .slice(0, 5);
  }

  // Whitelist diagnostics Edge tra ve. Cookie chi metadata, CSRF chi hash
  // rut gon/do dai/nguon; moi truong la deu bi bo.
  function sanitizeEdgeDiagnostics(input) {
    if (!input || typeof input !== 'object') return null;
    var meta = Array.isArray(input.cookieMetadata)
      ? input.cookieMetadata.slice(0, 60).map(function (c) {
          c = c && typeof c === 'object' ? c : {};
          return {
            name: String(c.name || '').slice(0, 200),
            domain: isNhanhDomain(c.domain) ? String(c.domain).toLowerCase() : null,
            path: String(c.path || '/').slice(0, 200),
            valueLength: diagCount(c.valueLength),
            secure: c.secure === true,
            httpOnly: c.httpOnly === true,
            hostOnly: c.hostOnly === true,
            sameSite: typeof c.sameSite === 'string' ? c.sameSite.slice(0, 32) : null,
            expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : null,
          };
        })
      : [];
    return {
      httpStatus:
        Number.isInteger(input.httpStatus) && input.httpStatus >= 100 && input.httpStatus <= 599
          ? input.httpStatus
          : null,
      contentType:
        typeof input.contentType === 'string' ? input.contentType.slice(0, 100) : null,
      nhanhCode:
        input.nhanhCode == null ? null : String(input.nhanhCode).slice(0, 32),
      nhanhMessages: sanitizeNhanhMessages(input.nhanhMessages),
      cookieCount: diagCount(input.cookieCount),
      cookieMetadata: meta,
      csrfSource: diagEnum(input.csrfSource),
      csrfLength: diagCount(input.csrfLength),
      csrfHashShort:
        typeof input.csrfHashShort === 'string' && /^[0-9a-f]{12}$/.test(input.csrfHashShort)
          ? input.csrfHashShort
          : null,
      appVersion: validAppVersion(input.appVersion),
      refererAppId: validRefererAppId(input.refererAppId),
      refererAppIdSource: validRefererAppId(input.refererAppId)
        ? validRefererAppIdSource(input.refererAppIdSource)
        : null,
    };
  }

  // Gui goi phien toi Edge action "link". Tra {ok, status, code, error}.
  // csrfSource giu nguyen contract cu: 'request-header' (bat tu request
  // that, du qua webRequest hay page-hook) hoac 'manual-popup' (dan tay);
  // duong bat chi tiet nam o diagnostics.capture.source. appVersion chi
  // gui khi bat duoc. Khong nem loi ra ngoai, khong log payload.
  async function sendLinkToEdge(opts) {
    var res;
    try {
      res = await fetch(opts.edgeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: opts.anonKey,
          Authorization: 'Bearer ' + opts.anonKey,
        },
        body: JSON.stringify({
          action: 'link',
          pairingCode: opts.pairingCode,
          accountLabel: opts.accountLabel || undefined,
          csrfToken: opts.csrfToken,
          csrfSource: opts.csrfSource || undefined,
          appVersion: opts.appVersion || undefined,
          refererAppId: validRefererAppId(opts.refererAppId) || undefined,
          refererAppIdSource: validRefererAppId(opts.refererAppId)
            ? validRefererAppIdSource(opts.refererAppIdSource) || undefined
            : undefined,
          userAgent: opts.userAgent || undefined,
          cookies: opts.cookies,
        }),
      });
    } catch (e) {
      return {
        ok: false,
        status: 0,
        code: 'network_error',
        error: 'Không gửi được tới WMS (mạng/Edge chưa deploy). Chưa có gì được lưu.',
        messages: [],
        diagnostics: null,
      };
    }
    var data = {};
    try {
      data = await res.json();
    } catch (e) {
      data = {};
    }
    if (res.ok && data && data.ok) {
      return { ok: true, status: res.status, code: null, error: null, messages: [], diagnostics: null };
    }
    return {
      ok: false,
      status: res.status,
      code: (data && data.code) || 'link_failed',
      error:
        (data && data.error) ||
        'Liên kết thất bại (HTTP ' + res.status + '). Tạo mã ghép mới rồi thử lại.',
      messages: sanitizeNhanhMessages(data && data.messages),
      diagnostics: sanitizeEdgeDiagnostics(data && data.diagnostics),
    };
  }

  globalThis.WMS_LINKER_SHARED = {
    VERSION: VERSION,
    WMS_ORIGIN: WMS_ORIGIN,
    EDGE_URL_ALLOWLIST: EDGE_URL_ALLOWLIST,
    ADDRETURN_URL: ADDRETURN_URL,
    BUSINESS_ID_DEFAULT: BUSINESS_ID_DEFAULT,
    PENDING_TTL_MS: PENDING_TTL_MS,
    MAX_SENDS: MAX_SENDS,
    CAPTURE_TTL_MS: CAPTURE_TTL_MS,
    MAX_AUTO_LOOKUP_ATTEMPTS: MAX_AUTO_LOOKUP_ATTEMPTS,
    AUTO_LOOKUP_MIN_INTERVAL_MS: AUTO_LOOKUP_MIN_INTERVAL_MS,
    isNhanhDomain: isNhanhDomain,
    isNhanhUrl: isNhanhUrl,
    isLoginUrl: isLoginUrl,
    validateEdgeUrl: validateEdgeUrl,
    normalizePairingCode: normalizePairingCode,
    validCsrfToken: validCsrfToken,
    validAppVersion: validAppVersion,
    validRefererAppId: validRefererAppId,
    refererAppIdFromUrl: refererAppIdFromUrl,
    validRefererAppIdSource: validRefererAppIdSource,
    refererAppIdFromWebRequest: refererAppIdFromWebRequest,
    addReturnUrlForAppId: addReturnUrlForAppId,
    sanitizeCapture: sanitizeCapture,
    extractCaptureFromHeaders: extractCaptureFromHeaders,
    isExtensionInitiator: isExtensionInitiator,
    shouldObserveWebRequest: shouldObserveWebRequest,
    validateBusinessId: validateBusinessId,
    buildReadonlyLookupBody: buildReadonlyLookupBody,
    buildReadonlyLookupUrl: buildReadonlyLookupUrl,
    emptyDiagnostics: emptyDiagnostics,
    sanitizeDiagnostics: sanitizeDiagnostics,
    recordWebRequestDiag: recordWebRequestDiag,
    recordPageHookDiag: recordPageHookDiag,
    recordAutoLookupDiag: recordAutoLookupDiag,
    recordCaptureHashDiag: recordCaptureHashDiag,
    orderCookiesForBrowser: orderCookiesForBrowser,
    cookieMetadata: cookieMetadata,
    sanitizeNhanhMessages: sanitizeNhanhMessages,
    sanitizeEdgeDiagnostics: sanitizeEdgeDiagnostics,
    collectCookies: collectCookies,
    sha256Hex: sha256Hex,
    cookieFingerprintInput: cookieFingerprintInput,
    sendLinkToEdge: sendLinkToEdge,
  };
})();
