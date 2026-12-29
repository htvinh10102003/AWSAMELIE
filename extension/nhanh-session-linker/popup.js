// WMS Nhanh Session Linker — popup fallback (v0.2.0).
// Duong chinh la nut "Lien ket Nhanh" tren WMS (message LINK thang vao
// background). Popup chi de dan ma ghep/CSRF bang tay khi can; moi logic
// doc cookie/tim CSRF/gui Edge deu o background (shared.js) de chi co
// mot duong xu ly duy nhat.
//
// Config: anonKey khong nam trong repo (config.js de trong co chu dich).
// WMS truyen runtime khi bam nut lien ket, background luu vao
// chrome.storage.session cho phien trinh duyet nay. Chua bam nut tren
// WMS trong phien nay thi popup bao ro thay vi loi mo ho.
(function () {
  'use strict';
  var btn = document.getElementById('linkBtn');
  var statusEl = document.getElementById('status');
  var hasRuntimeConfig = false;

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || '';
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

  function refreshState() {
    chrome.runtime.sendMessage({ type: 'POPUP_STATE' }, function (resp) {
      if (chrome.runtime.lastError || !resp || !resp.ok) return;
      hasRuntimeConfig = Boolean(resp.hasRuntimeConfig);
      if (resp.pending) {
        setStatus(
          'Đang chờ đăng nhập Nhanh để tự gửi tiếp (mã ghép còn hạn tới ' +
            new Date(resp.pendingExpiresAt).toLocaleTimeString('vi-VN') +
            '). Đăng nhập tài khoản Nhanh dịch vụ ở tab Nhanh là xong.',
          'warn'
        );
      } else if (resp.lastResult && resp.lastResult.state === 'linked') {
        setStatus('Đã liên kết phiên Nhanh vào WMS.', 'ok');
      } else if (!hasRuntimeConfig) {
        setStatus(noConfigMessage(), 'warn');
      }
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
            'Đã liên kết phiên Nhanh vào WMS. Đóng popup này; cookie không được lưu trong extension.',
            'ok'
          );
          document.getElementById('pairingCode').value = '';
          csrfInput.value = '';
        } else if (resp.state === 'pendingLogin') {
          setStatus(resp.message, 'warn');
        } else {
          setStatus(resp.message || 'Liên kết thất bại. Tạo mã ghép mới rồi thử lại.', 'err');
        }
        refreshState();
      }
    );
  });

  refreshState();
})();
