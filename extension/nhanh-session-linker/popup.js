// WMS Nhanh Session Linker (MV3 popup).
// - Chi doc cookie domain nhanh.vn (quyen "cookies" + host nhanh.vn).
// - Gui thang toi Edge Function nhanh-return-web kem ma ghep 1 lan.
// - Khong luu cookie/CSRF/ma ghep vao storage, khong log gia tri secret.
(function () {
  const cfg = window.WMS_LINKER_CONFIG || {};
  const btn = document.getElementById('linkBtn');
  const statusEl = document.getElementById('status');

  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = cls || '';
  }

  function isNhanhDomain(domain) {
    const d = String(domain || '').toLowerCase().replace(/^\./, '');
    return d === 'nhanh.vn' || d.endsWith('.nhanh.vn');
  }

  async function collectCookies() {
    const all = await chrome.cookies.getAll({ domain: 'nhanh.vn' });
    return (all || [])
      .filter((c) => isNhanhDomain(c.domain))
      .map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path || '/',
        expirationDate: typeof c.expirationDate === 'number' ? c.expirationDate : null,
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        sameSite: c.sameSite || null,
      }));
  }

  btn.addEventListener('click', async () => {
    const pairingCode = document.getElementById('pairingCode').value.trim();
    const accountLabel = document.getElementById('accountLabel').value.trim();
    const csrfInput = document.getElementById('csrfToken');
    let csrfToken = csrfInput.value.trim();

    if (!cfg.edgeUrl || !cfg.anonKey) {
      setStatus('Extension chưa cấu hình edgeUrl/anonKey trong config.js. Báo Owner cấu hình trước khi dùng.', 'err');
      return;
    }
    if (!pairingCode) {
      setStatus('Hãy nhập mã ghép tạo trong WMS (hạn 5 phút).', 'err');
      return;
    }

    btn.disabled = true;
    setStatus('Đang đọc cookie nhanh.vn và gửi vào WMS...');
    try {
      const cookies = await collectCookies();
      if (!cookies.length) {
        setStatus('Không thấy cookie nhanh.vn nào. Hãy đăng nhập Nhanh trên Chrome này rồi thử lại.', 'err');
        return;
      }
      // Tu tim CSRF trong cookie (ten chua "csrf"). Khong thay thi dung
      // gia tri Owner dan tay; van thieu thi Edge se tu choi fail-closed.
      if (!csrfToken) {
        const csrfCookie = cookies.find((c) => /csrf/i.test(c.name));
        if (csrfCookie) csrfToken = csrfCookie.value;
      }

      const res = await fetch(cfg.edgeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: cfg.anonKey,
          Authorization: `Bearer ${cfg.anonKey}`,
        },
        body: JSON.stringify({
          action: 'link',
          pairingCode,
          accountLabel: accountLabel || undefined,
          csrfToken: csrfToken || undefined,
          userAgent: navigator.userAgent,
          cookies,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setStatus('Đã liên kết phiên Nhanh vào WMS. Đóng popup này; cookie không được lưu trong extension.', 'ok');
        document.getElementById('pairingCode').value = '';
        csrfInput.value = '';
      } else {
        setStatus(data.error || `Liên kết thất bại (HTTP ${res.status}). Tạo mã ghép mới rồi thử lại.`, 'err');
      }
    } catch (err) {
      setStatus('Không gửi được tới WMS (mạng/Edge chưa deploy). Chưa có gì được lưu.', 'err');
    } finally {
      btn.disabled = false;
    }
  });
})();
