import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { XCircle, RefreshCw, Printer, MapPin, RotateCcw, Save } from 'lucide-react';
import {
  DEFAULT_LOCATION_OVERLAY_CONFIG,
  LOCATION_OVERLAY_CONFIG_KEY,
  formatLocationOverlayLine,
  locationOverlaySurfaceForChannel,
  normalizeLocationOverlayConfig,
  resolveLocationOverlayLayout,
} from '../lib/locationOverlay';

// In đơn chèn vị trí (quyền orders.print_insert_location): sau khi lấy
// nhãn sàn xong, chèn khung "Tên sản phẩm -- Vị trí" lên từng nhãn.
// Cấu hình vị trí khung lưu chung trong system_configs theo từng sàn.
// PDF nhãn gộp qua edge ecomMergeLabels (giữ thứ
// tự), chèn chữ bằng pdf-lib ngay trên trình duyệt.

const CHANNEL_NAMES = { '41': 'Lazada', '42': 'Shopee', '48': 'TikTok' };

async function fetchMergedPdf(labelUrls, orderIds) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/nhanh-order-actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify({ action: 'ecomMergeLabels', labelUrls, orderIds: orderIds?.length === labelUrls.length ? orderIds : undefined }),
  });
  if (!res.ok) {
    let msg = 'Không gộp được nhãn PDF.';
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch { /* giữ mặc định */ }
    throw new Error(msg);
  }
  return res.arrayBuffer();
}

export default function InsertLocationPrint({ results, onClose, canEditConfig = false }) {
  // results: [{ orderId, labelUrl }] theo đúng thứ tự in.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [ordersById, setOrdersById] = useState({});
  const [channels, setChannels] = useState([]);
  const [activeChannel, setActiveChannel] = useState('');
  const [overlayConfig, setOverlayConfig] = useState(() => normalizeLocationOverlayConfig(null));
  const [configMsg, setConfigMsg] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);
  const [preview, setPreview] = useState(null); // { img, width, height }
  const [previewLoading, setPreviewLoading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const previewCacheRef = useRef({});

  // Tải sản phẩm + vị trí kệ của các đơn trong lô in.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const ids = results.map((r) => String(r.orderId));
        const rows = [];
        for (let i = 0; i < ids.length; i += 200) {
          const { data, error: qErr } = await supabase.from('orders')
            .select('id, sale_channel, order_products (product_id, product_code, product_name, quantity)')
            .in('id', ids.slice(i, i + 200));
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
        if (!cancelled) setOverlayConfig(normalizeLocationOverlayConfig(cfgRow?.value));
        if (cancelled) return;
        const byId = {};
        rows.forEach((o) => {
          byId[String(o.id)] = {
            channel: String(o.sale_channel || ''),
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
        const chans = [...new Set(results.map((r) => byId[String(r.orderId)]?.channel).filter(Boolean))];
        setChannels(chans);
        setActiveChannel(chans[0] || '');
        // Cấu hình đã tải ở trên; không dùng localStorage cũ vì tọa độ
        // cũ có thể đặt hộp đè barcode.
      } catch (e) {
        if (!cancelled) setError(e.message || 'Không tải được dữ liệu sản phẩm.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Xem trước nhãn đầu tiên của sàn đang chọn.
  useEffect(() => {
    if (!activeChannel) return undefined;
    let cancelled = false;
    (async () => {
      if (previewCacheRef.current[activeChannel]) {
        setPreview(previewCacheRef.current[activeChannel]);
        return;
      }
      setPreview(null);
      setPreviewLoading(true);
      try {
        const first = results.find((r) => ordersById[String(r.orderId)]?.channel === activeChannel);
        if (!first) return;
        const buffer = await fetchMergedPdf([first.labelUrl], [first.orderId]);
        const pdfjsLib = await import('pdfjs-dist');
        pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
        const doc = await pdfjsLib.getDocument({ data: buffer.slice(0) }).promise;
        const page = await doc.getPage(1);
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
        if (!cancelled) setError('Không xem trước được nhãn: ' + (e.message || e));
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeChannel, ordersById]);

  const activeSurface = locationOverlaySurfaceForChannel(activeChannel);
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
    const { error } = await supabase.from('system_configs')
      .upsert({ key: LOCATION_OVERLAY_CONFIG_KEY, value: JSON.stringify(normalized) }, { onConflict: 'key' });
    if (!error) setOverlayConfig(normalized);
    setConfigMsg(error ? `Lỗi lưu cấu hình: ${error.message}` : 'Đã lưu khung vị trí cho các lần in sau.');
    setSavingConfig(false);
  };

  const handlePreviewClick = (e) => {
    if (!preview) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * preview.width);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * preview.height);
    updateCfg({ x, yTop: y });
  };

  const sampleLines = (() => {
    const first = results.find((r) => ordersById[String(r.orderId)]?.channel === activeChannel);
    const lines = first ? (ordersById[String(first.orderId)]?.lines || []) : [];
    return lines.length > 0 ? lines : [{ name: 'Tên sản phẩm mẫu', quantity: 1, location: 'K-4' }];
  })();

  const handlePrint = async () => {
    if (printing) return;
    const printTab = window.open('', '_blank');
    setPrinting(true);
    setError('');
    try {
      const buffer = await fetchMergedPdf(results.map((r) => r.labelUrl), results.map((r) => r.orderId));
      const { PDFDocument, rgb } = await import('pdf-lib');
      const fontkit = (await import('@pdf-lib/fontkit')).default;
      const doc = await PDFDocument.load(buffer);
      doc.registerFontkit(fontkit);
      const fontBytes = await (await fetch('/Roboto-Bold.ttf')).arrayBuffer();
      const font = await doc.embedFont(fontBytes);
      const pages = doc.getPages();
      if (pages.length !== results.length) {
        throw new Error(`Số trang nhãn (${pages.length}) không khớp số đơn (${results.length}) nên không chèn để tránh nhầm vị trí sang đơn khác. Dùng nút In tất cả phiếu thường.`);
      }
      pages.forEach((page, i) => {
        const info = ordersById[String(results[i].orderId)];
        if (!info || info.lines.length === 0) return;
        const surface = locationOverlaySurfaceForChannel(info.channel);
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
        a.download = 'phieu-gui-chen-vi-tri.pdf';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      onClose();
    } catch (e) {
      if (printTab) { try { printTab.close(); } catch { /* bỏ qua */ } }
      setError(e.message || 'In chèn vị trí thất bại.');
    } finally {
      setPrinting(false);
    }
  };

  const boxLeftPct = preview ? (cfg.x / preview.width) * 100 : 0;
  const boxTopPct = preview ? (cfg.yTop / preview.height) * 100 : 0;
  const boxWidthPct = preview ? (cfg.width / preview.width) * 100 : 0;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 bg-slate-900 flex justify-between items-center">
          <h3 className="font-bold text-white flex items-center gap-2"><MapPin size={18} /> In đơn chèn vị trí ({results.length} đơn)</h3>
          <button onClick={onClose} className="text-slate-300 hover:text-white"><XCircle size={20} /></button>
        </div>
        <div className="p-5 overflow-y-auto space-y-3">
          {loading && <p className="text-sm text-slate-600 flex items-center gap-2"><RefreshCw size={15} className="animate-spin" /> Đang tải sản phẩm và vị trí kệ...</p>}
          {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}
          {!loading && channels.length > 0 && (
            <>
              <div className="flex flex-wrap gap-2">
                {channels.map((c) => (
                  <button key={c} onClick={() => setActiveChannel(c)} className={`px-3 py-1.5 rounded-full text-sm font-bold border ${activeChannel === c ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-300 text-slate-700'}`}>
                    {CHANNEL_NAMES[c] || `Kênh ${c}`}
                  </button>
                ))}
                <span className="text-xs text-slate-500 self-center">Cấu hình chung từng sàn. Bấm vào nhãn hoặc nhập X/Y để đặt khung.</span>
              </div>
              <div className="relative border border-slate-300 rounded-xl overflow-hidden bg-slate-100 min-h-[240px] cursor-crosshair" style={{ containerType: 'inline-size' }} onClick={handlePreviewClick}>
                {previewLoading && <p className="absolute inset-0 flex items-center justify-center text-sm text-slate-600 gap-2"><RefreshCw size={15} className="animate-spin" /> Đang tải nhãn xem trước...</p>}
                {preview && (
                  <>
                    <img src={preview.img} alt="Nhãn xem trước" className="w-full block select-none" draggable={false} />
                    <div
                      className="absolute bg-white border-2 border-emerald-600 rounded px-1.5 py-1 shadow"
                      style={{ left: `${boxLeftPct}%`, top: `${boxTopPct}%`, width: `${boxWidthPct}%` }}
                    >
                      {sampleLines.map((l, i) => (
                        <p key={i} className="font-bold text-slate-900 leading-[1.22]" style={{ fontSize: preview ? `${(cfg.fontSize / preview.width) * 100}cqw` : `${cfg.fontSize}px` }}>
                          {formatLocationOverlayLine(l)}
                        </p>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {[
                  ['x', 'X (pt)', 0, 500, 1],
                  ['yTop', 'Y từ trên (pt)', 0, 700, 1],
                  ['width', 'Chiều rộng (pt)', 90, 340, 1],
                  ['fontSize', 'Cỡ chữ', 7, 14, 0.5],
                ].map(([key, label, min, max, step]) => (
                  <label key={key} className="text-sm font-medium text-slate-700">
                    {label}
                    <input type="number" min={min} max={max} step={step} value={cfg[key]}
                      onChange={(e) => updateCfg({ [key]: e.target.value === '' ? '' : Number(e.target.value) })}
                      className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-emerald-600" />
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => updateCfg({ ...DEFAULT_LOCATION_OVERLAY_CONFIG[activeSurface] })}
                  className="px-3 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg hover:bg-slate-50 flex items-center gap-2">
                  <RotateCcw size={15} /> Mặc định gọn
                </button>
                {canEditConfig ? (
                  <button type="button" onClick={handleSaveConfig} disabled={savingConfig}
                    className="px-3 py-2 bg-slate-900 text-white text-sm font-bold rounded-lg hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2">
                    {savingConfig ? <RefreshCw size={15} className="animate-spin" /> : <Save size={15} />} Lưu cấu hình
                  </button>
                ) : (
                  <span className="text-xs text-slate-500">Chỉnh tại đây chỉ áp dụng lần in này; lưu chung cần quyền config.edit_sensitive.</span>
                )}
                {configMsg && <span className="text-sm font-medium text-slate-700">{configMsg}</span>}
              </div>
              <p className="text-xs text-slate-500">Mặc định hộp nằm ở vùng nội dung hàng, tránh barcode/địa chỉ/QR. Sản phẩm chưa gán kệ hiện “Chưa có vị trí”.</p>
            </>
          )}
        </div>
        <div className="px-5 py-4 border-t border-slate-200 flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg hover:bg-slate-50">Hủy</button>
          <button onClick={handlePrint} disabled={loading || printing || channels.length === 0} className="px-4 py-2 bg-emerald-600 text-white text-sm font-bold rounded-lg hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-2">
            {printing ? <RefreshCw size={15} className="animate-spin" /> : <Printer size={15} />} In chèn vị trí
          </button>
        </div>
      </div>
    </div>
  );
}
