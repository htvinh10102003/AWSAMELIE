// ============================================================================
// NHANH EXTENSION (v0.3.3) — hằng số + giao thức nhắn tin WMS <-> extension
// "WMS Nhanh Session Linker" (Chrome MV3, ID cố định nhờ key trong manifest).
// Mỗi người một phiên: ai có quyền returns.nhanh_session_manage tự liên kết
// phiên Nhanh của chính mình; mã ghép gắn với actor nên extension gửi phiên
// của người đang đăng nhập WMS trên Chrome đó.
//
// - WMS ping {type:'WMS_NHANH_PING'}; extension có mặt sẽ trả lời qua
//   chrome.runtime.onMessageExternal (externally_connectable khớp origin WMS).
// - WMS gửi {type:'WMS_LINK_NHANH', pairingCode, edgeUrl, anonKey}; extension
//   tự đọc cookie nhanh.vn + bắt CSRF từ request thật trên trang Nhập hoàn
//   kho rồi POST thẳng tới Edge nhanh-return-web. Mã ghép/anon key chỉ đi
//   trong message này, không log, không lưu ở WMS.
// - Extension trả {ok:true} khi đã liên kết xong; các trạng thái chờ phân
//   biệt rõ: chờ đăng nhập Nhanh (pendingLogin), chờ bắt CSRF từ request
//   thật (pendingCsrf / csrf_missing), và Nhanh từ chối phiên
//   (nhanh_rejected) — xem classifyNhanhLinkResponse.
// ============================================================================

export const NHANH_EXTENSION_ID = 'bjajfiipokleiipgklnaomkocmmlfkee';
export const NHANH_EXTENSION_VERSION = '0.3.3';
export const NHANH_EXTENSION_FILE_NAME = `nhanh-session-linker-v${NHANH_EXTENSION_VERSION}.zip`;
// File dự kiến: chỉ dùng được sau khi đóng gói + upload lên bucket
// app-downloads. Trước lúc đó link có thể trả 404 — UI phải ghi rõ.
export const NHANH_EXTENSION_DOWNLOAD_URL =
  `https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/${NHANH_EXTENSION_FILE_NAME}?download=${NHANH_EXTENSION_FILE_NAME}`;
// SHA-256 cua dung file zip v0.3.3 da dong goi; upload nguyen file nay.
export const NHANH_EXTENSION_SHA256 = '79dc3a9c4ef4236ac9c1140bdbaf65c324b1926e8a97391eb4d51e632b7d9ddc';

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

// Chuẩn hóa response của extension về các nhánh panel xử lý, phân biệt rõ
// 3 trạng thái chờ/lỗi phiên:
// - pendingLogin: chờ người dùng đăng nhập Nhanh trên Chrome này.
// - pendingCsrf: đã đăng nhập nhưng extension còn chờ bắt CSRF từ request
//   thật (mở/tải lại trang Nhập hoàn kho trên Nhanh) — panel poll tiếp,
//   không kết luận thất bại. csrf_missing của bản cũ cũng thuộc nhánh này.
// - rejected: Nhanh từ chối phiên (cookie hết hạn/bị đăng xuất) — dừng,
//   phải đăng nhập lại rồi liên kết lại, poll thêm cũng vô ích.
// Chấp nhận vài dạng đặt tên (boolean / code / status) để không vỡ khi
// extension đổi nhẹ cách trả.
const PENDING_LOGIN_CODES = new Set([
  'pendinglogin', 'pending_login', 'pending', 'waiting_login',
  'login_required', 'not_logged_in', 'notloggedin', 'need_login',
]);
const PENDING_CSRF_CODES = new Set([
  'pendingcsrf', 'pending_csrf', 'waiting_csrf', 'waitingcsrf', 'csrf_pending',
  'csrf_missing', 'csrf-missing', 'missing_csrf',
  'waitingappid', 'waiting_app_id', 'waiting_referer_app_id', 'referer_app_id_missing',
]);
const REJECTED_CODES = new Set([
  'nhanh_rejected', 'session_rejected', 'rejected', 'invalid_session',
  'session_invalid', 'session_expired', 'nhanh_session_expired',
  'unauthorized', 'forbidden',
]);
// Extension v0.3.3 tra state='verifyRejected' + pending=true khi Nhanh tu
// choi kiem chung nhung con luot thu lai (cookie doi/dang nhap lai se tu
// gui tiep): panel phai poll tiep, khong ket luan that bai ngay.
const REJECTED_PENDING_CODES = new Set(['verifyrejected', 'verify_rejected']);

export function classifyNhanhLinkResponse(response) {
  if (!response || typeof response !== 'object') {
    return { kind: 'error', message: 'Extension không trả kết quả liên kết.' };
  }
  // state/code cu the thang boolean pendingLogin chung (extension dat
  // pendingLogin=true cho moi trang thai dang cho de ban cu tiep tuc poll).
  const code = String(response.state || response.code || response.status || '').trim().toLowerCase();
  if (REJECTED_PENDING_CODES.has(code)) {
    return { kind: 'rejectedPending', message: safeMessage(response) };
  }
  if (response.pendingCsrf === true || PENDING_CSRF_CODES.has(code)) {
    return { kind: 'pendingCsrf', message: safeMessage(response) };
  }
  if (response.rejected === true || REJECTED_CODES.has(code)) {
    return { kind: 'rejected', message: safeMessage(response) };
  }
  if (response.pendingLogin === true || PENDING_LOGIN_CODES.has(code)) {
    return { kind: 'pendingLogin', message: safeMessage(response) };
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
