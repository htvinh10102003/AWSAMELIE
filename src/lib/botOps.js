import { supabase } from './supabase';

// Helper dung chung mobile + Admin desktop cho action bot moi:
// queue_list/queue_retry/queue_cancel, qa_log_list, set_block.
export async function botInvoke(body) {
  const { data, error } = await supabase.functions.invoke('zalo-notify', { body });
  if (error) {
    let msg = error.message || String(error);
    try {
      const ctx = await error.context?.json?.();
      if (ctx?.message) msg = ctx.message;
    } catch { /* giu msg goc */ }
    throw new Error(msg);
  }
  if (data && data.success === false) throw new Error(data.message || 'Thao tác không thành công');
  return data || {};
}

// Danh sach da block tu status: ho tro users[].blocked/isBlocked va
// blockedUsers|blockedIds|blocked (mang id hoac mang object) neu server tra.
export function blockedIdSet(status, extra) {
  const set = new Set();
  const add = (v) => { if (v !== null && v !== undefined && String(v) !== '') set.add(String(v)); };
  (status?.users || []).forEach((u) => { if (u.blocked || u.isBlocked) add(u.id); });
  [status?.blockedUsers, status?.blockedIds, status?.blocked].forEach((list) => {
    if (Array.isArray(list)) list.forEach((x) => add(typeof x === 'object' ? (x.id ?? x.zaloId) : x));
  });
  if (extra) extra.forEach(add);
  return set;
}
