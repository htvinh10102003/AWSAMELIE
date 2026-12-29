// WMS Nhanh Session Linker — popup (v0.3.0).
// Duong chinh la nut "Lien ket Nhanh" tren WMS (message LINK thang vao
// background). Popup hien trang thai phan biet ro (chua dang nhap / cho
// request that de bat CSRF / Nhanh tu choi verify / thanh cong / loi) va
// la duong du phong dan ma ghep/CSRF bang tay; moi logic doc cookie/bat
// header/gui Edge deu o background (shared.js) de chi co mot duong duy nhat.
//
// Config: anonKey khong nam trong repo (config.js de trong co chu dich).
// WMS truyen runtime khi bam nut lien ket, background luu vao
// chrome.storage.session cho phien trinh duyet nay. Chua bam nut tren
// WMS trong phien nay thi popup bao ro thay vi loi mo ho.
(function () {
  'use strict';
  var btn = document.getElementById('linkBtn');
  var statusEl = document.getElementById('status');
  var stateBoxEl = document.getElementById('stateBox');
  var hasRuntimeConfig = false;

  var STATE_LABELS = {
    notLoggedIn: 'Chưa đăng nhập Nhanh',
    waitingCsrf: 'Đang chờ request thật trên Nhanh để bắt CSRF',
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
    // Chi hien co/khong + thoi diem bat CSRF, khong bao gio hien gia tri.
    if (resp.hasCapturedCsrf) {
      lines.push(
        'Đã bắt CSRF từ request thật' +
          (resp.capturedCsrfAt
            ? ' lúc ' + new Date(resp.capturedCsrfAt).toLocaleTimeString('vi-VN')
            : '') +
          (resp.hasAppVersion ? ' (kèm App-Version ' + resp.appVersion + ')' : '') +
          '.'
      );
    } else if (resp.pending) {
      lines.push('Chưa bắt được CSRF từ request thật.');
    }
    stateBoxEl.textContent = lines.join('\n');
  }

  function refreshState() {
    chrome.runtime.sendMessage({ type: 'POPUP_STATE' }, function (resp) {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      renderState(resp);
    });
  }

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
