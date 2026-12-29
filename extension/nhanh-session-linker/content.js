// Content script toi thieu tren nhanh.vn (v0.3.0).
// Chi nghe message noi bo GET_PAGE_STATE tu service worker cua chinh
// extension nay va tra trang co o mat khau hay khong, de background phan
// biet "chua dang nhap Nhanh" voi "da dang nhap, dang cho request that
// de bat CSRF". KHONG doc CSRF/cookie/storage/noi dung khac, khong gui
// gi ra ngoai. CSRF chi lay tu header request that (webRequest o
// background), khong doan tu trang nua.
(function () {
  'use strict';

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    if (!message || message.type !== 'GET_PAGE_STATE') return false;
    var hasPasswordField = false;
    try {
      hasPasswordField = Boolean(document.querySelector('input[type="password"]'));
    } catch (e) {
      hasPasswordField = false;
    }
    sendResponse({ ok: true, hasPasswordField: hasPasswordField });
    return false;
  });
})();
