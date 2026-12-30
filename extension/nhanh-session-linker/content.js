// Content script isolated tren nhanh.vn (v0.4.3), run_at document_start.
//
// Ba viec, khong hon:
// 1. Relay ban bat header that tu page-hook.js (MAIN world) ve background:
//    chi nhan postMessage cung window/cung origin, dung marker, va chi
//    chuyen cac truong whitelist (csrfToken/appVersion de background
//    validate + luu tam; con lai la metadata diagnostics). Khong doc
//    cookie/storage/DOM o day.
// 2. Nhan lenh TRIGGER_READONLY_LOOKUP tu background (khi LINK ma chua
//    co CSRF) va chuyen vao MAIN world de trang tu goi lookup chi doc
//    bang co che cua trang. Content khong tu goi mang, khong tick.
// 3. Relay lenh EXECUTE_NHANH_JOB tu background vao MAIN world (job da
//    verify HMAC o background) va tra ket qua theo requestId. Content
//    khong tu goi mang, khong doc cookie; CSRF background truyen chi di
//    vao trang Nhanh (trang von nam CSRF cua chinh no).
// 4. Tra GET_PAGE_STATE (trang co o mat khau hay khong) de background
//    phan biet "chua dang nhap Nhanh" voi "da dang nhap, dang cho
//    request that de bat CSRF".
(function () {
  'use strict';

  var MARKER = '__wmsNhanhHook';
  var hookReady = false;
  var pendingJobs = {}; // requestId -> {resolve, timer}

  function pageRefererAppId() {
    try {
      var appId = Number(new URL(window.location.href).searchParams.get('appId'));
      return [8195, 8855, 8142].indexOf(appId) >= 0 ? appId : null;
    } catch (e) {
      return null;
    }
  }

  function sendToBackground(message) {
    try {
      var p = chrome.runtime.sendMessage(message);
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {
      /* background dang ngu/loi thi bo, webRequest van la duong song song */
    }
  }

  // Meta job an toan tu page-hook: whitelist cung, khong cookie/CSRF.
  function jobMetaOf(data) {
    var m = data && data.meta && typeof data.meta === 'object' ? data.meta : {};
    function appId(v) {
      var n = Number(v);
      return [8195, 8855, 8142].indexOf(n) >= 0 ? n : null;
    }
    return {
      mechanism:
        m.mechanism === 'jquery' || m.mechanism === 'axios' || m.mechanism === 'fetch'
          ? m.mechanism
          : null,
      httpStatus:
        Number.isInteger(m.httpStatus) && m.httpStatus >= 100 && m.httpStatus <= 599
          ? m.httpStatus
          : null,
      nhanhCode:
        typeof m.nhanhCode === 'number' && Number.isFinite(m.nhanhCode) ? m.nhanhCode : null,
      appId: appId(m.appId),
      tabAppId: appId(m.tabAppId) || pageRefererAppId(),
      csrfPresent: m.csrfPresent === true ? true : m.csrfPresent === false ? false : null,
    };
  }

  function countersOf(data) {
    var c = (data && data.counters) || {};
    function n(v) {
      return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    }
    return {
      fetchSeen: n(c.fetchSeen),
      xhrSeen: n(c.xhrSeen),
      fetchWithCsrf: n(c.fetchWithCsrf),
      xhrWithCsrf: n(c.xhrWithCsrf),
    };
  }

  window.addEventListener('message', function (event) {
    if (!event || event.source !== window) return;
    if (event.origin !== window.location.origin) return;
    var data = event.data;
    if (!data || data[MARKER] !== 1) return;

    if (data.kind === 'hook-ready') {
      hookReady = true;
      sendToBackground({
        type: 'PAGE_HOOK_READY',
        hasJquery: data.hasJquery === true,
        hasAxios: data.hasAxios === true,
        refererAppId: pageRefererAppId(),
        refererAppIdSource: pageRefererAppId() ? 'content-script' : null,
        counters: countersOf(data),
      });
    } else if (data.kind === 'capture') {
      hookReady = true;
      sendToBackground({
        type: 'PAGE_CAPTURE',
        via: data.via === 'xhr' ? 'xhr' : 'fetch',
        path: typeof data.path === 'string' ? data.path.slice(0, 160) : null,
        // Gia tri header that: chi di thang vao background cua extension
        // (validate + luu tam storage.session), khong log o bat ky dau.
        csrfToken: typeof data.csrfToken === 'string' ? data.csrfToken : null,
        appVersion: typeof data.appVersion === 'string' ? data.appVersion : null,
        refererAppId: pageRefererAppId() || (typeof data.refererAppId === 'number' ? data.refererAppId : null),
        refererAppIdSource: pageRefererAppId() ? 'content-script' : 'page-hook',
        hasJquery: data.hasJquery === true,
        hasAxios: data.hasAxios === true,
        counters: countersOf(data),
      });
    } else if (data.kind === 'job-result') {
      hookReady = true;
      var pending = pendingJobs[String(data.requestId || '')];
      if (pending) {
        delete pendingJobs[String(data.requestId || '')];
        clearTimeout(pending.timer);
        pending.resolve({
          ok: true,
          transportOk: data.transportOk === true,
          mechanism: typeof data.mechanism === 'string' ? data.mechanism.slice(0, 16) : null,
          errorCode: typeof data.errorCode === 'string' ? data.errorCode.slice(0, 64) : null,
          httpStatus: typeof data.httpStatus === 'number' ? data.httpStatus : null,
          meta: jobMetaOf(data),
          // parsed la JSON Nhanh tra ve (da cap 1MB o page-hook); background
          // loc truong theo action truoc khi gui Edge.
          parsed: data.parsed && typeof data.parsed === 'object' ? data.parsed : null,
        });
      }
    } else if (data.kind === 'lookup-result') {
      hookReady = true;
      sendToBackground({
        type: 'PAGE_LOOKUP_RESULT',
        mechanism:
          data.mechanism === 'jquery' || data.mechanism === 'axios'
            ? data.mechanism
            : null,
        result: typeof data.result === 'string' ? data.result.slice(0, 32) : 'error',
        httpStatus:
          typeof data.httpStatus === 'number' ? data.httpStatus : null,
        hasJquery: data.hasJquery === true,
        hasAxios: data.hasAxios === true,
        refererAppId: pageRefererAppId(),
        refererAppIdSource: pageRefererAppId() ? 'content-script' : null,
        counters: countersOf(data),
      });
    }
  });

  // Bao MAIN world content da nghe: hook xa ban capture/ready bi dem tu
  // truoc khi content kip cai (cung document_start, thu tu khong chac).
  try {
    var ping = { kind: 'content-ready' };
    ping[MARKER] = 1;
    window.postMessage(ping, window.location.origin);
  } catch (e) {
    /* hook-ready tu phat van toi neu content nghe kip */
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    if (!message) return false;

    if (message.type === 'GET_PAGE_STATE') {
      var hasPasswordField = false;
      try {
        hasPasswordField = Boolean(document.querySelector('input[type="password"]'));
      } catch (e) {
        hasPasswordField = false;
      }
      sendResponse({
        ok: true,
        hasPasswordField: hasPasswordField,
        hookReady: hookReady,
        contentVersion: '0.5.0',
        refererAppId: pageRefererAppId(),
        refererAppIdSource: pageRefererAppId() ? 'content-script' : null,
      });
      return false;
    }

    if (message.type === 'EXECUTE_NHANH_JOB') {
      var requestId = String(message.requestId || '');
      if (!requestId || pendingJobs[requestId]) {
        sendResponse({ ok: false, transportOk: false, errorCode: 'request_id_invalid' });
        return false;
      }
      pendingJobs[requestId] = {
        resolve: sendResponse,
        timer: setTimeout(function () {
          delete pendingJobs[requestId];
          sendResponse({ ok: false, transportOk: false, errorCode: 'timeout', httpStatus: null, parsed: null, meta: jobMetaOf({ meta: { tabAppId: pageRefererAppId() } }) });
        }, 25000),
      };
      try {
        var cmd = {
          kind: 'execute-job',
          requestId: requestId,
          action: String(message.action || ''),
          payload: message.payload && typeof message.payload === 'object' ? message.payload : {},
          csrfToken: typeof message.csrfToken === 'string' ? message.csrfToken : null,
          appVersion: typeof message.appVersion === 'string' ? message.appVersion : null,
        };
        cmd[MARKER] = 1;
        window.postMessage(cmd, window.location.origin);
      } catch (e) {
        clearTimeout(pendingJobs[requestId].timer);
        delete pendingJobs[requestId];
        sendResponse({ ok: false, transportOk: false, errorCode: 'relay_failed' });
      }
      return true; // sendResponse bat dong bo khi hook tra job-result
    }

    if (message.type === 'TRIGGER_READONLY_LOOKUP') {
      try {
        var cmd = { kind: 'trigger-lookup' };
        cmd[MARKER] = 1;
        window.postMessage(cmd, window.location.origin);
        sendResponse({ ok: true, forwarded: true, hookReady: hookReady });
      } catch (e) {
        sendResponse({ ok: false, forwarded: false, hookReady: hookReady });
      }
      return false;
    }

    return false;
  });
})();
