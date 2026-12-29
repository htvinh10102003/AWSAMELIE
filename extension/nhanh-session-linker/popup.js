// WMS Nhanh Session Linker — popup (v0.4.6 tu tick).
// Hien trang thai ghep/san sang (da ghep chua, co tab Nhanh addreturn
// chua, da bat CSRF chua, heartbeat/claim/job gan nhat), nut thu lai
// (wake vong poll ngay), tai lai trang Nhanh, tai lai extension, va duong
// du phong dan ma ghep bang tay. Moi logic ghep/poll/job o background;
// popup khong doc cookie/CSRF/deviceToken (background khong tra cac gia
// tri do ra day).
(function () {
  'use strict';
  var pairBtn = document.getElementById('pairBtn');
  var retryBtn = document.getElementById('retryBtn');
  var reloadNhanhBtn = document.getElementById('reloadNhanhBtn');
  var reloadExtensionBtn = document.getElementById('reloadExtensionBtn');
  var statusEl = document.getElementById('status');
  var stateBoxEl = document.getElementById('stateBox');
  var hasRuntimeConfig = false;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || '';
  }
  function fmtTime(at) {
    return at ? new Date(at).toLocaleTimeString('vi-VN') : '—';
  }
  function fmtBool(v) {
    return v === true ? 'có' : v === false ? 'không' : 'chưa rõ';
  }

  function renderState(resp) {
    hasRuntimeConfig = Boolean(resp.hasRuntimeConfig);
    var lines = [];
    if (resp.paired) {
      lines.push('Đã ghép thiết bị' + (resp.deviceName ? ' "' + resp.deviceName + '"' : '') +
        (resp.pairedAt ? ' lúc ' + fmtTime(resp.pairedAt) : '') + '.');
    } else if (resp.pendingPair) {
      lines.push('Đang chờ ghép thiết bị (mã còn hạn tới ' + fmtTime(resp.pendingPairExpiresAt) + ').');
    } else {
      lines.push('Chưa ghép thiết bị. Bấm nút ghép thiết bị trên WMS (cách chính) hoặc dán mã ghép thủ công bên dưới.');
    }
    lines.push(
      resp.ready
        ? 'Sẵn sàng tự tick hoàn.'
        : 'Chưa sẵn sàng. Extension đang tự chuẩn bị tab Nhập hoàn kho/CSRF; nếu chưa đăng nhập Nhanh thì đăng nhập rồi bấm Thử lại.'
    );
    if (!hasRuntimeConfig && !resp.paired) {
      lines.push('Extension chưa nhận cấu hình từ WMS. Hãy bấm nút ghép thiết bị trên WMS trước.');
    }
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
    setStatus('Đang thử lại: ghép lại nếu đang chờ, gửi heartbeat và kiểm tra job ngay...');
    chrome.runtime.sendMessage({ type: 'POPUP_RETRY' }, function (resp) {
      retryBtn.disabled = false;
      if (chrome.runtime.lastError || !resp) {
        setStatus('Không liên lạc được với background của extension. Bấm Tải lại extension rồi thử lại.', 'err');
        return;
      }
      renderState(resp);
      setStatus(
        resp.ready
          ? 'Đã sẵn sàng tự tick.'
          : resp.paired
            ? 'Đã kiểm tra job. Chưa sẵn sàng hẳn — xem trạng thái phía trên (tab Nhanh/CSRF).'
            : 'Chưa ghép thiết bị. Bấm nút ghép trên WMS hoặc dán mã ghép bên dưới.',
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
        setStatus('Không tải lại được trang Nhanh. Mở trang Nhập hoàn kho rồi bấm lại.', 'err');
        return;
      }
      setStatus(resp.reloaded ? 'Đã tải lại trang Nhanh. Extension sẽ tự bắt CSRF/appId từ request mới.' : 'Đã mở trang Nhập hoàn kho trên Nhanh.', 'ok');
      refreshState();
    });
  });

  reloadExtensionBtn.addEventListener('click', function () {
    setStatus('Đang tải lại extension...');
    chrome.runtime.reload();
  });

  pairBtn.addEventListener('click', function () {
    var pairingCode = document.getElementById('pairingCode').value.trim();
    var deviceName = document.getElementById('deviceName').value.trim();
    if (!pairingCode) {
      setStatus('Hãy nhập mã ghép tạo trong WMS (hạn 5 phút).', 'err');
      return;
    }
    if (!hasRuntimeConfig) {
      setStatus('Extension chưa nhận cấu hình từ WMS. Hãy bấm nút ghép thiết bị trên WMS trước, rồi mở lại popup nếu vẫn cần ghép tay.', 'err');
      return;
    }
    pairBtn.disabled = true;
    setStatus('Đang ghép thiết bị với WMS (không gửi cookie/CSRF)...');
    chrome.runtime.sendMessage(
      { type: 'POPUP_PAIR', pairingCode: pairingCode, deviceName: deviceName || undefined },
      function (resp) {
        pairBtn.disabled = false;
        if (chrome.runtime.lastError || !resp) {
          setStatus('Không liên lạc được với background của extension. Thử lại sau.', 'err');
          return;
        }
        if (resp.state === 'paired') {
          setStatus('Đã ghép thiết bị với WMS. Giữ Chrome mở và đăng nhập Nhanh để extension tự tick.', 'ok');
          document.getElementById('pairingCode').value = '';
        } else {
          setStatus(resp.message || 'Ghép thiết bị chưa xong.', resp.pending ? 'warn' : 'err');
        }
        refreshState();
      }
    );
  });

  refreshState();
  setInterval(refreshState, 2000);
})();
