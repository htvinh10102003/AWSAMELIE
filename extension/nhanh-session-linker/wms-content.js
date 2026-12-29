// Content script tren WMS (v0.4.3): tra ket qua job truc tiep cho trang
// WMS dang mo, khong phai cho FE poll extensionJobStatus.
//
// Background sau submitJobResult (hoac progress ticked_unverified) gui message
// {type:'WMS_NHANH_JOB_DONE', extensionJobId, status} toi cac tab WMS;
// o day relay thanh window.postMessage cung origin:
//   {__wmsNhanhJobDone:1, extensionJobId, status}
// Chi 2 truong do, khong kem du lieu job/cookie/CSRF/token. FE nghe
// message nay roi goi extensionJobStatus lay ket qua day du tu Edge.
(function () {
  'use strict';

  var STATUSES = { succeeded: true, failed: true, unknown: true, ticked_unverified: true };

  chrome.runtime.onMessage.addListener(function (message, sender) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    if (!message || message.type !== 'WMS_NHANH_JOB_DONE') return false;
    var extensionJobId =
      typeof message.extensionJobId === 'string' ? message.extensionJobId.slice(0, 128) : '';
    var status = STATUSES[String(message.status || '')] ? String(message.status) : null;
    if (!extensionJobId || !status) return false;
    try {
      window.postMessage(
        { __wmsNhanhJobDone: 1, extensionJobId: extensionJobId, status: status },
        window.location.origin
      );
    } catch (e) {
      /* trang dang dong/dieu huong thi bo; FE van poll duoc nhu cu */
    }
    return false;
  });
})();
