import { useState, useEffect } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { appAlert, appConfirm } from './AppDialog';

// Cai dat bao cao bot Zalo: moi bao cao co gio/ngay/nhom/chi so/form rieng.
// Chi so co truong source (nguon du lieu) de sau them Supabase khac khong
// phai viet lai; hien chi co nguon hien tai nen o chon bi khoa.
const DAYS = [[1,'T2'],[2,'T3'],[3,'T4'],[4,'T5'],[5,'T6'],[6,'T7'],[7,'CN']];
export default function ReportSettings({ readOnly = false, mobile = false, isOwner = true } = {}) {
  const [reports, setReports] = useState(null);
  const [catalog, setCatalog] = useState({});
  const [sources, setSources] = useState({ current: { label: 'Supabase hiện tại' } });
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState([]);
  const [pending, setPending] = useState(null);
  const [previews, setPreviews] = useState({});
  const [openIds, setOpenIds] = useState(() => new Set());
  const toggleOpen = (id) => setOpenIds(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });

  const call = async (body) => {
    const { data, error } = await supabase.functions.invoke('zalo-notify', { body });
    if (error) throw error;
    if (!data?.success) throw new Error(data?.message || 'Thao tác không thành công');
    return data;
  };
  const load = async () => {
    try {
      const d = await call({ action: 'reports_get' });
      setReports(d.reports || []); setCatalog(d.catalog || {}); setSources(d.sources || {});
      setPending(d.pendingAssign || null);
    } catch (e) { setMsg('Lỗi: ' + (e.message || e)); setReports([]); }
  };
  useEffect(() => { load(); }, []);

  const patch = (i, p) => setReports(rs => rs.map((r, j) => j === i ? { ...r, ...p } : r));
  const run = async (fn, okMsg) => {
    setBusy(true); setMsg('');
    try { const d = await fn(); if (d?.reports) setReports(d.reports); setMsg(d?.message || okMsg || 'Đã xong.'); return d; }
    catch (e) { setMsg('Lỗi: ' + (e.message || e)); }
    finally { setBusy(false); }
  };
  const save = () => run(() => call({ action: 'reports_save', reports }), 'Đã lưu cài đặt báo cáo.');
  const addReport = () => { const id = 'bc-' + Date.now().toString(36); setOpenIds(prev => new Set(prev).add(id)); setReports(rs => [...rs, {
    id, name: 'Báo cáo mới', enabled: false,
    times: ['09:00'], days: [1,2,3,4,5,6,7], groupChatId: '', groupName: '',
    metrics: [{ key: 'printed_today', source: 'current' }],
    template: '{ten_bao_cao} {ngay} lúc {gio}\n- Đã in hôm nay: {da_in}',
    silentWhenEmpty: false, lastRunAt: '', lastRunStatus: '',
  }]); };
  const toggleMetric = (i, key, on) => {
    const r = reports[i];
    const metrics = on
      ? [...r.metrics, { key, source: 'current', ...(catalog[key]?.threshold ? { thresholdDays: key === 'tonthang' ? 30 : key === 'thieu_hang' ? 15 : 1 } : {}) }]
      : r.metrics.filter(m => m.key !== key);
    patch(i, { metrics });
  };
  const insertVar = (i, v) => patch(i, { template: (reports[i].template || '') + `{${v}}` });

  if (reports === null) return <div className={`bg-white ${mobile ? "p-3.5" : "p-6"} rounded-2xl shadow-sm border-2 border-slate-200 mt-6 text-sm text-slate-500`}>Đang tải cài đặt báo cáo...</div>;
  return (
    <div className={`bg-white ${mobile ? "p-3.5" : "p-6 sm:p-8"} rounded-2xl shadow-sm border-2 border-slate-200 mt-6`}>
      <div className="text-sm font-bold text-slate-900 mb-1">Cài đặt báo cáo</div>
      <p className="text-xs text-slate-500 mb-4 max-w-3xl leading-relaxed">
        Mỗi báo cáo đặt riêng giờ gửi, ngày trong tuần, nhóm nhận, chỉ số và form tin nhắn.
        Nhóm để trống là theo nhóm thông báo mặc định. Gán nhóm: tick chọn nhiều báo cáo rồi bấm
        "Gán nhóm cho báo cáo đã chọn", sau đó nhắc tên bot trong nhóm đích trong vòng 10 phút
        (chỉ chủ bot hoặc người được cấp quyền tag mới nhận), bot sẽ thông báo trong nhóm các báo cáo đã gán.
      </p>
      {msg && <div className="p-4 mb-4 rounded-xl font-bold text-sm bg-slate-50 border border-slate-200 text-slate-700 whitespace-pre-line">{msg}</div>}
      {readOnly && <div className="p-3 mb-4 rounded-xl text-sm font-bold bg-slate-50 border border-slate-200 text-slate-600">Chỉ xem: tài khoản chưa có quyền bot.reports nên không sửa được lịch báo cáo.</div>}
      {pending && (
        <div className="p-4 mb-4 rounded-xl text-sm bg-amber-50 border border-amber-200 text-amber-800 flex flex-wrap items-center gap-3">
          <span className="font-bold">Đang chờ gán nhóm cho {(pending.reportIds || []).length} báo cáo, hết hạn lúc {new Date(pending.expiresAt).toLocaleTimeString('vi-VN')}.</span>
          {!readOnly && <button disabled={busy} onClick={() => run(async () => { const d = await call({ action: 'reports_assign_cancel' }); setPending(null); return d; })} className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg font-bold disabled:opacity-50">Hủy chờ gán</button>}
          <button disabled={busy} onClick={load} className="px-3 py-1.5 bg-white border border-amber-300 rounded-lg font-bold disabled:opacity-50">Kiểm tra lại</button>
        </div>
      )}
      {!readOnly && (<div className="flex flex-wrap gap-2 mb-4">
        <button disabled={busy || !selected.length} onClick={() => run(async () => { const d = await call({ action: 'reports_assign_start', ids: selected }); setPending(d.pendingAssign); return d; })} className="px-4 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl disabled:opacity-50">Gán nhóm cho {selected.length || ''} báo cáo đã chọn</button>
        <button disabled={busy} onClick={addReport} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50">Thêm báo cáo</button>
        <button disabled={busy} onClick={save} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Lưu cài đặt báo cáo</button>
        <button disabled={busy} onClick={load} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50">Tải lại</button>
      </div>)}
      <div className="space-y-4">
        {reports.map((r, i) => (
          <div key={r.id} className="border border-slate-200 rounded-2xl p-4 sm:p-5 bg-slate-50/50">
            <div className="flex flex-wrap items-center gap-3">
              <input type="checkbox" disabled={readOnly} className="accent-emerald-600 w-4 h-4" checked={selected.includes(r.id)}
                onChange={e => setSelected(s => e.target.checked ? [...s, r.id] : s.filter(x => x !== r.id))} title="Chọn để gán nhóm" />
              <button type="button" onClick={() => toggleOpen(r.id)} aria-expanded={openIds.has(r.id)} className="flex-1 min-w-52 flex items-center gap-2 text-left px-2 py-2 rounded-xl hover:bg-white">
                {openIds.has(r.id) ? <ChevronDown size={18} className="shrink-0 text-slate-500" /> : <ChevronRight size={18} className="shrink-0 text-slate-500" />}
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-slate-900 truncate">{r.name || 'Báo cáo chưa đặt tên'}</span>
                  <span className="block text-xs text-slate-500 truncate">{(r.times || []).join(', ') || 'Chưa đặt giờ'} · {(r.days || []).length === 7 ? 'Mọi ngày' : (r.days || []).map(d => DAYS.find(x => x[0] === d)?.[1]).filter(Boolean).join(', ')} · {r.groupChatId ? (r.groupName || 'Nhóm đã gán') : 'Nhóm mặc định'}</span>
                </span>
              </button>
              <button disabled={busy || readOnly} onClick={() => patch(i, { enabled: !r.enabled })} className={`px-4 py-2 text-sm font-bold rounded-xl border ${r.enabled ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-slate-500 border-slate-300'}`}>{r.enabled ? 'Đang bật' : 'Đang tắt'}</button>
              {!readOnly && <button disabled={busy} onClick={async () => { if (await appConfirm(`Xóa báo cáo "${r.name}"? Lịch gửi của báo cáo này dừng ngay sau khi lưu.`)) setReports(rs => rs.filter((_, j) => j !== i)); }} className="px-3 py-2 bg-white border border-red-200 text-red-600 text-sm font-bold rounded-xl">Xóa</button>}
            </div>
            {openIds.has(r.id) && (<>
            <div className="mt-3 max-w-xl">
              <div className="text-xs font-bold text-slate-500 mb-1.5">Tên báo cáo</div>
              <input disabled={readOnly} value={r.name} onChange={e => patch(i, { name: e.target.value })} className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-bold text-slate-900 outline-none focus:border-slate-900" />
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
              <div className="space-y-3">
                <div>
                  <div className="text-xs font-bold text-slate-500 mb-1.5">Giờ gửi (giờ Việt Nam)</div>
                  <div className="flex flex-wrap gap-2">
                    {(r.times || []).map((t, j) => (
                      <span key={j} className="inline-flex items-center gap-1">
                        <input disabled={readOnly} type="time" value={t} onChange={e => { const times = [...r.times]; times[j] = e.target.value; patch(i, { times }); }} className="px-2 py-2 border border-slate-300 rounded-lg bg-white text-sm font-medium" />
                        {!readOnly && <button onClick={() => patch(i, { times: r.times.filter((_, k) => k !== j) })} className="px-2 py-2 bg-white border border-slate-300 rounded-lg text-slate-500 font-bold">×</button>}
                      </span>
                    ))}
                    {!readOnly && <button onClick={() => patch(i, { times: [...(r.times || []), '09:00'] })} className="px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-bold text-slate-600">+ Giờ</button>}
                  </div>
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-500 mb-1.5">Ngày gửi trong tuần</div>
                  <div className="flex flex-wrap gap-1.5">
                    {DAYS.map(([d, label]) => (
                      <button key={d} disabled={readOnly} onClick={() => patch(i, { days: (r.days || []).includes(d) ? r.days.filter(x => x !== d) : [...(r.days || []), d].sort() })}
                        className={`px-3 py-1.5 text-sm font-bold rounded-lg border ${(r.days || []).includes(d) ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-500 border-slate-300'}`}>{label}</button>
                    ))}
                  </div>
                </div>
                <div className="text-sm">
                  <span className="text-xs font-bold text-slate-500">Nhóm nhận: </span>
                  <span className="font-bold text-slate-800">{r.groupChatId ? (r.groupName || 'Nhóm đã gán') : 'Nhóm thông báo mặc định'}</span>
                  {r.groupChatId && !readOnly && <button disabled={busy} onClick={() => run(() => call({ action: 'reports_unassign', id: r.id }))} className="ml-2 px-2.5 py-1 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-600 disabled:opacity-50">Gỡ gán</button>}
                </div>
                <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                  <input type="checkbox" disabled={readOnly} className="accent-emerald-600" checked={!!r.silentWhenEmpty} onChange={e => patch(i, { silentWhenEmpty: e.target.checked })} />
                  Không có dữ liệu thì không gửi
                </label>
                {r.lastRunStatus && <div className="text-xs text-slate-500">Lần chạy gần nhất: {r.lastRunStatus}</div>}
                <div>
                  <div className="text-xs font-bold text-slate-500 mb-1.5">Chỉ số báo cáo</div>
                  <div className="space-y-1.5">
                    {Object.entries(catalog).map(([key, c]) => {
                      const m = (r.metrics || []).find(x => x.key === key);
                      if (key === 'revenue_today' && !isOwner && !m) return null;
                      const metricLocked = readOnly || (key === 'revenue_today' && !isOwner);
                      return (
                        <div key={key} className="flex flex-wrap items-center gap-2 text-sm bg-white border border-slate-200 rounded-lg px-3 py-2">
                          <input type="checkbox" disabled={metricLocked} className="accent-emerald-600" checked={!!m} onChange={e => toggleMetric(i, key, e.target.checked)} />
                          <span className="flex-1 font-medium text-slate-700">{c.label}{key === 'revenue_today' && !isOwner ? ' (chỉ Owner)' : ''}</span>
                          {m && c.threshold && (
                            <span className="inline-flex items-center gap-1 text-xs text-slate-500">quá
                              <input disabled={readOnly} type="number" min="1" max="365" value={m.thresholdDays ?? 1}
                                onChange={e => patch(i, { metrics: r.metrics.map(x => x.key === key ? { ...x, thresholdDays: Number(e.target.value) } : x) })}
                                className="w-16 px-2 py-1 border border-slate-300 rounded-lg text-sm" /> ngày
                            </span>
                          )}
                          {m && (
                            <select value={m.source || 'current'} disabled={readOnly || Object.keys(sources).length < 2}
                              onChange={e => patch(i, { metrics: r.metrics.map(x => x.key === key ? { ...x, source: e.target.value } : x) })}
                              className="px-2 py-1 border border-slate-300 rounded-lg text-xs bg-slate-50 text-slate-600 disabled:opacity-70" title="Nguồn dữ liệu của chỉ số">
                              {Object.entries(sources).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
                            </select>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <div className="text-xs font-bold text-slate-500 mb-1.5">Form báo cáo (bấm biến để chèn)</div>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {['ten_bao_cao', 'ngay', 'gio', ...(r.metrics || []).flatMap(m => catalog[m.key]?.vars || [])].map(v => (
                      <button key={v} disabled={readOnly} onClick={() => insertVar(i, v)} className="px-2 py-1 bg-white border border-slate-300 rounded-lg text-xs font-bold text-slate-600 hover:bg-slate-100">{`{${v}}`}</button>
                    ))}
                  </div>
                  <textarea disabled={readOnly} rows={7} value={r.template || ''} onChange={e => patch(i, { template: e.target.value })}
                    className="w-full px-3 py-2.5 border border-slate-300 rounded-xl bg-white text-sm font-medium text-slate-900 outline-none focus:border-slate-900 resize-y" />
                </div>
                {!readOnly && (<div className="flex flex-wrap gap-2">
                  <button disabled={busy} onClick={() => run(async () => { const d = await call({ action: 'reports_preview', report: r }); setPreviews(p => ({ ...p, [r.id]: d.text })); return { message: 'Đã xem trước bằng số thật hôm nay.' }; })} className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50">Xem trước số thật</button>
                  <button disabled={busy} onClick={() => run(() => call({ action: 'reports_send_test', id: r.id, report: r }))} className="px-4 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl disabled:opacity-50">Gửi thử vào nhóm</button>
                </div>)}
                {previews[r.id] && <pre className="whitespace-pre-wrap text-sm bg-white border border-slate-200 rounded-xl p-3 text-slate-800 max-h-72 overflow-auto">{previews[r.id]}</pre>}
              </div>
            </div>
            </>)}
          </div>
        ))}
      </div>
      {!readOnly && (<div className="flex flex-wrap gap-2 mt-4">
        <button disabled={busy} onClick={save} className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50">Lưu cài đặt báo cáo</button>
      </div>)}
    </div>
  );
}
