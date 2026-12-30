import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, PackageX, X } from 'lucide-react';
import { appConfirm, appToast } from './AppDialog';
import {
  RETURN_CHANNELS, SUGGEST_TYPES, buildBulkLostTickLines, bulkLostResultState,
  depotLabel, parseBulkLostIds, returnOrderBlockReason,
} from '../lib/returnWebLogic';

const STATE_LABEL = {
  ready: 'Sẵn sàng', blocked: 'Bị chặn', waiting: 'Chờ chạy',
  inspecting: 'Đang đối chiếu Nhanh', ticking: 'Đang tick mất',
  ticked: 'Đã tick mất', failed: 'Lỗi', unknown: 'Chưa rõ kết quả',
  stopped: 'Chưa chạy',
};

export default function BulkLostTick({
  edgeCall, edgeCallWithExtensionJob, canProcess, deviceReady, compact, refreshJobs,
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [rows, setRows] = useState([]);
  const [previewing, setPreviewing] = useState(false);
  const [running, setRunning] = useState(false);
  const stopRef = useRef(false);
  const parsed = useMemo(() => parseBulkLostIds(text), [text]);
  const eligible = rows.filter((row) => row.eligible && row.state === 'ready');
  const done = rows.filter((row) => row.state === 'ticked').length;
  const attention = rows.filter((row) => ['blocked', 'failed', 'unknown'].includes(row.state)).length;

  const patchRow = (index, patch) => setRows((prev) => prev.map((row) => (
    row.index === index ? { ...row, ...patch } : row
  )));

  const preview = async () => {
    if (!parsed.rows.length || previewing || running) return;
    if (parsed.truncated) {
      appToast(`Mỗi lần tối đa ${parsed.max} ID. Danh sách đang có ${parsed.total} ID.`, 'error');
      return;
    }
    setPreviewing(true);
    setRows([]);
    const res = await edgeCall('bulkLostPreview', {
      ecomOrderIds: parsed.rows.map((row) => row.ecomOrderId),
    });
    setPreviewing(false);
    if (!res.ok) {
      appToast(res.error || 'Không đối chiếu được danh sách.', 'error');
      return;
    }
    setRows((res.rows || []).map((row) => ({
      ...row,
      state: row.eligible ? 'ready' : 'blocked',
      message: row.reasons?.join(' · ') || '',
    })));
  };

  const run = async () => {
    if (!eligible.length || running) return;
    if (!deviceReady) {
      appToast('PC chính chủ chưa sẵn sàng. Mở Chrome, bật extension và đăng nhập Nhanh rồi chạy lại.', 'error');
      return;
    }
    const totalQuantity = eligible.reduce((sum, row) => sum + Number(row.totalQuantity || 0), 0);
    const ok = await appConfirm(
      `Tick mất toàn bộ ${eligible.length} đơn · ${totalQuantity} sản phẩm?\nSL nhận 0 · SL mất = SL Xuất · Đang khiếu nại · không vào biên bản.\nChạy tuần tự từng đơn qua PC chính chủ.`,
      { title: 'Xác nhận tick mất hàng loạt', confirmLabel: 'Tick mất hàng loạt', cancelLabel: 'Hủy' },
    );
    if (!ok) return;
    stopRef.current = false;
    setRunning(true);
    let ticked = 0;
    let failed = 0;
    let blocked = 0;
    let unknown = false;
    for (const row of eligible) {
      if (stopRef.current) {
        patchRow(row.index, { state: 'stopped', message: 'Đã dừng trước đơn này, chưa tick.' });
        continue;
      }
      patchRow(row.index, { state: 'inspecting', message: 'Đang tra cứu + kiểm tra lịch sử hoàn trên Nhanh...' });
      const inspect = await edgeCallWithExtensionJob('inspectOrder', {
        appId: row.appId,
        suggestType: SUGGEST_TYPES.tracking,
        keyword: row.carrierCode,
        originalOrderId: row.originalOrderId,
        scannedCode: row.ecomOrderId,
        scanKind: 'bulk_lost_ecom',
        returnId: row.returnId || undefined,
      });
      if (!inspect.ok || inspect.amendment || inspect.alreadyTicked) {
        const state = inspect.amendment || inspect.alreadyTicked ? 'blocked' : bulkLostResultState(inspect);
        patchRow(row.index, {
          state,
          message: inspect.amendment
            ? 'Đơn đã tick một phần trước đó. Không tick mất chồng; xử lý bằng luồng tick bổ sung.'
            : inspect.error || 'Không đối chiếu được trên Nhanh, chưa tick.',
        });
        if (state === 'unknown') { unknown = true; break; }
        if (state === 'blocked') blocked += 1; else failed += 1;
        continue;
      }
      const statusBlock = returnOrderBlockReason(inspect.order?.status);
      if (Number(inspect.order?.id) !== Number(row.originalOrderId) || statusBlock) {
        patchRow(row.index, {
          state: 'blocked',
          message: statusBlock
            ? (statusBlock.code === 'order_cancelled' ? 'Đơn đã hủy trên Nhanh, đã chặn.' : 'Đơn đã hoàn trên Nhanh, không tick chồng.')
            : 'Lookup Nhanh trả đơn khác ID đã đối chiếu, đã chặn.',
        });
        blocked += 1;
        continue;
      }
      const built = buildBulkLostTickLines(inspect.order?.products || []);
      const lookupQuantity = built.totalQuantity;
      if (!built.ok || lookupQuantity !== Number(row.totalQuantity)) {
        patchRow(row.index, {
          state: 'blocked',
          message: `SL Xuất Nhanh (${lookupQuantity}) không khớp preview WMS (${row.totalQuantity}). Đối chiếu lại trước khi tick.`,
        });
        blocked += 1;
        continue;
      }
      patchRow(row.index, { state: 'ticking', message: 'Đang tick mất toàn bộ trên Nhanh...' });
      const res = await edgeCallWithExtensionJob('tick', {
        originalOrderId: row.originalOrderId,
        returnId: row.returnId || undefined,
        channel: row.channel,
        scannedCode: row.ecomOrderId,
        scanKind: 'bulk_lost_ecom',
        lines: built.lines,
        noHandoverAck: true,
      });
      const state = bulkLostResultState(res);
      patchRow(row.index, {
        state,
        jobId: res.job?.id || res.jobId || null,
        message: state === 'ticked'
          ? `Đơn tick mất hàng${res.job?.nhanhReturnOrderId ? ` · mã Nhanh ${res.job.nhanhReturnOrderId}` : ''}`
          : res.error || (state === 'unknown'
            ? 'Chưa rõ kết quả. Đã dừng hàng loạt, kiểm tra lịch sử Nhanh trước khi xử lý tiếp.'
            : 'Tick mất thất bại, chưa ghi nhận thành công.'),
      });
      if (state === 'ticked') ticked += 1;
      else if (state === 'blocked') blocked += 1;
      else if (state === 'unknown') { unknown = true; break; }
      else failed += 1;
      refreshJobs?.();
    }
    setRunning(false);
    refreshJobs?.();
    appToast(
      unknown
        ? `Đã dừng vì một đơn chưa rõ kết quả. Đã tick mất ${ticked} đơn; kiểm tra lịch sử Nhanh trước khi chạy tiếp.`
        : `Tick mất hàng loạt xong: ${ticked} thành công · ${blocked} bị chặn · ${failed} lỗi.`,
      unknown || failed ? 'error' : 'success',
    );
  };

  return (
    <>
      <button
        type="button"
        disabled={!canProcess}
        title={canProcess ? '' : 'Không có quyền vào trang Xử lý đơn hoàn'}
        onClick={() => setOpen(true)}
        className="w-full flex items-center gap-2 bg-white rounded-2xl border border-slate-200 shadow-sm px-3 py-3 text-left disabled:opacity-50"
      >
        <PackageX size={20} className="text-red-600 shrink-0" />
        <span className="min-w-0">
          <span className="block font-extrabold text-slate-900">Tick mất hàng loạt</span>
          <span className="block text-xs font-semibold text-slate-500">Dán ID đơn gốc trên sàn, đối chiếu rồi tự tick mất toàn bộ</span>
        </span>
        <span className="ml-auto px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm font-bold shrink-0">Mở tool</span>
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 p-3 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Tick mất hàng loạt">
          <div className="w-full max-w-4xl bg-white rounded-2xl shadow-xl p-4 space-y-3 my-auto">
            <div className="flex items-center gap-2">
              <PackageX size={22} className="text-red-600" />
              <div>
                <div className="font-extrabold text-lg text-slate-900">Tick mất hàng loạt</div>
                <div className="text-xs font-semibold text-slate-500">ID đơn gốc trên sàn · mỗi dòng một ID · tối đa 200</div>
              </div>
              <button type="button" onClick={() => setOpen(false)} className="ml-auto p-2 rounded-lg hover:bg-slate-100" aria-label="Đóng"><X size={18} /></button>
            </div>
            {!deviceReady && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800">
                PC chính chủ chưa sẵn sàng{compact ? ' (mobile chờ PC của chính bạn)' : ''}. Vẫn đối chiếu được; chạy tick cần Chrome + extension + đăng nhập Nhanh.
              </div>
            )}
            <textarea
              value={text}
              disabled={running}
              onChange={(e) => { setText(e.target.value); setRows([]); }}
              rows={compact ? 6 : 8}
              placeholder={'Dán ID đơn gốc trên sàn, mỗi dòng một ID\nVí dụ:\n588076336059614352\n250101ABCXYZ'}
              className="w-full rounded-xl border-2 border-slate-300 p-3 font-mono text-sm focus:outline-none focus:border-slate-900"
            />
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-bold text-slate-600">{parsed.rows.length} ID{parsed.truncated ? ` / ${parsed.total} (vượt 200)` : ''}</span>
              {rows.length > 0 && <span className="text-sm font-bold text-emerald-700">{eligible.length} sẵn sàng · {done} đã tick · {attention} chặn/lỗi/chưa rõ</span>}
              <button type="button" disabled={!parsed.rows.length || previewing || running} onClick={preview} className="ml-auto px-4 py-2.5 rounded-xl border border-slate-300 font-extrabold disabled:opacity-50">
                {previewing ? 'Đang đối chiếu...' : 'Đối chiếu'}
              </button>
              {running ? (
                <button type="button" onClick={() => { stopRef.current = true; appToast('Sẽ dừng trước đơn tiếp theo. Đơn đang gửi không hủy mù.'); }} className="px-4 py-2.5 rounded-xl bg-amber-600 text-white font-extrabold">
                  Dừng sau đơn này
                </button>
              ) : (
                <button type="button" disabled={!eligible.length || previewing} onClick={run} className="px-4 py-2.5 rounded-xl bg-red-600 text-white font-extrabold disabled:opacity-50">
                  Tick mất {eligible.length || ''} đơn
                </button>
              )}
            </div>
            {rows.length > 0 && (
              <div className="max-h-[46vh] overflow-y-auto space-y-1.5 pr-1">
                {rows.map((row) => (
                  <div key={`${row.index}-${row.ecomOrderId}`} className={`rounded-xl border px-3 py-2 text-sm ${row.state === 'ticked' ? 'border-emerald-200 bg-emerald-50' : ['blocked', 'failed'].includes(row.state) ? 'border-red-200 bg-red-50' : row.state === 'unknown' ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-white'}`}>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      {row.state === 'ticked' ? <CheckCircle2 size={16} className="text-emerald-600" /> : ['blocked', 'failed', 'unknown'].includes(row.state) ? <AlertTriangle size={16} className="text-red-600" /> : ['inspecting', 'ticking'].includes(row.state) ? <Loader2 size={16} className="animate-spin" /> : null}
                      <span className="font-extrabold break-all">{row.ecomOrderId}</span>
                      {row.originalOrderId && <span className="text-slate-600">Nhanh {row.originalOrderId}</span>}
                      {row.channel && <span className="text-slate-600">{RETURN_CHANNELS[row.channel]?.label} · {depotLabel(row.depotId)} · {row.carrierName || row.carrierCode}</span>}
                      <span className="ml-auto text-xs font-extrabold px-2 py-0.5 rounded-full bg-white border border-slate-200">{STATE_LABEL[row.state] || row.state}</span>
                    </div>
                    {row.products?.length > 0 && (
                      <div className="text-xs font-semibold text-slate-600 mt-1">
                        SL Xuất {row.totalQuantity}: {row.products.map((p) => `${p.name || p.productCode} ×${p.quantity}`).join(' · ')}
                      </div>
                    )}
                    {row.message && <div className="text-xs font-semibold mt-1">{row.message}</div>}
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs font-semibold text-slate-500">
              Đơn hạn chế, đã hoàn/hủy, đã tick hoặc có job chưa rõ sẽ bị chặn. Gặp kết quả chưa rõ, tool dừng ngay và không tick lại mù.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
