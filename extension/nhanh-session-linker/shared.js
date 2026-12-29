// Logic dung chung cho background service worker va popup (v0.2.0).
// Nap bang importScripts() trong service worker va <script> trong popup.
// KHONG log gia tri cookie/CSRF/ma ghep/anonKey o bat ky dau.
(function () {
  'use strict';

  var VERSION = '0.2.0';
  var WMS_ORIGIN = 'https://wms.vinhstudio.io.vn';
  // Allowlist cung: chi dung mot Edge Function nay, ke ca khi WMS gui
  // edgeUrl khac trong message LINK.
  var EDGE_URL_ALLOWLIST =
    'https://infljrayvhidhfimksfp.supabase.co/functions/v1/nhanh-return-web';
  var ADDRETURN_URL =
    'https://nhanh.vn/ecommerce/manage/addreturn?businessId=176023&appId=8195';
  var PENDING_TTL_MS = 5 * 60 * 1000; // khop han ma ghep 5 phut phia Edge
  var MAX_SENDS = 3; // toi da 3 lan gui Edge cho mot pending (ke ca lan dau)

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

  // Chi doc cookie domain nhanh.vn. Tra ve mang theo dung contract Edge.
  async function collectCookies() {
    var all = await chrome.cookies.getAll({ domain: 'nhanh.vn' });
    return (all || [])
      .filter(function (c) { return isNhanhDomain(c.domain); })
      .map(function (c) {
        return {
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path || '/',
          expirationDate:
            typeof c.expirationDate === 'number' ? c.expirationDate : null,
          secure: Boolean(c.secure),
          httpOnly: Boolean(c.httpOnly),
          sameSite: c.sameSite || null,
        };
      });
  }

  // CSRF nguon 1: cookie ten chua "csrf" (uu tien ten chua ca csrf+token).
  function findCsrfInCookies(cookies) {
    var list = (cookies || []).filter(function (c) {
      return /csrf/i.test(c.name) && c.value;
    });
    if (!list.length) return null;
    var preferred = list.find(function (c) { return /token/i.test(c.name); });
    return (preferred || list[0]).value;
  }

  // CSRF nguon 3 (cuoi cung): tai HTML trang addreturn kem cookie phien
  // roi regex token. Neu bi redirect ve trang dang nhap thi bo qua de
  // tranh lay CSRF cua form login (gui len se fail probe, ton attempt).
  async function fetchCsrfFromAddReturnHtml() {
    var res;
    try {
      res = await fetch(ADDRETURN_URL, {
        method: 'GET',
        credentials: 'include',
        redirect: 'follow',
      });
    } catch (e) {
      return null;
    }
    if (!res.ok) return null;
    var finalUrl = String(res.url || '');
    if (/login|signin|sign-in|dang-nhap/i.test(finalUrl)) return null;
    var html;
    try {
      html = await res.text();
    } catch (e) {
      return null;
    }
    if (/<input[^>]+type=["']password["']/i.test(html)) return null;
    var patterns = [
      /<meta[^>]+name=["'][^"']*csrf[^"']*["'][^>]+content=["']([^"']{8,})["']/i,
      /<meta[^>]+content=["']([^"']{8,})["'][^>]+name=["'][^"']*csrf[^"']*["']/i,
      /<input[^>]+name=["'][^"']*csrf[^"']*["'][^>]+value=["']([^"']{8,})["']/i,
      /<input[^>]+value=["']([^"']{8,})["'][^>]+name=["'][^"']*csrf[^"']*["']/i,
      /["']?[A-Za-z0-9_-]*csrf[A-Za-z0-9_-]*["']?\s*[:=]\s*["']([^"']{8,})["']/i,
    ];
    for (var i = 0; i < patterns.length; i++) {
      var m = html.match(patterns[i]);
      if (m && m[1]) return m[1];
    }
    return null;
  }

  // Gui goi phien toi Edge action "link". Tra {ok, status, code, error}.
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
    isNhanhDomain: isNhanhDomain,
    isNhanhUrl: isNhanhUrl,
    validateEdgeUrl: validateEdgeUrl,
    normalizePairingCode: normalizePairingCode,
    collectCookies: collectCookies,
    findCsrfInCookies: findCsrfInCookies,
    fetchCsrfFromAddReturnHtml: fetchCsrfFromAddReturnHtml,
    sendLinkToEdge: sendLinkToEdge,
  };
})();
