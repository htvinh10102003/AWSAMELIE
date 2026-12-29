// WMS Nhanh Session Linker — popup (v0.4.3 tu tick).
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
  var diagBoxEl = document.getElementById('diagBox');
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
        ? 'Sẵn sàng tự tick: đã ghép + tab Nhập hoàn kho đã nhận extension + đã bắt CSRF.'
        : 'Chưa sẵn sàng tự tick: tab Nhập hoàn kho ' + fmtBool(resp.hasAddReturnTab) +
          ', extension trong tab ' + fmtBool(resp.hookReady) +
          ', CSRF đã bắt ' + fmtBool(resp.hasCapturedCsrf) +
          (resp.refererAppId ? ', appId kênh ' + resp.refererAppId : ', chưa rõ appId kênh') +
          '. Mở/đăng nhập Nhanh rồi tải lại trang Nhanh nếu cần.'
    );
    if (resp.lastResult && resp.lastResult.message) lines.push(resp.lastResult.message);
    if (resp.lastHeartbeatAt || resp.lastClaimAt) {
      lines.push('Heartbeat gần nhất ' + fmtTime(resp.lastHeartbeatAt) +
        '; kiểm tra job gần nhất ' + fmtTime(resp.lastClaimAt) + ' (tự động mỗi 30 giây).');
    }
    if (resp.lastJobAt) {
      lines.push('Job gần nhất: ' + (resp.lastJobAction || '—') + ' → ' +
        (resp.lastJobStatus || 'đang chạy') + ' lúc ' + fmtTime(resp.lastJobAt) + '.');
    }
    if (resp.lastError) lines.push('Lỗi gần nhất: ' + resp.lastError);
    if (!hasRuntimeConfig && !resp.paired) {
      lines.push('Extension chưa nhận cấu hình từ WMS. Hãy bấm nút ghép thiết bị trên WMS trước.');
    }
    stateBoxEl.textContent = lines.join('\n');
    stateBoxEl.className = resp.ready ? 'ok' : resp.paired || resp.pendingPair ? 'warn' : 'err';
    renderDiagnostics(resp.diagnostics);
  }

  // Hop chan doan: chi metadata background da whitelist.
  function renderDiagnostics(diag) {
    if (!diagBoxEl) return;
    if (!diag || typeof diag !== 'object') {
      diagBoxEl.textContent = '';
      return;
    }
    var wr = diag.webRequest || {};
    var ph = diag.pageHook || {};
    var al = diag.autoLookup || {};
    var lines = ['Chẩn đoán bắt CSRF (chỉ metadata):'];
    lines.push(
      '• webRequest: thấy ' + (wr.seen || 0) + ' lượt request Nhanh (2 mốc), ' +
        (wr.withCsrf || 0) + ' có CSRF, ' + (wr.withAppVersion || 0) + ' có App-Version' +
        (wr.lastAt
          ? '; gần nhất ' + fmtTime(wr.lastAt) + ' ' + String(wr.lastMethod || '').toUpperCase() +
            ' ' + (wr.lastHost || '') + (wr.lastPath || '') + ' (CSRF: ' + fmtBool(wr.lastHasCsrf) + ')'
          : '')
    );
    lines.push(
      '• Hook trong trang: ' +
        (ph.readyAt ? 'đã cài lúc ' + fmtTime(ph.readyAt) : 'chưa thấy (tab mở trước khi cập nhật extension thì tải lại trang)') +
        '; fetch ' + (ph.fetchSeen || 0) + ' (' + (ph.fetchWithCsrf || 0) + ' có CSRF)' +
        ', XHR ' + (ph.xhrSeen || 0) + ' (' + (ph.xhrWithCsrf || 0) + ' có CSRF)' +
        '; jQuery: ' + fmtBool(ph.hasJquery) + ', axios: ' + fmtBool(ph.hasAxios)
    );
    lines.push(
      '• Tự tra cứu chỉ đọc để bắt CSRF: ' + (al.attempts || 0) + ' lần' +
        (al.lastResult ? '; gần nhất ' + al.lastResult + ' lúc ' + fmtTime(al.lastResultAt || al.lastAt) : ' (chưa chạy)')
    );
    var cap = diag.capture || {};
    if (cap.csrfHashShort) {
      lines.push('• CSRF hash rút gọn: ' + cap.csrfHashShort +
        '; số CSRF khác nhau đã thấy trong phiên Chrome: ' + (cap.csrfDistinctCount || 0));
    }
    diagBoxEl.textContent = lines.join('\n');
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
