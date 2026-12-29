// Logic dung chung cho background service worker va popup (v0.3.0).
// Nap bang importScripts() trong service worker va <script> trong popup.
// KHONG log gia tri cookie/CSRF/ma ghep/anonKey o bat ky dau.
//
// v0.3.0: CSRF KHONG con doan tu cookie/meta/storage/HTML (v0.2.0 doan sai
// nen Nhanh tu choi verify). Nguon chinh duy nhat la header that
// Npos-Csrf-Token-V1 (+ App-Version) cua request trang Nhanh gui di,
// background bat bang webRequest roi luu tam chrome.storage.session.
// Duong du phong duy nhat con lai: Owner dan tay CSRF trong popup.
(function () {
  'use strict';

  var VERSION = '0.3.0';
  var WMS_ORIGIN = 'https://wms.vinhstudio.io.vn';
  // Allowlist cung: chi dung mot Edge Function nay, ke ca khi WMS gui
  // edgeUrl khac trong message LINK.
  var EDGE_URL_ALLOWLIST =
    'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web';
  var ADDRETURN_URL =
    'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195';
  var ADDRETURN_HOST = 'nhanh.vn';
  var PENDING_TTL_MS = 5 * 60 * 1000; // khop han ma ghep 5 phut phia Edge
  var MAX_SENDS = 3; // toi da 3 lan gui Edge cho mot pending (ke ca lan dau)
  // CSRF/App-Version bat duoc chi dung trong 30 phut ke tu request that;
  // qua han coi nhu chua bat, cho request moi. Ban ghi nam o
  // chrome.storage.session nen dong Chrome la mat, khong luu lau dai.
  var CAPTURE_TTL_MS = 30 * 60 * 1000;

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

  // Rut CSRF + App-Version tu header cua mot request that toi nhanh.vn.
  // Ten header khong phan biet hoa/thuong. Tra null khi request khong mang
  // ca hai header (da so request tinh/HTML la vay) de background bo qua.
  // Gia tri bat thuong (qua dai/ky tu la) bi loai tung phan, khong nem loi.
  function extractCaptureFromHeaders(headers) {
    var csrfToken = null;
    var appVersion = null;
    var list = Array.isArray(headers) ? headers : [];
    for (var i = 0; i < list.length; i++) {
      var h = list[i];
      if (!h || typeof h.name !== 'string') continue;
      var name = h.name.toLowerCase();
      var value = typeof h.value === 'string' ? h.value.trim() : '';
      if (!value) continue;
      if (name === 'npos-csrf-token-v1') {
        if (value.length >= 8 && value.length <= 4096) csrfToken = value;
      } else if (name === 'app-version' || name === 'x-app-version') {
        // App-Version chi la chuoi phien ban, khong phai bi mat; van gioi
        // han do dai/ky tu de khong chuyen rac vao payload Edge.
        if (!appVersion && value.length <= 128 && /^[A-Za-z0-9._\-+ ]+$/.test(value)) {
          appVersion = value;
        }
      }
    }
    if (!csrfToken && !appVersion) return null;
    return { csrfToken: csrfToken, appVersion: appVersion };
  }

  // Dedupe cookie theo ten: cung ten co the ton tai o nhieu path/domain
  // (vd .nhanh.vn path / va nhanh.vn path /ecommerce). Trinh duyet gui
  // cookie path dai nhat truoc; Edge dung mot gia tri moi ten nen chon
  // dung ban trinh duyet uu tien: path dai nhat, roi domain khop nhat
  // (hostOnly dung host addreturn > domain dai hon), roi han xa hon.
  function dedupeCookies(cookies) {
    var byName = {};
    var order = [];
    (cookies || []).forEach(function (c) {
      if (!c || !c.name || !isNhanhDomain(c.domain)) return;
      var prev = byName[c.name];
      if (!prev) {
        byName[c.name] = c;
        order.push(c.name);
        return;
      }
      if (cookieScore(c) > cookieScore(prev)) byName[c.name] = c;
    });
    return order.map(function (name) { return byName[name]; });
  }

  function cookieScore(c) {
    var domain = String(c.domain || '').toLowerCase().replace(/^\./, '');
    var pathLen = String(c.path || '/').length;
    var hostOnlyExact = c.hostOnly && domain === ADDRETURN_HOST ? 1 : 0;
    var expiry = typeof c.expirationDate === 'number' ? c.expirationDate : 0;
    // So sanh theo thu tu uu tien bang mot so duy nhat: path > hostOnly
    // khop host > domain dai > han. expiry (epoch giay ~1.7e9) phai nam
    // duoi mot don vi domain de khong de len cac tieu chi tren.
    return (
      pathLen * 100000 +
      hostOnlyExact * 10000 +
      domain.length * 100 +
      Math.min(expiry / 1e12, 0.99)
    );
  }

  // Chi doc cookie trinh duyet se gui kem dung URL addreturn (getAll theo
  // url loc san domain/path/secure khop), dedupe theo ten nhu tren.
  // Tra ve mang theo dung contract Edge.
  async function collectCookies() {
    var all = await chrome.cookies.getAll({ url: ADDRETURN_URL });
    return dedupeCookies(all || []).map(function (c) {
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
    return (cookies || [])
      .map(function (c) { return c.name + '=' + c.value; })
      .sort()
      .join('\n');
  }

  // Gui goi phien toi Edge action "link". Tra {ok, status, code, error}.
  // csrfSource: 'request-header' (bat tu request that) hoac
  // 'manual-popup' (dan tay). appVersion chi gui khi bat duoc.
  // Khong nem loi ra ngoai, khong log payload.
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
      };
    }
    var data = {};
    try {
      data = await res.json();
    } catch (e) {
      data = {};
    }
    if (res.ok && data && data.ok) {
      return { ok: true, status: res.status, code: null, error: null };
    }
    return {
      ok: false,
      status: res.status,
      code: (data && data.code) || 'link_failed',
      error:
        (data && data.error) ||
        'Liên kết thất bại (HTTP ' + res.status + '). Tạo mã ghép mới rồi thử lại.',
    };
  }

  globalThis.WMS_LINKER_SHARED = {
    VERSION: VERSION,
    WMS_ORIGIN: WMS_ORIGIN,
    EDGE_URL_ALLOWLIST: EDGE_URL_ALLOWLIST,
    ADDRETURN_URL: ADDRETURN_URL,
    PENDING_TTL_MS: PENDING_TTL_MS,
    MAX_SENDS: MAX_SENDS,
    CAPTURE_TTL_MS: CAPTURE_TTL_MS,
    isNhanhDomain: isNhanhDomain,
    isNhanhUrl: isNhanhUrl,
    isLoginUrl: isLoginUrl,
    validateEdgeUrl: validateEdgeUrl,
    normalizePairingCode: normalizePairingCode,
    extractCaptureFromHeaders: extractCaptureFromHeaders,
    dedupeCookies: dedupeCookies,
    collectCookies: collectCookies,
    sha256Hex: sha256Hex,
    cookieFingerprintInput: cookieFingerprintInput,
    sendLinkToEdge: sendLinkToEdge,
  };
})();
