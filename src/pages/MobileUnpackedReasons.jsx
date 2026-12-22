import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, ClipboardList, RefreshCw, Search } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  UNPACKED_REASONS, matchesUnpackedSearch, reasonLabel, unpackedReasonBreakdown, vnDateKey,
} from '../lib/unpackedReasons';
import { fetchUnpackedReasonState } from '../lib/unpackedReasonsData';

const fmtTime = (iso) => {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

export default function MobileUnpackedReasons({ user, statusName, channelNames }) {
  const [state, setState] = useState({ dateKey: vnDateKey(), orders: [], reasons: [], reasonError: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('unfilled');
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(50);
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState({});
  const [saveErrors, setSaveErrors] = useState({});
  const loadingRef = useRef(false);

  const load = useCallback(async (quiet = false) => {
    if (loadingRef.current) return;
    loadingRef.current = true;
    if (!quiet) setLoading(true);
    try {
      const next = await fetchUnpackedReasonState();
      setState(next); setError('');
    } catch (err) {
      if (!quiet) setError(err.message || 'Không tải được danh sách đơn chưa đóng gói.');
    } finally { loadingRef.current = false; if (!quiet) setLoading(false); }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(() => load(true), 30000);
    return () => clearInterval(id);
  }, [load]);

  const breakdown = useMemo(
    () => unpackedReasonBreakdown(state.orders, state.reasons),
    [state.orders, state.reasons],
  );
  const shown = useMemo(() => state.orders.filter((order) => {
    const filled = breakdown.byOrder.has(String(order.id)) || !!drafts[String(order.id)];
    if (filter === 'unfilled' && filled) return false;
    if (filter === 'filled' && !filled) return false;
    return matchesUnpackedSearch(order, query);
  }), [state.orders, breakdown, drafts, filter, query]);

  const save = async (order, reasonCode) => {
    const id = String(order.id);
    setDrafts((prev) => ({ ...prev, [id]: reasonCode }));
    setSaving((prev) => ({ ...prev, [id]: true }));
    setSaveErrors((prev) => ({ ...prev, [id]: '' }));
    const filledByName = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email || '';
    try {
      const { data, error: saveError } = await supabase.from('order_unpacked_reasons').upsert({
        operation_date: state.dateKey,
        order_id: id,
        reason_code: reasonCode,
        filled_by_email: user?.email || null,
        filled_by_name: filledByName || null,
      }, { onConflict: 'operation_date,order_id' }).select().single();
      if (saveError) throw saveError;
      setState((prev) => ({
        ...prev,
        reasonError: '',
        reasons: [...prev.reasons.filter((r) => String(r.order_id) !== id), data],
      }));
      setDrafts((prev) => { const next = { ...prev }; delete next[id]; return next; });
    } catch (err) {
      setSaveErrors((prev) => ({ ...prev, [id]: err.message || 'Chưa lưu được lý do.' }));
    } finally {
      setSaving((prev) => ({ ...prev, [id]: false }));
    }
  };

  return (
    <div className="space-y-3 pb-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="font-bold text-slate-900 flex items-center gap-2"><ClipboardList size={18} /> Lý do trả về</div>
            <div className="text-xs text-slate-500 mt-1">Đơn in hôm nay chưa đóng gói, kho cần trả về.</div>
          </div>
          <button onClick={() => load()} disabled={loading} className="p-2 rounded-lg bg-slate-100 text-slate-700 disabled:opacity-50" aria-label="Làm mới">
            <RefreshCw size={17} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="mt-3 flex items-end justify-between">
          <div className="text-2xl font-black text-slate-900">Đã điền {breakdown.filled}/{breakdown.total} đơn</div>
          <div className={`text-sm font-bold ${breakdown.unfilled ? 'text-red-600' : 'text-green-600'}`}>Chưa điền: {breakdown.unfilled}</div>
        </div>
        <div className="mt-2 h-2 rounded-full bg-slate-100 overflow-hidden">
          <div className="h-full bg-green-500 transition-all" style={{ width: `${breakdown.total ? (breakdown.filled / breakdown.total) * 100 : 100}%` }} />
        </div>
        {(error || state.reasonError) && (
          <div className="mt-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs p-3 flex gap-2">
            <AlertTriangle size={15} className="shrink-0" />
            <span>{error || `Chưa đọc được lý do đã lưu: ${state.reasonError}. Có thể migration chưa chạy.`}</span>
          </div>
        )}
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 space-y-3 sticky top-2 z-10">
        <div className="grid grid-cols-3 gap-2">
          {[['unfilled', `Chưa điền (${breakdown.unfilled})`], ['filled', `Đã điền (${breakdown.filled})`], ['all', `Tất cả (${breakdown.total})`]].map(([id, label]) => (
            <button key={id} onClick={() => { setFilter(id); setVisible(50); }}
              className={`rounded-xl px-2 py-2 text-xs font-bold ${filter === id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>{label}</button>
          ))}
        </div>
        <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2">
          <Search size={16} className="text-slate-400" />
          <input value={query} onChange={(e) => { setQuery(e.target.value); setVisible(50); }}
            placeholder="Tìm mã đơn, vận đơn, sản phẩm" className="w-full outline-none text-sm" />
        </label>
      </div>

      {loading && state.orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">Đang tải danh sách...</div>
      ) : shown.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 text-center text-sm text-slate-500">
          {breakdown.total === 0 ? 'Hiện không có đơn chưa đóng gói cần trả về.' : 'Không có đơn khớp bộ lọc.'}
        </div>
      ) : shown.slice(0, visible).map((order) => {
        const id = String(order.id);
        const saved = breakdown.byOrder.get(id);
        const selected = drafts[id] || saved?.reason_code || '';
        return (
          <article key={id} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-black text-slate-900 break-all">{order.id}</div>
                <div className="text-xs text-slate-500 mt-0.5 break-all">
                  {[order.carrier_code, order.ecom_order_id && order.ecom_order_id !== order.id ? `Mã sàn ${order.ecom_order_id}` : ''].filter(Boolean).join(' · ') || 'Chưa có mã vận đơn'}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-xs font-bold text-slate-700">{channelNames[String(order.sale_channel)] || `Kênh ${order.sale_channel}`}</div>
                <div className="text-xs text-slate-500">{statusName(order.status)} · In {fmtTime(order.printed_at)}</div>
              </div>
            </div>
            <div className="rounded-xl bg-slate-50 p-3 space-y-1">
              {(order.order_products || []).length ? order.order_products.map((p, i) => (
                <div key={`${p.product_code}-${i}`} className="text-sm text-slate-800 flex justify-between gap-3">
                  <span>{p.product_name || p.product_code || 'Sản phẩm'}{p.product_code ? <span className="text-xs text-slate-400"> · {p.product_code}</span> : null}</span>
                  <strong>x{p.quantity || 1}</strong>
                </div>
              )) : <div className="text-sm text-slate-500">Chưa có dữ liệu sản phẩm.</div>}
            </div>
            <div className="flex flex-wrap gap-2">
              {UNPACKED_REASONS.map((reason) => (
                <button key={reason.code} disabled={saving[id]} onClick={() => save(order, reason.code)}
                  className={`rounded-full px-3 py-2 text-xs font-bold border disabled:opacity-60 ${selected === reason.code ? 'bg-green-600 border-green-600 text-white' : 'bg-white border-slate-300 text-slate-700'}`}>
                  {selected === reason.code && <Check size={13} className="inline mr-1" />}{reason.label}
                </button>
              ))}
            </div>
            {saving[id] && <div className="text-xs text-slate-500">Đang lưu {reasonLabel(selected)}...</div>}
            {saveErrors[id] && (
              <div className="rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs p-3 flex items-center justify-between gap-3">
                <span>Chưa lưu được: {saveErrors[id]}</span>
                <button onClick={() => save(order, selected)} className="font-black shrink-0">Thử lại</button>
              </div>
            )}
            {saved && !drafts[id] && (
              <div className="text-xs text-slate-500">Đã điền: <strong>{reasonLabel(saved.reason_code)}</strong>
                {saved.filled_by_name || saved.filled_by_email ? ` · ${saved.filled_by_name || saved.filled_by_email}` : ''}
                {saved.updated_at ? ` · ${fmtTime(saved.updated_at)}` : ''}
              </div>
            )}
          </article>
        );
      })}
      {shown.length > visible && (
        <button onClick={() => setVisible((v) => v + 50)} className="w-full bg-white border border-slate-200 rounded-2xl py-3 text-sm font-bold text-slate-700">
          Hiện thêm ({shown.length - visible} đơn)
        </button>
      )}
    </div>
  );
}
