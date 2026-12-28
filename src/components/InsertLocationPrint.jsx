import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { XCircle, RefreshCw, Printer, MapPin } from 'lucide-react';

// In đơn chèn vị trí (quyền orders.print_insert_location): sau khi lấy
// nhãn sàn xong, chèn khung "Tên sản phẩm -- Vị trí" lên từng nhãn.
// Cấu hình vị trí khung nhớ riêng theo từng sàn (Shopee/TikTok/Lazada)
// trong localStorage. PDF nhãn gộp qua edge ecomMergeLabels (giữ thứ
// tự), chèn chữ bằng pdf-lib ngay trên trình duyệt.

const CHANNEL_NAMES = { '41': 'Lazada', '42': 'Shopee', '48': 'TikTok' };
const DEFAULT_CFG = { x: 20, y: 150, boxWidth: 220, fontSize: 11 };

function loadCfg(channel) {
  try {
    const raw = localStorage.getItem(`wms_insert_location_cfg_${channel}`);
    if (raw) return { ...DEFAULT_CFG, ...JSON.parse(raw) };
  } catch (e) { /* dùng mặc định */ }
  return { ...DEFAULT_CFG };
}

function saveCfg(channel, cfg) {
  try { localStorage.setItem(`wms_insert_location_cfg_${channel}`, JSON.stringify(cfg)); } catch (e) { /* bỏ qua */ }
}

async function fetchMergedPdf(labelUrls, orderIds) {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/nhanh-order-actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.access_token || ''}` },
    body: JSON.stringify({ action: 'ecomMergeLabels', labelUrls, orderIds: orderIds?.length === labelUrls.length ? orderIds : undefined }),
  });
  if (!res.ok) {
    let msg = 'Không gộp được nhãn PDF.';
    try { const j = await res.json(); if (j?.message) msg = j.message; } catch (e) { /* giữ mặc định */ }
    throw new Error(msg);
  }
  return res.arrayBuffer();
}

export default function InsertLocationPrint({ results, onClose }) {
  // results: [{ orderId, labelUrl }] theo đúng thứ tự in.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [ordersById, setOrdersById] = useState({});
  const [channels, setChannels] = useState([]);
  const [activeChannel, setActiveChannel] = useState('');
  const [cfgs, setCfgs] = useState({});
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
        const productIds = [...new Set(rows.flatMap((o) => (o.order_products || []).map((p) => String(p.product_id)).filter(Boolean)))];
        const locByProduct = {};
        for (let i = 0; i < productIds.length; i += 500) {
          const { data, error: qErr } = await supabase.from('product_inventories')
            .select('product_id, location_code')
            .in('product_id', productIds.slice(i, i + 500));
          if (qErr) throw qErr;
          (data || []).forEach((r) => { if (r.location_code) locByProduct[String(r.product_id)] = r.location_code; });
        }
        if (cancelled) return;
        const byId = {};
        rows.forEach((o) => {
          byId[String(o.id)] = {
            channel: String(o.sale_channel || ''),
            lines: (o.order_products || []).map((p) => ({
              name: p.product_name || '',
              location: locByProduct[String(p.product_id)] || '',
            })),
          };
        });
        setOrdersById(byId);
        const chans = [...new Set(results.map((r) => byId[String(r.orderId)]?.channel).filter(Boolean))];
        setChannels(chans);
        setActiveChannel(chans[0] || '');
        const loaded = {};
        chans.forEach((c) => { loaded[c] = loadCfg(c); });
        setCfgs(loaded);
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

  const cfg = cfgs[activeChannel] || DEFAULT_CFG;
  const updateCfg = (patch) => {
    setCfgs((prev) => {
      const next = { ...prev, [activeChannel]: { ...(prev[activeChannel] || DEFAULT_CFG), ...patch } };
      saveCfg(activeChannel, next[activeChannel]);
      return next;
    });
  };

  const handlePreviewClick = (e) => {
    if (!preview) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * preview.width);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * preview.height);
    updateCfg({ x, y });
  };

  const sampleLines = (() => {
    const first = results.find((r) => ordersById[String(r.orderId)]?.channel === activeChannel);
    const lines = first ? (ordersById[String(first.orderId)]?.lines || []) : [];
    return lines.length > 0 ? lines : [{ name: 'Tên sản phẩm mẫu', location: 'KỆ A1' }];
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
        const c = cfgs[info.channel] || loadCfg(info.channel);
        const pageW = page.getWidth();
        const pageH = page.getHeight();
        const pv = previewCacheRef.current[info.channel];
        const scaleX = pv ? pageW / pv.width : 1;
        const scaleY = pv ? pageH / pv.height : 1;
        const x = c.x * scaleX;
        const boxWidth = Math.min(c.boxWidth * scaleX, pageW - x - 4);
        const fontSize = c.fontSize * scaleY;
        const lineHeight = fontSize * 1.35;
        const padding = 5 * scaleY;
        const usable = boxWidth - padding * 2;
        const allLines = [];
        info.lines.forEach((l) => {
          const text = `${l.name} -- ${l.location || '—'}`;
          const words = text.split(' ');
          let cur = words[0] || '';
          for (let w = 1; w < words.length; w += 1) {
            if (font.widthOfTextAtSize(`${cur} ${words[w]}`, fontSize) < usable) cur += ` ${words[w]}`;
            else { allLines.push(cur); cur = words[w]; }
          }
          if (cur) allLines.push(cur);
        });
        const boxHeight = allLines.length * lineHeight + padding * 2;
        const topY = c.y * scaleY;
        page.drawRectangle({
          x, y: pageH - topY - boxHeight, width: boxWidth, height: boxHeight,
          color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: 0.7,
        });
        let textY = pageH - topY - padding - fontSize;
        allLines.forEach((line) => {
          page.drawText(line, { x: x + padding, y: textY, size: fontSize, font, color: rgb(0, 0, 0) });
          textY -= lineHeight;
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
      if (printTab) { try { printTab.close(); } catch (err) { /* bỏ qua */ } }
      setError(e.message || 'In chèn vị trí thất bại.');
    } finally {
      setPrinting(false);
    }
  };

  const boxLeftPct = preview ? (cfg.x / preview.width) * 100 : 0;
  const boxTopPct = preview ? (cfg.y / preview.height) * 100 : 0;
  const boxWidthPct = preview ? (cfg.boxWidth / preview.width) * 100 : 0;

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
                <span className="text-xs text-slate-500 self-center">Vị trí khung nhớ riêng từng sàn. Bấm vào nhãn để đặt khung.</span>
              </div>
              <div className="relative border border-slate-300 rounded-xl overflow-hidden bg-slate-100 min-h-[240px] cursor-crosshair" onClick={handlePreviewClick}>
                {previewLoading && <p className="absolute inset-0 flex items-center justify-center text-sm text-slate-600 gap-2"><RefreshCw size={15} className="animate-spin" /> Đang tải nhãn xem trước...</p>}
                {preview && (
                  <>
                    <img src={preview.img} alt="Nhãn xem trước" className="w-full block select-none" draggable={false} />
                    <div
                      className="absolute bg-white border-2 border-emerald-600 rounded px-1.5 py-1 shadow"
                      style={{ left: `${boxLeftPct}%`, top: `${boxTopPct}%`, width: `${boxWidthPct}%` }}
                    >
                      {sampleLines.map((l, i) => (
                        <p key={i} className="font-bold text-slate-900 leading-tight" style={{ fontSize: `${Math.max(9, cfg.fontSize)}px` }}>
                          {l.name} -- {l.location || '—'}
                        </p>
                      ))}
                    </div>
                  </>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-sm font-medium text-slate-700">
                  Bề rộng khung
                  <input type="range" min="120" max="420" value={cfg.boxWidth} onChange={(e) => updateCfg({ boxWidth: Number(e.target.value) })} className="w-full" />
                </label>
                <label className="text-sm font-medium text-slate-700">
                  Cỡ chữ ({cfg.fontSize})
                  <input type="range" min="8" max="20" value={cfg.fontSize} onChange={(e) => updateCfg({ fontSize: Number(e.target.value) })} className="w-full" />
                </label>
              </div>
              <p className="text-xs text-slate-500">Khung trắng sẽ đè lên nội dung nhãn tại vị trí đã chọn. Sản phẩm chưa có vị trí kệ sẽ hiện dấu gạch.</p>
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
