import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ClipboardList, RefreshCw, Search } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  UNPACKED_REASONS, chunkUnpackedOrderIds, formatUnpackedWebhookSyncMessage,
  matchesUnpackedSearch, reasonLabel, unpackedReasonBreakdown, vnDateKey,
} from '../lib/unpackedReasons';
import { fetchUnpackedReasonState } from '../lib/unpackedReasonsData';
import { hasPermission } from '../lib/permissions';

const fmtTime = (iso) => {
  if (!iso) return '';
  const d = new Date(new Date(iso).getTime() + 7 * 3600 * 1000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

// SKU dài rút gọn giữa (giữ đầu + đuôi để nhận diện), bản đầy đủ ở title.
const shortSku = (code) => {
  const sku = String(code || '').trim();
  return sku.length > 18 ? `${sku.slice(0, 10)}…${sku.slice(-6)}` : sku;
};

// Một dòng sản phẩm: tên-size (truncate) + SKU rút gọn, không wrap nhiều dòng.
const productLine = (product) => {
  const code = String(product?.product_code || '').trim();
  const label = String(product?.product_name || '').trim() || code || 'Sản phẩm';
  const sku = code && !label.toLowerCase().includes(code.toLowerCase()) ? shortSku(code) : '';
  return { label, sku, title: [label, code].filter(Boolean).join(' · ') };
};

async function invokeErrorMessage(error, fallback) {
  try {
    const body = await error?.context?.clone?.().json();
    if (body?.error) return body.error;
    if (body?.message || body?.code) return [body.code, body.message].filter(Boolean).join(': ');
  } catch { /* dùng message mặc định bên dưới */ }
  return error?.message || fallback;
}

export default function MobileUnpackedReasons({ user, statusName, channelNames }) {
  const [state, setState] = useState({ dateKey: vnDateKey(), orders: [], reasons: [], catalog: UNPACKED_REASONS, reasonError: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('unfilled');
  const [query, setQuery] = useState('');
  const [visible, setVisible] = useState(50);
  const [drafts, setDrafts] = useState({});
  const [saving, setSaving] = useState({});
  const [saveErrors, setSaveErrors] = useState({});
  const [syncingWebhook, setSyncingWebhook] = useState(false);
  const [webhookProgress, setWebhookProgress] = useState(null);
  const [webhookMessage, setWebhookMessage] = useState('');
  const [webhookError, setWebhookError] = useState('');
  const loadingRef = useRef(false);
  const syncingWebhookRef = useRef(false);
  const canSyncWebhook = hasPermission(user, 'sync.trigger');

  const load = useCallback(async (quiet = false) => {
    if (loadingRef.current || syncingWebhookRef.current) return;
    loadingRef.current = true;
    if (!quiet) setLoading(true);
    try {
      const next = await fetchUnpackedReasonState();
      if (!syncingWebhookRef.current) { setState(next); setError(''); }
    } catch (err) {
      if (!quiet && !syncingWebhookRef.current) setError(err.message || 'Không tải được danh sách đơn chưa đóng gói.');
    } finally { loadingRef.current = false; if (!quiet) setLoading(false); }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(() => load(true), 30000);
    return () => clearInterval(id);
  }, [load]);

  const breakdown = useMemo(
    () => unpackedReasonBreakdown(state.orders, state.reasons, state.catalog),
    [state.orders, state.reasons, state.catalog],
  );
  const shown = useMemo(() => state.orders.filter((order) => {
    const filled = breakdown.byOrder.has(String(order.id)) || !!drafts[String(order.id)];
    if (filter === 'unfilled' && filled) return false;
    if (filter === 'filled' && !filled) return false;
    return matchesUnpackedSearch(order, query);
  }), [state.orders, breakdown, drafts, filter, query]);

  const updateWebhook = async () => {
    if (!canSyncWebhook || syncingWebhookRef.current) return;
    syncingWebhookRef.current = true;
    setSyncingWebhook(true);
    setWebhookMessage('');
    setWebhookError('');
    setWebhookProgress({ done: 0, total: 0, batch: 0, batches: 0 });

    let updated = 0;
    let notFound = 0;
    let errors = 0;
    const errorDetails = [];

    try {
      // Lấy lại tập hiện tại ngay khi bấm, không dùng danh sách có thể đã cũ
      // trên màn hình. fetchUnpackedReasonState đã lọc đúng đơn in hôm nay,
      // trạng thái chưa qua đóng gói và loại đơn hủy.
      const before = await fetchUnpackedReasonState();
      setState(before);
      setError('');
      const orderIds = before.orders.map((order) => String(order.id));
      const batches = chunkUnpackedOrderIds(orderIds);
      const total = batches.reduce((sum, batch) => sum + batch.length, 0);

      if (total === 0) {
        setWebhookProgress({ done: 0, total: 0, batch: 0, batches: 0 });
        setWebhookMessage('Hiện không có đơn chưa đóng gói để cập nhật webhook.');
        return;
      }

      let done = 0;
      setWebhookProgress({ done, total, batch: 0, batches: batches.length });
      // Gửi các lô tuần tự để tổng số luồng không vượt 8 luồng trong Edge.
      for (let index = 0; index < batches.length; index += 1) {
        const batch = batches[index];
        setWebhookProgress({ done, total, batch: index + 1, batches: batches.length });
        try {
          const { data, error: syncError } = await supabase.functions.invoke('sync-orders-by-ids', {
            body: { orderIds: batch },
          });
          if (syncError) throw new Error(await invokeErrorMessage(syncError, 'Không gọi được cập nhật webhook.'));
          if (!data || data.success === false) throw new Error(data?.error || 'Cập nhật webhook trả về lỗi không rõ.');

          updated += Number(data.updated) || 0;
          notFound += Array.isArray(data.notFound) ? data.notFound.length : 0;
          const batchErrors = Array.isArray(data.errors) ? data.errors : [];
          errors += batchErrors.length;
          batchErrors.slice(0, 3).forEach((item) => {
            errorDetails.push(`${item.orderId || 'Đơn'}: ${item.message || 'lỗi không rõ'}`);
          });
        } catch (err) {
          errors += batch.length;
          errorDetails.push(err.message || 'Không cập nhật được một lô đơn.');
        } finally {
          done += batch.length;
          setWebhookProgress({ done, total, batch: index + 1, batches: batches.length });
        }
      }

      let remaining = null;
      try {
        const after = await fetchUnpackedReasonState();
        setState(after);
        setError('');
        remaining = after.orders.length;
      } catch (err) {
        errorDetails.push(`Đã gửi cập nhật nhưng chưa tải lại được danh sách: ${err.message || 'lỗi không rõ'}`);
      }

      if (remaining === null) {
        setWebhookMessage(`Đã cập nhật webhook ${updated}/${total} đơn.`);
      } else {
        setWebhookMessage(formatUnpackedWebhookSyncMessage({ total, updated, remaining, errors, notFound }));
      }
      if (errorDetails.length) setWebhookError(errorDetails.slice(0, 3).join(' · '));
    } catch (err) {
      setWebhookError(err.message || 'Không cập nhật được webhook cho đơn chưa đóng gói.');
    } finally {
      syncingWebhookRef.current = false;
      setSyncingWebhook(false);
    }
  };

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
    <div className="space-y-2 pb-3 min-w-0">
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-2.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-baseline gap-1.5 min-w-0">
            <span className="font-bold text-sm text-slate-900 flex items-center gap-1.5 shrink-0"><ClipboardList size={15} /> Lý do trả về</span>
            <span className="text-[11px] text-slate-500 truncate">Đơn in hôm nay chưa đóng gói</span>
          </div>
          <button onClick={() => load()} disabled={loading || syncingWebhook} className="h-9 w-9 shrink-0 grid place-items-center rounded-lg bg-slate-100 text-slate-700 disabled:opacity-50" aria-label="Làm mới">
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <div className="text-[15px] leading-5 font-extrabold text-slate-900">Đã điền {breakdown.filled}/{breakdown.total} đơn</div>
          <div className={`text-xs font-bold shrink-0 ${breakdown.unfilled ? 'text-red-600' : 'text-green-600'}`}>Chưa điền: {breakdown.unfilled}</div>
        </div>
        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
          <div className="h-full bg-green-500 transition-all" style={{ width: `${breakdown.total ? (breakdown.filled / breakdown.total) * 100 : 100}%` }} />
        </div>
        {canSyncWebhook && (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={updateWebhook}
              disabled={loading || syncingWebhook}
              className="w-full h-10 rounded-lg bg-emerald-600 px-3 text-[13px] font-bold text-white shadow-sm disabled:opacity-60 flex items-center justify-center gap-1.5 min-w-0"
            >
              <RefreshCw size={15} className={`shrink-0 ${syncingWebhook ? 'animate-spin' : ''}`} />
              <span className="truncate">
                {syncingWebhook
                  ? `Đang cập nhật webhook ${webhookProgress?.done || 0}/${webhookProgress?.total || 0} đơn${webhookProgress?.batches ? ` · lô ${webhookProgress.batch}/${webhookProgress.batches}` : ''}`
                  : `Cập nhật webhook${breakdown.total ? ` (${breakdown.total} đơn)` : ''}`}
              </span>
            </button>
            {syncingWebhook && webhookProgress?.total > 0 && (
              <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden" aria-label="Tiến độ cập nhật webhook">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.min(100, (webhookProgress.done / webhookProgress.total) * 100)}%` }}
                />
              </div>
            )}
            {webhookMessage && (
              <div className={`rounded-lg border text-[11px] leading-4 px-2 py-1.5 [overflow-wrap:anywhere] ${webhookError ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-green-50 border-green-200 text-green-800'}`}>
                {webhookMessage}
              </div>
            )}
            {webhookError && (
              <div className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-[11px] leading-4 px-2 py-1.5 flex gap-1.5">
                <AlertTriangle size={14} className="shrink-0 mt-px" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{webhookError}</span>
              </div>
            )}
          </div>
        )}
        {(error || state.reasonError) && (
          <div className="rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] leading-4 px-2 py-1.5 flex gap-1.5">
            <AlertTriangle size={14} className="shrink-0 mt-px" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{error || `Chưa đọc được lý do đã lưu: ${state.reasonError}. Có thể migration chưa chạy.`}</span>
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-2 space-y-2 sticky top-2 z-10">
        <div className="grid grid-cols-3 gap-1.5">
          {[['unfilled', 'Chưa điền', breakdown.unfilled], ['filled', 'Đã điền', breakdown.filled], ['all', 'Tất cả', breakdown.total]].map(([id, label, count]) => (
            <button key={id} onClick={() => { setFilter(id); setVisible(50); }}
              className={`min-h-11 min-w-0 rounded-lg px-0.5 py-1 text-[11px] leading-tight font-bold flex flex-col items-center justify-center gap-0.5 ${filter === id ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>
              <span className="max-w-full truncate">{label}</span>
              <span className="tabular-nums">({count})</span>
            </button>
          ))}
        </div>
        <label className="flex items-center gap-1.5 h-10 rounded-lg border border-slate-200 px-2.5">
          <Search size={15} className="text-slate-400 shrink-0" />
          <input value={query} onChange={(e) => { setQuery(e.target.value); setVisible(50); }}
            placeholder="Tìm mã đơn / vận đơn / sản phẩm" className="w-full min-w-0 outline-none text-[13px]" />
        </label>
      </div>

      {loading && state.orders.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-4 text-center text-[13px] text-slate-500">Đang tải danh sách...</div>
      ) : shown.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-4 text-center text-[13px] text-slate-500">
          {breakdown.total === 0 ? 'Hiện không có đơn chưa đóng gói cần trả về.' : 'Không có đơn khớp bộ lọc.'}
        </div>
      ) : shown.slice(0, visible).map((order) => {
        const id = String(order.id);
        const saved = breakdown.byOrder.get(id);
        const selected = drafts[id] || saved?.reason_code || '';
        const carrierLine = [order.carrier_code, order.ecom_order_id && order.ecom_order_id !== order.id ? `Mã sàn ${order.ecom_order_id}` : ''].filter(Boolean).join(' · ') || 'Chưa có mã vận đơn';
        const savedLine = saved && !drafts[id]
          ? `Đã điền: ${reasonLabel(saved.reason_code, state.catalog, saved.reason_label_snapshot)}${saved.filled_by_name || saved.filled_by_email ? ` · ${saved.filled_by_name || saved.filled_by_email}` : ''}${saved.updated_at ? ` · ${fmtTime(saved.updated_at)}` : ''}`
          : '';
        return (
          <article key={id} className="bg-white rounded-xl border border-slate-200 shadow-sm p-2.5 space-y-2 min-w-0">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2">
              <div className="text-[15px] leading-5 font-extrabold text-slate-900 [overflow-wrap:anywhere]">{order.id}</div>
              <div className="text-[11px] leading-4 font-bold text-slate-700 text-right">{channelNames[String(order.sale_channel)] || `Kênh ${order.sale_channel}`}</div>
              <div title={carrierLine} className="text-[11px] leading-4 text-slate-500 [overflow-wrap:anywhere]">{carrierLine}</div>
              <div className="text-[11px] leading-4 text-slate-500 text-right whitespace-nowrap">{statusName(order.status)} · In {fmtTime(order.printed_at)}</div>
            </div>
            <div className="rounded-lg bg-slate-50 px-2 py-1.5 space-y-0.5">
              {(order.order_products || []).length ? order.order_products.map((product, i) => {
                const line = productLine(product);
                return (
                  <div key={`${product.product_code}-${i}`} title={line.title} className="flex items-baseline gap-2 min-w-0 text-[13px] leading-5 text-slate-800">
                    <span className="flex-1 min-w-0 truncate">
                      {line.label}
                      {line.sku ? <span className="text-[10px] text-slate-400"> · {line.sku}</span> : null}
                    </span>
                    <strong className="shrink-0 text-xs">x{product.quantity || 1}</strong>
                  </div>
                );
              }) : <div className="text-[13px] leading-5 text-slate-500">Chưa có dữ liệu sản phẩm.</div>}
            </div>
            <div className="relative">
              <select
                aria-label={`Lý do trả về đơn ${order.id}`}
                value={selected}
                disabled={saving[id]}
                onChange={(e) => { if (e.target.value) save(order, e.target.value); }}
                className={`w-full h-[42px] appearance-none rounded-lg border px-2.5 pr-8 text-[13px] font-bold outline-none disabled:opacity-60 ${selected ? 'bg-green-50 border-green-300 text-green-800' : 'bg-white border-slate-300 text-slate-700'}`}
              >
                <option value="" className="text-[13px]">Chọn lý do</option>
                {(state.catalog || UNPACKED_REASONS).filter((reason) => reason.is_active !== false || reason.code === selected).map((reason) => (
                  <option key={reason.code} value={reason.code} className="text-[13px]">{reason.label}</option>
                ))}
              </select>
              <ChevronDown size={15} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
            </div>
            {saving[id] && <div className="text-[11px] leading-4 text-slate-500 truncate">Đang lưu {reasonLabel(selected, state.catalog)}...</div>}
            {saveErrors[id] && (
              <div className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-[11px] leading-4 px-2 py-1.5 flex items-center justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">Chưa lưu được: {saveErrors[id]}</span>
                <button onClick={() => save(order, selected)} className="font-black shrink-0 min-h-8 px-1">Thử lại</button>
              </div>
            )}
            {savedLine && (
              <div title={savedLine} className="text-[11px] leading-4 text-slate-500 truncate">{savedLine}</div>
            )}
          </article>
        );
      })}
      {shown.length > visible && (
        <button onClick={() => setVisible((v) => v + 50)} className="w-full h-10 bg-white border border-slate-200 rounded-xl text-[13px] font-bold text-slate-700">
          Hiện thêm ({shown.length - visible} đơn)
        </button>
      )}
    </div>
  );
}
