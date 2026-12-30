// Logic dung chung background + popup (v0.5.1 tu tick Nhanh).
// Nap bang importScripts() trong service worker va <script> trong popup.
// KHONG log/gui cookie/CSRF/ma ghep/deviceToken/anonKey ra ngoai Edge
// allowlist; cookie + CSRF khong bao gio roi khoi trinh duyet/trang Nhanh.
//
// CSRF chi lay tu header that Npos-Csrf-Token-V1 (+ App-Version) cua
// request trang Nhanh gui di (webRequest + page-hook MAIN world), dung
// lam header cho fetch same-origin trong tab addreturn. Khong doan tu
// cookie/meta/storage/HTML (bai hoc v0.2.0).
//
// Job tu Edge nhanh-return-web: allowlist loadhandovers/lookup/
// histories/tick/inspect (inspect = lookup+histories song song, 1 job), verify HMAC-SHA256(deviceToken,
// "id|action|payloadHash|expiresAt") + payloadHash + han truoc khi chay.
// Diagnostics chi metadata (whitelist sanitizeDiagnostics).
(function () {
  'use strict';

  var VERSION = '0.5.1';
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
  var MAX_SENDS = 3; // toi da 3 lan thu devicePair cho mot ma ghep
  // CSRF/App-Version bat duoc chi dung trong 30 phut ke tu request that;
  // qua han coi nhu chua bat, cho request moi. Ban ghi nam o
  // chrome.storage.session nen dong Chrome la mat, khong luu lau dai.
  var CAPTURE_TTL_MS = 30 * 60 * 1000;
  // Auto read-only lookup: khi chay job ma chua co CSRF, nho trang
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
  var CHANNEL_APP_IDS = [8195, 8855, 8142]; // Shopee, TikTok, Lazada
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

  // --- webRequest: request nao duoc quan sat ---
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


  // ---------- v0.4.8: inspect composite + circuit-breaker loadhandovers ----
  // inspect: 1 job = lookup + histories chay song song trong tab, 1 lan
  // claim/submit thay 2 job doc rieng. Tick tai dung histories tuoi
  // <=10s (beforeRecords) thay vi doc lai truoc tick; verify sau tick giu.
  // loadhandovers loi quyen ("Ban khong co quyen truy cap trang nay"):
  // circuit-breaker toi da 1 lan goi Nhanh / phien Chrome / appId
  // (background luu storage.session); job sau fail nhanh tai cho.
  var HISTORIES_REUSE_MAX_AGE_MS = 10 * 1000;
  var HANDOVERS_PERMISSION_RE = /kh\u00f4ng c\u00f3 quy\u1ec1n truy c\u1eadp trang n\u00e0y|khong co quyen truy cap trang nay/i;
  function isHandoversPermissionError(messages) {
    return (Array.isArray(messages) ? messages : []).some(function (m) {
      return HANDOVERS_PERMISSION_RE.test(String(m || ''));
    });
  }
  // Histories con tuoi de tai dung lam beforeRecords khi tick khong:
  // historiesAt epoch ms (dong ho extension luc doc xong), tuoi 0..10s.
  // Lech dong ho tuong lai >2s thi khong tin, doc lai.
  function historiesReusable(historiesAt, nowMs) {
    var at = Number(historiesAt);
    var now = Number(nowMs) || Date.now();
    if (!Number.isFinite(at) || at <= 0) return false;
    var age = now - at;
    return age >= -2000 && age <= HISTORIES_REUSE_MAX_AGE_MS;
  }
  // Chuan hoa records tu payload tick (Edge gui lai records da loc tu job
  // inspect/histories). Chi giu truong verify/type16 can, cap 100 dong.
  function sanitizeBeforeRecords(records) {
    if (!Array.isArray(records)) return null;
    return records.slice(0, 100).map(function (r) {
      r = r && typeof r === 'object' ? r : {};
      return {
        id: String(r.id == null ? '' : r.id).slice(0, 64),
        typeId: Number(r.typeId || 0),
        typeName: String(r.typeName || '').slice(0, 200),
        statusId: Number(r.statusId || 0),
        statusName: String(r.statusName || '').slice(0, 200),
        totalQuantity: Number(r.totalQuantity || 0),
        totalProductValue: Number(r.totalProductValue || 0),
        createdAt: String(r.createdAt || '').slice(0, 64),
        handoverId: Number(r.handoverId || 0) || null,
        createdBy: r.createdBy ? String(r.createdBy).slice(0, 200) : null,
      };
    });
  }

  // ---------- v0.4.7: thiet bi tu tick (khong gui cookie/CSRF ra ngoai) ----------
  // Edge chi gui job da ky HMAC; extension thuc thi same-origin trong tab
  // Nhanh addreturn (cookie trinh duyet tu gan, CSRF chi dung trong trang).
  var JOB_ACTIONS = { loadhandovers: true, lookup: true, histories: true, tick: true, inspect: true };
  // suggestType lookup/inspect: 2 enum that da bat payload + sentinel
  // noi bo 'ecomOrderId' (v0.5.0). Sentinel KHONG phai enum Nhanh va
  // tuyet doi khong gui thang len Nhanh: page-hook trong tab addreturn
  // doc option that cua select loai ma (label chua san/TMDT/ecom) de
  // lay value that thay the truoc khi dung form. Khong thay option thi
  // job fail ro ecom_suggest_type_not_found, khong doan enum.
  var ECOM_SUGGEST_SENTINEL = 'ecomOrderId';
  var SUGGEST_TYPES = {
    returnIdOrReturnTrackingNumber: true,
    trackingNumber: true,
    ecomOrderId: true,
  };

  // Chuan hoa label option de so khop khong dau: "ID don san TMDT",
  // "Ma don TMĐT", "E-commerce order id" deu ve dang ascii thuong.
  function normalizeSuggestLabel(label) {
    return String(label == null ? '' : label)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  // Diem khop label loai ma don san: TMDT/ecom/thuong mai dien tu la
  // manh nhat (3); "san" dung rieng (2) nhung loai tru "san pham"
  // (label san pham khong phai ma don san). 0 = khong khop.
  function ecomSuggestLabelScore(label) {
    var text = (' ' + normalizeSuggestLabel(label) + ' ').replace(/ san pham /g, ' ');
    if (text.indexOf(' tmdt ') >= 0 || text.indexOf(' ecom') >= 0 ||
        text.indexOf(' e commerce ') >= 0 ||
        text.indexOf(' thuong mai dien tu ') >= 0) return 3;
    if (text.indexOf(' san ') >= 0) return 2;
    return 0;
  }

  // Giai sentinel tu danh sach option that [{value,label,disabled}]
  // cua select loai ma tren trang addreturn. Chi nhan value dang enum
  // (khong khoang trang), khac sentinel + 2 enum da biet, option
  // khong disabled. Nhieu value khac nhau cung diem cao nhat thi
  // ambiguous (khong chon bua); khong co option khop thi not_found.
  // Tra {ok:true,value,label} hoac {ok:false,code}.
  function resolveEcomSuggestType(options) {
    var matches = [];
    (Array.isArray(options) ? options : []).forEach(function (opt) {
      var o = opt && typeof opt === 'object' ? opt : {};
      if (o.disabled) return;
      var value = String(o.value == null ? '' : o.value).trim();
      if (!value || value.length > 64 || value === ECOM_SUGGEST_SENTINEL ||
          value === 'returnIdOrReturnTrackingNumber' || value === 'trackingNumber' ||
          !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) return;
      var label = String(o.label == null ? (o.text == null ? '' : o.text) : o.label).trim();
      var score = ecomSuggestLabelScore(label);
      if (score > 0) matches.push({ value: value, label: label.slice(0, 200), score: score });
    });
    if (!matches.length) return { ok: false, code: 'ecom_suggest_type_not_found' };
    var best = Math.max.apply(null, matches.map(function (m) { return m.score; }));
    var top = matches.filter(function (m) { return m.score === best; });
    var values = {};
    top.forEach(function (m) { values[m.value] = true; });
    if (Object.keys(values).length > 1) return { ok: false, code: 'ecom_suggest_type_ambiguous' };
    return { ok: true, value: top[0].value, label: top[0].label };
  }
  var POLL_PERIOD_MINUTES = 0.5; // alarm 30s (fallback)
  var HEARTBEAT_MIN_INTERVAL_MS = 60 * 1000;
  var IDLE_DETECTION_SECONDS = 15; // nho nhat Chrome cho phep
  var RECONNECT_COALESCE_MS = 3000;
  var RECONNECT_STALE_MS = 10000;
  var RESPONSIVE_TAB_CACHE_MS = 15000;
  var CAPTURE_RECORD_CACHE_MS = 30000;
  var UPDATE_CHECK_MIN_INTERVAL_MS = 6 * 60 * 60 * 1000;
  var MAX_JOBS_PER_CYCLE = 5;
  var PREWARM_MIN_INTERVAL_MS = 5 * 60 * 1000;

  function isJobAction(action) { return JOB_ACTIONS[String(action || '')] === true; }

  function sanitizeDeviceName(value) {
    var v = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 64);
    return v || 'Chrome Nhanh device';
  }

  function validDeviceToken(value) {
    return typeof value === 'string' && /^[A-Za-z0-9._~-]{32,256}$/.test(value) ? value : null;
  }

  // Token thiet bi: 32 byte ngau nhien hex, sinh trong extension, luu
  // chrome.storage.local; chi gui toi Edge allowlist (devicePair/Claim/
  // Heartbeat/JobResult), khong bao gio gui cho WMS/trang Nhanh.
  function generateDeviceToken() {
    var bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  async function sha256Hex(text) {
    var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text == null ? '' : text)));
    return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  // JSON chuan hoa: khoa sap xep de quy, mang giu thu tu. Dung de kiem
  // payloadHash cua job (Edge tinh sha256 hex tren chuoi nay; extension
  // chap nhan ca JSON.stringify thuong de khong lech contract vi thu tu khoa).
  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value === undefined ? null : value);
    if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
    var keys = Object.keys(value).filter(function (k) { return value[k] !== undefined; }).sort();
    return '{' + keys.map(function (k) { return JSON.stringify(k) + ':' + canonicalJson(value[k]); }).join(',') + '}';
  }

  async function payloadHashMatches(payload, payloadHash) {
    var expected = String(payloadHash || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(expected)) return false;
    var candidates = [];
    if (typeof payload === 'string') candidates.push(payload);
    candidates.push(canonicalJson(payload == null ? {} : payload));
    try { candidates.push(JSON.stringify(payload == null ? {} : payload)); } catch (e) { /* bo qua */ }
    for (var i = 0; i < candidates.length; i++) {
      if ((await sha256Hex(candidates[i])) === expected) return true;
    }
    return false;
  }

  function timingSafeEqualHex(a, b) {
    var x = String(a || ''); var y = String(b || '');
    if (x.length !== y.length) return false;
    var diff = 0;
    for (var i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
    return diff === 0;
  }

  async function hmacSha256Hex(key, text) {
    var cryptoKey = await crypto.subtle.importKey(
      'raw', new TextEncoder().encode(String(key || '')),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    var sig = await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(String(text || '')));
    return Array.from(new Uint8Array(sig)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }

  // expiresAt chap nhan ISO string hoac epoch ms/giay; canonical HMAC dung
  // nguyen van gia tri Edge gui (String(expiresAt)).
  function jobExpiresAtMs(expiresAt) {
    if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
      return expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
    }
    var t = Date.parse(String(expiresAt || ''));
    return Number.isFinite(t) ? t : null;
  }

  // Kiem job truoc khi thuc thi: allowlist action, con han, payloadHash
  // khop payload, chu ky HMAC-SHA256(deviceToken,
  // "id|action|payloadHash|expiresAt") hex. Tra {ok} hoac {ok:false,code}.
  async function verifyJob(job, deviceToken, nowMs) {
    if (!job || typeof job !== 'object') return { ok: false, code: 'job_invalid' };
    var id = String(job.id == null ? '' : job.id).trim();
    if (!id || id.length > 128) return { ok: false, code: 'job_id_invalid' };
    if (!isJobAction(job.action)) return { ok: false, code: 'job_action_not_allowed' };
    var expiresMs = jobExpiresAtMs(job.expiresAt);
    if (expiresMs == null) return { ok: false, code: 'job_expiry_invalid' };
    if (expiresMs <= (nowMs || Date.now())) return { ok: false, code: 'job_expired' };
    var payloadHash = String(job.payloadHash || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(payloadHash)) return { ok: false, code: 'job_payload_hash_invalid' };
    if (!(await payloadHashMatches(job.payload, payloadHash))) {
      return { ok: false, code: 'job_payload_hash_mismatch' };
    }
    var signature = String(job.signature || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(signature)) return { ok: false, code: 'job_signature_invalid' };
    var canonical = id + '|' + job.action + '|' + payloadHash + '|' + String(job.expiresAt);
    var expected = await hmacSha256Hex(deviceToken, canonical);
    if (!timingSafeEqualHex(expected, signature)) return { ok: false, code: 'job_signature_mismatch' };
    return { ok: true, id: id, action: job.action, expiresMs: expiresMs };
  }

  function posInt(value) {
    var n = Number(value);
    return Number.isInteger(n) && n > 0 && n <= 999999999 ? n : null;
  }
  function nonNegNumber(value) {
    var n = Number(value);
    return Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : null;
  }

  // Chuan hoa + validate payload tung action (allowlist truong). Tra
  // payload sach hoac null. Dung o background truoc khi gui vao tab va
  // page-hook lap lai kiem tra tuong duong o MAIN world.
  function validateJobPayload(action, payload) {
    var p = payload && typeof payload === 'object' ? payload : {};
    var businessId = validateBusinessId(p.businessId);
    if (action === 'loadhandovers') {
      // Giu appId hop le (kenh) de khoa tab + form mang appId; appId la
      // thi bo (null) chu khong doan kenh.
      return { businessId: businessId, appId: validRefererAppId(p.appId) };
    }
    if (action === 'lookup') {
      var appId = validRefererAppId(p.appId);
      var keyword = String(p.keyword || '').trim().slice(0, 100);
      if (!appId || !SUGGEST_TYPES[String(p.suggestType || '')] || !keyword) return null;
      return { appId: appId, suggestType: String(p.suggestType), keyword: keyword, businessId: businessId };
    }
    if (action === 'inspect') {
      var inspectAppId = validRefererAppId(p.appId);
      var inspectKeyword = String(p.keyword || '').trim().slice(0, 100);
      var inspectOrderId = posInt(p.orderId != null ? p.orderId : p.originalOrderId);
      if (!inspectAppId || !SUGGEST_TYPES[String(p.suggestType || '')] || !inspectKeyword || !inspectOrderId) return null;
      return {
        appId: inspectAppId, suggestType: String(p.suggestType), keyword: inspectKeyword,
        orderId: inspectOrderId, businessId: businessId,
      };
    }
    if (action === 'histories') {
      var orderId = posInt(p.orderId != null ? p.orderId : p.originalOrderId);
      var handoverId = posInt(p.handoverId);
      if (!orderId && !handoverId) return null;
      return {
        orderId: orderId, handoverId: handoverId,
        appId: validRefererAppId(p.appId), businessId: businessId,
      };
    }
    if (action === 'tick') {
      var tickAppId = validRefererAppId(p.appId);
      var tickOrderId = posInt(p.orderId != null ? p.orderId : p.originalOrderId);
      var tickHandoverId = posInt(p.handoverId);
      var linesIn = Array.isArray(p.lines) ? p.lines : [];
      if (!tickAppId || !tickOrderId || !linesIn.length || linesIn.length > 50) return null;
      var lines = [];
      for (var i = 0; i < linesIn.length; i++) {
        var l = linesIn[i] || {};
        var orderProductId = posInt(l.orderProductId);
        var productId = posInt(l.productId);
        var lost = nonNegNumber(l.lost);
        var receipt = nonNegNumber(l.receipt);
        var price = nonNegNumber(l.price);
        var status = Number(l.status);
        if (!orderProductId || !productId || lost == null || receipt == null || price == null ||
            !Number.isInteger(status) || status < 0 || status > 100) return null;
        lines.push({
          orderProductId: orderProductId, productId: productId,
          quantity: nonNegNumber(l.quantity), received: nonNegNumber(l.received),
          lost: lost, receipt: receipt, price: price, status: status,
        });
      }
      var tickPayload = {
        appId: tickAppId, orderId: tickOrderId, handoverId: tickHandoverId,
        lines: lines, businessId: businessId,
      };
      if (p.amendment) {
        var removeIn = Array.isArray(p.amendment.removeLines) ? p.amendment.removeLines : [];
        if (tickHandoverId || !removeIn.length || removeIn.length !== lines.length) return null;
        var removeLines = [];
        for (var j = 0; j < removeIn.length; j++) {
          var r = removeIn[j] || {};
          var rOrderProductId = posInt(r.orderProductId);
          var rProductId = posInt(r.productId);
          var rLost = nonNegNumber(r.lost);
          var rReceipt = nonNegNumber(r.receipt);
          var rPrice = nonNegNumber(r.price);
          var rStatus = Number(r.status);
          if (!rOrderProductId || !rProductId || rLost !== 0 || rReceipt == null || rReceipt <= 0 ||
              rPrice == null || rStatus !== 0 ||
              rOrderProductId !== lines[j].orderProductId || rProductId !== lines[j].productId) return null;
          removeLines.push({
            orderProductId: rOrderProductId, productId: rProductId,
            lost: 0, receipt: rReceipt, price: rPrice, status: 0,
          });
        }
        tickPayload.amendment = { removeLines: removeLines, allowRemovedBaseline: p.amendment.allowRemovedBaseline === true, removeWhenClean: p.amendment.removeWhenClean === true, expectedBaseline: { returnQty: Math.max(0, Number(p.amendment.expectedBaseline?.returnQty || 0)), lostQty: Math.max(0, Number(p.amendment.expectedBaseline?.lostQty || 0)) } };
      }
      // beforeRecords/historiesAt (Edge gui khi co histories tuoi tu job
      // inspect/histories): chi nhan khi dung don nay + con tuoi luc
      // validate; background kiem lai tuoi ngay truoc tick.
      var beforeRecords = sanitizeBeforeRecords(p.beforeRecords);
      if (beforeRecords && historiesReusable(p.historiesAt)
          && posInt(p.beforeRecordsOrderId) === tickOrderId) {
        tickPayload.beforeRecords = beforeRecords;
        tickPayload.historiesAt = Number(p.historiesAt);
        tickPayload.beforeRecordsOrderId = tickOrderId;
      }
      return tickPayload;
    }
    return null;
  }

  // Form body + URL same-origin tung action (mau payload da bat, trung
  // Edge logic.ts build*Form). Chi 2 endpoint nay, khong nhan URL tu job.
  function buildNhanhRequest(action, payload) {
    var p = validateJobPayload(action, payload);
    if (!p) return null;
    var form = new URLSearchParams();
    var url;
    if (action === 'loadhandovers') {
      // Form trung mau payload that da bat (buildHandoversForm Edge):
      // KHONG appId. appId payload chi de khoa tab/CSRF dung kenh o
      // background, dua vao form la lech payload that (nghi pham loi
      // quyen loadhandovers). 
      form.set('types[0]', '1'); form.set('mode', '16');
      form.set('act', 'loadhandovers'); form.set('businessId', String(p.businessId));
      url = '/ecommerce/manage/loadorderdata?act=loadhandovers&businessId=' + p.businessId;
    } else if (action === 'lookup') {
      // Sentinel ecomOrderId chi page-hook (co DOM trang addreturn)
      // moi giai duoc thanh enum that; o day khong DOM thi khong dung
      // form, tuyet doi khong gui sentinel len Nhanh.
      if (p.suggestType === ECOM_SUGGEST_SENTINEL) return null;
      form.set('appId', String(p.appId)); form.set('suggestType', p.suggestType);
      form.set('keyword', p.keyword); form.set('tab', 'suggestorder');
      form.set('businessId', String(p.businessId));
      url = '/ecommerce/manage/addreturn?businessId=' + p.businessId;
    } else if (action === 'histories') {
      if (p.handoverId) form.set('handoverId', String(p.handoverId));
      else form.set('orderId', String(p.orderId));
      form.set('tab', 'loadOrderReturnHistories');
      form.set('businessId', String(p.businessId));
      url = '/ecommerce/manage/addreturn?businessId=' + p.businessId;
    } else if (action === 'tick') {
      form.set('appId', String(p.appId)); form.set('id', String(p.orderId));
      form.set('handoverId', p.handoverId ? String(p.handoverId) : '');
      p.lines.forEach(function (l, i) {
        form.set('products[' + i + '][orderProductId]', String(l.orderProductId));
        form.set('products[' + i + '][productId]', String(l.productId));
        form.set('products[' + i + '][lost]', String(l.lost));
        form.set('products[' + i + '][receipt]', String(l.receipt));
        form.set('products[' + i + '][price]', String(l.price));
        form.set('products[' + i + '][status]', String(l.status));
      });
      form.set('businessId', String(p.businessId));
      url = '/ecommerce/manage/addreturn?businessId=' + p.businessId;
    } else return null;
    return { url: url, body: form.toString(), payload: p };
  }

  // Thong diep Nhanh da lam sach de tra Edge/popup: bo HTML/URL/token dai.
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


  // Meta an toan kem ket qua/loi job: chi co che + ma trang thai + appId
  // kenh + co/khong CSRF. TUYET DOI khong gia tri cookie/CSRF/token.
  var JOB_MECHANISMS = { jquery: true, axios: true, fetch: true };
  function sanitizeJobMeta(input) {
    var m = input && typeof input === 'object' ? input : {};
    var mechanism = JOB_MECHANISMS[String(m.mechanism || '')] ? String(m.mechanism) : null;
    var httpStatus =
      Number.isInteger(m.httpStatus) && m.httpStatus >= 100 && m.httpStatus <= 599
        ? m.httpStatus
        : null;
    var nhanhCode =
      typeof m.nhanhCode === 'number' && Number.isFinite(m.nhanhCode)
        ? m.nhanhCode
        : null;
    var duration = function (v) {
      return Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 120000
        ? Math.round(Number(v)) : null;
    };
    return {
      mechanism: mechanism,
      httpStatus: httpStatus,
      nhanhCode: nhanhCode,
      appId: validRefererAppId(m.appId),
      tabAppId: validRefererAppId(m.tabAppId),
      csrfPresent: m.csrfPresent === true ? true : m.csrfPresent === false ? false : null,
      durationMs: duration(m.durationMs),
      tabWaitMs: duration(m.tabWaitMs),
      nhanhMs: duration(m.nhanhMs),
    };
  }

  // Phan loai response Nhanh (trung Edge callNhanh): JSON co code=1 la ok,
  // code khac la business_error, khong phai JSON/code (HTML dang nhap) la
  // session_expired. network/timeout do ben goi gan.
  function classifyNhanhResponse(httpStatus, parsed) {
    if (!parsed || typeof parsed !== 'object' || !('code' in parsed)) {
      return { kind: 'session_expired', messages: [] };
    }
    if (Number(parsed.code) !== 1) {
      return { kind: 'business_error', messages: sanitizeNhanhMessages(parsed.messages) };
    }
    if (httpStatus && (httpStatus < 200 || httpStatus >= 300)) {
      return { kind: 'http_error', messages: sanitizeNhanhMessages(parsed.messages) };
    }
    return { kind: 'ok', messages: sanitizeNhanhMessages(parsed.messages) };
  }

  function sanitizeHistoryRecords(data) {
    var rows = data && Array.isArray(data.data) ? data.data : [];
    return rows.slice(0, 100).map(function (r) {
      r = r && typeof r === 'object' ? r : {};
      return {
        id: String(r.id == null ? '' : r.id).slice(0, 64),
        typeId: Number((r.typeInfor && r.typeInfor.id) || 0),
        typeName: String((r.typeInfor && r.typeInfor.name) || '').slice(0, 200),
        statusId: Number((r.statusInfor && r.statusInfor.id) || 0),
        statusName: String((r.statusInfor && r.statusInfor.name) || '').slice(0, 200),
        totalQuantity: Number(r.totalQuantity || 0),
        totalProductValue: Number(r.totalProductValue || 0),
        createdAt: String(r.createdAt || r.createdDate || '').slice(0, 64),
        handoverId: Number(r.handoverId || (Array.isArray(r.handoverIds) ? r.handoverIds[0] : 0) || 0) || null,
        createdBy: String(r.createdByName || r.createdByEmail || r.createdBy || r.userName || r.username || '').slice(0, 200) || null,
      };
    });
  }

  // Loc du lieu Nhanh tra ve Edge theo tung action (trung shape Edge cu
  // tra frontend; bo thong tin khach/truong la).
  function sanitizeNhanhData(action, data) {
    var d = data && typeof data === 'object' ? data.data : null;
    if (action === 'loadhandovers') {
      var rows = Array.isArray(d) ? d : [];
      return {
        handovers: rows.slice(0, 200).map(function (h) {
          h = h && typeof h === 'object' ? h : {};
          return {
            id: Number(h.id), type: Number(h.type),
            description: String(h.description || '').slice(0, 300),
            depotName: String(h.depotName || '').slice(0, 200),
            carrierName: String(h.carrierName || '').slice(0, 200),
            createdDate: String(h.createdDate || '').slice(0, 64),
            label: String(h.label || h.id || '').slice(0, 300),
          };
        }).filter(function (h) { return Number.isInteger(h.id) && h.id > 0; }),
      };
    }
    if (action === 'lookup') {
      var o = d && typeof d === 'object' ? d : {};
      return {
        order: {
          id: Number(o.id),
          businessId: Number(o.businessId || BUSINESS_ID_DEFAULT),
          status: o.statusInfor ? { id: Number(o.statusInfor.id), name: String(o.statusInfor.name || '').slice(0, 200) } : null,
          carrier: o.carrierInfor ? {
            id: Number(o.carrierInfor.id),
            name: String(o.carrierInfor.name || '').slice(0, 200),
            trackingNumber: String(o.carrierInfor.trackingNumber || '').slice(0, 100),
          } : null,
          products: (Array.isArray(o.productInfor) ? o.productInfor : []).slice(0, 100).map(function (pr) {
            pr = pr && typeof pr === 'object' ? pr : {};
            return {
              orderProductId: Number(pr.orderProductId), productId: Number(pr.productId),
              name: String(pr.name || '').slice(0, 300),
              quantity: Number(pr.quantity || 0), price: Number(pr.price || 0),
              image: String(pr.image || '').slice(0, 500),
            };
          }),
          totalMoney: Number(o.totalMoney || 0),
          createdAt: String(o.createdAt || '').slice(0, 64),
        },
      };
    }
    if (action === 'histories') return { records: sanitizeHistoryRecords(data) };
    if (action === 'tick') {
      return {
        returnOrderId: d && d.returnOrderId != null ? String(d.returnOrderId).slice(0, 64) : null,
      };
    }
    return {};
  }

  // Truoc tick: type 16 = da tick hoan; type 17 kem bien ban = da tick
  // mat/den bu va da vao bien ban khac -> chan tick chong. Type 17 khong
  // bien ban co the la ban ghi Nhanh tao san nen khong tu chan.
  function findType16Record(records) {
    return (records || []).find(function (r) { return Number(r.typeId) === 16; }) ||
      (records || []).find(function (r) {
        return Number(r.typeId) === 17 && Number(r.handoverId || 0) > 0;
      }) || null;
  }
  function isLostTickPayload(payload) {
    var lines = payload && Array.isArray(payload.lines) ? payload.lines : [];
    return lines.length > 0 &&
      lines.every(function (l) { return Number(l.received || 0) === 0; }) &&
      lines.some(function (l) { return Number(l.lost || 0) > 0; });
  }

  function amendmentRecords(records) {
    return (records || []).filter(function (r) { return [16, 17].includes(Number(r.typeId)); });
  }
  function amendmentRemoved(records) {
    return amendmentRecords(records).length === 0;
  }
  function amendmentTotals(records) {
    var rows = amendmentRecords(records);
    return {
      rows: rows,
      returnQty: rows.filter(function (r) { return Number(r.typeId) === 16; })
        .reduce(function (sum, r) { return sum + Number(r.totalQuantity || 0); }, 0),
      lostQty: rows.filter(function (r) { return Number(r.typeId) === 17; })
        .reduce(function (sum, r) { return sum + Number(r.totalQuantity || 0); }, 0),
    };
  }
  function amendmentCumulativeMatch(records, lines, orderId) {
    var expectedReturn = (lines || []).reduce(function (sum, l) {
      return sum + Math.max(0, Number(l.received || 0));
    }, 0);
    var expectedLost = (lines || []).reduce(function (sum, l) {
      return sum + Math.max(0, Number(l.lost || 0));
    }, 0);
    var expectedReceipt = (lines || []).reduce(function (sum, l) {
      return sum + Math.max(0, Number(l.receipt || 0));
    }, 0);
    var totalQty = (lines || []).reduce(function (sum, l) {
      return sum + Math.max(0, Number(l.quantity || 0));
    }, 0);
    if (expectedReturn === 0 && expectedLost === 0) return null;
    var totals = amendmentTotals(records);
    if (totals.returnQty === expectedReturn && totals.lostQty === expectedLost) {
      return totals.rows.find(function (r) { return Number(r.typeId) === 16; })
        || totals.rows.find(function (r) { return Number(r.typeId) === 17; }) || null;
    }
    // Hoan du 100%: Nhanh co the chi chuyen don goc type 1 -> 72,
    // khong tao type 16. Chi chap nhan khi khong con 16/17 va
    // cumulative received = toan bo SL xuat, lost/receipt = 0.
    if (orderId && totals.rows.length === 0 && expectedLost === 0 && expectedReceipt === 0
      && totalQty > 0 && expectedReturn === totalQty) {
      return (records || []).find(function (r) {
        return Number(r.typeId) === 1 && String(r.id) === String(orderId) && Number(r.statusId) === 72;
      }) || null;
    }
    return null;
  }

  // Sau tick: xac minh bang ban ghi MOI (id chua co truoc tick) hoac dung
  // returnOrderId Nhanh tra, hoac type 16 xuat hien (truoc tick da chan
  // type 16 nen type 16 sau tick la bang chung moi). Type 17 cu khong tinh.
  function verifyTickHistories(beforeRecords, afterRecords, returnOrderId, orderId) {
    var beforeIds = {};
    var beforeById = {};
    (beforeRecords || []).forEach(function (r) {
      if (r.id) { beforeIds[String(r.id)] = true; beforeById[String(r.id)] = r; }
    });
    var after = afterRecords || [];
    // Uu tien: dung returnOrderId > type 16 > ban ghi 16/17 moi xuat hien.
    // Don goc ma goc/Shopee xac nhan hoan: Nhanh co the khong tao type 16,
    // chi chuyen don goc type 1 sang status 72 Da hoan (909448669).
    return after.find(function (r) { return returnOrderId && String(r.id) === String(returnOrderId); }) ||
      after.find(function (r) { return Number(r.typeId) === 16; }) ||
      after.find(function (r) {
        return r.id && !beforeIds[String(r.id)] && [16, 17].includes(Number(r.typeId));
      }) ||
      after.find(function (r) {
        if (!orderId || String(r.id) !== String(orderId)) return false;
        if (Number(r.typeId) !== 1 || Number(r.statusId) !== 72) return false;
        var before = beforeById[String(r.id)];
        return !before || Number(before.statusId) !== 72;
      }) || null;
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
    sanitizeNhanhMessages: sanitizeNhanhMessages,
    sha256Hex: sha256Hex,
    JOB_ACTIONS: JOB_ACTIONS,
    POLL_PERIOD_MINUTES: POLL_PERIOD_MINUTES,
    HEARTBEAT_MIN_INTERVAL_MS: HEARTBEAT_MIN_INTERVAL_MS,
    IDLE_DETECTION_SECONDS: IDLE_DETECTION_SECONDS,
    RECONNECT_COALESCE_MS: RECONNECT_COALESCE_MS,
    RECONNECT_STALE_MS: RECONNECT_STALE_MS,
    RESPONSIVE_TAB_CACHE_MS: RESPONSIVE_TAB_CACHE_MS,
    CAPTURE_RECORD_CACHE_MS: CAPTURE_RECORD_CACHE_MS,
    UPDATE_CHECK_MIN_INTERVAL_MS: UPDATE_CHECK_MIN_INTERVAL_MS,
    MAX_JOBS_PER_CYCLE: MAX_JOBS_PER_CYCLE,
    CHANNEL_APP_IDS: CHANNEL_APP_IDS,
    PREWARM_MIN_INTERVAL_MS: PREWARM_MIN_INTERVAL_MS,
    isJobAction: isJobAction,
    sanitizeDeviceName: sanitizeDeviceName,
    validDeviceToken: validDeviceToken,
    generateDeviceToken: generateDeviceToken,
    canonicalJson: canonicalJson,
    payloadHashMatches: payloadHashMatches,
    hmacSha256Hex: hmacSha256Hex,
    jobExpiresAtMs: jobExpiresAtMs,
    verifyJob: verifyJob,
    validateJobPayload: validateJobPayload,
    buildNhanhRequest: buildNhanhRequest,
    SUGGEST_TYPES: SUGGEST_TYPES,
    ECOM_SUGGEST_SENTINEL: ECOM_SUGGEST_SENTINEL,
    normalizeSuggestLabel: normalizeSuggestLabel,
    ecomSuggestLabelScore: ecomSuggestLabelScore,
    resolveEcomSuggestType: resolveEcomSuggestType,
    sanitizeJobMeta: sanitizeJobMeta,
    classifyNhanhResponse: classifyNhanhResponse,
    sanitizeHistoryRecords: sanitizeHistoryRecords,
    sanitizeNhanhData: sanitizeNhanhData,
    findType16Record: findType16Record,
    isLostTickPayload: isLostTickPayload,
    HISTORIES_REUSE_MAX_AGE_MS: HISTORIES_REUSE_MAX_AGE_MS,
    isHandoversPermissionError: isHandoversPermissionError,
    historiesReusable: historiesReusable,
    sanitizeBeforeRecords: sanitizeBeforeRecords,
    verifyTickHistories: verifyTickHistories,
    amendmentRecords: amendmentRecords,
    amendmentRemoved: amendmentRemoved,
    amendmentTotals: amendmentTotals,
    amendmentCumulativeMatch: amendmentCumulativeMatch,
  };
})();
