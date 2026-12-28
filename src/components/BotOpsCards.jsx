import { useState } from 'react';
import { botInvoke } from '../lib/botOps';
import { appAlert, appConfirm } from './AppDialog';

// Thẻ dùng chung mobile + Admin desktop cho 2 action server mới:
// queue_list{limit}/queue_retry{id}/queue_cancel{id} và qa_log_list{limit}.
// Response shape chưa chốt cứng ở frontend nên đọc linh hoạt
// items|queue|logs|rows; từng dòng đọc các tên field phổ biến.

const pickList = (d, keys) => {
  for (const k of keys) if (Array.isArray(d?.[k])) return d[k];
  return [];
};

const fmtTime = (v) => {
  if (!v) return '';
  const d = new Date(v);
  return isNaN(d.getTime()) ? String(v) : d.toLocaleString('vi-VN', { hour12: false });
};

const btn = 'min-h-11 px-3.5 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50';
const btnPrimary = 'min-h-11 px-3.5 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50';

export function QueueCard({ canWrite, pendingCount, failedCount, onChanged }) {
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = async () => {
    setBusy(true); setMsg('');
    try {
      const d = await botInvoke({ action: 'queue_list', limit: 50 });
      setItems(pickList(d, ['items', 'queue', 'rows', 'data']));
    } catch (e) { setMsg('Lỗi: ' + (e.message || e)); setItems([]); }
    finally { setBusy(false); }
  };
  const act = async (action, it, confirmText, okText) => {
    if (confirmText && !(await appConfirm(confirmText))) return;
    setBusy(true); setMsg('');
    try {
      const d = await botInvoke({ action, id: it.id });
      setMsg(d.message || okText);
      await load();
      onChanged?.();
    } catch (e) { setMsg('Lỗi: ' + (e.message || e)); }
    finally { setBusy(false); }
  };

  return (
    <div className="border border-slate-200 rounded-2xl p-3.5 space-y-2.5 bg-slate-50/60">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-bold text-slate-900 flex-1 min-w-40">Hàng chờ gửi</span>
        {pendingCount !== null && pendingCount !== undefined && (
          <span className="text-xs font-bold text-slate-600">{pendingCount} đang chờ{failedCount ? ` · ${failedCount} lỗi` : ''}</span>
        )}
        <button type="button" disabled={busy} onClick={load} className={btn}>{items === null ? 'Xem chi tiết' : 'Tải lại'}</button>
      </div>
      {msg && <div className={`p-3 rounded-xl text-sm font-bold border ${msg.startsWith('Lỗi') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>{msg}</div>}
      {items !== null && (items.length === 0
        ? <div className="text-sm text-slate-500">Hàng chờ trống.</div>
        : items.map((it) => {
          const status = String(it.status || '');
          const preview = it.text || it.message || it.content || it.preview || it.payload?.text || '';
          const err = it.last_error || it.error || it.failReason || '';
          return (
            <div key={String(it.id)} className="bg-white border border-slate-200 rounded-xl p-3 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${status === 'failed' ? 'bg-red-50 text-red-700 border-red-200' : status === 'sending' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>{status || 'pending'}</span>
                <span className="text-xs text-slate-500 break-all">#{String(it.id)}{it.chat_id || it.chatId ? ` · nhóm ${it.chat_id || it.chatId}` : ''}{it.attempts !== undefined ? ` · đã thử ${it.attempts} lần` : ''}</span>
                <span className="text-xs text-slate-400 ml-auto">{fmtTime(it.created_at || it.createdAt)}</span>
              </div>
              {preview && <div className="text-sm text-slate-800 whitespace-pre-wrap break-words line-clamp-4">{String(preview)}</div>}
              {err && <div className="text-xs font-bold text-red-600 break-words">Lỗi: {String(err)}</div>}
              {canWrite && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button type="button" disabled={busy} onClick={() => act('queue_retry', it, null, 'Đã đưa tin vào hàng chờ gửi lại.')} className={btnPrimary}>Gửi lại</button>
                  <button type="button" disabled={busy} onClick={() => act('queue_cancel', it, 'Hủy tin này khỏi hàng chờ? Tin sẽ không được gửi nữa.', 'Đã hủy tin khỏi hàng chờ.')} className="min-h-11 px-3.5 py-2.5 bg-white border border-red-200 text-red-600 text-sm font-bold rounded-xl disabled:opacity-50">Hủy tin</button>
                </div>
              )}
            </div>
          );
        }))}
    </div>
  );
}

export function QaLogCard() {
  const [items, setItems] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [openId, setOpenId] = useState(null);

  const load = async () => {
    setBusy(true); setMsg('');
    try {
      const d = await botInvoke({ action: 'qa_log_list', limit: 50 });
      setItems(pickList(d, ['items', 'logs', 'rows', 'data']));
    } catch (e) { setMsg('Lỗi: ' + (e.message || e)); setItems([]); }
    finally { setBusy(false); }
  };

  return (
    <div className="border border-slate-200 rounded-2xl p-3.5 space-y-2.5 bg-slate-50/60">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-bold text-slate-900 flex-1 min-w-40">Nhật ký hỏi đáp (QA log)</span>
        <button type="button" disabled={busy} onClick={load} className={btn}>{items === null ? 'Xem nhật ký' : 'Tải lại'}</button>
      </div>
      <p className="text-xs text-slate-500">50 lượt hỏi đáp gần nhất chưa đồng bộ sang Google Sheet. Số điện thoại/email đã được che ở server.</p>
      {msg && <div className="p-3 rounded-xl text-sm font-bold border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {items !== null && (items.length === 0
        ? <div className="text-sm text-slate-500">Chưa có lượt hỏi đáp nào.</div>
        : items.map((it, idx) => {
          const id = String(it.id ?? idx);
          const q = it.question || it.q || it.ask || '';
          const a = it.answer || it.a || it.reply || '';
          const who = it.asker_name || it.askerName || it.user_name || it.name || it.asker_id || it.askerId || '';
          const open = openId === id;
          return (
            <div key={id} className="bg-white border border-slate-200 rounded-xl p-3 space-y-1.5">
              <button type="button" onClick={() => setOpenId(open ? null : id)} aria-expanded={open} className="w-full text-left min-h-11">
                <span className="block text-xs text-slate-400">{fmtTime(it.created_at || it.createdAt || it.ts)}{who ? ` · ${who}` : ''}</span>
                <span className={`block text-sm font-bold text-slate-900 break-words ${open ? '' : 'line-clamp-2'}`}>{String(q) || '(không có câu hỏi)'}</span>
              </button>
              {open && a && <div className="text-sm text-slate-700 whitespace-pre-wrap break-words border-t border-slate-100 pt-2">{String(a)}</div>}
              {open && !a && <div className="text-sm text-slate-400 border-t border-slate-100 pt-2">(không có câu trả lời)</div>}
            </div>
          );
        }))}
    </div>
  );
}
