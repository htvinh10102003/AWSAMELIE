// Hang cho tem barcode dung chung giua trang Xu ly don hoan va chuong
// thong bao o goc. Luu tren may nay (localStorage): ai dung chung may
// bam tiep cung duoc, du 3 tem thi in 1 hang 105x22.
export const BARCODE_LABEL_QUEUE_KEY = 'wms-return-barcode-label-queue-v1';
export const BARCODE_LABEL_QUEUE_EVENT = 'wms:barcode-label-queue';
export const USER_NOTIFICATION_EVENT = 'wms:user-notification';

export function normalizeBarcodeLabelQueue(value) {
  const list = Array.isArray(value) ? value : [];
  return list
    .filter((item) => item && String(item.code || '').trim())
    .slice(0, 99)
    .map((item) => ({
      id: String(item.id || `${item.code}-${item.name || ''}`),
      name: String(item.name || ''),
      code: String(item.code).trim(),
    }));
}

export function readBarcodeLabelQueue() {
  try {
    return normalizeBarcodeLabelQueue(JSON.parse(window.localStorage.getItem(BARCODE_LABEL_QUEUE_KEY) || '[]'));
  } catch {
    return [];
  }
}

export function writeBarcodeLabelQueue(queue) {
  const next = normalizeBarcodeLabelQueue(queue);
  try { window.localStorage.setItem(BARCODE_LABEL_QUEUE_KEY, JSON.stringify(next)); } catch { /* bo qua */ }
  try { window.dispatchEvent(new CustomEvent(BARCODE_LABEL_QUEUE_EVENT, { detail: next })); } catch { /* bo qua */ }
  return next;
}

// Thong bao rieng cho tai khoan dang dang nhap (chuong o goc nghe su
// kien nay, ghi vao bang user_notifications va hien badge chua doc).
export function notifyCurrentUser({ title, body = '', kind = 'info' } = {}) {
  if (!title) return;
  try {
    window.dispatchEvent(new CustomEvent(USER_NOTIFICATION_EVENT, { detail: { title, body, kind } }));
  } catch { /* bo qua */ }
}
