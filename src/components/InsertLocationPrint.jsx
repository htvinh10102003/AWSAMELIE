import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { createNhanhPrintLinks } from '../lib/nhanhPrintLabel';
import LocationOverlayControls from './LocationOverlayControls';
import { XCircle, RefreshCw, Printer, MapPin, Move } from 'lucide-react';
import {
  DEFAULT_LOCATION_OVERLAY_CONFIG,
  LOCATION_OVERLAY_CONFIG_KEY,
  formatLocationOverlayLine,
  locationOverlaySurfaceForChannel,
  normalizeLocationOverlayConfig,
  resolveLocationOverlayLayout,
} from '../lib/locationOverlay';
import {
  decodeEcomLabelManifestHeader,
  formatEcomLabelManifestFailures,
  manifestMatchesActualPageCount,
} from '../lib/ecomLabelManifest';

// Popup preview chèn vị trí dùng chung cho:
// - Bill Nhanh A6: tải PDF bill thật qua printlabel (locationPreview,
//   Edge chỉ gắn cảnh báo khách nếu có, chưa chèn vị trí).
// - Mã đơn sàn: tải hết nhãn PDF sàn rồi gộp.
// Người dùng kéo khung trên trang thật, chỉnh X/Y/rộng/cỡ chữ rồi mới
// bấm In; overlay chạy một lần tại đây cho cả hai loại, không còn
// đường Edge chèn thẳng bỏ qua preview.

const CHANNEL_NAMES = { bill: 'Bill Nhanh A6', k80: 'Bill K80', '41': 'Lazada', '42': 'Shopee', '48': 'TikTok' };

async function fetchMergedEcomPdf(labelUrls, orderIds) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/nhanh-order-actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify({ action: 'ecomMergeLabels', labelUrls, orderIds: orderIds?.length === labelUrls.length ? orderIds : undefined }),
  });
  if (!res.ok) {
    let msg = 'Không gộp được nhãn PDF.';
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch { /* giữ mặc định */ }
    throw new Error(msg);
  }
  const manifest = decodeEcomLabelManifestHeader(
    res.headers.get('X-Print-Page-Manifest'),
    orderIds,
  );
  if (manifest.failures.length) {
    throw new Error(`Chưa in vì có nhãn lỗi: ${formatEcomLabelManifestFailures(manifest)}`);
  }
  return { buffer: await res.arrayBuffer(), manifest };
}

async function mergePdfChunks(chunks) {
  // chunks: [{ url, orderIds, pages }] — bill một đơn có thể tràn trang
  // phụ. Edge trả manifest từng trang thuộc đơn nào (trang đầu mới
  // chèn vị trí); thiếu manifest thì chỉ nhận khi trang = số đơn.
  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();
  const orderIds = [];
  const sourcePages = [];
  for (const chunk of chunks) {
    const res = await fetch(chunk.url);
    if (!res.ok) throw new Error('Không tải được PDF bill Nhanh để xem trước.');
    const doc = await PDFDocument.load(await res.arrayBuffer());
    const chunkPages = Array.isArray(chunk.pages) && chunk.pages.length
      ? chunk.pages.map((page) => ({
        orderId: String(page.orderId),
        firstPage: page.firstPage !== false,
      }))
      : chunk.orderIds.map((orderId) => ({ orderId: String(orderId), firstPage: true }));
    if (doc.getPageCount() !== chunkPages.length) {
      throw new Error(`Không map được trang PDF bill Nhanh (${doc.getPageCount()} trang/${chunk.orderIds.length} đơn) nên dừng để tránh chèn nhầm đơn.`);
    }
    const pages = await merged.copyPages(doc, doc.getPageIndices());
    pages.forEach((page) => merged.addPage(page));
    sourcePages.push(...chunkPages);
    chunk.orderIds.forEach((orderId) => {
      if (!orderIds.includes(String(orderId))) orderIds.push(String(orderId));
    });
  }
  return { buffer: await merged.save(), orderIds, sourcePages };
}

export default function InsertLocationPrint({
  mode = 'ecom',
  results = [],
  billOrderIds = [],
  billSize = 'A6',
  autoPrint = false,
  autoPrintTab = null,
  onClose,
  onPrinted,
  canEditConfig = false,
}) {
  const isBill = mode === 'bill';
  const isK80 = isBill && String(billSize).toUpperCase() === 'K80';
  const billSurface = isK80 ? 'k80' : 'bill';
  const [loading, setLoading] = useState(true);
  const [loadingText, setLoadingText] = useState(isBill ? 'Đang tải bill Nhanh...' : 'Đang tải nhãn sàn...');
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [sourceOrderIds, setSourceOrderIds] = useState([]);
  const [sourcePages, setSourcePages] = useState([]);
  const [ordersById, setOrdersById] = useState({});
  const [channels, setChannels] = useState([]);
  const [activeChannel, setActiveChannel] = useState('');
  const [overlayConfig, setOverlayConfig] = useState(() => normalizeLocationOverlayConfig(null));
  const [configMsg, setConfigMsg] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [preview, setPreview] = useState(null); // { img, width, height }
  const [previewLoading, setPreviewLoading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const sourceBufferRef = useRef(null);
  const sourceManifestRef = useRef(null);
  const previewCacheRef = useRef({});
  const previewWrapRef = useRef(null);
  const dragRef = useRef(null);
  const autoPrintStartedRef = useRef(false);
  const autoPrintTabRef = useRef(autoPrintTab);

  const requestedIds = useMemo(
    () => (isBill ? billOrderIds.map(String) : results.map((r) => String(r.orderId))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // 1) Tải hết PDF nguồn + sản phẩm/vị trí + cấu hình khung.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let orderIds = requestedIds;
        if (isBill) {
          setLoadingText(isK80 ? 'Đang tải bill Nhanh K80...' : 'Đang tải bill Nhanh A6...');
          const result = await createNhanhPrintLinks(requestedIds, isK80 ? 'K80' : 'A6', isK80
            ? { type: 'k80', locationPreview: true }
            : { type: 'order', paper: 'a6', locationPreview: true });
          const chunks = result.printChunks?.length
            ? result.printChunks
            : result.printUrls.map((url) => ({ url, orderIds: result.orderIds }));
          const merged = await mergePdfChunks(chunks);
          sourceBufferRef.current = merged.buffer;
          orderIds = merged.orderIds.map(String);
          if (!cancelled) setSourcePages(merged.sourcePages);
          if (!cancelled && result.failed?.length) {
            setWarning(`${result.failed.length} đơn không tải được bill: ${result.failed.map((f) => f.orderId).join(', ')}`);
          }
        } else {
          setLoadingText('Đang tải hết nhãn sàn...');
          const merged = await fetchMergedEcomPdf(
            results.map((r) => r.labelUrl),
            results.map((r) => r.orderId),
          );
          sourceBufferRef.current = merged.buffer;
          sourceManifestRef.current = merged.manifest;
          orderIds = merged.manifest.orderIds.map(String);
          if (!cancelled) {
            setSourcePages(merged.manifest.pages);
            if (merged.manifest.totalPages > merged.manifest.orderIds.length) {
              setWarning(`PDF có ${merged.manifest.totalPages} trang cho ${merged.manifest.orderIds.length} đơn; khung vị trí chỉ chèn trang đầu từng đơn, trang phụ giữ nguyên.`);
            }
          }
        }
        if (cancelled) return;
        setSourceOrderIds(orderIds);

        setLoadingText('Đang tải sản phẩm và vị trí kệ...');
        const rows = [];
        for (let i = 0; i < orderIds.length; i += 200) {
          const { data, error: qErr } = await supabase.from('orders')
            .select('id, sale_channel, order_products (product_id, product_code, product_name, quantity)')
            .in('id', orderIds.slice(i, i + 200));
          if (qErr) throw qErr;
          rows.push(...(data || []));
        }
        const products = rows.flatMap((o) => o.order_products || []);
        const productIds = [...new Set(products.map((p) => String(p.product_id || '')).filter(Boolean))];
        const productCodes = [...new Set(products.map((p) => String(p.product_code || '')).filter(Boolean))];
        const productNames = [...new Set(products.map((p) => String(p.product_name || '')).filter(Boolean))];
        const locByProduct = {};
        const locByCode = {};
        const locByName = {};
        const addLoc = (map, key, loc) => {
          const clean = String(loc || '').trim();
          if (!key || !clean) return;
          map[key] = [...new Set([...(map[key] || []), clean])];
        };
        const loadLocations = async (column, values, map) => {
          for (let i = 0; i < values.length; i += 500) {
            const { data, error: qErr } = await supabase.from('product_inventories')
              .select(`${column}, location_code`)
              .in(column, values.slice(i, i + 500));
            if (qErr) throw qErr;
            (data || []).forEach((r) => addLoc(map, String(r[column]), r.location_code));
          }
        };
        await loadLocations('product_id', productIds, locByProduct);
        await loadLocations('product_code', productCodes, locByCode);
        await loadLocations('product_name', productNames, locByName);
        const { data: cfgRow } = await supabase.from('system_configs')
          .select('value').eq('key', LOCATION_OVERLAY_CONFIG_KEY).maybeSingle();
        if (cancelled) return;
        setOverlayConfig(normalizeLocationOverlayConfig(cfgRow?.value));
        const byId = {};
        rows.forEach((o) => {
          byId[String(o.id)] = {
            channel: isBill ? billSurface : String(o.sale_channel || ''),
            lines: (o.order_products || []).map((p) => ({
              name: p.product_name || p.product_code || '',
              quantity: p.quantity || 1,
              location: (locByProduct[String(p.product_id)]
                || locByCode[String(p.product_code)]
                || locByName[String(p.product_name)]
                || []).join(', '),
            })),
          };
        });
        setOrdersById(byId);
        const chans = isBill
          ? [billSurface]
          : [...new Set(orderIds.map((id) => byId[id]?.channel).filter(Boolean))];
        setChannels(chans);
        setActiveChannel(chans[0] || '');
      } catch (e) {
        if (!cancelled) setError(e.message || 'Không tải được dữ liệu để xem trước.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 2) Render trang đầu tiên của kênh/loại đang chọn từ PDF đã tải.
  useEffect(() => {
    if (!activeChannel || !sourceBufferRef.current || sourceOrderIds.length === 0) return undefined;
    let cancelled = false;
    (async () => {
      if (previewCacheRef.current[activeChannel]) {
        setPreview(previewCacheRef.current[activeChannel]);
        return;
      }
      setPreview(null);
      setPreviewLoading(true);
      try {
        const pageIndex = Math.max(0, sourcePages.findIndex(
          (page) => page.firstPage && ordersById[page.orderId]?.channel === activeChannel,
        ));
        const pdfjsLib = await import('pdfjs-dist');
        pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
        const doc = await pdfjsLib.getDocument({ data: sourceBufferRef.current.slice(0) }).promise;
        const manifestOk = sourceManifestRef.current
          ? manifestMatchesActualPageCount(sourceManifestRef.current, doc.numPages)
          : doc.numPages === sourcePages.length;
        if (!manifestOk) {
          throw new Error(`Số trang PDF (${doc.numPages}) không khớp manifest trang (${sourcePages.length}) nên không chèn để tránh nhầm vị trí sang đơn khác.`);
        }
        const page = await doc.getPage(pageIndex + 1);
        const viewport = page.getViewport({ scale: 1.5 });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
        const pv = {
          img: canvas.toDataURL('image/jpeg', 0.85),
          width: viewport.width / 1.5,
          height: viewport.height / 1.5,
        };
        previewCacheRef.current[activeChannel] = pv;
        if (!cancelled) setPreview(pv);
      } catch (e) {
        if (!cancelled) setError('Không xem trước được: ' + (e.message || e));
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [activeChannel, ordersById, sourceOrderIds, sourcePages]);

  const activeSurface = isBill ? billSurface : locationOverlaySurfaceForChannel(activeChannel);
  const cfg = overlayConfig[activeSurface] || DEFAULT_LOCATION_OVERLAY_CONFIG[activeSurface];
  const updateCfg = (patch) => {
    setConfigMsg('');
    setOverlayConfig((prev) => ({
      ...prev,
      [activeSurface]: { ...prev[activeSurface], ...patch },
    }));
  };
  const handleSaveConfig = async () => {
    if (!canEditConfig || savingConfig) return;
    const normalized = normalizeLocationOverlayConfig(overlayConfig);
    setSavingConfig(true);
    setConfigMsg('');
    const { error: saveErr } = await supabase.from('system_configs')
      .upsert({ key: LOCATION_OVERLAY_CONFIG_KEY, value: JSON.stringify(normalized) }, { onConflict: 'key' });
    if (!saveErr) setOverlayConfig(normalized);
    setConfigMsg(saveErr ? `Lỗi lưu cấu hình: ${saveErr.message}` : 'Đã lưu khung vị trí cho các lần in sau.');
    setSavingConfig(false);
  };

  const pointToPdf = (clientX, clientY) => {
    const rect = previewWrapRef.current?.getBoundingClientRect();
    if (!rect || !preview) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * preview.width,
      y: ((clientY - rect.top) / rect.height) * preview.height,
    };
  };
  const clampCfg = (patch) => {
    if (!preview) return patch;
    const next = { ...cfg, ...patch };
    return {
      ...patch,
      x: Math.round(Math.min(Math.max(0, next.x), Math.max(0, preview.width - 40))),
      yTop: Math.round(Math.min(Math.max(0, next.yTop), Math.max(0, preview.height - 24))),
      width: Math.round(Math.min(Math.max(90, next.width), Math.max(90, preview.width - Math.max(0, next.x) - 4))),
    };
  };
  const handlePreviewClick = (e) => {
    if (dragRef.current?.moved) return;
    const point = pointToPdf(e.clientX, e.clientY);
    if (point) updateCfg(clampCfg({ x: point.x, yTop: point.y }));
  };
  const startDrag = (kind, e) => {
    e.preventDefault();
    e.stopPropagation();
    const point = pointToPdf(e.clientX, e.clientY);
    if (!point) return;
    dragRef.current = {
      kind,
      moved: false,
      startX: point.x,
      startY: point.y,
      orig: { ...cfg },
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const moveDrag = (e) => {
    const drag = dragRef.current;
    if (!drag) return;
    const point = pointToPdf(e.clientX, e.clientY);
    if (!point) return;
    const dx = point.x - drag.startX;
    const dy = point.y - drag.startY;
    if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
    if (drag.kind === 'move') {
      updateCfg(clampCfg({ x: drag.orig.x + dx, yTop: drag.orig.yTop + dy }));
    } else {
      updateCfg(clampCfg({ width: drag.orig.width + dx }));
    }
  };
  const endDrag = () => {
    // Giữ moved một nhịp để click nền không nhảy khung sau khi kéo.
    setTimeout(() => { dragRef.current = null; }, 0);
  };

  const sampleLines = (() => {
    const firstId = sourceOrderIds.find((id) => ordersById[id]?.channel === activeChannel);
    const lines = firstId ? (ordersById[firstId]?.lines || []) : [];
    return lines.length > 0 ? lines : [{ name: 'Tên sản phẩm mẫu', quantity: 1, location: 'K-4' }];
  })();

  const handlePrint = async () => {
    if (printing || !sourceBufferRef.current) return;
    const printTab = autoPrintTabRef.current && !autoPrintTabRef.current.closed ? autoPrintTabRef.current : window.open('', '_blank');
    setPrinting(true);
    setError('');
    try {
      const { PDFDocument, rgb } = await import('pdf-lib');
      const fontkit = (await import('@pdf-lib/fontkit')).default;
      const doc = await PDFDocument.load(sourceBufferRef.current.slice(0));
      doc.registerFontkit(fontkit);
      const fontBytes = await (await fetch('/Roboto-Bold.ttf')).arrayBuffer();
      const font = await doc.embedFont(fontBytes);
      const pages = doc.getPages();
      const manifestOk = sourceManifestRef.current
        ? manifestMatchesActualPageCount(sourceManifestRef.current, pages.length)
        : pages.length === sourcePages.length;
      if (!manifestOk) {
        throw new Error(`Số trang PDF (${pages.length}) không khớp manifest trang (${sourcePages.length}) nên không chèn để tránh nhầm vị trí sang đơn khác.`);
      }
      pages.forEach((page, i) => {
        if (!sourcePages[i]?.firstPage) return;
        const info = ordersById[sourcePages[i].orderId];
        if (!info || info.lines.length === 0) return;
        const surface = isBill ? billSurface : locationOverlaySurfaceForChannel(info.channel);
        const layout = resolveLocationOverlayLayout({
          config: overlayConfig,
          surface,
          pageWidth: page.getWidth(),
          pageHeight: page.getHeight(),
          lines: info.lines,
          measure: (text, size) => font.widthOfTextAtSize(text, size),
        });
        page.drawRectangle({
          x: layout.x, y: page.getHeight() - layout.yTop - layout.boxHeight,
          width: layout.width, height: layout.boxHeight,
          color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: 0.7,
        });
        let textY = page.getHeight() - layout.yTop - layout.padding - layout.fontSize;
        layout.lines.forEach((line) => {
          page.drawText(line, { x: layout.x + layout.padding, y: textY, size: layout.fontSize, font, color: rgb(0, 0, 0) });
          textY -= layout.lineHeight;
        });
      });
      const bytes = await doc.save();
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      if (printTab) {
        printTab.location.href = url;
        setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = isBill ? `bill-nhanh-${isK80 ? 'k80' : 'a6'}-chen-vi-tri.pdf` : 'phieu-gui-chen-vi-tri.pdf';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      onPrinted?.(sourceOrderIds);
      onClose();
    } catch (e) {
      if (printTab) { try { printTab.close(); } catch { /* bỏ qua */ } }
      setError(e.message || 'In chèn vị trí thất bại.');
    } finally {
      setPrinting(false);
    }
  };

  // In ngay sau gửi đơn: nguồn PDF đã qua Edge (cảnh báo/ghi chú/khổ
  // giấy), khung vị trí lấy đúng cấu hình đã lưu rồi tự mở bản in,
  // không bắt người dùng kéo/chỉnh lại trong popup preview.
  useEffect(() => {
    if (!autoPrint || loading || printing || autoPrintStartedRef.current) return;
    if (error) {
      autoPrintStartedRef.current = true;
      if (autoPrintTabRef.current && !autoPrintTabRef.current.closed) {
        try { autoPrintTabRef.current.close(); } catch { /* bỏ qua */ }
      }
      return;
    }
    if (!sourceBufferRef.current || sourceOrderIds.length === 0 || channels.length === 0) return;
    autoPrintStartedRef.current = true;
    handlePrint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPrint, loading, error, sourceOrderIds, channels]);

  const boxLeftPct = preview ? (cfg.x / preview.width) * 100 : 0;
  const boxTopPct = preview ? (cfg.yTop / preview.height) * 100 : 0;
  const boxWidthPct = preview ? (cfg.width / preview.width) * 100 : 0;
  const totalCount = sourceOrderIds.length || requestedIds.length;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 bg-slate-900 flex justify-between items-center">
          <h3 className="font-bold text-white flex items-center gap-2">
            <MapPin size={18} /> {isBill ? `Bill Nhanh ${isK80 ? 'K80' : 'A6'} có vị trí` : 'Mã đơn sàn có vị trí'} ({totalCount} đơn)
          </h3>
          <button onClick={onClose} className="text-slate-300 hover:text-white"><XCircle size={20} /></button>
        </div>
        <div className="p-5 overflow-y-auto space-y-3">
          {loading && <p className="text-sm text-slate-600 flex items-center gap-2"><RefreshCw size={15} className="animate-spin" /> {loadingText}</p>}
          {warning && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{warning}</p>}
          {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
          {!loading && channels.length > 0 && (
            <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_280px] gap-5 items-start">
              <div className="space-y-3 min-w-0">
                <div className="flex flex-wrap gap-2">
                  {channels.map((c) => (
                    <button key={c} onClick={() => setActiveChannel(c)} className={`px-3 py-1.5 rounded-full text-sm font-bold border ${activeChannel === c ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-300 text-slate-700'}`}>
                      {CHANNEL_NAMES[c] || `Kênh ${c}`}
                    </button>
                  ))}
                </div>
                <div
                  ref={previewWrapRef}
                  className="relative border border-slate-300 rounded-xl overflow-hidden bg-slate-100 min-h-[240px] cursor-crosshair touch-none select-none"
                  style={{ containerType: 'inline-size' }}
                  onClick={handlePreviewClick}
                >
                  {previewLoading && <p className="absolute inset-0 flex items-center justify-center text-sm text-slate-600 gap-2"><RefreshCw size={15} className="animate-spin" /> Đang dựng trang xem trước...</p>}
                  {preview && (
                    <>
                      <img src={preview.img} alt="Trang in xem trước" className="w-full block select-none" draggable={false} />
                      <div
                        role="button"
                        aria-label="Kéo khung vị trí"
                        title="Kéo để đặt khung vị trí"
                        className="absolute bg-white border-2 border-emerald-600 rounded px-1.5 py-1 shadow cursor-move touch-none"
                        style={{ left: `${boxLeftPct}%`, top: `${boxTopPct}%`, width: `${boxWidthPct}%` }}
                        onPointerDown={(e) => startDrag('move', e)}
                        onPointerMove={moveDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <Move size={12} className="absolute -top-2 -left-2 bg-emerald-600 text-white rounded-full p-0.5" />
                        {sampleLines.map((l, i) => (
                          <p key={i} className="font-bold text-slate-900 leading-[1.22] pointer-events-none" style={{ fontSize: `${(cfg.fontSize / preview.width) * 100}cqw` }}>
                            {formatLocationOverlayLine(l)}
                          </p>
                        ))}
                        <span
                          aria-hidden="true"
                          title="Kéo để đổi chiều rộng khung"
                          className="absolute -bottom-1.5 -right-1.5 h-3.5 w-3.5 rounded-full bg-emerald-600 border-2 border-white shadow cursor-ew-resize touch-none"
                          onPointerDown={(e) => startDrag('resize', e)}
                          onPointerMove={moveDrag}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                        />
                      </div>
                    </>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  Kéo khung đến vị trí muốn in, kéo chấm góc phải để đổi chiều rộng, hoặc bấm vào trang để đặt khung.
                  Khung áp dụng cho mọi trang cùng loại; sản phẩm chưa gán kệ hiện “Chưa có vị trí”.
                </p>
              </div>
              <LocationOverlayControls
                cfg={cfg}
                onChange={updateCfg}
                onReset={() => updateCfg({ ...DEFAULT_LOCATION_OVERLAY_CONFIG[activeSurface] })}
                canSave={canEditConfig}
                onSave={handleSaveConfig}
                saving={savingConfig}
                message={configMsg}
              />
            </div>
          )}
        </div>
        <div className="px-5 py-4 border-t border-slate-200 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg hover:bg-slate-50">Hủy</button>
          <button onClick={handlePrint} disabled={loading || printing || !preview || channels.length === 0} className="px-4 py-2 bg-emerald-600 text-white text-sm font-bold rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2">
            {printing ? <RefreshCw size={15} className="animate-spin" /> : <Printer size={15} />} In chèn vị trí
          </button>
        </div>
      </div>
    </div>
  );
}
