import { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, ClipboardList, Loader2, Plus, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { LockedButton } from './ui';
import { appAlert, appConfirm } from './AppDialog';

const slugify = (label) => String(label || '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/đ/g, 'd').replace(/Đ/g, 'D')
  .toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  .slice(0, 70) || 'ly_do';

export default function UnpackedReasonCatalogSettings({ canEdit, userEmail }) {
  const [items, setItems] = useState([]);
  const [usage, setUsage] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [draftLabels, setDraftLabels] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase.from('order_unpacked_reason_catalog')
      .select('code,label,sort_order,is_active,updated_at')
      .order('sort_order', { ascending: true })
      .order('label', { ascending: true });
    if (error) {
      setMessage(`Chưa đọc được danh mục lý do: ${error.message}. Có thể migration catalog chưa chạy.`);
      setItems([]);
      setLoading(false);
      return;
    }
    const rows = data || [];
    setItems(rows);
    setDraftLabels(Object.fromEntries(rows.map((r) => [r.code, r.label])));
    const counts = await Promise.all(rows.map(async (r) => {
      const { count } = await supabase.from('order_unpacked_reasons')
        .select('order_id', { count: 'exact', head: true })
        .eq('reason_code', r.code);
      return [r.code, count || 0];
    }));
    setUsage(Object.fromEntries(counts));
    setLoading(false);
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, [load]);

  const run = async (key, action, success) => {
    if (!canEdit) return;
    setBusy(key); setMessage('');
    try {
      const { error } = await action();
      if (error) throw error;
      setMessage(success);
      await load();
    } catch (err) {
      setMessage(`Lỗi: ${err.message || 'Không lưu được danh mục lý do.'}`);
    } finally { setBusy(''); }
  };

  const add = () => {
    const label = newLabel.trim();
    if (!label) return;
    const base = slugify(label);
    let code = base;
    let suffix = 2;
    while (items.some((r) => r.code === code)) code = `${base}_${suffix++}`;
    const sortOrder = Math.max(0, ...items.map((r) => Number(r.sort_order) || 0)) + 10;
    run('add', () => supabase.from('order_unpacked_reason_catalog').insert({
      code, label, sort_order: sortOrder, is_active: true,
      created_by_email: userEmail || null, updated_by_email: userEmail || null,
    }), `Đã thêm lý do “${label}”.`);
    setNewLabel('');
  };

  const saveLabel = (item) => {
    const label = String(draftLabels[item.code] || '').trim();
    if (!label || label === item.label) return;
    run(`label-${item.code}`, () => supabase.from('order_unpacked_reason_catalog')
      .update({ label, updated_by_email: userEmail || null }).eq('code', item.code),
    `Đã đổi tên lý do thành “${label}”. Báo cáo cũ vẫn giữ nhãn tại thời điểm điền.`);
  };

  const toggle = (item) => run(`toggle-${item.code}`, () => supabase
    .from('order_unpacked_reason_catalog')
    .update({ is_active: !item.is_active, updated_by_email: userEmail || null })
    .eq('code', item.code),
  item.is_active ? `Đã tắt lý do “${item.label}”.` : `Đã bật lại lý do “${item.label}”.`);

  const move = async (index, direction) => {
    const other = items[index + direction];
    const item = items[index];
    if (!other || !item || !canEdit) return;
    setBusy(`move-${item.code}`); setMessage('');
    try {
      const a = Number(item.sort_order) || 0;
      const b = Number(other.sort_order) || 0;
      const first = await supabase.from('order_unpacked_reason_catalog')
        .update({ sort_order: b, updated_by_email: userEmail || null }).eq('code', item.code);
      if (first.error) throw first.error;
      const second = await supabase.from('order_unpacked_reason_catalog')
        .update({ sort_order: a, updated_by_email: userEmail || null }).eq('code', other.code);
      if (second.error) throw second.error;
      await load();
    } catch (err) {
      setMessage(`Lỗi sắp xếp: ${err.message || 'Không đổi được thứ tự.'}`);
    } finally { setBusy(''); }
  };

  const remove = async (item) => {
    if ((usage[item.code] || 0) > 0) {
      setMessage(`Lý do “${item.label}” đã có ${usage[item.code]} lượt điền nên không xóa cứng. Hãy tắt lý do để giữ lịch sử báo cáo.`);
      return;
    }
    if (!(await appConfirm(`Xóa hẳn lý do “${item.label}”? Lý do này chưa có dữ liệu điền.`))) return;
    run(`delete-${item.code}`, () => supabase.from('order_unpacked_reason_catalog')
      .delete().eq('code', item.code), `Đã xóa lý do “${item.label}”.`);
  };

  return (
    <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80">
      <h2 className="text-xl font-bold text-slate-900 flex items-center gap-2 pb-4 mb-4 border-b border-slate-200">
        <ClipboardList size={20} className="text-emerald-600" /> Lý do đơn chưa đóng gói
      </h2>
      <p className="text-sm text-slate-600 leading-relaxed mb-5">
        Danh mục này hiện trong ô chọn lý do trên điện thoại và báo cáo tổng kết.
        Lý do đã có dữ liệu chỉ nên tắt, không xóa cứng; báo cáo cũ giữ nhãn tại thời điểm nhân viên điền.
      </p>
      {message && (
        <div className={`p-4 mb-5 rounded-xl font-bold text-sm border ${message.startsWith('Lỗi') || message.startsWith('Chưa đọc') ? 'bg-red-50 text-red-700 border-red-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200'}`}>
          {message}
        </div>
      )}
      <div className="flex flex-col sm:flex-row gap-2 mb-5">
        <input
          value={newLabel}
          onChange={(e) => setNewLabel(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
          placeholder="Tên lý do mới, ví dụ: Thiếu phụ kiện"
          className="flex-1 px-4 py-3 border border-slate-200 rounded-xl text-sm outline-none focus:border-slate-700"
        />
        {canEdit ? (
          <button type="button" onClick={add} disabled={!newLabel.trim() || busy === 'add'}
            className="px-5 py-3 bg-emerald-600 text-white text-sm font-bold rounded-xl hover:bg-emerald-700 disabled:opacity-50 flex items-center justify-center gap-2">
            {busy === 'add' ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />} Thêm lý do
          </button>
        ) : (
          <LockedButton notice="Bạn không có quyền sửa cấu hình chung (cần quyền config.edit)." className="px-5 py-3 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl justify-center">
            Thêm lý do
          </LockedButton>
        )}
      </div>
      {loading ? (
        <div className="py-8 text-center text-sm text-slate-500">Đang tải danh mục lý do...</div>
      ) : items.length === 0 ? (
        <div className="py-8 text-center text-sm text-slate-500">Chưa có lý do nào trong danh mục.</div>
      ) : (
        <div className="space-y-2">
          {items.map((item, index) => (
            <div key={item.code} className={`flex flex-col lg:flex-row lg:items-center gap-3 rounded-2xl border p-3 ${item.is_active ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50 opacity-75'}`}>
              <div className="flex items-center gap-1 shrink-0">
                <button type="button" disabled={!canEdit || index === 0 || !!busy} onClick={() => move(index, -1)}
                  className="p-2 rounded-lg bg-slate-100 text-slate-700 disabled:opacity-40" aria-label="Đưa lý do lên">
                  <ArrowUp size={15} />
                </button>
                <button type="button" disabled={!canEdit || index === items.length - 1 || !!busy} onClick={() => move(index, 1)}
                  className="p-2 rounded-lg bg-slate-100 text-slate-700 disabled:opacity-40" aria-label="Đưa lý do xuống">
                  <ArrowDown size={15} />
                </button>
              </div>
              <input
                value={draftLabels[item.code] ?? item.label}
                disabled={!canEdit}
                onChange={(e) => setDraftLabels((prev) => ({ ...prev, [item.code]: e.target.value }))}
                onBlur={() => saveLabel(item)}
                onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                className="flex-1 min-w-0 px-3 py-2.5 border border-slate-200 rounded-xl text-sm font-bold outline-none focus:border-slate-700 disabled:bg-slate-50"
              />
              <div className="text-xs text-slate-500 shrink-0">
                {usage[item.code] || 0} lượt điền · {item.is_active ? 'Đang bật' : 'Đã tắt'}
              </div>
              <div className="flex gap-2 shrink-0">
                {canEdit ? (
                  <>
                    <button type="button" disabled={!!busy} onClick={() => toggle(item)}
                      className={`px-4 py-2.5 rounded-xl text-sm font-bold disabled:opacity-50 ${item.is_active ? 'bg-amber-50 text-amber-800 border border-amber-200' : 'bg-emerald-50 text-emerald-800 border border-emerald-200'}`}>
                      {item.is_active ? 'Tắt' : 'Bật lại'}
                    </button>
                    <button type="button" disabled={!!busy || (usage[item.code] || 0) > 0} onClick={() => remove(item)}
                      title={(usage[item.code] || 0) > 0 ? 'Đã có dữ liệu, hãy tắt thay vì xóa' : 'Xóa lý do chưa dùng'}
                      className="px-3 py-2.5 rounded-xl bg-red-50 text-red-700 border border-red-200 disabled:opacity-40">
                      <Trash2 size={16} />
                    </button>
                  </>
                ) : (
                  <LockedButton notice="Bạn không có quyền sửa cấu hình chung (cần quyền config.edit)." className="px-4 py-2.5 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl justify-center">
                    Sửa lý do
                  </LockedButton>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
