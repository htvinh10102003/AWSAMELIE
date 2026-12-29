// ============================================================================
// NHANH EXTENSION (v0.2.0) — hằng số + giao thức nhắn tin WMS <-> extension
// "WMS Nhanh Session Linker" (Chrome MV3, ID cố định nhờ key trong manifest).
//
// - WMS ping {type:'WMS_NHANH_PING'}; extension có mặt sẽ trả lời qua
//   chrome.runtime.onMessageExternal (externally_connectable khớp origin WMS).
// - WMS gửi {type:'WMS_LINK_NHANH', pairingCode, edgeUrl, anonKey}; extension
//   tự đọc cookie nhanh.vn + CSRF rồi POST thẳng tới Edge nhanh-return-web.
//   Mã ghép/anon key chỉ đi trong message này, không log, không lưu ở WMS.
// - Extension trả {ok:true} khi đã liên kết xong, {pendingLogin:true} (hoặc
//   code/status tương đương) khi đang chờ Owner đăng nhập Nhanh, và
//   {ok:false, code:'csrf_missing'} khi chưa lấy được CSRF.
// ============================================================================

export const NHANH_EXTENSION_ID = 'bjajfiipokleiipgklnaomkocmmlfkee';
export const NHANH_EXTENSION_VERSION = '0.2.0';
export const NHANH_EXTENSION_FILE_NAME = `nhanh-session-linker-v${NHANH_EXTENSION_VERSION}.zip`;
// File dự kiến: chỉ dùng được sau khi Owner duyệt upload lên bucket
// app-downloads. Trước lúc đó link có thể trả 404 — UI phải ghi rõ.
export const NHANH_EXTENSION_DOWNLOAD_URL =
  `https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/${NHANH_EXTENSION_FILE_NAME}?download=${NHANH_EXTENSION_FILE_NAME}`;
// SHA-256 của đúng file zip v0.2.0 đóng gói local 29/12/2026; upload phải
// dùng nguyên file này, đổi nội dung extension thì đóng gói + cập nhật hash.
export const NHANH_EXTENSION_SHA256 =
  '0c55fd7b065989af747c6a9ce8c6ed7339a92bc3f7a78791ba0fb092023fffe1';

export const NHANH_PING_MESSAGE_TYPE = 'WMS_NHANH_PING';
export const NHANH_LINK_MESSAGE_TYPE = 'WMS_LINK_NHANH';

// Ping phải nhanh để còn hiện hướng dẫn cài; link chờ extension gọi Edge +
// kiểm chứng phiên Nhanh nên cho lâu hơn. Hết giờ link KHÔNG kết luận thất
// bại (extension có thể vẫn đang xử lý) — panel chuyển sang poll status.
export const NHANH_PING_TIMEOUT_MS = 3000;
export const NHANH_LINK_TIMEOUT_MS = 60000;
// Poll khi pendingLogin: tối đa ~5 phút (khớp hạn mã ghép), 4 giây/lần.
export const NHANH_LINK_POLL_INTERVAL_MS = 4000;
export const NHANH_LINK_POLL_TIMEOUT_MS = 5 * 60 * 1000;

function defaultRuntime() {
  if (typeof window === 'undefined') return null;
  return window.chrome?.runtime || null;
}

export function isExtensionMessagingAvailable(runtime = defaultRuntime()) {
  return Boolean(runtime && typeof runtime.sendMessage === 'function');
}

// Gửi 1 message tới extension, luôn resolve (không reject) với kết quả đã
// phân loại. Callback form + chrome.runtime.lastError là đường chính trên
// Chrome; vẫn đỡ dạng promise nếu trình duyệt trả về. Timeout tự cắt để
// không treo UI khi extension không trả lời.
export function sendExtensionMessage(message, {
  runtime = defaultRuntime(),
  extensionId = NHANH_EXTENSION_ID,
  timeoutMs = NHANH_PING_TIMEOUT_MS,
} = {}) {
  return new Promise((resolve) => {
    if (!isExtensionMessagingAvailable(runtime)) {
      resolve({ ok: false, reason: 'unavailable', error: 'Trình duyệt không có chrome.runtime.sendMessage (không phải Chrome hoặc extension chưa cài).' });
      return;
    }
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      settle({ ok: false, reason: 'timeout', error: `Extension không phản hồi trong ${Math.round(timeoutMs / 1000)} giây.` });
    }, timeoutMs);
    try {
      const maybePromise = runtime.sendMessage(extensionId, message, (response) => {
        const lastError = runtime.lastError;
        if (lastError) {
          settle({ ok: false, reason: 'runtime_error', error: String(lastError.message || lastError) });
        } else {
          settle({ ok: true, response });
        }
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(
          (response) => settle({ ok: true, response }),
          (err) => settle({ ok: false, reason: 'runtime_error', error: String(err?.message || err || 'Extension từ chối message.') }),
        );
      }
    } catch (err) {
      settle({ ok: false, reason: 'thrown', error: String(err?.message || err || 'Không gửi được message tới extension.') });
    }
  });
}

// Ping kiểm tra extension đã cài + đúng ID. Có response (kể cả ok:false kèm
// lỗi) nghĩa là extension có mặt; undefined/lastError/timeout là chưa thấy.
export async function pingNhanhExtension(options = {}) {
  const result = await sendExtensionMessage(
    { type: NHANH_PING_MESSAGE_TYPE },
    { timeoutMs: NHANH_PING_TIMEOUT_MS, ...options },
  );
  if (!result.ok) return { installed: false, reason: result.reason, error: result.error };
  if (result.response == null) {
    return { installed: false, reason: 'no_response', error: 'Extension không trả lời ping.' };
  }
  return { installed: true, response: result.response };
}

// Dựng message liên kết. Trả null nếu thiếu cấu hình để panel báo lỗi rõ
// thay vì gửi mã ghép tới URL rỗng. Không log pairingCode/anonKey ở đây.
export function buildNhanhLinkMessage({ pairingCode, supabaseUrl, anonKey } = {}) {
  const code = String(pairingCode || '').trim();
  const base = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!code || !base || !key) return null;
  return {
    type: NHANH_LINK_MESSAGE_TYPE,
    pairingCode: code,
    edgeUrl: `${base}/functions/v1/nhanh-return-web`,
    anonKey: key,
  };
}

function safeMessage(response) {
  const raw = response?.message || response?.error;
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 500) : '';
}

// Chuẩn hóa response của extension về 4 nhánh panel xử lý. Chấp nhận vài
// dạng đặt tên (pendingLogin boolean / code / status) để không vỡ khi
// extension đổi nhẹ cách trả.
export function classifyNhanhLinkResponse(response) {
  if (!response || typeof response !== 'object') {
    return { kind: 'error', message: 'Extension không trả kết quả liên kết.' };
  }
  const code = String(response.code || response.status || '').trim().toLowerCase();
  if (response.pendingLogin === true || code === 'pendinglogin' || code === 'pending_login' || code === 'pending') {
    return { kind: 'pendingLogin', message: safeMessage(response) };
  }
  if (code === 'csrf_missing' || code === 'csrf-missing') {
    return { kind: 'csrf_missing', message: safeMessage(response) };
  }
  if (response.ok === true) return { kind: 'ok', message: safeMessage(response) };
  return { kind: 'error', message: safeMessage(response) || 'Extension báo liên kết thất bại.' };
}

// Ảnh chụp phiên trước khi liên kết, để poll phân biệt phiên MỚI với phiên
// cũ đang linked sẵn (tránh báo thành công giả khi relink).
export function nhanhSessionBaseline(session) {
  if (!session?.linked) return { linked: false, linkedAt: null, fingerprint: null };
  return {
    linked: true,
    linkedAt: session.linkedAt || null,
    fingerprint: session.fingerprint || null,
  };
}

export function hasNewNhanhSession(session, baseline) {
  if (!session?.linked || session.csrfPresent !== true) return false;
  if (!baseline?.linked) return true;
  if (session.linkedAt && baseline.linkedAt && session.linkedAt !== baseline.linkedAt) return true;
  if (session.fingerprint && baseline.fingerprint && session.fingerprint !== baseline.fingerprint) return true;
  // Phiên cũ không có mốc nhận diện nào để so: đành coi linked+CSRF là mới.
  return !baseline.linkedAt && !baseline.fingerprint;
}

export function isNhanhLinkPollExpired(startedAt, now = Date.now(), timeoutMs = NHANH_LINK_POLL_TIMEOUT_MS) {
  return Number(now) - Number(startedAt) >= timeoutMs;
}
