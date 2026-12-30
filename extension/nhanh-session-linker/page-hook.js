// Page hook MAIN world tren nhanh.vn (v0.4.3), run_at document_start.
//
// Hai muc dich: (1) thay header that Npos-Csrf-Token-V1 (+ App-Version)
// ma chinh trang Nhanh gan vao request fetch/XHR cua no, relay ve
// content script isolated (content.js) -> background. Day la duong bat
// bo sung cho webRequest: neu header duoc gan trong JS trang thi hook
// thay ngay ca khi webRequest hut (tabId=-1, service worker cua trang,
// request bi huy som...). KHONG doc cookie/storage/DOM, KHONG sua
// request/response, khong chan gi: moi loi trong hook deu nuot, request
// goc van chay nguyen ven voi dung this/args/ket qua. Ngoai le duy
// nhat ve DOM (v0.5.0): job lookup suggestType sentinel 'ecomOrderId'
// thi doc option that cua select loai ma tren trang addreturn (label
// chua san/TMDT/ecom) de lay enum that; khong doc noi dung khac cua
// trang, khong thay option thi bao loi ro, khong doan enum.
//
// Chi relay khi URL dich thuoc nhanh.vn/*.nhanh.vn va co it nhat mot
// trong hai header tren. Relay bang window.postMessage cung origin;
// content script kiem tra event.source/origin + hinh dang truoc khi
// chuyen background, background kiem tra lai sender tab + validate gia
// tri (shared.js sanitizeCapture). Trang tu gia mao postMessage thi chi
// dua duoc CSRF sai vao extension (bi Nhanh tu choi verify) — trang von
// da nam CSRF that cua chinh no nen khong lo them gi.
//
// Auto read-only lookup: khi content script chuyen lenh
// 'trigger-lookup' (background gui khi LINK ma chua co CSRF), hook nho
// co che cua trang (jQuery $.ajax hoac axios, kem interceptor/ajaxSetup
// gan CSRF cua trang) goi endpoint CHI DOC loadhandovers de phat sinh
// request that. KHONG tick addreturn, khong ghi du lieu, khong relay
// body phan hoi (chi metadata co che/HTTP status). Tu gioi han tan suat
// trong trang ke ca khi lenh bi gia mao.
(function () {
  'use strict';
  var W = window;
  if (W.__wmsNhanhHookInstalled) return;
  W.__wmsNhanhHookInstalled = true;

  var MARKER = '__wmsNhanhHook';
  var counters = { fetchSeen: 0, xhrSeen: 0, fetchWithCsrf: 0, xhrWithCsrf: 0 };
  // Relay som (truoc khi content script isolated kip nghe) duoc dem va
  // xa khi content gui 'content-ready'. Chi giu ban capture moi nhat +
  // hook-ready, khong tich luy vo han.
  var contentReady = false;
  var queuedReady = null;
  var queuedCapture = null;

  function origin() {
    try {
      return W.location.origin;
    } catch (e) {
      return '*';
    }
  }

  function post(msg) {
    msg[MARKER] = 1;
    // Co che trang (jQuery/axios) thuong chi xuat hien sau document_start
    // nen kem trang thai hien tai vao moi relay, khong chi hook-ready.
    var m = mechanisms();
    msg.hasJquery = m.hasJquery;
    msg.hasAxios = m.hasAxios;
    msg.counters = {
      fetchSeen: counters.fetchSeen,
      xhrSeen: counters.xhrSeen,
      fetchWithCsrf: counters.fetchWithCsrf,
      xhrWithCsrf: counters.xhrWithCsrf,
    };
    try {
      W.postMessage(msg, origin());
    } catch (e) {
      /* relay loi thi bo, khong anh huong trang */
    }
  }

  function relay(msg) {
    if (contentReady) {
      post(msg);
      return;
    }
    if (msg.kind === 'hook-ready') queuedReady = msg;
    else if (msg.kind === 'capture') queuedCapture = msg;
    else post(msg);
  }

  function isNhanhHost(hostname) {
    var h = String(hostname || '').toLowerCase();
    return h === 'nhanh.vn' || h.slice(-9) === '.nhanh.vn';
  }

  // Chuan hoa URL dich (tuong doi -> tuyet doi theo trang). Tra null neu
  // khong phai https nhanh.vn — khong relay header gui di noi khac.
  function nhanhUrl(raw) {
    try {
      var u = new URL(String(raw || ''), W.location.href);
      if (u.protocol !== 'https:' || !isNhanhHost(u.hostname)) return null;
      return u;
    } catch (e) {
      return null;
    }
  }

  function pickHeaders(getter) {
    var csrfToken = null;
    var appVersion = null;
    try {
      csrfToken = getter('npos-csrf-token-v1');
    } catch (e) { /* bo qua */ }
    try {
      appVersion = getter('app-version') || getter('x-app-version');
    } catch (e) { /* bo qua */ }
    csrfToken = typeof csrfToken === 'string' && csrfToken.trim() ? csrfToken.trim() : null;
    appVersion =
      typeof appVersion === 'string' && appVersion.trim() ? appVersion.trim() : null;
    if (!csrfToken && !appVersion) return null;
    return { csrfToken: csrfToken, appVersion: appVersion };
  }

  // Doc header tu moi dang fetch nhan: Headers instance, mang cap
  // [name, value], object thuong. Khong sua gi.
  function captureFromHeaderInit(headers) {
    if (!headers) return null;
    if (typeof headers.get === 'function') {
      return pickHeaders(function (name) { return headers.get(name); });
    }
    var map = {};
    if (Array.isArray(headers)) {
      headers.forEach(function (pair) {
        if (pair && pair.length >= 2) {
          map[String(pair[0]).toLowerCase()] = String(pair[1]);
        }
      });
    } else if (typeof headers === 'object') {
      Object.keys(headers).forEach(function (name) {
        map[name.toLowerCase()] = String(headers[name]);
      });
    } else {
      return null;
    }
    return pickHeaders(function (name) { return map[name] || null; });
  }

  function relayCapture(via, url, found) {
    if (!found) return;
    var appId = null;
    try {
      appId = Number(url.searchParams.get('appId')) ||
        Number(new URL(W.location.href).searchParams.get('appId')) || null;
    } catch (e) { /* appId chi de Referer; thieu thi khong doan kenh */ }
    if ([8195, 8855, 8142].indexOf(appId) < 0) appId = null;
    relay({
      kind: 'capture',
      via: via,
      path: url.pathname,
      csrfToken: found.csrfToken,
      appVersion: found.appVersion,
      refererAppId: appId,
      refererAppIdSource: appId ? 'page-hook' : null,
    });
  }

  function mechanisms() {
    var jq = W.jQuery || W.$;
    return {
      hasJquery: Boolean(jq && typeof jq.ajax === 'function'),
      hasAxios: Boolean(W.axios && typeof W.axios.post === 'function'),
    };
  }

  function relayReady() {
    var m = mechanisms();
    var appId = null;
    try {
      appId = Number(new URL(W.location.href).searchParams.get('appId')) || null;
    } catch (e) { /* khong doan kenh khi URL khong co appId */ }
    if ([8195, 8855, 8142].indexOf(appId) < 0) appId = null;
    relay({
      kind: 'hook-ready',
      hasJquery: m.hasJquery,
      hasAxios: m.hasAxios,
      refererAppId: appId,
      refererAppIdSource: appId ? 'page-hook' : null,
    });
  }

  // ---------- hook fetch ----------
  var originalFetch = typeof W.fetch === 'function' ? W.fetch : null;
  if (originalFetch) {
    W.fetch = function () {
      try {
        var input = arguments[0];
        var init = arguments[1] || {};
        var rawUrl =
          typeof input === 'string'
            ? input
            : input && typeof input.url === 'string'
              ? input.url
              : '';
        var url = nhanhUrl(rawUrl);
        if (url) {
          counters.fetchSeen += 1;
          // init.headers ghi de header cua Request neu co; khong co thi
          // doc tu Request object.
          var found = captureFromHeaderInit(init.headers);
          if (!found && input && input.headers) {
            found = captureFromHeaderInit(input.headers);
          }
          if (found && found.csrfToken) counters.fetchWithCsrf += 1;
          relayCapture('fetch', url, found);
        }
      } catch (e) {
        /* hook khong bao gio duoc pha request cua trang */
      }
      return originalFetch.apply(this, arguments);
    };
  }

  // ---------- hook XMLHttpRequest ----------
  if (W.XMLHttpRequest && W.XMLHttpRequest.prototype) {
    var proto = W.XMLHttpRequest.prototype;
    var originalOpen = proto.open;
    var originalSetRequestHeader = proto.setRequestHeader;
    var originalSend = proto.send;
    var xhrState = new WeakMap();

    proto.open = function (method, url) {
      try {
        xhrState.set(this, { method: String(method || ''), url: String(url || ''), headers: {} });
      } catch (e) { /* bo qua */ }
      return originalOpen.apply(this, arguments);
    };

    proto.setRequestHeader = function (name, value) {
      try {
        var state = xhrState.get(this);
        if (state && typeof name === 'string') {
          state.headers[name.toLowerCase()] = String(value == null ? '' : value);
        }
      } catch (e) { /* bo qua */ }
      return originalSetRequestHeader.apply(this, arguments);
    };

    proto.send = function () {
      try {
        var state = xhrState.get(this);
        var url = state ? nhanhUrl(state.url) : null;
        if (url) {
          counters.xhrSeen += 1;
          var found = pickHeaders(function (name) {
            return state.headers[name] || null;
          });
          if (found && found.csrfToken) counters.xhrWithCsrf += 1;
          relayCapture('xhr', url, found);
        }
      } catch (e) { /* bo qua */ }
      return originalSend.apply(this, arguments);
    };
  }

  // ---------- auto read-only lookup bang co che cua trang ----------
  // Endpoint CHI DOC danh sach bien ban (loadhandovers), trung mau Edge
  // buildHandoversForm trong shared.js buildReadonlyLookupBody/Url.
  // Tuyet doi khong goi addreturn (tick) o day.
  var LOOKUP_MIN_INTERVAL_MS = 15 * 1000;
  var LOOKUP_MAX_PER_PAGE = 5;
  var lookupCount = 0;
  var lastLookupAt = 0;

  function lookupBusinessId() {
    try {
      var n = Number(new URL(W.location.href).searchParams.get('businessId'));
      if (Number.isInteger(n) && n > 0 && n <= 999999999) return n;
    } catch (e) { /* dung mac dinh */ }
    return 176023;
  }

  function runReadonlyLookup() {
    var now = Date.now();
    if (lookupCount >= LOOKUP_MAX_PER_PAGE || now - lastLookupAt < LOOKUP_MIN_INTERVAL_MS) {
      post({ kind: 'lookup-result', mechanism: null, result: 'rate-limited', httpStatus: null });
      return;
    }
    var businessId = lookupBusinessId();
    var url =
      'https://nhanh.vn/ecommerce/manage/loadorderdata?act=loadhandovers&businessId=' +
      businessId;
    var body = 'types%5B0%5D=1&mode=16&act=loadhandovers&businessId=' + businessId;
    var m = mechanisms();

    function done(mechanism, result, httpStatus) {
      // Chi metadata, khong bao gio relay body phan hoi cua Nhanh.
      post({
        kind: 'lookup-result',
        mechanism: mechanism,
        result: result,
        httpStatus: typeof httpStatus === 'number' ? httpStatus : null,
      });
    }

    if (m.hasJquery) {
      lookupCount += 1;
      lastLookupAt = now;
      try {
        var jq = W.jQuery || W.$;
        var req = jq.ajax({
          url: url,
          method: 'POST',
          data: body,
          contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
          dataType: 'json',
          timeout: 15000,
        });
        if (req && typeof req.done === 'function') {
          req.done(function (data, textStatus, jqXHR) {
            done('jquery', 'ok', jqXHR && jqXHR.status);
          });
          req.fail(function (jqXHR) {
            done('jquery', 'http-error', jqXHR && jqXHR.status);
          });
        } else if (req && typeof req.then === 'function') {
          req.then(
            function () { done('jquery', 'ok', 200); },
            function (err) { done('jquery', 'http-error', err && err.status); }
          );
        } else {
          done('jquery', 'sent', null);
        }
      } catch (e) {
        done('jquery', 'error', null);
      }
      return;
    }

    if (m.hasAxios) {
      lookupCount += 1;
      lastLookupAt = now;
      try {
        W.axios
          .post(url, body, {
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: 15000,
          })
          .then(function (resp) {
            done('axios', 'ok', resp && resp.status);
          })
          .catch(function (err) {
            done(
              'axios',
              'http-error',
              err && err.response && err.response.status
            );
          });
      } catch (e) {
        done('axios', 'error', null);
      }
      return;
    }

    // Trang khong co jQuery/axios (hoac chua load xong): khong tu fetch
    // tran vi fetch tran khong duoc trang gan CSRF, vo ich. Bao metadata
    // de background/popup hien dung ly do, cho thao tac tay cua nhan vien.
    post({ kind: 'lookup-result', mechanism: null, result: 'no-mechanism', httpStatus: null });
  }


  // ---------- thuc thi job same-origin trong tab addreturn (v0.4.3) ----------
  // Lenh den tu content script (background da verify HMAC + allowlist).
  // Hook tu dung URL/body tu payload da validate lai o day: chi 2 endpoint
  // addreturn/loadorderdata, chi 4 action. Fetch credentials:'include' de
  // trinh duyet tu gan cookie (cookie khong bi doc/gui ra ngoai). Uu tien
  // jQuery cua trang > axios > fetch+CSRF da bat (background truyen vao,
  // trang von da nam CSRF cua chinh no): co che trang tu gan CSRF dung
  // phien hien tai qua interceptor/ajaxSetup. Ket qua tra ve content
  // script kem requestId + meta an toan; background loc du lieu truoc
  // khi gui Edge.
  var JOB_TIMEOUT_MS = 20000;
  // 2 enum that da bat payload + sentinel noi bo 'ecomOrderId'
  // (v0.5.0): sentinel khong gui thang len Nhanh, phai giai thanh
  // value that doc tu select loai ma tren trang (xem duoi). Logic
  // khop label trung shared.js resolveEcomSuggestType — sua thi sua
  // ca hai noi.
  var ECOM_SUGGEST_SENTINEL = 'ecomOrderId';
  var SUGGEST_TYPES = {
    returnIdOrReturnTrackingNumber: true,
    trackingNumber: true,
    ecomOrderId: true,
  };

  function normalizeSuggestLabel(label) {
    return String(label == null ? '' : label)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  function ecomSuggestLabelScore(label) {
    var text = (' ' + normalizeSuggestLabel(label) + ' ').replace(/ san pham /g, ' ');
    if (text.indexOf(' tmdt ') >= 0 || text.indexOf(' ecom') >= 0 ||
        text.indexOf(' e commerce ') >= 0 ||
        text.indexOf(' thuong mai dien tu ') >= 0) return 3;
    if (text.indexOf(' san ') >= 0) return 2;
    return 0;
  }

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

  // Doc option that tu select loai ma tren trang addreturn. Chi xet
  // select neo duoc la select loai ma: chua it nhat 1 trong 2 enum
  // da biet, hoac name/id chua 'suggest'. Select khac tren trang
  // (loc kenh/trang thai...) khong bao gio duoc lay value, tranh
  // nham enum. Khong co select neo/option khop -> not_found ro rang.
  function readEcomSuggestTypeFromDom() {
    try {
      var doc = W.document;
      if (!doc || typeof doc.querySelectorAll !== 'function') {
        return { ok: false, code: 'ecom_suggest_type_not_found' };
      }
      var selects = doc.querySelectorAll('select');
      var options = [];
      for (var i = 0; i < selects.length; i++) {
        var sel = selects[i];
        var opts = sel && sel.options ? sel.options : [];
        var list = [];
        var anchored = /suggest/i.test(String((sel && (sel.name || sel.id)) || ''));
        for (var j = 0; j < opts.length; j++) {
          var o = opts[j] || {};
          var value = String(o.value == null ? '' : o.value).trim();
          if (value === 'returnIdOrReturnTrackingNumber' || value === 'trackingNumber') {
            anchored = true;
          }
          list.push({
            value: value,
            label: String(o.label || o.text || o.textContent || ''),
            disabled: Boolean(o.disabled),
          });
        }
        if (anchored) options = options.concat(list);
      }
      return resolveEcomSuggestType(options);
    } catch (e) {
      return { ok: false, code: 'ecom_suggest_type_not_found' };
    }
  }

  function posInt(v) {
    var n = Number(v);
    return Number.isInteger(n) && n > 0 && n <= 999999999 ? n : null;
  }
  function nonNeg(v) {
    var n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : null;
  }

  function buildJobRequest(action, payload) {
    var p = payload && typeof payload === 'object' ? payload : {};
    var businessId = posInt(p.businessId) || 176023;
    var form = new URLSearchParams();
    var url;
    if (action === 'loadhandovers') {
      // Form trung payload that da bat: KHONG appId (appId chi khoa tab/
      // CSRF o background). Lech payload that la nghi pham loi quyen.
      form.set('types[0]', '1'); form.set('mode', '16');
      form.set('act', 'loadhandovers'); form.set('businessId', String(businessId));
      url = '/ecommerce/manage/loadorderdata?act=loadhandovers&businessId=' + businessId;
    } else if (action === 'lookup') {
      var appId = [8195, 8855, 8142].indexOf(Number(p.appId)) >= 0 ? Number(p.appId) : null;
      var keyword = String(p.keyword || '').trim().slice(0, 100);
      if (!appId || !SUGGEST_TYPES[String(p.suggestType || '')] || !keyword) return null;
      var suggestType = String(p.suggestType);
      if (suggestType === ECOM_SUGGEST_SENTINEL) {
        // Giai sentinel bang option that tren trang; khong thay/mo ho
        // thi tra errorCode ro, khong gui sentinel/doan enum len Nhanh.
        var resolved = readEcomSuggestTypeFromDom();
        if (!resolved.ok) return { errorCode: resolved.code };
        suggestType = resolved.value;
      }
      form.set('appId', String(appId)); form.set('suggestType', suggestType);
      form.set('keyword', keyword); form.set('tab', 'suggestorder');
      form.set('businessId', String(businessId));
      url = '/ecommerce/manage/addreturn?businessId=' + businessId;
    } else if (action === 'histories') {
      var orderId = posInt(p.orderId != null ? p.orderId : p.originalOrderId);
      var handoverId = posInt(p.handoverId);
      if (!orderId && !handoverId) return null;
      if (handoverId) form.set('handoverId', String(handoverId));
      else form.set('orderId', String(orderId));
      form.set('tab', 'loadOrderReturnHistories');
      form.set('businessId', String(businessId));
      url = '/ecommerce/manage/addreturn?businessId=' + businessId;
    } else if (action === 'tick') {
      var tickAppId = [8195, 8855, 8142].indexOf(Number(p.appId)) >= 0 ? Number(p.appId) : null;
      var tickOrderId = posInt(p.orderId != null ? p.orderId : p.originalOrderId);
      var tickHandoverId = posInt(p.handoverId);
      var lines = Array.isArray(p.lines) ? p.lines : [];
      if (!tickAppId || !tickOrderId || !lines.length || lines.length > 50) return null;
      form.set('appId', String(tickAppId)); form.set('id', String(tickOrderId));
      form.set('handoverId', tickHandoverId ? String(tickHandoverId) : '');
      for (var i = 0; i < lines.length; i++) {
        var l = lines[i] || {};
        var op = posInt(l.orderProductId); var pr = posInt(l.productId);
        var lost = nonNeg(l.lost); var receipt = nonNeg(l.receipt); var price = nonNeg(l.price);
        var status = Number(l.status);
        if (!op || !pr || lost == null || receipt == null || price == null ||
            !Number.isInteger(status) || status < 0 || status > 100) return null;
        form.set('products[' + i + '][orderProductId]', String(op));
        form.set('products[' + i + '][productId]', String(pr));
        form.set('products[' + i + '][lost]', String(lost));
        form.set('products[' + i + '][receipt]', String(receipt));
        form.set('products[' + i + '][price]', String(price));
        form.set('products[' + i + '][status]', String(status));
      }
      form.set('businessId', String(businessId));
      url = '/ecommerce/manage/addreturn?businessId=' + businessId;
    } else return null;
    return { url: url, body: form.toString() };
  }

  function postJobResult(requestId, result) {
    result.kind = 'job-result';
    result.requestId = requestId;
    post(result);
  }

  function tabAppId() {
    try {
      var n = Number(new URL(W.location.href).searchParams.get('appId'));
      return [8195, 8855, 8142].indexOf(n) >= 0 ? n : null;
    } catch (e) { return null; }
  }

  function executeJob(data) {
    var requestId = String(data.requestId || '');
    if (!requestId) return;
    var payload = data.payload && typeof data.payload === 'object' ? data.payload : {};
    var jobAppId = [8195, 8855, 8142].indexOf(Number(payload.appId)) >= 0 ? Number(payload.appId) : null;
    var csrfToken = typeof data.csrfToken === 'string' && data.csrfToken.trim().length >= 8
      ? data.csrfToken.trim() : null;
    var appVersion = typeof data.appVersion === 'string' && data.appVersion.trim()
      ? data.appVersion.trim().slice(0, 128) : null;
    // Meta an toan kem moi ket qua: co che/ma trang thai/appId kenh/co
    // CSRF hay khong — khong bao gio gia tri cookie/CSRF.
    function meta(mechanism, httpStatus, parsed) {
      return {
        mechanism: mechanism || null,
        httpStatus: typeof httpStatus === 'number' ? httpStatus : null,
        nhanhCode: parsed && typeof parsed.code === 'number' && isFinite(parsed.code) ? parsed.code : null,
        appId: jobAppId,
        tabAppId: tabAppId(),
        csrfPresent: Boolean(csrfToken),
      };
    }
    var req = buildJobRequest(String(data.action || ''), payload);
    if (!req || req.errorCode) {
      postJobResult(requestId, {
        transportOk: false, mechanism: null,
        errorCode: (req && req.errorCode) || 'payload_invalid',
        httpStatus: null, parsed: null, meta: meta(null, null, null),
      });
      return;
    }
    var m = mechanisms();

    function parseAndPost(mechanism, httpStatus, text) {
      var parsed = null;
      try { parsed = JSON.parse(String(text || '').slice(0, 1048576)); } catch (e) { parsed = null; }
      var hs = typeof httpStatus === 'number' ? httpStatus : null;
      postJobResult(requestId, {
        transportOk: true, mechanism: mechanism,
        httpStatus: hs, parsed: parsed, meta: meta(mechanism, hs, parsed),
      });
    }
    function networkPost(mechanism, timeout) {
      postJobResult(requestId, {
        transportOk: false, mechanism: mechanism, errorCode: timeout ? 'timeout' : 'network_error',
        httpStatus: null, parsed: null, meta: meta(mechanism, null, null),
      });
    }

    // Uu tien co che cua trang: jQuery > axios > fetch+CSRF da bat.
    // jQuery/axios di qua interceptor/ajaxSetup cua trang nen trang tu
    // gan CSRF dung phien/kenh hien tai, khong phu thuoc ban bat cu.
    // loadhandovers (loadorderdata) la endpoint duy nhat hay bi Nhanh tra
    // "khong co quyen truy cap trang nay" trong khi addreturn cung co che
    // lai qua: interceptor trang co the chi gan CSRF cho mot so URL.
    // Gan tuong minh CSRF da bat dung kenh rieng cho action nay (trang
    // ghi de bang token tuoi cua no thi cang tot); action khac giu nguyen
    // co che da chay on, khong dong vao.
    var explicitHeaders = null;
    if (String(data.action || '') === 'loadhandovers' && csrfToken) {
      explicitHeaders = { 'Npos-Csrf-Token-V1': csrfToken };
      if (appVersion) explicitHeaders['App-Version'] = appVersion;
    }

    if (m.hasJquery) {
      try {
        var jq = W.jQuery || W.$;
        var jqOpts = {
          url: req.url, method: 'POST', data: req.body,
          contentType: 'application/x-www-form-urlencoded; charset=UTF-8',
          dataType: 'text', timeout: JOB_TIMEOUT_MS,
        };
        if (explicitHeaders) jqOpts.headers = explicitHeaders;
        var jqReq = jq.ajax(jqOpts);
        if (jqReq && typeof jqReq.done === 'function') {
          jqReq.done(function (text, textStatus, jqXHR) {
            parseAndPost('jquery', jqXHR && jqXHR.status, typeof text === 'string' ? text : JSON.stringify(text));
          });
          jqReq.fail(function (jqXHR, textStatus) {
            if (jqXHR && jqXHR.status) parseAndPost('jquery', jqXHR.status, jqXHR.responseText || '');
            else networkPost('jquery', textStatus === 'timeout');
          });
        } else networkPost('jquery', false);
      } catch (e) { networkPost('jquery', false); }
      return;
    }

    if (m.hasAxios) {
      try {
        var axiosHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
        if (explicitHeaders) {
          Object.keys(explicitHeaders).forEach(function (k) { axiosHeaders[k] = explicitHeaders[k]; });
        }
        W.axios.post(req.url, req.body, {
          headers: axiosHeaders,
          timeout: JOB_TIMEOUT_MS, transformResponse: [function (x) { return x; }],
        }).then(function (resp) {
          parseAndPost('axios', resp && resp.status, typeof resp.data === 'string' ? resp.data : JSON.stringify(resp.data));
        }).catch(function (err) {
          if (err && err.response) parseAndPost('axios', err.response.status, typeof err.response.data === 'string' ? err.response.data : JSON.stringify(err.response.data || ''));
          else networkPost('axios', Boolean(err && err.code === 'ECONNABORTED'));
        });
      } catch (e) { networkPost('axios', false); }
      return;
    }

    if (csrfToken && originalFetch) {
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = controller ? setTimeout(function () { try { controller.abort(); } catch (e) {} }, JOB_TIMEOUT_MS) : null;
      var headers = {
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'X-Requested-With': 'XMLHttpRequest',
        'Npos-Csrf-Token-V1': csrfToken,
      };
      if (appVersion) headers['App-Version'] = appVersion;
      // Dung fetch goc (khong qua hook) de khong tu relay capture cua
      // chinh job; cookie do trinh duyet tu gan nho credentials include.
      originalFetch.call(W, req.url, {
        method: 'POST', credentials: 'include', headers: headers,
        body: req.body, signal: controller ? controller.signal : undefined,
      }).then(function (resp) {
        return resp.text().then(function (text) {
          if (timer) clearTimeout(timer);
          parseAndPost('fetch', resp.status, text);
        });
      }).catch(function (err) {
        if (timer) clearTimeout(timer);
        networkPost('fetch', Boolean(err && err.name === 'AbortError'));
      });
      return;
    }

    postJobResult(requestId, {
      transportOk: false, mechanism: null, errorCode: 'csrf_missing',
      httpStatus: null, parsed: null, meta: meta(null, null, null),
    });
  }

  // ---------- lenh tu content script isolated ----------
  W.addEventListener('message', function (event) {
    try {
      if (!event || event.source !== W) return;
      if (event.origin !== origin()) return;
      var data = event.data;
      if (!data || data[MARKER] !== 1) return;
      if (data.kind === 'content-ready') {
        contentReady = true;
        if (queuedReady) { post(queuedReady); queuedReady = null; }
        else relayReady();
        if (queuedCapture) { post(queuedCapture); queuedCapture = null; }
      } else if (data.kind === 'trigger-lookup') {
        runReadonlyLookup();
      } else if (data.kind === 'execute-job') {
        executeJob(data);
      }
    } catch (e) { /* bo qua */ }
  });

  relayReady();
})();
