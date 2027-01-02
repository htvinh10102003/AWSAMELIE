import { useState, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import { appAlert, appConfirm } from './AppDialog';

// Lich lenh dat truoc: chon ngay gio + lenh co san, he thong tu chay dung
// 1 lan roi bot Zalo bao ket qua len nhom. Ban ghi xong tu don dinh ky
// (qua 7 ngay / chi giu 50 ban ghi gan nhat) o phia may chu.
const STATUS = {
  pending: ['Đang chờ', 'bg-amber-100 text-amber-800'],
  running: ['Đang chạy', 'bg-blue-100 text-blue-800'],
  done: ['Đã xong', 'bg-emerald-100 text-emerald-800'],
  failed: ['Lỗi', 'bg-red-100 text-red-700'],
  cancelled: ['Đã hủy', 'bg-slate-200 text-slate-600'],
};
const fmt = (iso) => iso ? new Date(iso).toLocaleString('vi-VN', { hour12: false }) : '';

export default function ScheduledCommands({ readOnly = false, mobile = false } = {}) {
  const [items, setItems] = useState(null);
  const [commands, setCommands] = useState({});
  const [command, setCommand] = useState('print_all');
  const [runAt, setRunAt] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const call = async (body) => {
    const { data, error } = await supabase.functions.invoke('zalo-notify', { body });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.message || 'Thao tác không thành công');
    return data;
  };
  const load = async () => {
    try {
      const d = await call({ action: 'scheduled_commands_list' });
      setItems(d.items || []); setCommands(d.commands || {});
    } catch (e) { setMsg('Lỗi: ' + (e.message || e)); setItems([]); }
  };
  useEffect(() => { load(); }, []);

  const run = async (fn, okMsg) => {
    setBusy(true); setMsg('');
    try { const d = await fn(); setMsg(d?.message || okMsg || 'Đã xong.'); await load(); }
    catch (e) { setMsg('Lỗi: ' + (e.message || e)); }
    finally { setBusy(false); }
  };
  const create = () => {
    if (!runAt) { setMsg('Chọn ngày giờ chạy trước đã.'); return; }
    // datetime-local la gio may nguoi dung (Viet Nam); gui ISO kem mui gio.
    const iso = new Date(runAt).toISOString();
    run(() => call({ action: 'scheduled_commands_create', command, runAt: iso }), 'Đã đặt lịch.');
  };
  const cancel = async (it) => {
    if (!(await appConfirm(`Hủy lịch "${commands[it.command] || it.command}" lúc ${fmt(it.run_at)}?`))) return;
    run(() => call({ action: 'scheduled_commands_cancel', id: it.id }), 'Đã hủy lịch.');
  };

  if (items === null) return <div className={`bg-white ${mobile ? "p-3.5" : "p-6"} rounded-2xl shadow-sm border-2 border-slate-200 mt-6 text-sm text-slate-500`}>Đang tải lịch lệnh đặt trước...</div>;
  const upcoming = items.filter(i => i.status === 'pending' || i.status === 'running')
    .sort((a, b) => new Date(a.run_at) - new Date(b.run_at));
  const finished = items.filter(i => !['pending', 'running'].includes(i.status));
  const row = (it) => {
    const [label, cls] = STATUS[it.status] || [it.status, 'bg-slate-100 text-slate-600'];
    return (
      <div key={it.id} className="border border-slate-200 rounded-2xl p-4 bg-slate-50/50">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex-1 min-w-52">
            <span className="block text-sm font-bold text-slate-900">{commands[it.command] || it.command}</span>
            <span className="block text-xs text-slate-500">Chạy lúc {fmt(it.run_at)}{it.created_by ? ` · đặt bởi ${it.created_by}` : ''}</span>
          </span>
          <span className={`px-3 py-1.5 rounded-xl text-xs font-bold ${cls}`}>{label}</span>
          {it.status === 'pending' && !readOnly && (
            <button disabled={busy} onClick={() => cancel(it)} className="px-3 py-2 bg-white border border-red-200 text-red-600 text-sm font-bold rounded-xl disabled:opacity-50">Hủy lịch</button>
          )}
        </div>
        {(it.result || it.last_error) && (
          <div className="mt-2 text-xs text-slate-600 whitespace-pre-line">{it.result || it.last_error}</div>
        )}
      </div>
    );
  };
  return (
    <div className={`bg-white ${mobile ? "p-3.5" : "p-6 sm:p-8"} rounded-2xl shadow-sm border-2 border-slate-200 mt-6`}>
      <div className="text-sm font-bold text-slate-900 mb-1">Lịch lệnh đặt trước</div>
      <p className="text-xs text-slate-500 mb-4 max-w-3xl leading-relaxed">
        Chọn ngày giờ và lệnh có sẵn, tới giờ hệ thống tự chạy đúng một lần rồi bot Zalo báo kết quả lên nhóm.
        Lệnh in sàn mặc định gửi hàng tại bưu cục; lệnh Admin SPX không ghi chú sẽ gửi SPX trước rồi tạo bill A6.
        File in về email máy in mặc định, nhiều file PDF đang chờ sẽ gộp thành một khi bấm In ngay. Lịch lỡ quá 30 phút sẽ không chạy
        để tránh trùng với thao tác tay. Bản ghi đã xong tự xóa định kỳ (quá 7 ngày, chỉ giữ 50 bản ghi gần nhất).
      </p>
      {msg && <div className="p-4 mb-4 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700 whitespace-pre-line">{msg}</div>}
      {readOnly ? <div className="p-3 mb-4 rounded-xl text-sm font-bold bg-slate-50 border border-slate-200 text-slate-600">Chỉ xem: tài khoản chưa có quyền bot.reports nên không đặt/hủy lịch lệnh được.</div> : (<div className={mobile ? "grid grid-cols-1 gap-3 mb-5" : "flex flex-wrap items-end gap-3 mb-5"}>
        <div className={mobile ? "min-w-0" : ""}>
          <div className="text-xs font-bold text-slate-500 mb-1.5">Ngày giờ chạy</div>
          <input type="datetime-local" value={runAt} onChange={e => setRunAt(e.target.value)}
            className={`${mobile ? "w-full min-w-0" : ""} px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-medium outline-none focus:border-slate-900`} />
        </div>
        <div className={mobile ? "min-w-0" : "min-w-64"}>
          <div className="text-xs font-bold text-slate-500 mb-1.5">Lệnh chạy</div>
          <select value={command} onChange={e => setCommand(e.target.value)}
            className="w-full min-w-0 px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-bold text-slate-900 outline-none focus:border-slate-900">
            {Object.entries(commands).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </div>
        <div className={mobile ? "grid grid-cols-2 gap-3" : "contents"}>
          <button disabled={busy} onClick={create} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Đặt lịch</button>
          <button disabled={busy} onClick={load} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50">Tải lại</button>
        </div>
      </div>)}
      <div className="text-xs font-bold text-slate-500 mb-2">Sắp chạy ({upcoming.length})</div>
      <div className="space-y-3 mb-5">
        {upcoming.length ? upcoming.map(row) : <div className="text-sm text-slate-400">Chưa có lịch nào sắp chạy.</div>}
      </div>
      <div className="text-xs font-bold text-slate-500 mb-2">Đã chạy gần đây ({finished.length})</div>
      <div className="space-y-3">
        {finished.length ? finished.map(row) : <div className="text-sm text-slate-400">Chưa có lịch nào đã chạy.</div>}
      </div>
    </div>
  );
}
