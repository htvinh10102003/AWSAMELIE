// WMS - Nhanh link — popup tối giản: trạng thái + thử lại/tải lại.
// Ghép PC chỉ thực hiện từ WMS; popup không nhận mã ghép thủ công và
// không đọc cookie/CSRF/deviceToken.
(function () {
  'use strict';
  var retryBtn = document.getElementById('retryBtn');
  var reloadNhanhBtn = document.getElementById('reloadNhanhBtn');
  var reloadExtensionBtn = document.getElementById('reloadExtensionBtn');
  var statusEl = document.getElementById('status');
  var stateBoxEl = document.getElementById('stateBox');

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || '';
  }
  function fmtTime(at) {
    return at ? new Date(at).toLocaleTimeString('vi-VN') : '—';
  }

  function renderState(resp) {
    var lines = [];
    if (resp.paired) {
      lines.push('Đã ghép thiết bị' + (resp.deviceName ? ' "' + resp.deviceName + '"' : '') +
        (resp.pairedAt ? ' lúc ' + fmtTime(resp.pairedAt) : '') + '.');
    } else if (resp.pendingPair) {
      lines.push('Đang chờ ghép thiết bị.');
    } else {
      lines.push('Chưa ghép thiết bị. Bấm Ghép PC trên WMS.');
    }
    lines.push(
      resp.ready
        ? 'Sẵn sàng.'
        : 'Chưa sẵn sàng. Giữ Chrome mở, đăng nhập Nhanh rồi bấm Thử lại.'
    );
    stateBoxEl.textContent = lines.join('\n');
    stateBoxEl.className = resp.ready ? 'ok' : resp.paired || resp.pendingPair ? 'warn' : 'err';
  }

  function refreshState() {
    chrome.runtime.sendMessage({ type: 'POPUP_STATE' }, function (resp) {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      renderState(resp);
    });
  }

  retryBtn.addEventListener('click', function () {
    retryBtn.disabled = true;
    setStatus('Đang thử lại...');
    chrome.runtime.sendMessage({ type: 'POPUP_RETRY' }, function (resp) {
      retryBtn.disabled = false;
      if (chrome.runtime.lastError || !resp) {
        setStatus('Không liên lạc được với extension. Bấm Tải lại extension rồi thử lại.', 'err');
        return;
      }
      renderState(resp);
      setStatus(
        resp.ready
          ? 'Đã sẵn sàng.'
          : resp.paired
            ? 'Đã kiểm tra lại. Chưa sẵn sàng — xem trạng thái phía trên.'
            : 'Chưa ghép thiết bị. Bấm Ghép PC trên WMS.',
        resp.ready ? 'ok' : 'warn'
      );
    });
  });

  reloadNhanhBtn.addEventListener('click', function () {
    reloadNhanhBtn.disabled = true;
    setStatus('Đang tải lại trang Nhanh...');
    chrome.runtime.sendMessage({ type: 'POPUP_RELOAD_NHANH' }, function (resp) {
      reloadNhanhBtn.disabled = false;
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        setStatus('Không tải lại được trang Nhanh.', 'err');
        return;
      }
      setStatus(resp.reloaded ? 'Đã tải lại trang Nhanh.' : 'Đã mở trang Nhanh.', 'ok');
      refreshState();
    });
  });

  reloadExtensionBtn.addEventListener('click', function () {
    setStatus('Đang tải lại extension...');
    chrome.runtime.reload();
  });

  refreshState();
  setInterval(refreshState, 2000);
})();
