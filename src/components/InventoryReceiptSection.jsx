import { useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { LockedButton } from './ui';
import * as XLSX from 'xlsx';
import {
  ArrowDownToLine, ArrowUpFromLine, Search, Plus, Trash2, X,
  UploadCloud, FileSpreadsheet, Camera, Save, RotateCcw,
  CheckCircle2, AlertTriangle, Loader2, Download,
} from 'lucide-react';
import {
  parseSlipLabel, matchProductsByName, resolveFileCode,
  parseFileRows, parseOcrWords, extractOcrWords, parseOcrText, expandSlipRowToLines,
  buildReceiptProducts, receiptAction, validateReceiptLines,
  sizeOfProductName, SLIP_SIZES, preprocessSlipPixels, pickBetterOcrParse,
  runOcrRetryAttempts,
} from '../lib/inventoryReceipt';

// Tab Nhập / Xuất kho — tạo phiếu nhập/xuất trên Nhanh.vn.
// Ai co quyen 'inventory.receipt.create' (Owner tick theo tai khoan;
// Manager co san trong goi) thi thay va luu duoc phieu.
// Luồng: chọn Nhập/Xuất → chọn Nhà cung cấp/Khác → thêm SP bằng
// upload file (mã + SL) / tìm kiếm / upload ảnh phiếu (OCR) → chọn
// kho → ghi chú → Lưu phiếu. Không nhập giá; phiếu loại NCC chọn
// NCC trong phiếu (danh sách lấy từ Nhanh.vn).
const DEPOTS = [
  { id: '180540', name: 'AMELIE' },
  { id: '225005', name: 'LUNARA' },
];

const DIRECTION_OPTIONS = [
  { id: 'import', label: 'Nhập kho' },
  { id: 'export', label: 'Xuất kho' },
];
const KIND_OPTIONS = [
  { id: 'supplier', label: 'Nhà cung cấp' },
  { id: 'other', label: 'Khác' },
];

let lineKeySeq = 0;
const nextLineKey = () => `line-${Date.now()}-${lineKeySeq++}`;

const escapeLike = (s) => String(s || '').replace(/[\\%_]/g, (c) => `\\${c}`);

const searchProducts = async (term) => {
  const t = String(term || '').trim();
  if (t.length < 2) return [];
  const { data, error } = await supabase
    .from('product_inventories')
    .select('product_id, product_code, product_name, remain')
    .or(`product_name.ilike.%${escapeLike(t)}%,product_code.ilike.%${escapeLike(t)}%`)
    .limit(20);
  if (error) return [];
  return data || [];
};

// Gộp dòng trùng SP (cộng số lượng) thay vì thêm dòng mới.
const mergeLineInto = (lines, newline) => {
  if (newline.product_id) {
    const idx = lines.findIndex((l) => l.product_id === newline.product_id);
    if (idx !== -1) {
      const next = [...lines];
      next[idx] = { ...next[idx], quantity: Number(next[idx].quantity || 0) + Number(newline.quantity || 0) };
      return next;
    }
  } else {
    const idx = lines.findIndex((l) => !l.product_id && l.label === newline.label && l.size === newline.size);
    if (idx !== -1) {
      const next = [...lines];
      next[idx] = { ...next[idx], quantity: Number(next[idx].quantity || 0) + Number(newline.quantity || 0) };
      return next;
    }
  }
  return [...lines, newline];
};

const Segmented = ({ value, onChange, options }) => (
  <div className="inline-flex bg-slate-100 border border-slate-200 rounded-xl p-1 gap-1">
    {options.map((o) => (
      <button
        key={o.id}
        type="button"
        onClick={() => onChange(o.id)}
        className={`px-4 py-2 rounded-lg text-sm font-bold transition cursor-pointer ${value === o.id ? 'bg-emerald-600 text-white shadow' : 'text-slate-600 hover:bg-white'}`}
      >
        {o.label}
      </button>
    ))}
  </div>
);

export default function InventoryReceiptSection({ canCreate = true }) {
  // --- Lựa chọn phiếu ---
  const [direction, setDirection] = useState('import');
  const [kind, setKind] = useState('supplier');
  const [depot, setDepot] = useState('180540');
  const [note, setNote] = useState('');

  // --- Nhà cung cấp (chỉ khi kind === 'supplier') ---
  const [suppliers, setSuppliers] = useState(null); // null = chưa tải
  const [suppliersLoading, setSuppliersLoading] = useState(false);
  const [suppliersError, setSuppliersError] = useState('');
  const [supplierId, setSupplierId] = useState('');

  // --- Dòng phiếu ---
  const [lines, setLines] = useState([]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null); // {ok, receiptId, totalAmount, message}
  const [saveProblems, setSaveProblems] = useState([]);

  // --- Tìm kiếm SP ---
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);

  // --- Upload file ---
  const [fileMsg, setFileMsg] = useState('');
  const [fileWorking, setFileWorking] = useState(false);

  // --- OCR ảnh phiếu ---
  const [ocrBusy, setOcrBusy] = useState(false);
  const [ocrProgress, setOcrProgress] = useState('');
  const [ocrLines, setOcrLines] = useState([]); // dòng chờ soát, cùng shape với lines + matchCount
  const [ocrWarnings, setOcrWarnings] = useState([]);
  const [ocrTotalMismatch, setOcrTotalMismatch] = useState(false);

  // --- Chỉ mục SP (product_id/code/name) để khớp mã ---
  const [productIndex, setProductIndex] = useState(null);
  const [indexLoading, setIndexLoading] = useState(false);

  // --- Chọn SP tay cho dòng chưa khớp ---
  const [pickerKey, setPickerKey] = useState(null);
  const [pickerTerm, setPickerTerm] = useState('');
  const [pickerResults, setPickerResults] = useState([]);

  const fileInputRef = useRef(null);
  const photoInputRef = useRef(null);
  const ocrWorkerRef = useRef(null);

  // Hủy worker OCR khi rời trang.
  useEffect(() => () => {
    if (ocrWorkerRef.current) { ocrWorkerRef.current.terminate().catch(() => {}); ocrWorkerRef.current = null; }
  }, []);

  // Tìm kiếm SP (debounce 400ms).
  useEffect(() => {
    if (searchTerm.trim().length < 2) { setSearchResults([]); return; }
    setSearching(true);
    const t = setTimeout(async () => {
      setSearchResults(await searchProducts(searchTerm));
      setSearching(false);
    }, 400);
    return () => clearTimeout(t);
  }, [searchTerm]);

  // Tìm kiếm cho ô chọn SP tay (debounce 400ms).
  useEffect(() => {
    if (!pickerKey || pickerTerm.trim().length < 2) { setPickerResults([]); return; }
    const t = setTimeout(async () => {
      setPickerResults(await searchProducts(pickerTerm));
    }, 400);
    return () => clearTimeout(t);
  }, [pickerKey, pickerTerm]);

  // Tải toàn bộ danh mục SP (id/code/tên) 1 lần để khớp mã file/ảnh.
  const ensureProductIndex = async () => {
    if (productIndex) return productIndex;
    setIndexLoading(true);
    try {
      const all = [];
      let from = 0;
      for (;;) {
        const { data, error } = await supabase
          .from('product_inventories')
          .select('product_id, product_code, product_name')
          .range(from, from + 999);
        if (error) throw error;
        const rows = data || [];
        all.push(...rows);
        if (rows.length < 1000) break;
        from += 1000;
      }
      setProductIndex(all);
      return all;
    } catch (e) {
      setFileMsg(`Lỗi tải danh mục sản phẩm: ${e.message || e}`);
      return [];
    } finally {
      setIndexLoading(false);
    }
  };

  // Tải danh sách NCC từ Nhanh (lười: chỉ khi loại phiếu là NCC,
  // cache lại trong phiên — không tải cho loại Khác).
  const loadSuppliers = async () => {
    if (suppliers || suppliersLoading) return;
    setSuppliersLoading(true);
    setSuppliersError('');
    try {
      const { data, error } = await supabase.functions.invoke('nhanh-inventory', {
        body: { action: 'suppliers' },
      });
      if (error) throw error;
      if (!data?.success) throw new Error(data?.message || 'Không tải được danh sách nhà cung cấp.');
      setSuppliers(Array.isArray(data.suppliers) ? data.suppliers : []);
    } catch (e) {
      setSuppliersError(e.message || String(e));
    } finally {
      setSuppliersLoading(false);
    }
  };

  useEffect(() => {
    if (kind === 'supplier') loadSuppliers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const addLine = (newline) => {
    setLines((prev) => mergeLineInto(prev, { ...newline, key: nextLineKey() }));
  };

  const updateLine = (key, patch) => {
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const removeLine = (key) => {
    setLines((prev) => prev.filter((l) => l.key !== key));
    if (pickerKey === key) setPickerKey(null);
  };

  const pickSearchProduct = (p) => {
    addLine({
      product_id: p.product_id,
      product_name: p.product_name,
      product_code: p.product_code,
      size: sizeOfProductName(p.product_name),
      quantity: 1,
      label: p.product_name,
    });
    setSearchTerm('');
    setSearchResults([]);
  };

  const pickLineProduct = (lineKey, p) => {
    updateLine(lineKey, {
      product_id: p.product_id,
      product_name: p.product_name,
      product_code: p.product_code,
      size: sizeOfProductName(p.product_name),
    });
    setPickerKey(null);
    setPickerTerm('');
    setPickerResults([]);
  };

  // --- Upload file: mã SP + số lượng ---
  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFileWorking(true);
    setFileMsg('');
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      const { lines: parsed, errors } = parseFileRows(rows);
      if (parsed.length === 0 && errors.length === 0) {
        setFileMsg('File không có dòng dữ liệu nào.');
        return;
      }
      const index = await ensureProductIndex();
      let added = 0;
      let unmatched = 0;
      for (const row of parsed) {
        const r = resolveFileCode(row.code, index);
        if (r.product) {
          addLine({
            product_id: r.product.product_id,
            product_name: r.product.product_name,
            product_code: r.product.product_code,
            size: sizeOfProductName(r.product.product_name),
            quantity: row.quantity,
            label: row.code,
          });
          added++;
        } else {
          addLine({
            product_id: null, product_name: null, product_code: null,
            size: null, quantity: row.quantity, label: row.code,
          });
          unmatched++;
        }
      }
      const errTxt = errors.length > 0 ? ` Lỗi ${errors.length} dòng: ${errors.slice(0, 3).map((x) => `dòng ${x.row} — ${x.reason}`).join('; ')}${errors.length > 3 ? '...' : ''}` : '';
      setFileMsg(`File "${file.name}": đã thêm ${added} dòng khớp, ${unmatched} mã chưa khớp (chọn SP tay ở bảng dưới).${errTxt}`);
    } catch (err) {
      setFileMsg(`Không đọc được file: ${err.message || err}`);
    } finally {
      setFileWorking(false);
    }
  };

  const downloadTemplate = () => {
    const csv = 'Mã SP,Số lượng\n514,9\nANTOINE 514,3\n';
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mau-nhap-xuat-kho.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  // --- OCR ảnh phiếu ---
  const getOcrWorker = async () => {
    if (ocrWorkerRef.current) return ocrWorkerRef.current;
    const Tesseract = await import('tesseract.js');
    // 'vie+eng' + PSM 4: ĐÃ KIỂM CHỨNG trên ảnh phiếu thật 102
    // (2026-12-10) — sau tiền xử lý 2x + tương phản, vie+eng đọc số
    // tốt hơn hẳn 'eng' (VERITY 12/10, 807 15, 801 18 đều đúng; 'eng'
    // làm mất dòng 802, đọc 12/10 thành "[ER"). 'eng' chỉ dùng trước
    // 2026-12-03 vì vie+eng đọc sai số trên 1 phiếu khác chưa qua
    // tiền xử lý — sau tiền xử lý thì vie+eng thắng trên phiếu 102.
    const worker = await Tesseract.createWorker('vie+eng', undefined, {
      logger: (m) => {
        if (!m || !m.status) return;
        const label = {
          'loading tesseract core': 'Đang tải bộ đọc ảnh...',
          'initializing tesseract': 'Đang khởi động bộ đọc ảnh...',
          'loading language traineddata': 'Đang tải dữ liệu nhận dạng...',
          'initializing api': 'Đang chuẩn bị...',
          'recognizing text': 'Đang đọc ảnh...',
        }[m.status] || m.status;
        const pct = typeof m.progress === 'number' ? ` ${Math.round(m.progress * 100)}%` : '';
        setOcrProgress(`${label}${pct}`);
      },
    });
    await worker.setParameters({ tessedit_pageseg_mode: '4' });
    ocrWorkerRef.current = worker;
    return worker;
  };

  // Tiền xử lý ảnh phiếu trước OCR: phóng theo thang yêu cầu
  // (cap 3000px cạnh dài) + xám + autocontrast, tùy chọn nhị phân
  // hóa. Trả về Blob PNG. Lý do: chữ in mỏng + đường kẻ bảng làm
  // tesseract đọc sai số (33→3, 18→1B, 12/10→"[ER" trên phiếu 102
  // khi đọc ảnh gốc), nhưng phóng quá tay cũng làm mất nét số mảnh.
  const preprocessSlipImage = async (file, mode, requestedScale = 2) => {
    let bitmap = null;
    try { bitmap = await createImageBitmap(file); } catch { bitmap = null; }
    let img = bitmap;
    let objectUrl = null;
    if (!img) {
      objectUrl = URL.createObjectURL(file);
      img = await new Promise((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = reject;
        im.src = objectUrl;
      });
    }
    try {
      const w0 = img.width, h0 = img.height;
      const scale = Math.min(requestedScale, 3000 / Math.max(w0, h0));
      const w = Math.max(1, Math.round(w0 * scale));
      const h = Math.max(1, Math.round(h0 * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, w, h);
      const processed = preprocessSlipPixels(ctx.getImageData(0, 0, w, h), mode);
      ctx.putImageData(new ImageData(processed.data, processed.width, processed.height), 0, 0);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Không tạo được ảnh đã xử lý');
      return blob;
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (bitmap && bitmap.close) bitmap.close();
    }
  };

  const handlePhotoUpload = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setOcrBusy(true);
    setOcrProgress('Đang làm nét ảnh trước khi đọc...');
    setOcrWarnings([]);
    setOcrLines([]);
    setOcrTotalMismatch(false);
    try {
      const worker = await getOcrWorker();
      const runOcr = async (blob) => {
        // Bắt buộc xin blocks: mặc định tesseract.js v7 chỉ trả text,
        // không có bbox nên không gán chắc số vào cột S/M/L được.
        const { data } = await worker.recognize(blob, {}, { text: true, blocks: true });
        const words = extractOcrWords(data);
        const textParsed = parseOcrText(data.text || '');
        const parsed = words.length > 0
          ? pickBetterOcrParse(parseOcrWords(words), textParsed)
          : textParsed;
        const wordCount = words.length > 0
          ? words.length
          : String(data.text || '').split(/\s+/).filter(Boolean).length;
        return { parsed, wordCount };
      };
      // Thử contrast 2x → 1,6x → 1,3x → gốc; dừng ngay khi khớp
      // TỔNG trên phiếu và còn tối đa 1 dòng lệch. Chưa đạt mới thử
      // threshold ở thang của bản tốt nhất. Phóng 2x từng làm mất
      // toàn bộ số cột size trên ảnh thật 22/12/2026 (0 dòng), trong
      // khi 1,6x đọc đúng 28 dòng/TỔNG 58.
      let result = null;
      try {
        result = await runOcrRetryAttempts(
          async ({ mode, scale }) => runOcr(await preprocessSlipImage(file, mode, scale)),
          ({ mode, scale }, attemptNo) => {
            const scaleLabel = scale === 1 ? 'kích thước gốc' : `${String(scale).replace('.', ',')}x`;
            setOcrProgress(attemptNo === 1
              ? `Đang đọc ảnh (${scaleLabel})...`
              : `Bản đọc trước chưa khớp tổng — thử lại ${mode === 'threshold' ? 'tương phản cao ' : ''}(${scaleLabel})...`);
          },
        );
      } catch {
        // Tiền xử lý lỗi ở mọi thang (vd trình duyệt cũ): rớt về ảnh gốc.
        result = { ...(await runOcr(file)), attempt: { mode: 'original', scale: 1 } };
      }
      const usedThreshold = result.attempt?.mode === 'threshold';
      const { parsed, wordCount } = result;
      setOcrWarnings(parsed.warnings || []);
      if (parsed.rows.length === 0) {
        setOcrProgress(`Đã đọc ảnh xong: ${wordCount} từ, 0 dòng sản phẩm. Thử chụp lại rõ hơn, thẳng và đủ sáng.`);
        setOcrWarnings(['Không đọc được dòng sản phẩm nào trong ảnh — thử chụp lại rõ hơn, thẳng và đủ sáng.']);
        return;
      }
      const index = await ensureProductIndex();
      const lines = [];
      let mismatch = false;
      if (index.length === 0) setOcrWarnings(['Không tải được danh mục sản phẩm nên chưa khớp được SP — kiểm tra mạng rồi thử lại.']);
      for (const row of parsed.rows) {
        if (row.totalMismatch) mismatch = true;
        for (const l of expandSlipRowToLines(row, index)) {
          lines.push({
            key: nextLineKey(),
            product_id: l.product ? l.product.product_id : null,
            product_name: l.product ? l.product.product_name : null,
            product_code: l.product ? l.product.product_code : null,
            size: l.size,
            quantity: l.quantity,
            label: row.label,
            matchCount: l.matchCount,
            totalMismatch: row.totalMismatch,
            repaired: l.repaired === true,
            // Dòng thiếu số thì size chỉ là đoán (không có tọa độ cột)
            // — bắt xác nhận tay trước khi thêm vào phiếu.
            sizeAmbiguous: l.sizeAmbiguous === true,
            sizeConfirmed: l.sizeAmbiguous !== true,
          });
        }
      }
      setOcrLines(lines);
      setOcrTotalMismatch(mismatch);
      const matched = lines.filter((l) => l.product_id).length;
      const unconfirmed = lines.filter((l) => l.sizeAmbiguous && !l.sizeConfirmed).length;
      const attemptLabel = result.attempt?.scale && result.attempt.scale !== 2
        ? ` — bản ${usedThreshold ? 'tương phản cao ' : ''}${result.attempt.scale === 1 ? 'kích thước gốc' : `${String(result.attempt.scale).replace('.', ',')}x`} ít lỗi hơn`
        : usedThreshold ? ' — bản đọc lại bằng ảnh tương phản cao ít lỗi hơn' : '';
      setOcrProgress(`Đã đọc ${wordCount} từ → ${parsed.rows.length} dòng trên phiếu → ${lines.length} dòng SP (khớp ${matched}/${lines.length})${attemptLabel}. ${unconfirmed > 0 ? `Còn ${unconfirmed} dòng chưa xác nhận size — chọn size ở cột Size rồi mới thêm.` : 'Kiểm tra lại rồi bấm "Thêm vào phiếu".'}`);
    } catch (err) {
      setOcrWarnings([`Đọc ảnh thất bại: ${err.message || err}`]);
      setOcrProgress('Đọc ảnh thất bại — thử lại sau.');
    } finally {
      setOcrBusy(false);
    }
  };

  const updateOcrLine = (key, patch) => {
    setOcrLines((prev) => prev.map((l) => {
      if (l.key !== key) return l;
      const next = { ...l, ...patch };
      // Đổi size tay = đã xác nhận size cho dòng đoán sai cột.
      if (patch.size !== undefined) next.sizeConfirmed = true;
      if ((patch.label !== undefined || patch.size !== undefined) && productIndex) {
        const parsed = parseSlipLabel(next.label);
        const matches = matchProductsByName(productIndex, parsed, next.size);
        next.product = matches.length === 1 ? matches[0] : null;
        next.product_id = next.product ? next.product.product_id : null;
        next.product_name = next.product ? next.product.product_name : null;
        next.product_code = next.product ? next.product.product_code : null;
        next.matchCount = matches.length;
      }
      return next;
    }));
  };

  const applyOcrLines = () => {
    setLines((prev) => {
      let next = [...prev];
      for (const l of ocrLines) {
        // Bỏ các cờ chỉ dùng lúc soát OCR, không đưa vào dòng phiếu.
        const { sizeAmbiguous, sizeConfirmed, totalMismatch, repaired, ...clean } = l;
        next = mergeLineInto(next, { ...clean, key: nextLineKey() });
      }
      return next;
    });
    setOcrLines([]);
    setOcrWarnings([]);
    setOcrProgress('');
    setOcrTotalMismatch(false);
  };

  // --- Lưu phiếu ---
  const saveReceipt = async () => {
    setSaveProblems([]);
    setResult(null);
    if (kind === 'supplier' && !supplierId) {
      setResult({ ok: false, message: 'Chưa chọn nhà cung cấp.' });
      return;
    }
    const v = validateReceiptLines(lines);
    if (!v.ok) { setSaveProblems(v.problems); return; }
    setSaving(true);
    try {
      const { data, error } = await supabase.functions.invoke('nhanh-inventory', {
        body: {
          action: receiptAction(direction, kind),
          depotId: Number(depot),
          products: buildReceiptProducts(lines),
          description: note.trim(),
          ...(kind === 'supplier' ? { supplierId: Number(supplierId) } : {}),
        },
      });
      if (error) throw error;
      if (!data?.success) {
        setResult({ ok: false, message: data?.message || 'Tạo phiếu thất bại.' });
        return;
      }
      setResult({ ok: true, receiptId: data.receiptId, totalAmount: data.totalAmount });
    } catch (e) {
      setResult({ ok: false, message: e.message || String(e) });
    } finally {
      setSaving(false);
    }
  };

  const resetForm = () => {
    setLines([]);
    setNote('');
    setResult(null);
    setSaveProblems([]);
    setFileMsg('');
    setOcrLines([]);
    setOcrWarnings([]);
    setOcrProgress('');
  };

  const totalQty = lines.reduce((s, l) => s + (Number(l.quantity) || 0), 0);
  // Dòng OCR đoán sai cột size (thiếu số) mà chưa xác nhận tay.
  const unconfirmedSizeCount = ocrLines.filter((l) => l.sizeAmbiguous && !l.sizeConfirmed).length;
  const repairedCount = ocrLines.filter((l) => l.repaired).length;
  const canApplyOcr = ocrLines.length > 0 && unconfirmedSizeCount === 0;
  const canSave = lines.length > 0 && lines.every((l) => l.product_id && Number(l.quantity) > 0) && !saving && !ocrBusy && (kind !== 'supplier' || !!supplierId);
  const actionLabel = direction === 'import' ? 'nhập kho' : 'xuất kho';

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      <div className="p-5 border-b border-slate-100 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-emerald-50 text-emerald-700 rounded-xl">
            {direction === 'import' ? <ArrowDownToLine size={20} /> : <ArrowUpFromLine size={20} />}
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-900 tracking-tight">NHẬP / XUẤT KHO</h3>
            <p className="text-xs text-slate-500 font-medium">Tạo phiếu nhập/xuất trên Nhanh.vn — không nhập giá, chỉ cần mã SP + số lượng.</p>
          </div>
        </div>
      </div>

      <div className="p-5 space-y-5">
        {/* Bước 1+2: chọn loại phiếu + kho */}
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">1. Nhập hay xuất</label>
            <Segmented value={direction} onChange={setDirection} options={DIRECTION_OPTIONS} />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">2. Loại phiếu</label>
            <Segmented value={kind} onChange={setKind} options={KIND_OPTIONS} />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Kho</label>
            <select
              value={depot}
              onChange={(e) => setDepot(e.target.value)}
              className="px-4 py-2.5 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-800 outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-600/15 transition cursor-pointer"
            >
              {DEPOTS.map((d) => (
                <option key={d.id} value={d.id}>{d.name} ({d.id})</option>
              ))}
            </select>
          </div>
          {kind === 'supplier' && (
            <div>
              <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Nhà cung cấp</label>
              <select
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                disabled={suppliersLoading || !!suppliersError}
                className="px-4 py-2.5 bg-white border border-slate-200 rounded-xl text-sm font-bold text-slate-800 outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-600/15 transition cursor-pointer min-w-[220px] disabled:opacity-50"
              >
                <option value="">— Chọn nhà cung cấp —</option>
                {(suppliers || []).map((s) => (
                  <option key={s.id} value={s.id}>{s.name}{s.mobile ? ` — ${s.mobile}` : ''}</option>
                ))}
              </select>
              {suppliersLoading && <p className="text-xs text-slate-400 font-medium mt-1.5 flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Đang tải danh sách NCC...</p>}
              {suppliersError && (
                <p className="text-xs text-red-600 font-medium mt-1.5">
                  {suppliersError}{' '}
                  <button type="button" onClick={loadSuppliers} className="underline font-bold cursor-pointer">Thử lại</button>
                </p>
              )}
              {suppliers && suppliers.length === 0 && !suppliersLoading && !suppliersError && (
                <p className="text-xs text-slate-400 font-medium mt-1.5">Nhanh.vn chưa có nhà cung cấp nào.</p>
              )}
            </div>
          )}
        </div>

        {/* Bước 3: thêm sản phẩm — 3 cách */}
        <div>
          <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">3. Thêm sản phẩm vào phiếu</label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {/* Upload file */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
                <FileSpreadsheet size={16} className="text-emerald-700" /> Upload file
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">File .csv / .xlsx, 2 cột: <strong className="text-slate-700">Mã SP</strong> + <strong className="text-slate-700">Số lượng</strong>.</p>
              <div className="flex gap-2 mt-auto">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={fileWorking || indexLoading}
                  className="flex-1 px-3 py-2 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {fileWorking ? <Loader2 size={14} className="animate-spin" /> : <UploadCloud size={14} />} Chọn file
                </button>
                <button
                  type="button"
                  onClick={downloadTemplate}
                  className="px-3 py-2 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 transition cursor-pointer flex items-center gap-1.5"
                  title="Tải file mẫu CSV"
                >
                  <Download size={14} /> File mẫu
                </button>
              </div>
              <input ref={fileInputRef} type="file" accept=".csv,.xlsx,.xls" className="hidden" onChange={handleFileUpload} />
              {indexLoading && <p className="text-xs text-slate-400 font-medium flex items-center gap-1"><Loader2 size={12} className="animate-spin" /> Đang tải danh mục sản phẩm...</p>}
              {fileMsg && <p className="text-xs text-slate-600 font-medium leading-relaxed">{fileMsg}</p>}
            </div>

            {/* Tìm kiếm */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
                <Search size={16} className="text-emerald-700" /> Tìm kiếm sản phẩm
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">Gõ tên hoặc mã SP rồi bấm chọn — mỗi lần thêm 1 SP, số lượng sửa ở bảng dưới.</p>
              <div className="relative mt-auto">
                <Search className="absolute left-3 top-2.5 text-slate-400" size={14} />
                <input
                  type="text"
                  placeholder="Gõ tên hoặc mã SP..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full text-sm font-semibold pl-9 pr-3 py-2.5 bg-white border border-slate-200 rounded-lg outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-600/15 transition"
                />
                {searchResults.length > 0 && (
                  <div className="absolute top-full left-0 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden divide-y divide-slate-100 max-h-56 overflow-y-auto z-20">
                    {searchResults.map((p) => (
                      <button
                        key={p.product_id}
                        type="button"
                        onClick={() => pickSearchProduct(p)}
                        className="w-full p-2.5 hover:bg-slate-50 cursor-pointer flex justify-between items-center gap-2 text-left"
                      >
                        <span className="min-w-0">
                          <span className="block text-xs font-bold text-slate-800 truncate">{p.product_name}</span>
                          <span className="block text-[11px] text-slate-400 font-mono truncate">{p.product_code} · Tồn: {p.remain ?? '—'}</span>
                        </span>
                        <Plus size={14} className="text-emerald-600 flex-shrink-0" />
                      </button>
                    ))}
                  </div>
                )}
                {searching && <p className="text-xs text-slate-400 font-medium mt-1.5">Đang tìm...</p>}
              </div>
            </div>

            {/* Upload ảnh phiếu (OCR) */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col gap-2">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-800">
                <Camera size={16} className="text-emerald-700" /> Upload ảnh phiếu
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">Chụp ảnh biên bản/phiếu xuất — máy tự đọc mã SP + số lượng theo size S/M/L rồi cho kiểm tra lại.</p>
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                disabled={ocrBusy}
                className="px-3 py-2 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 transition cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5 mt-auto"
              >
                {ocrBusy ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />} Chọn ảnh (JPG/PNG)
              </button>
              <input ref={photoInputRef} type="file" accept="image/*" className="hidden" onChange={handlePhotoUpload} />
              {ocrProgress && <p className="text-xs text-slate-600 font-medium flex items-center gap-1">{ocrBusy && <Loader2 size={12} className="animate-spin" />} {ocrProgress}</p>}
              <p className="text-[11px] text-slate-400 leading-relaxed">Ảnh mờ/nghiêng có thể đọc sai — kiểm tra lại trước khi thêm.</p>
            </div>
          </div>
        </div>

        {/* Cảnh báo OCR — luôn hiện khi có, kể cả khi 0 dòng */}
        {ocrWarnings.length > 0 && (
          <div className="border border-amber-200 bg-amber-50 rounded-xl px-4 py-3">
            <p className="text-xs text-amber-700 font-medium flex items-start gap-1.5"><AlertTriangle size={14} className="shrink-0 mt-0.5" /> {ocrWarnings.join(' ')}</p>
          </div>
        )}

        {/* Bảng soát OCR */}
        {ocrLines.length > 0 && (
          <div className="border border-amber-200 bg-amber-50/50 rounded-xl overflow-hidden">
            <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 border-b border-amber-200">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Kiểm tra lại dữ liệu đọc từ ảnh</h4>
                <p className="text-xs text-slate-500 font-medium mt-0.5">
                  Đã khớp {ocrLines.filter((l) => l.product_id).length}/{ocrLines.length} dòng theo tên SP (ưu tiên &quot;từ + số&quot;, số trơn khớp theo từ riêng, size chọn đúng 1 dòng).
                  {ocrTotalMismatch && <span className="text-amber-700 font-bold"> Có dòng tổng S+M+L lệch với cột Tổng trên phiếu — kiểm tra lại số lượng.</span>}
                  {unconfirmedSizeCount > 0 && <span className="text-amber-700 font-bold"> Còn {unconfirmedSizeCount} dòng chưa xác nhận size (máy không chắc số thuộc size nào) — chọn size ở cột Size rồi mới thêm.</span>}
                  {repairedCount > 0 && <span className="text-amber-700 font-bold"> Có {repairedCount} dòng máy đã tự sửa số theo cột Tổng (vd 1→11) — kiểm tra lại trước khi thêm.</span>}
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => { setOcrLines([]); setOcrWarnings([]); setOcrProgress(''); }}
                  className="px-3 py-2 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 transition cursor-pointer"
                >
                  Hủy
                </button>
                {unconfirmedSizeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setOcrLines((prev) => prev.map((l) => (l.sizeAmbiguous && !l.sizeConfirmed ? { ...l, sizeConfirmed: true } : l)))}
                    title="Tôi đã đối chiếu với ảnh — giữ nguyên size máy đoán cho các dòng này"
                    className="px-3 py-2 bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-800 text-xs font-bold rounded-lg transition cursor-pointer"
                  >
                    Giữ nguyên gợi ý ({unconfirmedSizeCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={applyOcrLines}
                  disabled={!canApplyOcr}
                  title={canApplyOcr ? '' : 'Còn dòng chưa xác nhận size — chọn size ở cột Size trước'}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  Thêm vào phiếu
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse bg-white">
                <thead>
                  <tr className="bg-slate-50 text-slate-500 uppercase border-b border-slate-100">
                    <th className="px-3 py-2 font-bold">Nhãn trên phiếu</th>
                    <th className="px-3 py-2 font-bold">Size</th>
                    <th className="px-3 py-2 font-bold text-center">SL</th>
                    <th className="px-3 py-2 font-bold">SP khớp trong kho</th>
                    <th className="px-3 py-2 font-bold" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                  {ocrLines.map((l) => (
                    <tr key={l.key} className={l.product_id ? '' : 'bg-red-50/50'}>
                      <td className="px-3 py-2">
                        <input
                          type="text"
                          value={l.label}
                          onChange={(e) => updateOcrLine(l.key, { label: e.target.value })}
                          className="w-full text-xs font-bold px-2 py-1.5 bg-white border border-slate-200 rounded-lg outline-none focus:border-emerald-600"
                        />
                      </td>
                      <td className="px-3 py-2 font-bold">
                        {l.sizeAmbiguous && !l.sizeConfirmed ? (
                          <span className="inline-flex items-center gap-1">
                            <select
                              value=""
                              onChange={(e) => updateOcrLine(l.key, { size: e.target.value })}
                              title={l.size ? `Máy không chắc số này thuộc size nào — chọn đúng size (máy đoán: ${l.size})` : 'Máy không chắc số này thuộc size nào — chọn đúng size'}
                              className="text-xs font-bold px-2 py-1.5 bg-amber-50 border border-amber-400 rounded-lg outline-none focus:border-amber-600"
                            >
                              <option value="" disabled>Chọn size{ l.size ? ` (đoán: ${l.size})` : ''}</option>
                              {SLIP_SIZES.map((s) => (<option key={s} value={s}>{s}</option>))}
                            </select>
                          </span>
                        ) : (
                          <span className={l.sizeAmbiguous ? 'text-amber-700' : ''}>{l.size || '—'}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={l.quantity}
                          onChange={(e) => updateOcrLine(l.key, { quantity: Number(e.target.value) || 0 })}
                          title={l.totalMismatch ? 'Dòng này tổng S+M+L lệch với cột Tổng trên phiếu — kiểm tra lại số lượng' : l.repaired ? 'Máy đã tự sửa số theo cột Tổng — kiểm tra lại' : ''}
                          className={`w-16 text-xs font-bold px-2 py-1.5 border rounded-lg outline-none focus:border-emerald-600 text-center ${l.totalMismatch || l.repaired ? 'bg-amber-50 border-amber-400' : 'bg-white border-slate-200'}`}
                        />
                      </td>
                      <td className="px-3 py-2">
                        {l.product_id ? (
                          <span className="text-emerald-700">{l.product_name}</span>
                        ) : (
                          <span className="text-red-600 font-bold">Chưa khớp{l.matchCount > 1 ? ` (${l.matchCount} SP trùng tên — sửa nhãn hoặc chọn tay ở bảng phiếu)` : ' — sửa nhãn hoặc chọn tay ở bảng phiếu'}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button type="button" onClick={() => setOcrLines((prev) => prev.filter((x) => x.key !== l.key))} className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition cursor-pointer">
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Bảng dòng phiếu */}
        <div className="border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-bold text-slate-900">Dòng phiếu ({lines.length}) — Tổng SL: {totalQty}</h4>
            {lines.length > 0 && (
              <button type="button" onClick={() => setLines([])} className="text-xs font-bold text-slate-500 hover:text-red-600 transition cursor-pointer flex items-center gap-1">
                <X size={13} /> Xóa hết
              </button>
            )}
          </div>
          {lines.length === 0 ? (
            <p className="p-5 text-sm text-slate-400 font-medium text-center">Chưa có sản phẩm nào — thêm bằng upload file, tìm kiếm hoặc upload ảnh phiếu ở trên.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50 text-slate-500 uppercase border-b border-slate-100">
                    <th className="px-3 py-2 font-bold">Sản phẩm</th>
                    <th className="px-3 py-2 font-bold">Mã</th>
                    <th className="px-3 py-2 font-bold text-center">Size</th>
                    <th className="px-3 py-2 font-bold text-center">SL</th>
                    <th className="px-3 py-2 font-bold" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                  {lines.map((l) => (
                    <tr key={l.key} className={l.product_id ? '' : 'bg-red-50/50'}>
                      <td className="px-3 py-2">
                        {l.product_id ? (
                          <span className="font-bold text-slate-900">{l.product_name}</span>
                        ) : (
                          <span className="flex flex-col gap-1.5">
                            <span className="text-red-600 font-bold">Chưa khớp: {l.label || '(trống)'}</span>
                            {pickerKey === l.key ? (
                              <span className="relative block">
                                <input
                                  type="text"
                                  autoFocus
                                  placeholder="Gõ tên/mã SP để chọn..."
                                  value={pickerTerm}
                                  onChange={(e) => setPickerTerm(e.target.value)}
                                  className="w-full text-xs font-bold px-2 py-1.5 bg-white border border-slate-300 rounded-lg outline-none focus:border-emerald-600"
                                />
                                {pickerResults.length > 0 && (
                                  <span className="absolute top-full left-0 w-full mt-1 bg-white border border-slate-200 rounded-lg shadow-xl overflow-hidden divide-y divide-slate-100 max-h-48 overflow-y-auto z-20 block">
                                    {pickerResults.map((p) => (
                                      <button
                                        key={p.product_id}
                                        type="button"
                                        onClick={() => pickLineProduct(l.key, p)}
                                        className="w-full p-2 hover:bg-slate-50 cursor-pointer text-left block"
                                      >
                                        <span className="block text-xs font-bold text-slate-800 truncate">{p.product_name}</span>
                                        <span className="block text-[11px] text-slate-400 font-mono truncate">{p.product_code}</span>
                                      </button>
                                    ))}
                                  </span>
                                )}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => { setPickerKey(l.key); setPickerTerm(''); setPickerResults([]); }}
                                className="self-start px-2.5 py-1.5 bg-white border border-slate-300 text-slate-700 text-xs font-bold rounded-lg hover:bg-slate-50 transition cursor-pointer"
                              >
                                Chọn SP tay
                              </button>
                            )}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-500">{l.product_code || '—'}</td>
                      <td className="px-3 py-2 text-center font-bold">{l.size || '—'}</td>
                      <td className="px-3 py-2 text-center">
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={l.quantity}
                          onChange={(e) => updateLine(l.key, { quantity: Number(e.target.value) || 0 })}
                          className="w-16 text-xs font-bold px-2 py-1.5 bg-white border border-slate-200 rounded-lg outline-none focus:border-emerald-600 text-center"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button type="button" onClick={() => removeLine(l.key)} className="p-1.5 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition cursor-pointer">
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Ghi chú + Lưu */}
        <div className="flex flex-col gap-3">
          <div>
            <label className="block text-xs font-bold text-slate-500 uppercase tracking-wider mb-2">Ghi chú (không bắt buộc)</label>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="Vd: Nhập hàng xưởng đợt 03/12, xuất trả NCC..."
              className="w-full text-sm font-medium px-4 py-3 bg-white border border-slate-200 rounded-xl outline-none focus:border-emerald-600 focus:ring-4 focus:ring-emerald-600/15 transition resize-y"
            />
          </div>
          {saveProblems.length > 0 && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-sm font-bold text-red-700 flex gap-2">
              <AlertTriangle size={16} className="flex-shrink-0 mt-0.5" />
              <span>{saveProblems.join(' ')}</span>
            </div>
          )}
          {result && (
            <div className={`p-4 rounded-xl text-sm font-bold flex gap-2 ${result.ok ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'}`}>
              {result.ok ? <CheckCircle2 size={18} className="flex-shrink-0" /> : <AlertTriangle size={18} className="flex-shrink-0" />}
              <span>
                {result.ok
                  ? <>Đã tạo phiếu {actionLabel} #{result.receiptId}{result.totalAmount !== null && result.totalAmount !== undefined ? <> — Tổng tiền: {Number(result.totalAmount).toLocaleString('vi-VN')} đ</> : ''}.</>
                  : <>Tạo phiếu thất bại: {result.message}</>}
              </span>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {canCreate ? (
            <button
              type="button"
              onClick={saveReceipt}
              disabled={!canSave}
              className="px-6 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white text-sm font-bold rounded-xl shadow-md transition cursor-pointer flex items-center gap-2"
            >
              {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
              {saving ? 'Đang lưu phiếu...' : `Lưu phiếu ${direction === 'import' ? 'nhập' : 'xuất'}`}
            </button>
            ) : (
            <LockedButton notice="Bạn không có quyền tạo phiếu Nhập / Xuất kho (cần quyền inventory.receipt.create)." className="px-6 py-3 bg-slate-100 text-slate-400 text-sm font-bold rounded-xl shadow-md justify-center">
              {`Lưu phiếu ${direction === 'import' ? 'nhập' : 'xuất'}`}
            </LockedButton>
            )}
            {result?.ok && (
              <button
                type="button"
                onClick={resetForm}
                className="px-5 py-3 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl hover:bg-slate-50 transition cursor-pointer flex items-center gap-2"
              >
                <RotateCcw size={16} /> Tạo phiếu mới
              </button>
            )}
            {!canSave && lines.length > 0 && (
              <span className="self-center text-xs text-slate-400 font-medium">
                {kind === 'supplier' && !supplierId
                  ? 'Chọn nhà cung cấp ở trên trước khi lưu.'
                  : 'Cần khớp hết SP và nhập số lượng > 0 cho mọi dòng mới lưu được.'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400 leading-relaxed">
            Phiếu loại Nhà cung cấp cần chọn NCC ở trên (Nhanh bắt buộc supplierId).
            Phiếu tạo xong sẽ trừ/cộng tồn kho trên Nhanh.vn ngay — kiểm tra kỹ số lượng trước khi lưu.
          </p>
        </div>
      </div>
    </div>
  );
}
