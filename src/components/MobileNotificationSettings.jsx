import { useEffect, useMemo, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import { loadNotificationTheme, saveBanner, saveChristmasTheme, savePopup, saveTetTheme } from '../lib/notificationTheme';
import { appToast } from './AppDialog';

const inputClass = 'w-full min-h-11 px-3 py-2.5 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white';
const labelClass = 'block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5';

function SaveButton({ dirty, busy, onClick, children = 'Lưu' }) {
  return <button type="button" disabled={!dirty || busy} onClick={onClick} className="w-full min-h-11 px-4 py-2.5 bg-slate-900 text-white rounded-xl text-sm font-bold disabled:opacity-40 flex items-center justify-center gap-2">{busy ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}{children}</button>;
}

export default function MobileNotificationSettings({ canNotifications, canThemes, sub, onSubChange }) {
  const subs = useMemo(() => [
    ...(canNotifications ? [{ id: 'banner', label: 'Dải chữ chạy' }, { id: 'popup', label: 'Popup hệ thống' }] : []),
    ...(canThemes ? [{ id: 'themes', label: 'Giao diện Tết / Giáng sinh' }] : []),
  ], [canNotifications, canThemes]);
  const activeSub = subs.some((s) => s.id === sub) ? sub : subs[0]?.id;
  const [baseline, setBaseline] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    loadNotificationTheme().then((data) => { if (alive) { setBaseline(data); setDraft(data); } })
      .catch((e) => { if (alive) setError(e.message || 'Không tải được cấu hình.'); });
    return () => { alive = false; };
  }, []);

  useEffect(() => { if (activeSub && activeSub !== sub) onSubChange?.(activeSub); }, [activeSub, sub, onSubChange]);

  const dirty = (key) => !!baseline && JSON.stringify(baseline[key]) !== JSON.stringify(draft?.[key]);
  const save = async (key, fn, message) => {
    setBusy(key); setError('');
    try {
      await fn(draft[key]);
      setBaseline((b) => ({ ...b, [key]: draft[key] }));
      appToast(message, { type: 'success' });
    } catch (e) {
      setError(e.message || 'Lưu không thành công.');
      appToast('Lưu không thành công.', { type: 'error', detail: e.message });
    } finally { setBusy(''); }
  };

  if (!subs.length) return null;
  return (
    <div className="space-y-3">
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {subs.map((s) => <button key={s.id} type="button" onClick={() => onSubChange?.(s.id)} className={`min-h-11 px-3.5 py-2 rounded-xl text-[13px] font-bold whitespace-nowrap border ${activeSub === s.id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}>{s.label}</button>)}
      </div>
      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-medium">{error}</div>}
      {!draft ? <div className="p-4 bg-white border border-slate-200 rounded-2xl text-sm text-slate-500 flex gap-2"><Loader2 size={16} className="animate-spin" />Đang tải cấu hình...</div> : (
        <>
          {activeSub === 'banner' && (
            <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
              <h3 className="font-bold text-slate-900">Dải chữ chạy</h3>
              <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!draft.banner.enabled} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, enabled: e.target.checked } })} className="w-5 h-5" />Bật dải chữ chạy</label>
              <div><label className={labelClass}>Nội dung</label><textarea rows={3} value={draft.banner.content || ''} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, content: e.target.value } })} className={inputClass} /></div>
              <div className="grid grid-cols-2 gap-2">
                <div><label className={labelClass}>Loại</label><select value={draft.banner.type || 'info'} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, type: e.target.value } })} className={inputClass}><option value="info">Thông tin</option><option value="warning">Cảnh báo</option><option value="error">Khẩn cấp</option><option value="success">Thành công</option></select></div>
                <div><label className={labelClass}>Tốc độ (giây)</label><input type="number" min="5" max="60" value={draft.banner.speed || 15} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, speed: Number(e.target.value) || 15 } })} className={inputClass} /></div>
              </div>
              <SaveButton dirty={dirty('banner')} busy={busy === 'banner'} onClick={() => save('banner', saveBanner, 'Đã lưu dải chữ chạy.')} />
            </section>
          )}
          {activeSub === 'popup' && (
            <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
              <h3 className="font-bold text-slate-900">Popup hệ thống</h3>
              <p className="text-xs text-slate-500">Chỉ bấm lưu khi đã sửa; mỗi lần lưu là phát thông báo mới cho người đã tắt popup cũ.</p>
              <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!draft.popup.enabled} onChange={(e) => setDraft({ ...draft, popup: { ...draft.popup, enabled: e.target.checked } })} className="w-5 h-5" />Bật popup</label>
              <div><label className={labelClass}>Tiêu đề</label><input value={draft.popup.title || ''} onChange={(e) => setDraft({ ...draft, popup: { ...draft.popup, title: e.target.value } })} className={inputClass} /></div>
              <div><label className={labelClass}>Nội dung</label><textarea rows={5} value={draft.popup.content || ''} onChange={(e) => setDraft({ ...draft, popup: { ...draft.popup, content: e.target.value } })} className={inputClass} /></div>
              <div><label className={labelClass}>Loại</label><select value={draft.popup.type || 'info'} onChange={(e) => setDraft({ ...draft, popup: { ...draft.popup, type: e.target.value } })} className={inputClass}><option value="info">Thông tin</option><option value="warning">Cảnh báo</option><option value="error">Khẩn cấp</option><option value="success">Thành công</option></select></div>
              <SaveButton dirty={dirty('popup')} busy={busy === 'popup'} onClick={() => save('popup', savePopup, 'Đã lưu popup hệ thống.')}>Lưu và phát popup</SaveButton>
            </section>
          )}
          {activeSub === 'themes' && (
            <div className="space-y-3">
              <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
                <h3 className="font-bold text-slate-900">Giao diện Tết</h3>
                <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!draft.tet.enabled} onChange={(e) => setDraft({ ...draft, tet: { ...draft.tet, enabled: e.target.checked } })} className="w-5 h-5" />Bật giao diện Tết</label>
                <div><label className={labelClass}>Ngày mùng 1</label><input type="date" value={draft.tet.date || ''} onChange={(e) => setDraft({ ...draft, tet: { ...draft.tet, date: e.target.value } })} className={inputClass} /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className={labelClass}>Năm</label><input value={draft.tet.yearLabel || ''} onChange={(e) => setDraft({ ...draft, tet: { ...draft.tet, yearLabel: e.target.value } })} className={inputClass} /></div>
                  <div><label className={labelClass}>Can chi</label><input value={draft.tet.canChi || ''} onChange={(e) => setDraft({ ...draft, tet: { ...draft.tet, canChi: e.target.value } })} className={inputClass} /></div>
                </div>
                <SaveButton dirty={dirty('tet')} busy={busy === 'tet'} onClick={() => save('tet', saveTetTheme, 'Đã lưu giao diện Tết.')} />
              </section>
              <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
                <h3 className="font-bold text-slate-900">Giao diện Giáng sinh</h3>
                <label className="flex min-h-11 items-center gap-2 text-sm font-medium"><input type="checkbox" checked={!!draft.christmasEnabled} onChange={(e) => setDraft({ ...draft, christmasEnabled: e.target.checked })} className="w-5 h-5" />Bật giao diện Giáng sinh</label>
                <p className="text-xs text-slate-500">Nhạc Giáng sinh chỉ bật/tắt trên từng máy, không lưu cấu hình chung ở đây.</p>
                <SaveButton dirty={dirty('christmasEnabled')} busy={busy === 'christmasEnabled'} onClick={() => save('christmasEnabled', saveChristmasTheme, 'Đã lưu giao diện Giáng sinh.')} />
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
