// ============================================================================
// NHANH EXTENSION (v0.5.7) — hằng số + giao thức WMS <-> extension tự tick
// "WMS - Nhanh link" (Chrome MV3, ID cố định nhờ key trong manifest).
//
// Mô hình mới: mỗi người ghép PC/extension của chính mình. Extension giữ
// phiên Nhanh trên PC đó và tự thực thi job; WMS không nhận cookie/CSRF và
// không mượn phiên của người khác. Contract frontend đang bám theo:
// - Edge action `status` trả `device: {paired, ready, lastSeenAt,
//   extensionVersion, deviceName}` cùng các `can` flags.
// - Edge action `pair` trả `pairingCode`; WMS gửi extension message
//   {type:'WMS_PAIR_NHANH_DEVICE', pairingCode, edgeUrl, anonKey}.
// - Khi Edge tạo job chờ extension, WMS gửi {type:'WMS_NHANH_WAKE',
//   extensionJobId?, jobId?} để extension trên PC chính chủ nhận việc ngay.
// - listHandovers/lookup/checkAlreadyTicked/tick/jobRetry có thể trả
//   {pending:true, extensionJobId, jobId?, message}; frontend poll Edge
//   action `extensionJobStatus` với {extensionJobId} tới khi status là
//   succeeded/failed/unknown, rồi dùng `result` như response cũ.
// - Extension xong job trên chính PC này thì postMessage vào window
//   {__wmsNhanhJobDone:1, extensionJobId}: poll nghe tín hiệu đó để gọi
//   extensionJobStatus ngay, không chờ hết nhịp poll; poll vẫn là fallback
//   khi không có tín hiệu (mobile/PC khác) và kết quả luôn lấy từ Edge.
// ============================================================================

export const NHANH_EXTENSION_ID = 'bjajfiipokleiipgklnaomkocmmlfkee';
// Khi phat hanh Chrome Web Store (unlisted/private), dien ID Store + URL
// vao day. WMS se ping/wake ca ID cu lan ID Store trong giai doan chuyen
// doi; nguoi dung cai ban Store roi bam Ghep PC mot lan de thay device cu,
// sau do Chrome tu update. Chua co ban Store thi de rong, dung ZIP chua bo cai .exe co giao dien.
export const NHANH_EXTENSION_STORE_ID = '';
export const NHANH_EXTENSION_STORE_URL = '';
export const NHANH_EXTENSION_IDS = [
  NHANH_EXTENSION_ID,
  ...(NHANH_EXTENSION_STORE_ID ? [NHANH_EXTENSION_STORE_ID] : []),
];
export const NHANH_EXTENSION_VERSION = '0.5.7';
export const NHANH_EXTENSION_FILE_NAME = `Cai-WMS-Nhanh-Extension-v${NHANH_EXTENSION_VERSION}.zip`;
// ZIP tren bucket app-downloads chua bo cai Windows .exe co giao dien:
// nguoi dung tai ve, giai nen, chay file .exe, chon dung nguoi dung Chrome;
// bo cai tu mo chrome://extensions dung profile de Reload/Load unpacked.
// Khong con phat hanh ZIP extension tho tren WMS.
export const NHANH_EXTENSION_DOWNLOAD_URL =
  `https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/${NHANH_EXTENSION_FILE_NAME}?download=${NHANH_EXTENSION_FILE_NAME}`;
export const NHANH_EXTENSION_UPDATE_URL = NHANH_EXTENSION_STORE_URL || NHANH_EXTENSION_DOWNLOAD_URL;
// Du phong khi Chrome chan ZIP chua .exe vi tep it duoc tai xuong: ZIP nay
// chi chua ma extension (khong .exe/.cmd), nguoi dung giai nen vao thu muc
// co dinh roi Load unpacked/Reload thu cong trong chrome://extensions.
export const NHANH_EXTENSION_FALLBACK_FILE_NAME =
  `WMS-Nhanh-Extension-v${NHANH_EXTENSION_VERSION}-khong-exe.zip`;
export const NHANH_EXTENSION_FALLBACK_DOWNLOAD_URL =
  `https://infljrayvhidhfimksfp.supabase.co/storage/v1/object/public/app-downloads/wms/${NHANH_EXTENSION_FALLBACK_FILE_NAME}?download=${NHANH_EXTENSION_FALLBACK_FILE_NAME}`;
export const NHANH_EXTENSION_FALLBACK_SHA256 =
  '531b98ef7021dd3d67a3c7400a19e32392442dd8aff27e744e862490e0f099c1';

export function compareExtensionVersions(a, b) {
  const pa = String(a || '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b || '').split('.').map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}
export function isExtensionUpdateAvailable(currentVersion, latestVersion = NHANH_EXTENSION_VERSION) {
  return Boolean(currentVersion) && compareExtensionVersions(currentVersion, latestVersion) < 0;
}
// SHA-256 của đúng ZIP chứa bộ cài .exe giao diện v0.5.7 đang phát hành trên WMS.
// ZIP v0.5.7 đã đóng gói; SHA khớp file phát hành trên WMS.
export const NHANH_EXTENSION_SHA256 = '25e226590cbf619a415a40124615e7d307fe04ca0ee5ec8d298b8c04433004c0';
export const NHANH_EXTENSION_SHA256_IS_PLACEHOLDER =
  NHANH_EXTENSION_SHA256.startsWith('PENDING');

export const NHANH_PING_MESSAGE_TYPE = 'WMS_NHANH_PING';
export const NHANH_PAIR_DEVICE_MESSAGE_TYPE = 'WMS_PAIR_NHANH_DEVICE';
export const NHANH_WAKE_MESSAGE_TYPE = 'WMS_NHANH_WAKE';
// Cờ trong window message extension gửi khi job xong trên chính PC này:
// {__wmsNhanhJobDone:1, extensionJobId} — chỉ là tín hiệu gọi status ngay,
// không phải kết quả (kết quả vẫn đọc từ Edge extensionJobStatus).
export const NHANH_JOB_DONE_MESSAGE_FLAG = '__wmsNhanhJobDone';
// Tên cũ của luồng liên kết phiên, giữ để tương thích trong lúc chuyển đổi.
export const NHANH_LINK_MESSAGE_TYPE = 'WMS_LINK_NHANH';

// Ping/wake phải nhanh để không treo UI; pair chờ extension ghép thiết bị +
// kiểm chứng Nhanh nên cho lâu hơn. Hết giờ pair KHÔNG kết luận thất bại
// (extension có thể vẫn đang xử lý) — panel chuyển sang poll status device.
export const NHANH_PING_TIMEOUT_MS = 3000;
export const NHANH_WAKE_TIMEOUT_MS = 1500;
export const NHANH_PAIR_TIMEOUT_MS = 60000;
export const NHANH_LINK_TIMEOUT_MS = NHANH_PAIR_TIMEOUT_MS;
// Poll khi chờ đăng nhập/ready: tối đa ~5 phút (khớp hạn mã ghép), 4 giây/lần.
export const NHANH_PAIR_POLL_INTERVAL_MS = 4000;
export const NHANH_PAIR_POLL_TIMEOUT_MS = 5 * 60 * 1000;
export const NHANH_LINK_POLL_INTERVAL_MS = NHANH_PAIR_POLL_INTERVAL_MS;
export const NHANH_LINK_POLL_TIMEOUT_MS = NHANH_PAIR_POLL_TIMEOUT_MS;
// Poll extension job: extension thường xong trong vài giây; nếu PC chính chủ
// tắt/ngủ, job có thể chờ lâu. Trần 5 phút để UI không treo vô hạn — hết trần
// trả trạng thái chờ/timeout rõ ràng, đặc biệt tick không được tự gửi lại.
export const NHANH_EXTENSION_JOB_POLL_INTERVAL_MS = 1500;
// Poll nhanh o dau (wake truc tiep thuong xong <1-2s), cham dan neu PC
// chinh chu tat/ngu de khong dot quota Edge.
export const NHANH_EXTENSION_JOB_POLL_DELAYS_MS = [200, 350, 500, 750, 1000, 1500];
export const NHANH_EXTENSION_JOB_POLL_TIMEOUT_MS = 5 * 60 * 1000;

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
function sendExtensionMessageToId(message, {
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

function extensionResponseScore(result) {
  if (!result || !result.ok || result.response == null) return -1;
  const r = result.response || {};
  return (r.ready ? 1000 : 0) + (r.paired ? 100 : 0) +
    Math.max(0, compareExtensionVersions(r.version, '0.0.0')) +
    String(r.version || '').split('.').reduce((sum, x, i) => sum + (Number(x) || 0) / (10 ** i), 0);
}

// Gui message toi extension. Khi da co ID Web Store, ping/wake gui song
// song ca ID unpacked cu va ID Store de khong mat wake trong luc chuyen
// doi; pair chi gui toi ban tot nhat (uu tien Store, roi version cao).
export async function sendExtensionMessage(message, options = {}) {
  const ids = options.extensionId ? [options.extensionId] : NHANH_EXTENSION_IDS;
  if (ids.length === 1) {
    const result = await sendExtensionMessageToId(message, { ...options, extensionId: ids[0] });
    return { ...result, extensionId: ids[0] };
  }
  if (message && (message.type === NHANH_PING_MESSAGE_TYPE || message.type === NHANH_WAKE_MESSAGE_TYPE)) {
    const results = await Promise.all(ids.map(async (extensionId) => ({
      ...(await sendExtensionMessageToId(message, { ...options, extensionId })), extensionId,
    })));
    return results.sort((a, b) => extensionResponseScore(b) - extensionResponseScore(a))[0];
  }
  const pings = await Promise.all(ids.map(async (extensionId) => ({
    ...(await sendExtensionMessageToId(
      { type: NHANH_PING_MESSAGE_TYPE },
      { ...options, extensionId, timeoutMs: Math.min(options.timeoutMs || NHANH_PING_TIMEOUT_MS, 1000) },
    )), extensionId,
  })));
  const installed = pings.filter((r) => r.ok && r.response != null);
  const chosen = installed.find((r) => r.extensionId === NHANH_EXTENSION_STORE_ID) ||
    installed.sort((a, b) => extensionResponseScore(b) - extensionResponseScore(a))[0];
  const extensionId = chosen ? chosen.extensionId : NHANH_EXTENSION_ID;
  const result = await sendExtensionMessageToId(message, { ...options, extensionId });
  return { ...result, extensionId };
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
  return { installed: true, response: result.response, extensionId: result.extensionId };
}

// Dựng message ghép PC/extension của chính người đang đăng nhập WMS. Trả
// null nếu thiếu cấu hình để panel báo lỗi rõ thay vì gửi mã ghép tới URL
// rỗng. Không log pairingCode/anonKey ở đây.
export function buildNhanhPairDeviceMessage({ pairingCode, supabaseUrl, anonKey } = {}) {
  const code = String(pairingCode || '').trim();
  const base = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  const key = String(anonKey || '').trim();
  if (!code || !base || !key) return null;
  return {
    type: NHANH_PAIR_DEVICE_MESSAGE_TYPE,
    pairingCode: code,
    edgeUrl: `${base}/functions/v1/nhanh-return-web`,
    anonKey: key,
  };
}

// Tên cũ, giữ cho code/test chuyển đổi; message thực tế đã là pair-device.
export const buildNhanhLinkMessage = buildNhanhPairDeviceMessage;

// Wake chỉ là tín hiệu "có việc / hãy heartbeat ngay"; kèm ID job nếu có để
// extension biết việc cần nhận. Extension có thể bỏ qua field thừa. Trên
// mobile hoặc PC không có extension, gửi wake thất bại nhanh và không chặn
// poll — job vẫn chờ PC chính chủ, tuyệt đối không mượn phiên người khác.
export function buildNhanhWakeMessage({ extensionJobId, jobId, supabaseUrl, anonKey } = {}) {
  const message = { type: NHANH_WAKE_MESSAGE_TYPE };
  const base = String(supabaseUrl || '').trim().replace(/\/+$/, '');
  if (base) message.edgeUrl = `${base}/functions/v1/nhanh-return-web`;
  if (String(anonKey || '').trim()) message.anonKey = String(anonKey).trim();
  if (extensionJobId != null && String(extensionJobId).trim()) {
    message.extensionJobId = extensionJobId;
  }
  if (jobId != null && String(jobId).trim()) message.jobId = jobId;
  return message;
}

export function wakeNhanhExtension({ extensionJobId, jobId, supabaseUrl, anonKey, ...options } = {}) {
  return sendExtensionMessage(
    buildNhanhWakeMessage({ extensionJobId, jobId, supabaseUrl, anonKey }),
    { timeoutMs: NHANH_WAKE_TIMEOUT_MS, ...options },
  );
}

function safeMessage(response) {
  const raw = response?.message || response?.error;
  return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 500) : '';
}

// Chuẩn hóa response ghép thiết bị về các nhánh panel xử lý:
// - pendingLogin: chờ người dùng đăng nhập Nhanh trên Chrome của PC chính chủ.
// - pendingCsrf: extension còn chờ bắt CSRF từ request thật trên Nhanh.
// - pendingReady: đã ghép/đang ghép nhưng device chưa ready (chưa heartbeat
//   hoặc chưa kiểm chứng xong) — panel poll status tiếp.
// - rejectedPending: Nhanh từ chối kiểm chứng nhưng extension còn tự thử lại.
// - rejected: Nhanh từ chối phiên — phải đăng nhập lại rồi ghép lại.
// Chấp nhận vài dạng đặt tên (boolean / code / status / state) để không vỡ
// khi extension đổi nhẹ cách trả.
const PENDING_LOGIN_CODES = new Set([
  'pendinglogin', 'pending_login', 'waiting_login',
  'login_required', 'not_logged_in', 'notloggedin', 'need_login',
]);
const PENDING_CSRF_CODES = new Set([
  'pendingcsrf', 'pending_csrf', 'waiting_csrf', 'waitingcsrf', 'csrf_pending',
  'csrf_missing', 'csrf-missing', 'missing_csrf',
  'waitingappid', 'waiting_app_id', 'waiting_referer_app_id', 'referer_app_id_missing',
]);
const PENDING_READY_CODES = new Set([
  'pending', 'pendingready', 'pending_ready', 'waiting_ready', 'waitingready',
  'not_ready', 'notready', 'device_not_ready', 'paired_not_ready',
  'waiting_heartbeat', 'heartbeat_pending',
]);
const REJECTED_CODES = new Set([
  'nhanh_rejected', 'session_rejected', 'rejected', 'invalid_session',
  'session_invalid', 'session_expired', 'nhanh_session_expired',
  'unauthorized', 'forbidden',
]);
const REJECTED_PENDING_CODES = new Set(['verifyrejected', 'verify_rejected']);
const PAIR_OK_CODES = new Set([
  'ok', 'paired', 'ready', 'device_ready', 'linked', 'success', 'succeeded',
]);

export function classifyNhanhPairResponse(response) {
  if (!response || typeof response !== 'object') {
    return { kind: 'error', message: 'Extension không trả kết quả ghép PC.' };
  }
  // state/code cụ thể thắng boolean pendingLogin chung (extension đặt
  // pendingLogin=true cho mọi trạng thái đang chờ để bản cũ tiếp tục poll).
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
  if (response.pendingReady === true
    || (response.ready === false && response.paired === true)
    || PENDING_READY_CODES.has(code)) {
    return { kind: 'pendingReady', message: safeMessage(response) };
  }
  if (response.ok === true || response.paired === true || response.ready === true
    || PAIR_OK_CODES.has(code)) {
    return { kind: 'ok', message: safeMessage(response) };
  }
  return { kind: 'error', message: safeMessage(response) || 'Extension báo ghép PC thất bại.' };
}

// Tên cũ của classify luồng liên kết phiên.
export const classifyNhanhLinkResponse = classifyNhanhPairResponse;

// ---------------------------------------------------------------------------
// Device từ action status. Contract chính là statusData.device; fallback
// session cũ chỉ để UI không vỡ trong lúc backend/extension chuyển đổi.
// ---------------------------------------------------------------------------
export function normalizeNhanhDevice(statusData) {
  const device = statusData?.device;
  if (device && typeof device === 'object') {
    const paired = Boolean(device.paired ?? device.isPaired ?? device.linked);
    return {
      paired,
      ready: Boolean(device.ready ?? device.isReady ?? (paired && device.online)),
      lastSeenAt: device.lastSeenAt || device.last_seen_at || device.lastHeartbeatAt || null,
      extensionVersion: device.extensionVersion || device.version || null,
      deviceName: device.deviceName || device.name || '',
    };
  }
  const session = statusData?.session;
  if (session && typeof session === 'object') {
    const paired = Boolean(session.linked);
    return {
      paired,
      ready: paired && session.csrfPresent !== false,
      lastSeenAt: session.lastCheckedAt || session.linkedAt || null,
      extensionVersion: null,
      deviceName: session.accountLabelMasked || '',
    };
  }
  return { paired: false, ready: false, lastSeenAt: null, extensionVersion: null, deviceName: '' };
}

// Ảnh chụp device trước khi ghép, để poll phân biệt device ready MỚI với
// device cũ đang ready sẵn (tránh báo thành công giả khi ghép lại).
export function nhanhDeviceBaseline(device) {
  const normalized = device && typeof device === 'object' && ('paired' in device || 'ready' in device)
    ? normalizeNhanhDevice({ device })
    : normalizeNhanhDevice({ session: device });
  return { ...normalized };
}

export function hasReadyNhanhDevice(device, baseline) {
  const current = device && typeof device === 'object' && ('paired' in device || 'ready' in device)
    ? normalizeNhanhDevice({ device })
    : normalizeNhanhDevice({ session: device });
  if (!current.paired || !current.ready) return false;
  if (!baseline?.ready) return true;
  if (current.lastSeenAt && baseline.lastSeenAt && current.lastSeenAt !== baseline.lastSeenAt) return true;
  if (current.deviceName && baseline.deviceName && current.deviceName !== baseline.deviceName) return true;
  if (current.extensionVersion && baseline.extensionVersion
    && current.extensionVersion !== baseline.extensionVersion) return true;
  // Device cũ không có mốc nhận diện nào để so: đành coi paired+ready là mới.
  return !baseline.lastSeenAt && !baseline.deviceName && !baseline.extensionVersion;
}

// Helper cũ theo session, giữ tương thích; panel mới dùng device ở trên.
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
  return !baseline.linkedAt && !baseline.fingerprint;
}

export function isNhanhPairPollExpired(startedAt, now = Date.now(), timeoutMs = NHANH_PAIR_POLL_TIMEOUT_MS) {
  return Number(now) - Number(startedAt) >= timeoutMs;
}
export const isNhanhLinkPollExpired = isNhanhPairPollExpired;

// ---------------------------------------------------------------------------
// Extension job: action có thể trả pending thay vì kết quả cuối. Frontend
// poll extensionJobStatus tới succeeded/failed/unknown rồi dùng result như
// response cũ của action đó.
// ---------------------------------------------------------------------------
export function getPendingExtensionJob(response) {
  if (!response || typeof response !== 'object' || response.pending !== true) return null;
  return {
    extensionJobId: response.extensionJobId ?? response.extension_job_id ?? null,
    jobId: response.jobId ?? response.job_id ?? response.job?.id ?? null,
    message: safeMessage(response),
  };
}

export function isPendingExtensionJobResponse(response) {
  return getPendingExtensionJob(response) !== null;
}

const EXTENSION_JOB_PENDING_STATUSES = new Set([
  'pending', 'queued', 'waiting', 'running', 'claimed', 'processing',
  'in_progress', 'in-progress', 'executing',
]);
const EXTENSION_JOB_SUCCEEDED_STATUSES = new Set([
  'succeeded', 'success', 'completed', 'complete', 'done',
]);
const EXTENSION_JOB_FAILED_STATUSES = new Set([
  'failed', 'failure', 'error', 'cancelled', 'canceled',
]);
const EXTENSION_JOB_UNKNOWN_STATUSES = new Set([
  'unknown', 'timed_out', 'timeout', 'expired_unknown',
]);

function withJobIds(result, pendingJob) {
  if (!result || typeof result !== 'object') return result;
  return {
    ...result,
    ...(result.extensionJobId == null && pendingJob?.extensionJobId != null
      ? { extensionJobId: pendingJob.extensionJobId }
      : {}),
    ...(result.jobId == null && pendingJob?.jobId != null
      ? { jobId: pendingJob.jobId }
      : {}),
  };
}


// Lỗi job extension -> câu cụ thể cho nhân viên, không hiện chung chung
// "job thất bại". Ưu tiên message Nhanh/extension đã làm sạch; mã quen
// thuộc thì dịch rõ nguyên nhân + cách xử lý.
export const EXTENSION_JOB_ERROR_TEXT = {
  no_content_script: 'Tab Nhập hoàn kho trên PC của bạn chưa nhận extension (thường do tab mở trước khi cập nhật). Extension đã thử các tab khác, tải lại tab cũ và mở tab mới nhưng vẫn chưa liên lạc được. Đóng bớt tab Nhanh cũ, tải lại trang Nhập hoàn kho rồi thử lại.',
  no_nhanh_tab: 'Không mở được tab Nhập hoàn kho trên Nhanh trong Chrome của PC chính chủ. Mở Chrome, đăng nhập Nhanh rồi thử lại.',
  csrf_missing: 'Extension chưa bắt được mã bảo mật CSRF từ trang Nhanh. Tải lại trang Nhập hoàn kho, bắn/tra cứu một mã trên Nhanh rồi thử lại.',
  timeout: 'Trang Nhanh không phản hồi kịp. Chưa rõ Nhanh đã xử lý hay chưa; kiểm tra lịch sử trước khi thử lại.',
  no_response: 'Tab Nhanh không trả kết quả cho extension. Chưa rõ Nhanh đã xử lý hay chưa; kiểm tra lịch sử trước khi thử lại.',
  network_error: 'Không gọi được Nhanh từ tab trên PC chính chủ. Kiểm tra mạng/đăng nhập Nhanh rồi thử lại.',
  nhanh_session_expired: 'Phiên Nhanh trên PC chính chủ đã hết hạn. Đăng nhập lại Nhanh trong Chrome rồi thử lại.',
  session_expired: 'Phiên Nhanh trên PC chính chủ đã hết hạn. Đăng nhập lại Nhanh trong Chrome rồi thử lại.',
  nhanh_rejected: 'Nhanh từ chối thao tác này.',
  business_error: 'Nhanh từ chối thao tác này.',
  return_history_check_failed: 'Không đọc được lịch sử hoàn trên Nhanh nên WMS dừng an toàn, chưa tick.',
  extension_internal_error: 'Extension trên PC chính chủ gặp lỗi nội bộ. Hệ thống sẽ tự kết nối lại; nếu vẫn lỗi, cập nhật extension trên WMS.',
  payload_invalid: 'Dữ liệu job gửi cho extension không hợp lệ nên chưa thao tác gì trên Nhanh.',
};

export function formatExtensionJobError(response) {
  const code = String(response?.code || response?.error?.code || '').trim();
  const messages = Array.isArray(response?.messages)
    ? response.messages
    : Array.isArray(response?.error?.messages) ? response.error.messages : [];
  const message = messages.find((m) => typeof m === 'string' && m.trim())
    || safeMessage(response);
  const generic = !message
    || message === 'Extension trên PC chính chủ báo job thất bại.'
    || message === 'Extension/Nhanh từ chối tick hoàn.';
  if (!generic) return message;
  return EXTENSION_JOB_ERROR_TEXT[code]
    || (code ? `Extension trên PC chính chủ báo lỗi ${code}.` : 'Extension trên PC chính chủ báo job thất bại.');
}

function resultFromJobStatusResponse(response, pendingJob, state) {
  if (response.result && typeof response.result === 'object') {
    const result = response.result;
    if (result.ok === false && (result.code || result.messages)) {
      return withJobIds({ ...result, error: formatExtensionJobError(result) }, pendingJob);
    }
    return withJobIds(result, pendingJob);
  }
  if (state === 'succeeded') {
    const rest = { ...response };
    delete rest.status;
    delete rest.state;
    delete rest.jobStatus;
    delete rest.extensionJobStatus;
    delete rest.pending;
    delete rest.extensionJobId;
    return withJobIds({ ok: response.ok ?? true, ...rest }, pendingJob);
  }
  if (state === 'unknown') {
    return withJobIds({
      ok: false,
      code: response.code || response.error?.code || 'extension_job_unknown',
      error: formatExtensionJobError(response) !== 'Extension trên PC chính chủ báo job thất bại.' ? formatExtensionJobError(response) : safeMessage(response)
        || 'Job trên PC chính chủ chưa rõ kết quả. Không gửi/tick lại cho tới khi kiểm tra lịch sử Nhanh.',
      ...(response.job
        ? { job: response.job }
        : pendingJob?.jobId != null
          ? { job: { id: pendingJob.jobId, status: 'unknown' } }
          : {}),
    }, pendingJob);
  }
  return withJobIds({
    ok: false,
    code: response.code || response.error?.code || 'extension_job_failed',
    error: formatExtensionJobError(response),
    ...(response.job ? { job: response.job } : {}),
  }, pendingJob);
}

// Phân loại 1 response extensionJobStatus. `poll_error` là lỗi gọi Edge tạm
// thời (chưa kết luận job), tách khỏi failed/unknown của chính job.
export function classifyExtensionJobStatus(response, pendingJob = {}) {
  if (!response || typeof response !== 'object') {
    return { state: 'poll_error', message: 'Edge không trả trạng thái extension job.' };
  }
  const status = String(
    response.status || response.jobStatus || response.extensionJobStatus || response.state || '',
  ).trim().toLowerCase();

  if (response.pending === true || EXTENSION_JOB_PENDING_STATUSES.has(status)) {
    const progress = response.progress && typeof response.progress === 'object'
      && response.progress.code === 'ticked_unverified'
      ? {
        code: 'ticked_unverified',
        returnOrderId: String(response.progress.returnOrderId || '').slice(0, 64) || null,
        at: Number(response.progress.at) || null,
      }
      : null;
    return {
      state: 'pending',
      message: safeMessage(response),
      progress,
      extensionJobId: response.extensionJobId ?? pendingJob.extensionJobId ?? null,
      jobId: response.jobId ?? response.job?.id ?? pendingJob.jobId ?? null,
    };
  }
  if (EXTENSION_JOB_SUCCEEDED_STATUSES.has(status)) {
    return { state: 'succeeded', result: resultFromJobStatusResponse(response, pendingJob, 'succeeded') };
  }
  if (EXTENSION_JOB_UNKNOWN_STATUSES.has(status)) {
    return { state: 'unknown', result: resultFromJobStatusResponse(response, pendingJob, 'unknown') };
  }
  if (EXTENSION_JOB_FAILED_STATUSES.has(status)) {
    return { state: 'failed', result: resultFromJobStatusResponse(response, pendingJob, 'failed') };
  }
  // Không có status: nếu có result thì đó là kết quả cuối; nếu response tự
  // nó là response cũ (ok true/false) thì dùng luôn. Lỗi transport của Edge
  // (edge_error/empty_response) chưa phải kết luận của job.
  if (response.result && typeof response.result === 'object') {
    const state = response.result.ok === false ? 'failed' : 'succeeded';
    return { state, result: withJobIds(response.result, pendingJob) };
  }
  if (['edge_error', 'empty_response'].includes(String(response.code || ''))) {
    return { state: 'poll_error', message: safeMessage(response) };
  }
  if (typeof response.ok === 'boolean') {
    const state = response.ok ? 'succeeded' : 'failed';
    return { state, result: withJobIds(response, pendingJob) };
  }
  return { state: 'poll_error', message: safeMessage(response) || 'Trạng thái extension job chưa rõ.' };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Poll một pending response tới kết quả cuối. fetchStatus(extensionJobId)
// phải trả response của action extensionJobStatus. onPending nhận
// {extensionJobId, jobId, message, attempt, elapsedMs} để UI hiện rõ job
// đang chờ PC chính chủ. Hết trần poll hoặc lỗi status lặp lại: trả
// ok:false + pending:true + code riêng, không giả vờ job đã thất bại —
// caller (nhất là tick) phải chặn gửi lại cho tới khi rõ kết quả.
//
// Trả trực tiếp: extension xong job trên chính PC này sẽ postMessage vào
// window {__wmsNhanhJobDone:1, extensionJobId}; nghe đúng extensionJobId
// thì gọi fetchStatus NGAY, không chờ hết nhịp poll. Tín hiệu chỉ là cò
// gọi status — kết quả vẫn đọc từ Edge nên message giả/khác job chỉ gây
// tối đa một lần fetch thừa, không tự kết luận được gì. Không có tín hiệu
// (mobile, job chạy trên PC khác) thì poll theo nhịp cũ làm fallback.
// eventTarget tiêm được để unit-test; mặc định là window nếu có.
export async function pollExtensionJob(initialResponse, {
  fetchStatus,
  onPending,
  intervalMs = NHANH_EXTENSION_JOB_POLL_INTERVAL_MS,
  timeoutMs = NHANH_EXTENSION_JOB_POLL_TIMEOUT_MS,
  maxPollErrors = 3,
  sleep = defaultSleep,
  now = Date.now,
  shouldContinue = () => true,
  eventTarget = typeof window !== 'undefined' ? window : null,
} = {}) {
  const pendingJob = getPendingExtensionJob(initialResponse);
  if (!pendingJob) return initialResponse;
  if (pendingJob.extensionJobId == null || String(pendingJob.extensionJobId).trim() === '') {
    return {
      ok: false,
      pending: true,
      code: 'extension_job_missing_id',
      error: pendingJob.message
        || 'Edge báo job đang chờ extension nhưng thiếu extensionJobId nên WMS chưa theo dõi được kết quả. Không gửi/tick lại cho tới khi kiểm tra.',
      ...(pendingJob.jobId != null
        ? { jobId: pendingJob.jobId, job: { id: pendingJob.jobId, status: 'unknown' } }
        : {}),
    };
  }
  if (typeof fetchStatus !== 'function') {
    throw new TypeError('pollExtensionJob cần fetchStatus(extensionJobId).');
  }

  const startedAt = now();
  let attempt = 0;
  let pollErrors = 0;
  let lastMessage = pendingJob.message;
  let lastProgress = null;
  const notifyPending = () => {
    onPending?.({
      extensionJobId: pendingJob.extensionJobId,
      jobId: pendingJob.jobId,
      message: lastMessage,
      attempt,
      elapsedMs: Math.max(0, now() - startedAt),
      progress: lastProgress,
    });
  };
  notifyPending();

  // Tín hiệu job-done trực tiếp từ extension trên chính PC này.
  let doneSignalled = false;
  let wakeFromDone = null;
  let donePromise = new Promise((resolve) => { wakeFromDone = resolve; });
  const resetDoneSignal = () => {
    doneSignalled = false;
    donePromise = new Promise((resolve) => { wakeFromDone = resolve; });
  };
  const onJobDoneMessage = (event) => {
    const data = event?.data;
    if (!data || typeof data !== 'object') return;
    if (data[NHANH_JOB_DONE_MESSAGE_FLAG] !== 1) return;
    if (String(data.extensionJobId ?? '') !== String(pendingJob.extensionJobId)) return;
    doneSignalled = true;
    wakeFromDone?.();
  };
  const listening = Boolean(eventTarget
    && typeof eventTarget.addEventListener === 'function'
    && typeof eventTarget.removeEventListener === 'function');
  if (listening) eventTarget.addEventListener('message', onJobDoneMessage);

  try {
    while (now() - startedAt < timeoutMs) {
      if (doneSignalled) {
        // Job xong trong lúc đang fetch status vòng trước: fetch lại ngay,
        // không ngủ thêm nhịp nào.
        resetDoneSignal();
      } else {
        const delay = intervalMs === NHANH_EXTENSION_JOB_POLL_INTERVAL_MS
          ? NHANH_EXTENSION_JOB_POLL_DELAYS_MS[Math.min(attempt, NHANH_EXTENSION_JOB_POLL_DELAYS_MS.length - 1)]
          : intervalMs;
        // Ngủ theo nhịp poll, nhưng tín hiệu job-done cắt ngang để fetch ngay.
        await Promise.race([sleep(delay), donePromise]);
        if (doneSignalled) resetDoneSignal();
      }
      if (!shouldContinue()) {
        return withJobIds({
          ok: false,
          pending: true,
          code: 'extension_job_poll_cancelled',
          error: 'Đã dừng theo dõi extension job trên màn hình này; job vẫn có thể đang chờ/chạy trên PC chính chủ. Không gửi/tick lại cho tới khi kiểm tra kết quả.',
          ...(pendingJob.jobId != null ? { job: { id: pendingJob.jobId, status: 'unknown' } } : {}),
        }, pendingJob);
      }
      attempt += 1;
      let statusResponse;
      try {
        statusResponse = await fetchStatus(pendingJob.extensionJobId);
      } catch (err) {
        statusResponse = {
          ok: false,
          code: 'edge_error',
          error: String(err?.message || err || 'Không gọi được extensionJobStatus.'),
        };
      }
      const classified = classifyExtensionJobStatus(statusResponse, pendingJob);
      if (classified.state === 'pending') {
        pollErrors = 0;
        if (classified.message) lastMessage = classified.message;
        if (classified.progress) lastProgress = classified.progress;
        notifyPending();
        continue;
      }
      if (classified.state === 'poll_error') {
        pollErrors += 1;
        if (classified.message) lastMessage = classified.message;
        notifyPending();
        if (pollErrors > maxPollErrors) {
          return withJobIds({
            ok: false,
            pending: true,
            code: 'extension_job_status_unavailable',
            error: lastMessage
              || 'Chưa đọc được trạng thái extension job. Job vẫn có thể đang chờ/chạy trên PC chính chủ; không gửi/tick lại cho tới khi kiểm tra kết quả.',
            ...(pendingJob.jobId != null ? { job: { id: pendingJob.jobId, status: 'unknown' } } : {}),
          }, pendingJob);
        }
        continue;
      }
      return classified.result;
    }
  } finally {
    if (listening) eventTarget.removeEventListener('message', onJobDoneMessage);
  }

  return withJobIds({
    ok: false,
    pending: true,
    code: 'extension_job_poll_timeout',
    error: lastMessage
      || 'Job vẫn đang chờ PC chính chủ xử lý. Mở Chrome trên PC đã ghép của bạn (extension phải đang bật và đã đăng nhập Nhanh); WMS không mượn phiên của người khác. Không gửi/tick lại cho tới khi job có kết quả.',
    ...(pendingJob.jobId != null ? { job: { id: pendingJob.jobId, status: 'unknown' } } : {}),
  }, pendingJob);
}
