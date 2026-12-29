// Content script toi thieu tren nhanh.vn (v0.2.0).
// Chi nghe message noi bo GET_CSRF tu service worker cua chinh extension
// nay va tra CSRF token tim thay tren trang (meta / hidden input /
// localStorage / sessionStorage key chua "csrf"). Khong doc noi dung khac,
// khong gui gi ra ngoai, khong log gia tri token.
//
// Nguon CSRF tren web Nhanh CHUA xac minh live — day la cac vi tri pho
// bien; neu khong thay thi background thu tiep nguon khac / popup dan tay.
(function () {
  'use strict';

  function plausible(value) {
    var v = String(value || '').trim();
    return v.length >= 8 && v.length <= 4096 ? v : null;
  }

  function findCsrf() {
    // Trang dang nhap (co o mat khau) thi bo qua: CSRF cua form login
    // khong phai CSRF phien, gui len se fail probe.
    if (document.querySelector('input[type="password"]')) return null;

    var metas = document.querySelectorAll('meta[name]');
    for (var i = 0; i < metas.length; i++) {
      if (/csrf/i.test(metas[i].getAttribute('name') || '')) {
        var metaVal = plausible(metas[i].getAttribute('content'));
        if (metaVal) return metaVal;
      }
    }

    var inputs = document.querySelectorAll('input[name]');
    for (var j = 0; j < inputs.length; j++) {
      if (/csrf/i.test(inputs[j].getAttribute('name') || '')) {
        var inputVal = plausible(inputs[j].value);
        if (inputVal) return inputVal;
      }
    }

    var stores = [];
    try { stores.push(window.localStorage); } catch (e) { /* bo qua */ }
    try { stores.push(window.sessionStorage); } catch (e) { /* bo qua */ }
    for (var s = 0; s < stores.length; s++) {
      var store = stores[s];
      for (var k = 0; k < store.length; k++) {
        var key = store.key(k);
        if (key && /csrf/i.test(key)) {
          var stored = plausible(store.getItem(key));
          if (stored) return stored;
        }
      }
    }
    return null;
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    if (!message || message.type !== 'GET_CSRF') return false;
    var csrfToken = null;
    try {
      csrfToken = findCsrf();
    } catch (e) {
      csrfToken = null;
    }
    sendResponse({ ok: Boolean(csrfToken), csrfToken: csrfToken || undefined });
    return false;
  });
})();
