// WMS Nhanh Session Linker — popup (v0.3.3).
// Duong chinh la nut "Lien ket Nhanh" tren WMS (message LINK thang vao
// background). Popup hien trang thai phan biet ro (chua dang nhap / cho
// request that de bat CSRF / Nhanh tu choi verify / thanh cong / loi),
// hop chan doan metadata (webRequest/page-hook/auto lookup, khong gia
// tri CSRF/cookie) va la duong du phong dan ma ghep/CSRF bang tay; moi
// logic doc cookie/bat header/gui Edge deu o background (shared.js) de
// chi co mot duong duy nhat.
//
// Config: anonKey khong nam trong repo (config.js de trong co chu dich).
// WMS truyen runtime khi bam nut lien ket, background luu vao
// chrome.storage.session cho phien trinh duyet nay. Chua bam nut tren
// WMS trong phien nay thi popup bao ro thay vi loi mo ho.
(function () {
  'use strict';
  var btn = document.getElementById('linkBtn');
  var retryLinkBtn = document.getElementById('retryLinkBtn');
  var reloadNhanhBtn = document.getElementById('reloadNhanhBtn');
  var reloadExtensionBtn = document.getElementById('reloadExtensionBtn');
  var statusEl = document.getElementById('status');
  var stateBoxEl = document.getElementById('stateBox');
  var diagBoxEl = document.getElementById('diagBox');
  var hasRuntimeConfig = false;

  var STATE_LABELS = {
    notLoggedIn: 'Chưa đăng nhập Nhanh',
    waitingCsrf: 'Đang chờ request thật trên Nhanh để bắt CSRF',
    waitingAppId: 'Đang chờ xác định kênh Nhanh (appId)',
    verifyRejected: 'Nhanh đã từ chối kiểm chứng phiên',
    linked: 'Đã liên kết phiên Nhanh vào WMS',
    failed: 'Liên kết thất bại',
  };

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || '';
  }

  function stateClass(state) {
    if (state === 'linked') return 'ok';
    if (state === 'failed' || state === 'verifyRejected') return 'err';
    return 'warn';
  }

  function noConfigMessage() {
    return (
      'Extension chưa nhận cấu hình từ WMS trong phiên trình duyệt này.\n' +
      'Hãy mở WMS và bấm nút "Liên kết Nhanh" trước — nút đó truyền cấu ' +
      'hình + mã ghép cho extension (và thường tự liên kết luôn). ' +
      'Sau khi đã bấm nút đó, nếu vẫn cần dán mã ghép/CSRF bằng tay thì ' +
      'mở lại popup này trong cùng phiên Chrome.'
    );
  }

  function renderState(resp) {
    hasRuntimeConfig = Boolean(resp.hasRuntimeConfig);
    var lines = [];
    var last = resp.lastResult;
    if (resp.pending) {
      var state = (last && last.state) || 'waitingCsrf';
      lines.push(STATE_LABELS[state] || 'Đang chờ liên kết');
      if (last && last.message) lines.push(last.message);
      if (resp.pendingExpiresAt) {
        lines.push(
          'Mã ghép còn hạn tới ' +
            new Date(resp.pendingExpiresAt).toLocaleTimeString('vi-VN') +
            '. Extension tự thử lại khi bắt được CSRF/cookie đổi và theo lịch chờ.'
        );
      }
      stateBoxEl.className = stateClass(state);
    } else if (last && last.state) {
      lines.push(STATE_LABELS[last.state] || last.state);
      if (last.message) lines.push(last.message);
      stateBoxEl.className = stateClass(last.state);
    } else if (!hasRuntimeConfig) {
      lines.push(noConfigMessage());
      stateBoxEl.className = 'warn';
    }
    // Chi hien co/khong + thoi diem/duong bat CSRF, khong bao gio hien gia tri.
    if (resp.hasCapturedCsrf) {
      lines.push(
        'Đã bắt CSRF từ request thật' +
          (resp.capturedCsrfSource ? ' qua ' + resp.capturedCsrfSource : '') +
          (resp.capturedCsrfAt
            ? ' lúc ' + new Date(resp.capturedCsrfAt).toLocaleTimeString('vi-VN')
            : '') +
(resp.hasAppVersion ? ' (kèm App-Version ' + resp.appVersion + ')' : '') +
          (resp.refererAppId
            ? '; appId ' + resp.refererAppId +
              (resp.refererAppIdSource ? ' qua ' + resp.refererAppIdSource : '')
            : '; chưa xác định appId kênh') +
          '.'
      );
    } else if (resp.pending) {
      lines.push('Chưa bắt được CSRF từ request thật.');
    }
    if (last && Array.isArray(last.nhanhMessages) && last.nhanhMessages.length) {
      lines.push('Nhanh trả về: ' + last.nhanhMessages.join(' | '));
    }
    stateBoxEl.textContent = lines.join('\n');
    renderDiagnostics(resp.diagnostics, last && last.edgeDiagnostics);
  }

  function fmtTime(at) {
    return at ? new Date(at).toLocaleTimeString('vi-VN') : '—';
  }
  function fmtBool(v) {
    return v === true ? 'có' : v === false ? 'không' : 'chưa rõ';
  }

  // Hop chan doan: chi metadata background da whitelist (dem/thoi diem/
  // host/path khong query/co che). Khong co gia tri CSRF/cookie o day.
  function renderDiagnostics(diag, edgeDiag) {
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
        (wr.withCsrf || 0) + ' có CSRF, ' + (wr.withAppVersion || 0) +
        ' có App-Version' +
        (wr.lastAt
          ? '; gần nhất ' + fmtTime(wr.lastAt) + ' ' +
            String(wr.lastMethod || '').toUpperCase() + ' ' +
            (wr.lastHost || '') + (wr.lastPath || '') +
            ' (tabId ' + (wr.lastTabId == null ? '—' : wr.lastTabId) +
            ', CSRF: ' + fmtBool(wr.lastHasCsrf) + ')'
          : '')
    );
    if (wr.lastCsrfAt) {
      lines.push(
        '• CSRF qua webRequest gần nhất: ' + fmtTime(wr.lastCsrfAt) +
          ' (' + (wr.lastCsrfEvent || '—') + ' ' + (wr.lastCsrfPath || '') + ')'
      );
    }
    lines.push(
      '• Hook trong trang: ' +
        (ph.readyAt ? 'đã cài lúc ' + fmtTime(ph.readyAt) : 'chưa thấy (tab mở trước khi cập nhật extension thì tải lại trang)') +
        '; fetch ' + (ph.fetchSeen || 0) + ' (' + (ph.fetchWithCsrf || 0) + ' có CSRF)' +
        ', XHR ' + (ph.xhrSeen || 0) + ' (' + (ph.xhrWithCsrf || 0) + ' có CSRF)' +
        '; jQuery: ' + fmtBool(ph.hasJquery) + ', axios: ' + fmtBool(ph.hasAxios)
    );
    if (ph.lastCaptureAt) {
      lines.push(
        '• Bắt qua hook gần nhất: ' + fmtTime(ph.lastCaptureAt) +
          ' qua ' + (ph.lastCaptureVia || '—') + ' ' + (ph.lastCapturePath || '')
      );
    }
    lines.push(
      '• Tự tra cứu chỉ đọc: ' + (al.attempts || 0) + ' lần trong phiên Chrome' +
        (al.lastResult
          ? '; kết quả gần nhất ' + al.lastResult +
            (al.lastMechanism ? ' qua ' + al.lastMechanism : '') +
            (al.lastHttpStatus ? ' HTTP ' + al.lastHttpStatus : '') +
            ' lúc ' + fmtTime(al.lastResultAt || al.lastAt)
          : ' (chưa chạy)')
    );
    var cap = diag.capture || {};
    if (cap.csrfHashShort) {
      lines.push(
        '• CSRF hash rút gọn: ' + cap.csrfHashShort +
          '; số CSRF khác nhau đã thấy trong phiên Chrome: ' +
          (cap.csrfDistinctCount || 0)
      );
    }
    if (cap.refererAppId) {
      lines.push(
        '• appId kênh đã bắt: ' + cap.refererAppId +
          (cap.refererAppIdSource ? ' qua ' + cap.refererAppIdSource : '')
      );
    }
    if (edgeDiag && typeof edgeDiag === 'object') {
      lines.push(
        '• Edge kiểm chứng: HTTP ' + (edgeDiag.httpStatus || '—') +
          ', code Nhanh ' + (edgeDiag.nhanhCode == null ? '—' : edgeDiag.nhanhCode) +
          ', cookie ' + (edgeDiag.cookieCount || 0) +
          (edgeDiag.csrfHashShort ? ', CSRF hash ' + edgeDiag.csrfHashShort : '') +
          (edgeDiag.refererAppId ? ', appId ' + edgeDiag.refererAppId : ', appId —') +
          (edgeDiag.refererAppIdSource ? ' qua ' + edgeDiag.refererAppIdSource : '')
      );
      var meta = Array.isArray(edgeDiag.cookieMetadata) ? edgeDiag.cookieMetadata : [];
      if (meta.length) {
        lines.push(
          '• Cookie metadata (đúng thứ tự gửi, không giá trị): ' +
            meta.map(function (c) {
              return c.name + '@' + (c.domain || '?') + (c.path || '/') +
                ' len=' + (c.valueLength || 0);
            }).join('; ')
        );
      }
      if (Array.isArray(edgeDiag.nhanhMessages) && edgeDiag.nhanhMessages.length) {
        lines.push('• Thông điệp Nhanh: ' + edgeDiag.nhanhMessages.join(' | '));
      }
    }
    diagBoxEl.textContent = lines.join('\n');
  }

  function refreshState() {
    chrome.runtime.sendMessage({ type: 'POPUP_STATE' }, function (resp) {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      renderState(resp);
    });
  }

  retryLinkBtn.addEventListener('click', function () {
    retryLinkBtn.disabled = true;
    setStatus('Đang thử liên kết lại...');
    chrome.runtime.sendMessage({ type: 'POPUP_RETRY_LINK' }, function (resp) {
      retryLinkBtn.disabled = false;
      if (chrome.runtime.lastError || !resp) {
        setStatus('Không liên lạc được với background của extension. Bấm Tải lại extension rồi thử lại.', 'err');
        return;
      }
      if (resp.state === 'linked') {
        setStatus('Đã liên kết phiên Nhanh vào WMS.', 'ok');
      } else {
        setStatus(resp.message || 'Đang chờ liên kết.', stateClass(resp.state));
      }
      refreshState();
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

  btn.addEventListener('click', function () {
    var pairingCode = document.getElementById('pairingCode').value.trim();
    var accountLabel = document.getElementById('accountLabel').value.trim();
    var csrfInput = document.getElementById('csrfToken');
    var csrfToken = csrfInput.value.trim();

    if (!pairingCode) {
      setStatus('Hãy nhập mã ghép tạo trong WMS (hạn 5 phút).', 'err');
      return;
    }
    if (!hasRuntimeConfig) {
      setStatus(noConfigMessage(), 'err');
      return;
    }

    btn.disabled = true;
    setStatus('Đang đọc cookie nhanh.vn và gửi vào WMS...');
    chrome.runtime.sendMessage(
      {
        type: 'POPUP_LINK',
        pairingCode: pairingCode,
        accountLabel: accountLabel || undefined,
        csrfToken: csrfToken || undefined,
      },
      function (resp) {
        btn.disabled = false;
        if (chrome.runtime.lastError || !resp) {
          setStatus('Không liên lạc được với background của extension. Thử lại sau.', 'err');
          return;
        }
        if (resp.state === 'linked') {
          setStatus(
            'Đã liên kết phiên Nhanh vào WMS. Đóng popup này; CSRF bắt được đã bị xóa khỏi extension.',
            'ok'
          );
          document.getElementById('pairingCode').value = '';
          csrfInput.value = '';
        } else if (resp.pending) {
          setStatus(
            (STATE_LABELS[resp.state] || 'Đang chờ') + '. ' + (resp.message || ''),
            stateClass(resp.state)
          );
        } else {
          setStatus(resp.message || 'Liên kết thất bại. Tạo mã ghép mới rồi thử lại.', 'err');
        }
        refreshState();
      }
    );
  });

  refreshState();
  // Popup mo thi cap nhat trang thai moi 2 giay de thay chuyen trang thai
  // (cho CSRF -> thanh cong/tu choi) ma khong can dong/mo lai. Khong dung
  // vao o nhap dang go.
  setInterval(refreshState, 2000);
})();
