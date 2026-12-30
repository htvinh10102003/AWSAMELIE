// WMS - Nhanh link — popup chỉ hiển thị trạng thái ghép/kết nối.
// Mở popup sẽ kích hoạt extension tự kết nối lại ở nền; không có nút
// thử lại/tải lại, không nhận mã ghép và không đọc cookie/CSRF/token.
(function () {
  'use strict';
  var titleEl = document.getElementById('title');
  var detailEl = document.getElementById('detail');
  var metaEl = document.getElementById('meta');
  var firstRefresh = true;

  function fmtTime(at) {
    return at ? new Date(at).toLocaleTimeString('vi-VN') : '';
  }

  function setMeta(resp) {
    var rows = [];
    if (resp.deviceName) rows.push(['Thiết bị', resp.deviceName]);
    if (resp.pairedAt) rows.push(['Đã ghép lúc', fmtTime(resp.pairedAt)]);
    if (resp.lastHeartbeatAt) rows.push(['Kết nối gần nhất', fmtTime(resp.lastHeartbeatAt)]);
    metaEl.textContent = '';
    rows.forEach(function (row) {
      var line = document.createElement('div');
      var label = document.createElement('strong');
      label.textContent = row[0] + ': ';
      line.appendChild(label);
      line.appendChild(document.createTextNode(row[1]));
      metaEl.appendChild(line);
    });
    metaEl.className = rows.length ? 'meta show' : 'meta';
  }

  function render(resp) {
    var state;
    var title;
    var detail;
    if (resp.ready) {
      state = 'ready';
      title = 'Đã ghép · Sẵn sàng';
      detail = 'WMS và Nhanh đang kết nối trên Chrome này.';
    } else if (resp.pendingPair) {
      state = 'pairing';
      title = 'Đang ghép với WMS…';
      detail = 'Extension đang tự hoàn tất ghép nối.';
    } else if (resp.paired) {
      state = 'connecting';
      title = 'Đã ghép · Đang tự kết nối…';
      detail = resp.hasNhanhTab
        ? 'Đang chờ phiên Nhanh sẵn sàng.'
        : 'Extension sẽ tự chuẩn bị kết nối Nhanh ở nền.';
    } else {
      state = 'unpaired';
      title = 'Chưa ghép PC';
      detail = 'Mở WMS và bấm Ghép PC để kết nối Chrome này.';
    }
    document.body.dataset.state = state;
    titleEl.textContent = title;
    detailEl.textContent = detail;
    setMeta(resp);
  }

  function refresh() {
    var reconnect = firstRefresh;
    firstRefresh = false;
    chrome.runtime.sendMessage(
      { type: 'POPUP_STATE', reconnect: reconnect },
      function (resp) {
        if (chrome.runtime.lastError || !resp || !resp.ok) {
          document.body.dataset.state = 'connecting';
          titleEl.textContent = 'Đang tự kết nối…';
          detailEl.textContent = 'Extension sẽ tự kiểm tra lại.';
          return;
        }
        render(resp);
      }
    );
  }

  refresh();
  setInterval(refresh, 1000);
})();
