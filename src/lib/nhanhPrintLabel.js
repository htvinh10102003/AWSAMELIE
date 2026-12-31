import { supabase } from './supabase';

// Tao link in phieu/nhan Nhanh bang API order/printlabel qua Edge.
// Token Nhanh chi nam o Edge; frontend chi nhan printLink han 24h
// (hoac PDF da overlay ghi chu canh bao khach trong kho print-jobs).
export async function createNhanhPrintLinks(orderIds, printSize, options = {}) {
  const ids = [...new Set((orderIds || []).map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) throw new Error('Không có mã đơn hợp lệ để in qua Nhanh.');
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/nhanh-order-actions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session?.access_token || ''}`,
    },
    body: JSON.stringify({ action: 'printLabel', orderIds: ids, printSize, format: 'pdf', ...options }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.success || !data.printUrls?.length) {
    throw new Error(data.message || 'Không tạo được link in qua Nhanh.');
  }
  if (data.statusUpdateFailed > 0) {
    console.warn(data.message, data.statusUpdates?.filter((u) => !u.ok));
  }
  return data;
}
