import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle, CheckCircle2, Download, Link2, Loader2, PackageSearch, RefreshCw,
  Camera, ChevronLeft, ChevronRight, Printer, ScanBarcode, ShieldAlert, Undo2, X,
} from 'lucide-react';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from '../lib/supabase';
import {
  NHANH_EXTENSION_DOWNLOAD_URL, NHANH_EXTENSION_SHA256,
  NHANH_EXTENSION_SHA256_IS_PLACEHOLDER, NHANH_EXTENSION_STORE_URL,
  NHANH_EXTENSION_UPDATE_URL, NHANH_EXTENSION_VERSION,
  NHANH_PAIR_POLL_INTERVAL_MS, NHANH_PAIR_TIMEOUT_MS,
  buildNhanhPairDeviceMessage, classifyNhanhPairResponse,
  getPendingExtensionJob, hasReadyNhanhDevice, isExtensionUpdateAvailable,
  isNhanhPairPollExpired,
  nhanhDeviceBaseline, normalizeNhanhDevice, pingNhanhExtension,
  pollExtensionJob, sendExtensionMessage, wakeNhanhExtension,
} from '../lib/nhanhExtension';
import CameraScanner from './CameraScanner';
import { openProductBarcodeLabelsPrint, productBarcodeCopies, productBarcodeValue, splitBarcodeLabelQueue } from '../lib/productBarcodePrint';
import BulkLostTick from './BulkLostTick';
import { appAlert, appConfirm, appToast } from './AppDialog';
import {
  CARRIER_LABELS, RETURN_CHANNELS, SUGGEST_TYPES, applyBarcodeScan, applyManualReceive,
  aggregateReturnExpectations, applyAmendmentBaseline, applyMissingDisposition, buildAmendmentSheetRows, buildAmendmentSheetText, buildShortTickConfirm,
  buildTickLines, canPipelineNextOrder, canonicalBarcode, carrierKeyFromName, channelFromPlatformName,
  channelFromSaleChannel, depotLabel, formatAlreadyTickedMessage,
  buildTickJobExcelRows,
  isLikelyProductBarcode, isSameOpenOrderCode,
  normalizeBarcode, normalizeOwnerSessionRows, normalizeReturnCanFlags,
  planUnknownLookupFallback, removeTickErrorTrayEntry,
  selectVisibleTickJobs, splitTickJobsByDay, TICK_JOB_ATTENTION_STATUSES, undoLastReceive,
  upsertTickErrorTray,
  ownerSessionStatusLabel, returnOrderBlockReason, selectHandover, shouldAutoTick, stableReturnLineImage, summarizeRefundStatus,
  stableReturnLineKey, summarizeCount, vnDateKey,
} from '../lib/returnWebLogic';

// ============================================================================
// BAN HANG HOAN (slice B, 28/12/2026) — component dung chung desktop/mobile.
// Logic map muc 13-14:
// - Ban ma tra / ma goc / ma san / ID don -> quy ve don goc duy nhat (DB),
//   lay kenh + kho + HVC DON GOC -> tu chon bien ban Nhan HVC hoan ve.
// - Khong bien ban khop: canh bao ro, van tick duoc sau khi xac nhan
//   (don khong vao bien ban nao).
// - Hien san pham ky vong (lookup Nhanh productInfor), ban barcode
//   product_code tung chiec; du / thieu / mat (status 2 Dang khieu nai) /
//   khach giu (receipt) / hoan mot phan.
// - Moi thao tac Nhanh di qua Edge nhanh-return-web; frontend khong bao
//   gio thay cookie/CSRF. Extension tren PC chinh chu tu thuc thi job bang
//   phien Nhanh cua chinh nguoi dung, khong muon phien nguoi khac.
// - Contract device (29/12/2026): status tra device {paired, ready,
//   lastSeenAt, extensionVersion, deviceName} + can flags; pair tra
//   pairingCode, WMS gui extension WMS_PAIR_NHANH_DEVICE. Action
//   lookup/checkAlreadyTicked/tick/jobRetry co the tra
//   {pending:true, extensionJobId, jobId?, message}: WMS gui
//   WMS_NHANH_WAKE roi poll extensionJobStatus {extensionJobId} toi
//   succeeded/failed/unknown va dung result nhu response cu. Mobile ban
//   duoc khi PC chua ready, job cho PC chinh chu va UI noi ro dieu do.
//   Gate UI theo can: PC nut khoa kem ly do, mobile an quan tri (don han
//   che/mapping/job retry/danh sach Owner), giu canh bao + camera.
// - Device ready thi khoi ghep/extension tu thu gon con trang thai gon +
//   nut Quan ly; chi mo lai khi chua ghep / het ready / loi device.
// ============================================================================

async function edgeCall(action, body = {}) {
  const { data, error } = await supabase.functions.invoke('nhanh-return-web', {
    body: { action, ...body },
  });
  if (error) {
    // supabase-js nem loi voi non-2xx; doc body JSON cua Edge de hien
    // dung ma loi (no_handover_mapping, already_ticked_on_nhanh...).
    try {
      const payload = await error.context?.json();
      if (payload) return payload;
    } catch { /* bo qua */ }
    return { ok: false, code: 'edge_error', error: error.message || 'Không gọi được Edge Function nhanh-return-web (chưa deploy?).' };
  }
  return data || { ok: false, code: 'empty_response', error: 'Edge không trả dữ liệu.' };
}

// Loi do PC/extension cua chinh actor chua ghep/chua ready hoac phien Nhanh
// tren PC do het han. Giu ma cu de tuong thich trong luc backend chuyen doi.
const NHANH_DEVICE_ERROR_CODES = new Set([
  'nhanh_session_not_linked', 'nhanh_session_expired',
  'nhanh_device_not_paired', 'device_not_paired', 'extension_not_paired',
  'nhanh_device_not_ready', 'device_not_ready', 'extension_not_ready',
  'nhanh_extension_not_ready', 'pc_not_ready',
  'no_content_script', 'no_nhanh_tab', 'csrf_missing',
]);

function isNhanhDeviceErrorCode(code) {
  return NHANH_DEVICE_ERROR_CODES.has(String(code || '').trim());
}

function nhanhDeviceErrorText(res) {
  const code = String(res?.code || '').trim();
  if (code.includes('not_paired')) {
    return 'PC chính chủ của bạn chưa được ghép extension nên chưa tra cứu/tick được. Ghép PC của chính bạn trước khi bắn tiếp; WMS không mượn phiên của người khác.';
  }
  if (['no_content_script', 'no_nhanh_tab', 'csrf_missing'].includes(code)) {
    return res?.error || 'Tab Nhập hoàn kho trên PC chính chủ chưa sẵn sàng. Extension đang tự kết nối lại.';
  }
  if (code.includes('not_ready')) {
    return 'PC chính chủ của bạn đã ghép nhưng extension chưa sẵn sàng. Mở Chrome trên PC đó, bật extension và đăng nhập Nhanh; job sẽ chờ PC của bạn, không mượn phiên của người khác.';
  }
  if (code === 'nhanh_session_not_linked') {
    return 'PC chính chủ của bạn chưa được ghép extension nên chưa tra cứu/tick được. Bấm Ghép lại PC để ghép PC của chính bạn trước khi bắn tiếp.';
  }
  return 'Phiên Nhanh trên PC chính chủ của bạn đã hết hạn hoặc bị Nhanh từ chối nên chưa tra cứu/tick được. Đăng nhập lại Nhanh trên Chrome của PC đó rồi bấm Ghép lại PC.';
}


// Job chua ro ket qua (unknown/timeout poll/thieu id): cam tick lai cung don
// cho toi khi kiem tra lich su Nhanh, tranh tick chong.
function isExtensionJobUnknownResult(res) {
  if (!res || res.ok) return false;
  return res.pending === true
    || res.job?.status === 'unknown'
    || [
      'extension_job_unknown', 'extension_job_poll_timeout',
      'extension_job_missing_id', 'extension_job_status_unavailable',
      'extension_job_poll_cancelled', 'tick_unknown',
    ].includes(String(res.code || ''));
}

const JOB_STATUS_LABEL = {
  pending: 'Đang chờ PC chính chủ',
  queued: 'Đang chờ PC chính chủ',
  running: 'PC chính chủ đang xử lý',
  sending: 'Đang gửi Nhanh',
  verifying: 'Đang xác minh',
  ticked: 'Đã tick Nhanh',
  already_ticked: 'Đã tick từ trước',
  blocked: 'Bị chặn',
  failed: 'Lỗi, chưa ghi',
  unknown: 'Chưa rõ kết quả',
  cancelled: 'Đã hủy',
};

function playScanSound(kind) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = kind === 'complete' ? [880, 1320] : kind === 'error' ? [220, 180] : [880];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.08, ctx.currentTime + i * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.11 + 0.1);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.11);
      osc.stop(ctx.currentTime + i * 0.11 + 0.11);
    });
    setTimeout(() => ctx.close(), 500);
    navigator.vibrate?.(kind === 'error' ? [80, 40, 80] : kind === 'complete' ? [60, 40, 120] : 40);
  } catch { /* am thanh la phu, khong chan quet */ }
}

function summaryComplete(lines) {
  const s = summarizeCount(lines);
  return s.state === 'complete' && s.received === s.expected;
}

// Anh san pham tu nhieu nguon khac nhau (order_products local, yeu cau tra
// san, danh muc ton kho, lookup Nhanh): lay truong anh dau tien co gia tri.
// Provisional local hien anh neu co; lookup ve giu nguyen anh da hien de
// khong nhay, chi bo sung anh Nhanh khi provisional chua co anh.
function pickProductImage(row) {
  if (!row || typeof row !== 'object') return '';
  const direct = [row.image, row.image_url, row.imageUrl, row.thumbnail,
    row.thumbnail_url, row.thumbnailUrl, row.avatar, row.photo, row.picture];
  for (const value of direct) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  for (const list of [row.image_urls, row.imageUrls, row.images]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) return item.trim();
      const url = item?.url || item?.image_url || item?.imageUrl;
      if (typeof url === 'string' && url.trim()) return url.trim();
    }
  }
  return '';
}

// Gop kiem dem da ban trong luc cho lookup (provisional) vao dong da doi
// chieu Nhanh, theo productId: giu received/manualReceived + phan loai
// thieu nguoi ban da chon. Anh provisional da hien thi giu nguyen URL de
// inspect ve khong tai lai anh/remount gay nhay; chua co moi lay anh Nhanh.
// SL da dem vuot ky vong Nhanh thi gioi han ve ky vong (clamped=true de
// panel bao ro, hang thua tach rieng khong tick vao don nay).
function mergeCountedLines(verifiedLines, countedLines) {
  const countedByProduct = new Map();
  const countedByCode = new Map();
  (countedLines || []).forEach((l) => {
    const key = String(l.productId ?? '');
    if (key && !countedByProduct.has(key)) countedByProduct.set(key, l);
    const code = normalizeBarcode(l.productCode);
    if (code && !countedByCode.has(code)) countedByCode.set(code, l);
  });
  let clamped = false;
  const lines = (verifiedLines || []).map((line) => {
    // Theo productId la chinh; dong local thieu productId thi doi chieu
    // barcode de khong mat so da dem o buoc provisional.
    const counted = countedByProduct.get(String(line.productId ?? ''))
      || countedByCode.get(normalizeBarcode(line.productCode));
    if (!counted) return line;
    countedByProduct.delete(String(counted.productId ?? ''));
    countedByCode.delete(normalizeBarcode(counted.productCode));
    const cap = Math.min(Number(line.expectedReturn ?? line.quantity ?? 0), Number(line.quantity ?? 0));
    const received = Math.min(Math.max(0, Number(counted.received || 0)), Math.max(0, cap));
    if (received !== Number(counted.received || 0)) clamped = true;
    return {
      ...line,
      received,
      manualReceived: Math.min(Math.max(0, Number(counted.manualReceived || 0)), received),
      missingDisposition: counted.missingDisposition || line.missingDisposition,
      userChangedDisposition: Boolean(counted.userChangedDisposition),
      image: stableReturnLineImage(line.image, counted.image),
    };
  });
  return { lines, clamped };
}

export default function BanHangHoanPanel({ compact = false }) {
  const [statusData, setStatusData] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [pairing, setPairing] = useState(null);
  // Ghep PC/extension 1 cham: pairBusy = dang ping/tao ma/gui,
  // pairPending = dang cho dang nhap/ready, panel poll status toi ~5 phut.
  const [pairBusy, setPairBusy] = useState(false);
  const [pairPending, setPairPending] = useState(false);
  // Phan biet trang thai cho: 'login' | 'csrf' | 'ready' | 'unknown'.
  // Nut ghep + thong diep doi theo tung trang thai.
  const [pairPendingKind, setPairPendingKind] = useState('login');
  const [pairMessage, setPairMessage] = useState(null); // {tone, text}
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  // Loi device cua actor (chua ghep/chua ready/phien tren PC het han):
  // giu banner + nut Ghep lai PC, dong thoi mo lai khoi ghep/extension.
  const [deviceError, setDeviceError] = useState(null); // {code, text}
  // Device ready thi thu gon; nut Quan ly mo ghep lai/thu hoi/tai extension
  // (+ danh sach Owner tren PC neu backend tra).
  const [showDeviceManage, setShowDeviceManage] = useState(false);
  // Job dang cho extension tren PC chinh chu: {action, extensionJobId,
  // jobId, message}. Banner rieng, khong bi scanMessage ghi de.
  const [, setExtensionJobWait] = useState(null);
  // Tick unknown: khoa tick lai cung don cho toi khi huy don/kiem tra tay.
  const [tickUnknownBlocked, setTickUnknownBlocked] = useState(false);
  const [revokingUserId, setRevokingUserId] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [oldJobs, setOldJobs] = useState([]);
  const [jobsExpanded, setJobsExpanded] = useState(false);
  const [oldJobsExpanded, setOldJobsExpanded] = useState(false);
  const [showHandovers, setShowHandovers] = useState(false);
  const [sheetPopup, setSheetPopup] = useState(null);
  const [showRestricted, setShowRestricted] = useState(false);
  const [jobsCanRetry, setJobsCanRetry] = useState(false);
  const [exportingJobs, setExportingJobs] = useState(false);
  const [busy, setBusy] = useState(false);
  // Loading rieng cho tra don/tick don dang mo: nen blur + spinner tron,
  // xong tick bao toast goc (appToast), khong dung log/banner vang.
  const [scanLoading, setScanLoading] = useState(false);
  const [tickLoadingOrderId, setTickLoadingOrderId] = useState(null);

  const [scanCode, setScanCode] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [candidateScanCode, setCandidateScanCode] = useState('');
  // current.lookupVerified=false: dong local provisional (ban barcode dem
  // truoc trong luc cho lookup Nhanh, chua tick duoc). =true: da doi chieu
  // Nhanh, auto-tick/nut Tick moi mo.
  const [current, setCurrent] = useState(null); // {order, returnRow, channel, depotId, carrierKey, lines, scanKind, scannedCode, lookupVerified}
  const [barcode, setBarcode] = useState('');
  const [scanMessage, setScanMessage] = useState(null); // {tone, text}
  // Khay loi ghim: tick loi/unknown/blocked giu tren man hinh toi khi
  // xu ly xong, khong bi don tiep theo/job thanh cong day mat.
  const [tickErrorTray, setTickErrorTray] = useState([]);
  // Pipeline: 1 tick dang chay nen (don truoc) trong luc mo don tiep theo.
  const [pipelineTick, setPipelineTick] = useState(null); // {orderId, startedAt}
  const [receiveHistory, setReceiveHistory] = useState([]); // stack nhan cuoi de hoan tac
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  // Hang cho tem barcode 3 tem/hang (105x22): bam In barcode chi them tem
  // vao cho treo (luu localStorage tren may nay, ai bam tiep cung duoc),
  // du 3 tem tu mo hop thoai in hang day, phan le treo lai. Chua du van
  // bam In ngay trong panel treo de in luon (tem trong con lai bo trong).
  const [barcodeLabelQueue, setBarcodeLabelQueue] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem('wms-return-barcode-label-queue-v1') || '[]');
      return Array.isArray(saved) ? saved.filter((item) => item?.code).slice(0, 99) : [];
    } catch { return []; }
  });
  useEffect(() => {
    try { window.localStorage.setItem('wms-return-barcode-label-queue-v1', JSON.stringify(barcodeLabelQueue)); } catch { /* bo qua */ }
  }, [barcodeLabelQueue]);
  useEffect(() => {
    const onStorage = (event) => {
      if (event.key !== 'wms-return-barcode-label-queue-v1') return;
      try {
        const saved = JSON.parse(event.newValue || '[]');
        if (Array.isArray(saved)) setBarcodeLabelQueue(saved.filter((item) => item?.code).slice(0, 99));
      } catch { /* bo qua */ }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const handleQueueBarcodeLabel = (line) => {
    const code = productBarcodeValue(line);
    if (!code) { appAlert('Sản phẩm chưa có barcode số trong tồn kho.'); return; }
    const copies = productBarcodeCopies(line);
    const additions = Array.from({ length: copies }, (_, index) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${index}`,
      name: line?.name || '', code,
    }));
    const next = [...barcodeLabelQueue, ...additions].slice(0, 99);
    const { ready, waiting } = splitBarcodeLabelQueue(next);
    if (ready.length) {
      const result = openProductBarcodeLabelsPrint(ready);
      if (!result.ok) { setBarcodeLabelQueue(next); appAlert(result.error); return; }
      setBarcodeLabelQueue(waiting);
      appToast(`Đủ ${ready.length} tem — đang mở in barcode`, 'success', {
        detail: waiting.length ? `Còn ${waiting.length}/3 tem treo chờ lượt sau.` : 'Hàng chờ tem đã trống.',
      });
      return;
    }
    setBarcodeLabelQueue(next);
    appToast(`Đã thêm ${copies} tem vào hàng chờ (${next.length}/3)`, 'info', {
      detail: 'Đủ 3 tem tự mở in, hoặc bấm In ngay ở panel tem đang chờ.',
    });
  };
  const handlePrintBarcodeQueueNow = () => {
    if (!barcodeLabelQueue.length) return;
    const result = openProductBarcodeLabelsPrint(barcodeLabelQueue);
    if (!result.ok) { appAlert(result.error); return; }
    setBarcodeLabelQueue([]);
    appToast(`Đang mở in ${result.copies} tem barcode`, 'success');
  };
  const [carouselOrderId, setCarouselOrderId] = useState(null);
  const productCarouselRef = useRef(null);
  const carouselScrollLockRef = useRef(false);
  const scanLoadingCountRef = useRef(0);

  const [restrictedForm, setRestrictedForm] = useState({ code: '', codeKind: 'auto', reason: '', expiresAt: '' });
  const [mappingForm, setMappingForm] = useState({
    channel: 'tiktok', depotId: 180540, carrierKey: 'JT', handoverId: '', handoverLabel: '', status: 'active',
  });

  const scanRef = useRef(null);
  const sheetCopyRef = useRef(null);
  const barcodeRef = useRef(null);
  const tickingRef = useRef(false);
  const tickUnknownBlockedRef = useRef(false);
  useEffect(() => { tickUnknownBlockedRef.current = tickUnknownBlocked; }, [tickUnknownBlocked]);
  const lastBarcodeRef = useRef({ code: '', at: 0, orderId: null });
  const [autoTicking, setAutoTicking] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const currentRef = useRef(null);
  const statusDataRef = useRef(null);
  useEffect(() => { statusDataRef.current = statusData; }, [statusData]);
  useEffect(() => { currentRef.current = current; }, [current]);
  const currentOrderId = current?.order?.id;
  useEffect(() => {
    if (!currentOrderId) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [currentOrderId]);
  const focusIncompleteLine = useCallback((lines, preferredIndex = 0) => {
    if (!lines?.length) { setActiveLineIndex(0); return; }
    const incomplete = (line) => Number(line.expectedReturn || 0) > Number(line.received || 0);
    if (incomplete(lines[preferredIndex])) { setActiveLineIndex(preferredIndex); return; }
    for (let offset = 1; offset <= lines.length; offset += 1) {
      const index = (preferredIndex + offset) % lines.length;
      if (incomplete(lines[index])) { setActiveLineIndex(index); return; }
    }
    setActiveLineIndex(Math.min(preferredIndex, lines.length - 1));
  }, []);
  if (currentOrderId && String(carouselOrderId) !== String(currentOrderId)) {
    setCarouselOrderId(currentOrderId);
    focusIncompleteLine(current.lines, 0);
  }
  useEffect(() => {
    const carousel = productCarouselRef.current;
    if (!carousel || !current?.lines?.length) return;
    const slide = carousel.children[activeLineIndex];
    if (!slide) return;
    carouselScrollLockRef.current = true;
    carousel.scrollTo({ left: slide.offsetLeft - carousel.offsetLeft, behavior: 'smooth' });
    const timer = setTimeout(() => { carouselScrollLockRef.current = false; }, 450);
    return () => clearTimeout(timer);
  }, [activeLineIndex, currentOrderId, current?.lines?.length]);
  // Popup Don han che / Bien ban map tay: Esc dong, khong xo day giao dien.
  useEffect(() => {
    if (!showRestricted && !showHandovers && !sheetPopup) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') { setShowRestricted(false); setShowHandovers(false); setSheetPopup(null); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showRestricted, showHandovers, sheetPopup]);
  useEffect(() => {
    if (sheetPopup) setTimeout(() => sheetCopyRef.current?.focus(), 50);
  }, [sheetPopup]);
  // The he mo don: huy don / mo don khac thi ket qua lookup den muon cua
  // don cu bi bo, khong ghi de don dang ban.
  const openGenRef = useRef(0);
  // Anh SP da thay (lookup Nhanh / local) theo productId + barcode, de don
  // sau cung SP hien anh ngay o buoc provisional.
  const productImageCacheRef = useRef(new Map());
  const pipelineErrorLockRef = useRef(false);
  const pipelineTickRef = useRef(null);
  const progressTickedRef = useRef(new Set());
  const tickErrorTrayRef = useRef([]);
  const [pipelineErrorLocked, setPipelineErrorLocked] = useState(false);
  const productBarcodeCacheRef = useRef(new Map()); // code -> inventory row|null (tra tung ma)
  const barcodeLookupPendingRef = useRef(false);
  const mountedRef = useRef(true);
  const pairPollTimerRef = useRef(null);
  const pairPollGenRef = useRef(0);
  // Unmount: huy poll ghep device, chan moi setState/toast den muon.
  // Poll extension job tu dung qua shouldContinue=mountedRef.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pairPollGenRef.current += 1;
      if (pairPollTimerRef.current) clearTimeout(pairPollTimerRef.current);
      pairPollTimerRef.current = null;
    };
  }, []);

  const beginScanLoading = () => {
    scanLoadingCountRef.current += 1;
    setScanLoading(true);
  };
  const endScanLoading = () => {
    scanLoadingCountRef.current = Math.max(0, scanLoadingCountRef.current - 1);
    if (!scanLoadingCountRef.current) setScanLoading(false);
  };

  // Device cua chinh actor tu status.device {paired, ready, lastSeenAt,
  // extensionVersion, deviceName}; normalize co fallback session cu.
  const device = useMemo(() => normalizeNhanhDevice(statusData), [statusData]);
  const mappings = useMemo(() => statusData?.mappings || [], [statusData]);
  const visibleJobs = useMemo(
    () => selectVisibleTickJobs(jobs, jobsExpanded),
    [jobs, jobsExpanded],
  );
  const attentionJobCount = useMemo(
    () => jobs.filter((job) => TICK_JOB_ATTENTION_STATUSES.has(job.status)).length,
    [jobs],
  );
  const todayMappings = useMemo(
    () => mappings.filter((m) => m.status === 'active'
      && String(m.session_date || '').slice(0, 10) === vnDateKey()),
    [mappings],
  );
  const duplicateMappingCount = useMemo(() => {
    const seen = new Set();
    let duplicates = 0;
    for (const m of todayMappings) {
      const key = `${m.channel}|${m.depot_id}|${m.carrier_key}`;
      if (seen.has(key)) duplicates += 1;
      seen.add(key);
    }
    return duplicates;
  }, [todayMappings]);
  // Gate theo can flags cua status. deviceManage chap nhan ca ten moi
  // (deviceManage/pairDevice/extensionManage) lan sessionManage cu.
  const can = useMemo(() => {
    const base = normalizeReturnCanFlags(statusData, jobsCanRetry);
    const raw = statusData?.can || {};
    return {
      ...base,
      deviceManage: Boolean(
        raw.deviceManage ?? raw.pairDevice ?? raw.extensionManage ?? base.sessionManage,
      ),
    };
  }, [statusData, jobsCanRetry]);
  const ownerSessions = useMemo(
    () => normalizeOwnerSessionRows(statusData?.sessions),
    [statusData],
  );
  // Device ready + khong loi device -> thu gon khoi ghep/extension, chi
  // trang thai gon + Quan ly (ca PC/mobile). Chua ghep/het ready thi mo.
  const deviceReady = Boolean(statusData) && device.paired && device.ready && !deviceError;
  const extensionUpdateAvailable = device.paired &&
    isExtensionUpdateAvailable(device.extensionVersion, NHANH_EXTENSION_VERSION);
  const deviceExpanded = Boolean(statusData) && (!deviceReady || showDeviceManage);
  // Khong tai danh muc ton kho 10k dong nua: chi tra dung product_id cua
  // don dang mo (khi order_products thieu barcode/ten) hoac dung 1 barcode
  // vua ban (phan biet sai SP), co cache theo ma trong phien.
  const fetchInventoryByProductIds = useCallback(async (productIds) => {
    const ids = [...new Set((productIds || []).filter((id) => id != null && String(id) !== '').map(String))];
    if (!ids.length) return new Map();
    const { data } = await supabase.from('product_inventories')
      .select('product_id, product_code, product_name')
      .in('product_id', ids);
    return new Map((data || []).map((row) => [String(row.product_id), row]));
  }, []);
  const fetchInventoryByBarcode = useCallback(async (rawCode) => {
    const code = normalizeBarcode(rawCode);
    if (!code) return null;
    if (productBarcodeCacheRef.current.has(code)) return productBarcodeCacheRef.current.get(code);
    const { data } = await supabase.from('product_inventories')
      .select('product_id, product_code, product_name')
      .ilike('product_code', code.replace(/[%_]/g, ''))
      .limit(1);
    const row = data?.[0] || null;
    productBarcodeCacheRef.current.set(code, row);
    return row;
  }, []);

  // Loi do device cua minh: hien ro + mo khoi ghep de bam Ghep lai PC.
  // Khong tu xoa khi refresh status (device co the ready nhung Nhanh van
  // tu choi phien) — chi xoa khi ghep/job thanh cong.
  const noteDeviceError = useCallback((res) => {
    if (!isNhanhDeviceErrorCode(res?.code)) return false;
    setDeviceError({ code: res.code, text: nhanhDeviceErrorText(res) });
    setShowDeviceManage(true);
    return true;
  }, []);

  const refreshStatus = useCallback(async () => {
    const res = await edgeCall('status');
    if (res.ok) {
      setStatusData(res);
      setStatusError('');
    } else {
      setStatusError(res.error || 'Không đọc được trạng thái PC/extension Nhanh.');
    }
    return res;
  }, []);

  // jobs chi la hom nay; job cu loi/chua ro nam o unresolvedOldJobs.
  // Loc lai o frontend de Edge cu tra gop cung khong tron vao hom nay.
  const applyJobsResponse = useCallback((res, todayLimit = 50) => {
    const { todayJobs, oldUnresolvedJobs } = splitTickJobsByDay(
      [...(res.jobs || []), ...(res.unresolvedOldJobs || [])],
      res.dateKey || vnDateKey(),
    );
    setJobs(todayJobs.slice(0, todayLimit));
    setOldJobs(oldUnresolvedJobs);
    setJobsCanRetry(Boolean(res.canRetry));
    return todayJobs;
  }, []);

  const refreshJobs = useCallback(async () => {
    const res = await edgeCall('listJobs');
    if (res.ok) applyJobsResponse(res);
    return res;
  }, [applyJobsResponse]);

  const handleExportJobsExcel = useCallback(async () => {
    setExportingJobs(true);
    try {
      const res = await edgeCall('listJobs', { limit: 1000 });
      if (!res.ok) throw new Error(res.error || 'Không đọc được job tick hôm nay.');
      const todayJobs = applyJobsResponse(res);
      if (!todayJobs.length) {
        appToast('Hôm nay chưa có job tick nào để xuất Excel.');
        return;
      }
      const XLSX = await import('xlsx');
      const rows = buildTickJobExcelRows(todayJobs);
      const worksheet = XLSX.utils.json_to_sheet(rows);
      worksheet['!cols'] = [
        { wch: 20 }, { wch: 20 }, { wch: 16 }, { wch: 22 }, { wch: 22 },
        { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 16 },
        { wch: 16 }, { wch: 34 }, { wch: 24 }, { wch: 10 }, { wch: 10 },
        { wch: 10 }, { wch: 13 }, { wch: 14 }, { wch: 20 }, { wch: 28 },
        { wch: 36 }, { wch: 14 }, { wch: 14 },
      ];
      worksheet['!autofilter'] = { ref: worksheet['!ref'] };
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Job tick hôm nay');
      XLSX.writeFile(workbook, `job-tick-hoan-${res.dateKey || vnDateKey()}.xlsx`);
    } catch (err) {
      appAlert(err?.message || 'Không xuất được Excel job tick hôm nay.');
    } finally {
      setExportingJobs(false);
    }
  }, [applyJobsResponse]);

  // Action co the chay qua extension tren PC chinh chu: neu Edge tra
  // {pending:true, extensionJobId, jobId?, message} thi gui WMS_NHANH_WAKE
  // (tren mobile wake khong toi PC, job van cho PC chinh chu) roi poll
  // extensionJobStatus toi succeeded/failed/unknown; result tra ve dung
  // nhu response cu cua action. Khong pending thi tra nguyen response.
  const edgeCallWithExtensionJob = useCallback(async (action, body = {}, options = {}) => {
    // Wake dung 1 lan, sau khi Edge tra pending kem extensionJobId/jobId
    // o duoi; khong wake truoc khi chua co job (tranh danh thuc thua).
    const initial = await edgeCall(action, body);
    const pendingJob = getPendingExtensionJob(initial);
    if (!pendingJob) return initial;
    if (mountedRef.current) {
      setExtensionJobWait({
        action,
        extensionJobId: pendingJob.extensionJobId,
        jobId: pendingJob.jobId,
        message: pendingJob.message,
      });
    }
    // Wake khong chan poll: extension co the dang ngu, mobile khong co
    // extension; poll status moi la duong theo doi ket qua chinh.
    void wakeNhanhExtension({
      extensionJobId: pendingJob.extensionJobId,
      jobId: pendingJob.jobId,
      supabaseUrl: SUPABASE_URL,
      anonKey: SUPABASE_ANON_KEY,
    });
    try {
      return await pollExtensionJob(initial, {
        fetchStatus: (extensionJobId) => edgeCall('extensionJobStatus', { extensionJobId }),
        shouldContinue: () => mountedRef.current,
        onPending: ({ message, progress }) => {
          if (!mountedRef.current) return;
          if (progress) options.onProgress?.(progress);
          setExtensionJobWait((prev) => (prev
            && String(prev.extensionJobId) === String(pendingJob.extensionJobId)
            ? { ...prev, message: message || prev.message }
            : prev));
        },
      });
    } finally {
      if (mountedRef.current) {
        setExtensionJobWait((prev) => (prev
          && String(prev.extensionJobId) === String(pendingJob.extensionJobId)
          ? null
          : prev));
      }
    }
  }, []);

  useEffect(() => {
    // Nap trang thai phien/job + danh muc barcode khi mo trang.
    let cancelled = false;
    (async () => {
      await refreshStatus();
      if (!cancelled) await refreshJobs();
    })();
    scanRef.current?.focus();
    return () => { cancelled = true; };
  }, [refreshStatus, refreshJobs]);

  // --- PC/extension cua toi (moi nguoi ghep PC chinh chu cua minh) --------
  const handlePair = async () => {
    if (pairBusy || pairPending) return;
    const baseline = nhanhDeviceBaseline(device);
    setBusy(true);
    const res = await edgeCall('pair');
    setBusy(false);
    if (res.ok && res.pairingCode) {
      setPairing(res);
      // Ma thu cong nhap vao extension tren PC chinh chu; WMS poll status
      // toi khi device ready thi tu thu gon, khong can bam lam moi.
      startPairPoll(
        baseline,
        'Đã tạo mã ghép thủ công. Nhập mã vào extension trên Chrome của PC chính chủ đã đăng nhập Nhanh của bạn; WMS tự kiểm tra trạng thái PC tối đa ~5 phút.',
        'ready',
      );
    } else {
      appAlert(res.error || 'Không tạo được mã ghép.');
    }
  };

  const stopPairPoll = useCallback(() => {
    pairPollGenRef.current += 1;
    if (pairPollTimerRef.current) clearTimeout(pairPollTimerRef.current);
    pairPollTimerRef.current = null;
    if (mountedRef.current) setPairPending(false);
  }, []);

  // Extension dang cho dang nhap Nhanh / cho CSRF / cho device ready
  // (hoac chua phan hoi): poll status toi ~5 phut, chi bao thanh cong khi
  // device paired+ready moi so voi baseline (tranh bao gia khi PC cu
  // dang ready san luc ghep lai).
  const startPairPoll = useCallback((baseline, message, kind = 'login') => {
    stopPairPoll();
    const gen = pairPollGenRef.current;
    const startedAt = Date.now();
    setPairPending(true);
    setPairPendingKind(kind);
    setPairMessage({ tone: 'warn', text: message });
    const tick = async () => {
      if (!mountedRef.current || pairPollGenRef.current !== gen) return;
      const res = await edgeCall('status');
      if (!mountedRef.current || pairPollGenRef.current !== gen) return;
      if (res.ok) {
        setStatusData(res);
        setStatusError('');
        if (hasReadyNhanhDevice(normalizeNhanhDevice(res), baseline)) {
          stopPairPoll();
          setPairing(null);
          setDeviceError(null);
          // PC ready thi tu thu gon khoi ghep/extension.
          setShowDeviceManage(false);
          setShowInstallHelp(false);
          setPairMessage({ tone: 'ok', text: 'PC chính chủ của bạn đã ghép và sẵn sàng tự tick qua extension.' });
          appToast('PC chính chủ đã sẵn sàng.', 'success');
          refreshStatus();
          return;
        }
      }
      if (isNhanhPairPollExpired(startedAt)) {
        stopPairPoll();
        setPairMessage({
          tone: 'error',
          text: 'Hết ~5 phút chờ ghép, PC chính chủ chưa báo sẵn sàng (mã ghép có thể đã hết hạn). Kiểm tra Chrome trên PC của bạn còn mở, extension còn bật, đã đăng nhập tài khoản Nhanh của bạn và mở/tải lại trang Nhập hoàn kho trên Nhanh nếu extension yêu cầu, rồi bấm Ghép PC để tạo mã mới — hoặc dùng Tạo mã ghép thủ công.',
        });
        appToast('PC chính chủ chưa sẵn sàng sau ~5 phút chờ.', 'error');
        return;
      }
      pairPollTimerRef.current = setTimeout(tick, NHANH_PAIR_POLL_INTERVAL_MS);
    };
    pairPollTimerRef.current = setTimeout(tick, NHANH_PAIR_POLL_INTERVAL_MS);
  }, [refreshStatus, stopPairPoll]);

  // Ghep PC 1 cham: ping extension -> pair lay pairingCode -> gui
  // WMS_PAIR_NHANH_DEVICE thang cho extension (ma khong hien tren man
  // hinh, khong log). Chua cai extension thi hien huong dan tai/cai (PC)
  // va giu nguyen ma ghep thu cong. Tren mobile khong ghep duoc tai cho:
  // huong dan mo PC chinh chu, job van cho PC do chu khong muon phien.
  const handlePairDevice = async () => {
    if (pairBusy || pairPending) return;
    setPairBusy(true);
    setPairMessage(null);
    setShowInstallHelp(false);
    // Ma ghep thu cong dang hien (neu co) se bi vo hieu khi tao ma moi.
    setPairing(null);
    try {
      // Baseline device truoc khi ghep de poll nhan dien PC ready moi.
      let baseline = nhanhDeviceBaseline(device);
      const statusRes = await edgeCall('status');
      if (!mountedRef.current) return;
      if (statusRes.ok) {
        setStatusData(statusRes);
        setStatusError('');
        baseline = nhanhDeviceBaseline(normalizeNhanhDevice(statusRes));
      }

      const ping = await pingNhanhExtension();
      if (!mountedRef.current) return;
      if (!ping.installed) {
        setShowInstallHelp(true);
        setPairMessage({
          tone: 'warn',
          text: compact
            ? 'Chưa thấy extension Nhanh trên trình duyệt này. Mở WMS trên PC chính chủ của bạn bằng Chrome để tải/cài extension và bấm Ghép PC, hoặc tạo mã ghép thủ công rồi nhập vào extension trên PC đó.'
            : 'Chưa thấy extension Nhanh trên Chrome này. Tải/cài extension theo hướng dẫn bên dưới rồi bấm Ghép PC lại — hoặc dùng Tạo mã ghép thủ công.',
        });
        appToast('Chưa thấy extension Nhanh.', 'error');
        return;
      }

      const pairRes = await edgeCall('pair');
      if (!mountedRef.current) return;
      if (!pairRes.ok || !pairRes.pairingCode) {
        appAlert(pairRes.error || 'Không tạo được mã ghép để gửi cho extension.');
        return;
      }
      const message = buildNhanhPairDeviceMessage({
        pairingCode: pairRes.pairingCode,
        supabaseUrl: SUPABASE_URL,
        anonKey: SUPABASE_ANON_KEY,
      });
      if (!message) {
        appAlert('Thiếu cấu hình Supabase (URL/anon key) nên chưa gửi được yêu cầu ghép PC cho extension.');
        return;
      }

      const sent = await sendExtensionMessage(message, { timeoutMs: NHANH_PAIR_TIMEOUT_MS });
      if (!mountedRef.current) return;
      if (!sent.ok) {
        if (sent.reason === 'timeout') {
          // Extension co the van dang xu ly: khong ket luan that bai,
          // chuyen sang poll status nhu nhanh pending.
          startPairPoll(baseline, 'Extension chưa phản hồi kết quả ghép PC. WMS đang tự kiểm tra trạng thái PC tối đa ~5 phút — giữ Chrome trên PC chính chủ mở, hoàn tất đăng nhập Nhanh và mở/tải lại trang Nhập hoàn kho trên Nhanh nếu được yêu cầu.', 'unknown');
        } else {
          setShowInstallHelp(true);
          setPairMessage({
            tone: 'error',
            text: 'Không gửi được yêu cầu tới extension. Kiểm tra extension còn bật trên Chrome này rồi thử lại, hoặc dùng Tạo mã ghép thủ công.',
          });
          appToast('Không gửi được yêu cầu tới extension.', 'error');
        }
        return;
      }

      const result = classifyNhanhPairResponse(sent.response);
      if (result.kind === 'ok') {
        setPairing(null);
        setDeviceError(null);
        // Extension bao ghep xong: doc lai status, device ready thi tu
        // thu gon; chua ready thi poll tiep toi khi PC bao ready.
        const fresh = await refreshStatus();
        if (!mountedRef.current) return;
        const freshDevice = fresh?.ok ? normalizeNhanhDevice(fresh) : null;
        if (freshDevice?.paired && freshDevice.ready) {
          setShowDeviceManage(false);
          setShowInstallHelp(false);
          setPairMessage({ tone: 'ok', text: 'PC chính chủ của bạn đã ghép và sẵn sàng tự tick qua extension.' });
          appToast('PC chính chủ đã sẵn sàng.', 'success');
        } else {
          startPairPoll(baseline, 'Đã gửi yêu cầu ghép PC, đang chờ PC chính chủ báo sẵn sàng. Giữ Chrome mở, bảo đảm extension còn bật và đã đăng nhập Nhanh; WMS tự kiểm tra tối đa ~5 phút.', 'ready');
        }
      } else if (result.kind === 'pendingLogin') {
        startPairPoll(baseline, 'Đang chờ đăng nhập Nhanh: hoàn tất đăng nhập tài khoản Nhanh của bạn trên Chrome của PC chính chủ, rồi mở/tải lại trang Nhập hoàn kho trên Nhanh. WMS tự kiểm tra tối đa ~5 phút, không cần bấm lại.', 'login');
      } else if (result.kind === 'pendingCsrf') {
        startPairPoll(baseline, 'Đang chờ extension sẵn sàng trên Nhanh: mở trang Nhập hoàn kho trên Nhanh rồi tải lại trang (hoặc thao tác để phát sinh request thật) nếu extension yêu cầu. WMS tự kiểm tra tối đa ~5 phút, không cần bấm lại.', 'csrf');
      } else if (result.kind === 'pendingReady') {
        startPairPoll(baseline, 'Đã ghép PC, đang chờ PC chính chủ báo sẵn sàng. Giữ Chrome mở, bảo đảm extension còn bật và đã đăng nhập Nhanh; WMS tự kiểm tra tối đa ~5 phút.', 'ready');
      } else if (result.kind === 'rejectedPending') {
        startPairPoll(baseline, 'Nhanh từ chối kiểm chứng phiên trên PC chính chủ. Đăng nhập lại tài khoản Nhanh của bạn rồi mở/tải lại trang Nhập hoàn kho trên Nhanh; extension sẽ tự thử lại và WMS tự kiểm tra tối đa ~5 phút, không cần bấm lại.', 'rejected');
      } else if (result.kind === 'rejected') {
        setPairMessage({
          tone: 'error',
          text: 'Nhanh từ chối phiên hiện tại trên PC chính chủ (cookie hết hạn hoặc đã bị đăng xuất) nên PC chưa sẵn sàng. Đăng nhập lại tài khoản Nhanh của bạn, mở/tải lại trang Nhập hoàn kho trên Nhanh rồi bấm Ghép PC lại.',
        });
        appToast('Nhanh từ chối phiên, PC chưa sẵn sàng.', 'error');
      } else {
        setPairMessage({
          tone: 'error',
          text: `${result.message} Thử bấm Ghép PC lại, hoặc dùng Tạo mã ghép thủ công.`,
        });
        appToast('Ghép PC thất bại.', 'error');
      }
    } finally {
      if (mountedRef.current) setPairBusy(false);
    }
  };

  // Danh thuc extension tren PC nay (WMS_NHANH_WAKE) roi doc lai status.
  // Tren mobile wake khong toi PC chinh chu: chi lam moi trang thai, job
  // van cho PC do chu khong muon phien nguoi khac.
  const handleWakeDevice = async () => {
    setBusy(true);
    await wakeNhanhExtension();
    const res = await refreshStatus();
    setBusy(false);
    if (!mountedRef.current) return;
    const freshDevice = res?.ok ? normalizeNhanhDevice(res) : null;
    if (freshDevice?.paired && freshDevice.ready) {
      setDeviceError(null);
      setShowDeviceManage(false);
      appToast('PC chính chủ đã sẵn sàng.', 'success');
    } else if (freshDevice?.paired) {
      appToast(
        compact
          ? 'PC chính chủ đã ghép nhưng chưa sẵn sàng. Mở Chrome trên PC đó, bật extension và đăng nhập Nhanh.'
          : 'PC đã ghép nhưng chưa sẵn sàng. Kiểm tra extension còn bật và đã đăng nhập Nhanh trên Chrome này.',
        'error',
      );
    } else {
      appToast('PC chính chủ chưa được ghép extension.', 'error');
    }
  };

  const handleRevoke = async () => {
    if (!(await appConfirm('Thu hồi ghép PC chính chủ của bạn trong WMS? Extension trên PC đó sẽ không còn nhận job tick của bạn; muốn thu hồi thật phiên Nhanh cần đăng xuất/đổi mật khẩu tài khoản Nhanh của bạn. Sau khi thu hồi, bạn phải ghép lại PC mới bắn được.'))) return;
    setBusy(true);
    const res = await edgeCall('revoke');
    setBusy(false);
    appToast(res.ok ? 'Đã thu hồi ghép PC của bạn trong WMS.' : (res.error || 'Thu hồi thất bại.'), res.ok ? 'success' : 'error');
    refreshStatus();
  };

  // Owner thu hoi ghep/phien cua tung nguoi neu backend tra sessions[]
  // (chi metadata, khong thay cookie).
  const handleRevokeUserSession = async (row) => {
    if (!can.isOwner) return;
    const who = row.name || row.email || row.userId;
    if (!(await appConfirm(`Thu hồi ghép PC/phiên Nhanh của ${who}${row.email && row.name ? ` (${row.email})` : ''}? Người này sẽ phải tự ghép lại PC chính chủ mới bắn được.`))) return;
    setRevokingUserId(row.userId);
    const res = await edgeCall('revokeUserSession', { userId: row.userId });
    setRevokingUserId(null);
    appToast(res.ok ? `Đã thu hồi ghép PC của ${who}.` : (res.error || 'Thu hồi thất bại.'), res.ok ? 'success' : 'error');
    refreshStatus();
  };

  const handleMappingChannelChange = (channel) => {
    setMappingForm((prev) => ({ ...prev, channel, handoverId: '', handoverLabel: '' }));
  };

  // Map tay bien ban hom nay: nguoi dung tu nhap ma/nhan bien ban theo
  // kenh+kho+HVC, khong lay danh sach tu Nhanh. Chong trung: to hop hom
  // nay da co bien ban khac thi hoi thay the, trung dung ma thi bao da co.
  const handleSaveMapping = async () => {
    if (!can.handoverMappingManage) return;
    const handoverId = Number(mappingForm.handoverId);
    if (!Number.isInteger(handoverId) || handoverId <= 0) {
      appAlert('Nhập mã biên bản hôm nay (số) để map tay.');
      return;
    }
    const today = vnDateKey();
    const existing = (statusDataRef.current?.mappings || mappings).filter((m) => (
      m.status === 'active'
      && String(m.session_date || '').slice(0, 10) === today
      && m.channel === mappingForm.channel
      && Number(m.depot_id) === Number(mappingForm.depotId)
      && m.carrier_key === mappingForm.carrierKey
    ));
    if (existing.some((m) => Number(m.handover_id) === handoverId)) {
      appToast('Tổ hợp này hôm nay đã map đúng biên bản đó.', 'success');
      return;
    }
    if (existing.length) {
      const labels = existing.map((m) => m.handover_label || m.handover_id).join(', ');
      const ok = await appConfirm(
        `Tổ hợp ${RETURN_CHANNELS[mappingForm.channel].label} · ${depotLabel(mappingForm.depotId)} · ${CARRIER_LABELS[mappingForm.carrierKey]} hôm nay đã map: ${labels}. Thay bằng biên bản ${handoverId}?`,
        { title: 'Trùng tổ hợp biên bản hôm nay', confirmLabel: 'Thay biên bản' },
      );
      if (!ok) return;
    }
    setBusy(true);
    const res = await edgeCall('saveMapping', {
      channel: mappingForm.channel,
      depotId: Number(mappingForm.depotId),
      carrierKey: mappingForm.carrierKey,
      handoverId,
      handoverLabel: mappingForm.handoverLabel.trim() || `Biên bản ${handoverId}`,
      status: mappingForm.status,
    });
    setBusy(false);
    if (res.ok) {
      appToast('Đã lưu biên bản hôm nay (map tay).', 'success');
      setMappingForm((prev) => ({ ...prev, handoverId: '', handoverLabel: '' }));
      if (res.mappings) setStatusData((prev) => (prev ? { ...prev, mappings: res.mappings } : prev));
      else refreshStatus();
    } else {
      appAlert(res.error || 'Không lưu được biên bản hôm nay.');
    }
  };

  const handleDeleteMapping = async (row) => {
    if (!can.handoverMappingManage) return;
    const label = `${RETURN_CHANNELS[row.channel]?.label || row.channel} · ${depotLabel(row.depot_id)} · ${CARRIER_LABELS[row.carrier_key] || row.carrier_key} → ${row.handover_label || row.handover_id}`;
    if (!(await appConfirm(`Xóa mapping biên bản ${label}?`))) return;
    setBusy(true);
    const res = await edgeCall('deleteMapping', { id: row.id });
    setBusy(false);
    if (res.ok) {
      appToast('Đã xóa mapping biên bản.', 'success');
      if (res.mappings) setStatusData((prev) => (prev ? { ...prev, mappings: res.mappings } : prev));
      else refreshStatus();
    } else appAlert(res.error || 'Không xóa được mapping.');
  };

  const handleSaveRestricted = async () => {
    if (!can.restrictedManage) return;
    setBusy(true);
    const res = await edgeCall('saveRestricted', {
      ...restrictedForm,
      expiresAt: restrictedForm.expiresAt ? new Date(restrictedForm.expiresAt).toISOString() : undefined,
    });
    setBusy(false);
    if (res.ok) {
      appToast('Đã thêm Đơn hạn chế. Nhân viên bắn trúng sẽ bị cảnh báo và chặn auto-tick.', 'success');
      setRestrictedForm({ code: '', codeKind: 'auto', reason: '', expiresAt: '' });
      setStatusData((prev) => (prev ? { ...prev, restrictedOrders: res.restrictedOrders || [] } : prev));
    } else appAlert(res.error || 'Không lưu được Đơn hạn chế.');
  };

  // Nut "Xoa" tren PC: van revoke mem qua Edge (giu audit), chi bo khoi
  // danh sach dang active.
  const handleDeleteRestricted = async (row) => {
    if (!can.restrictedManage) return;
    if (!(await appConfirm(`Xóa Đơn hạn chế mã ${row.inputCode}?\nLý do: ${row.reason}\nĐơn sẽ hết bị cảnh báo/chặn auto-tick; lịch sử vẫn được giữ để audit.`))) return;
    setBusy(true);
    const res = await edgeCall('revokeRestricted', { id: row.id });
    setBusy(false);
    if (res.ok) {
      appToast('Đã xóa Đơn hạn chế.', 'success');
      setStatusData((prev) => (prev ? { ...prev, restrictedOrders: res.restrictedOrders || [] } : prev));
    } else appAlert(res.error || 'Không xóa được Đơn hạn chế.');
  };

  // Ma khong thay don: popup ro + am thanh loi, khong tick. Dong popup
  // thi xoa ma cu va focus lai o quet de ban tiep ngay.

  const notifyOrderStatusBlocked = async (order, reason) => {
    playScanSound('error');
    const text = reason.code === 'order_cancelled'
      ? `Đơn gốc ${order.id} đã hủy (trạng thái ${reason.status}). WMS đã chặn tick, chưa tick gì trên Nhanh.`
      : `Đơn gốc ${order.id} đã hoàn xong (trạng thái ${reason.status} - Đã chuyển hoàn). WMS đã chặn tick chồng, chưa tick thêm.`;
    setScanMessage({ tone: 'error', text });
    await appAlert(text, {
      title: reason.code === 'order_cancelled' ? 'Đơn đã hủy — không tick' : 'Đơn đã hoàn — không tick chồng',
      confirmLabel: 'Bắn mã khác',
    });
    setScanCode('');
    setTimeout(() => scanRef.current?.focus(), 50);
  };

  const notifyOrderNotFound = async (code, detail) => {
    const text = `Không thấy đơn với mã đã bắn: ${code}. ${detail || 'Kiểm tra lại mã hoặc chờ đồng bộ rồi bắn lại.'} Chưa tick gì trên Nhanh.`;
    playScanSound('error');
    setScanMessage({ tone: 'error', text });
    appToast(`Không thấy đơn: ${code}`, 'error');
    await appAlert(text, { title: 'Không thấy đơn', confirmLabel: 'Bắn mã khác' });
    setScanCode('');
    setTimeout(() => scanRef.current?.focus(), 50);
  };

  const notifyAlreadyTicked = async (res, orderId = null) => {
    playScanSound('error');
    setCameraOpen(false);
    setCurrent((prev) => (!orderId || (prev && String(prev.order.id) === String(orderId)) ? null : prev));
    if (!orderId || String(currentRef.current?.order?.id) === String(orderId)) setTickUnknownBlocked(false);
    setCandidates([]);
    const text = formatAlreadyTickedMessage(res);
    setScanMessage({ tone: 'error', text });
    appToast('Đã tick hoàn trước đó.', 'error');
    await appAlert(text, { title: 'Đã tick hoàn trước đó', confirmLabel: 'Đã hiểu, bắn mã khác' });
    setScanCode('');
    setTimeout(() => scanRef.current?.focus(), 50);
  };


  // DB chua kip Nhanh: fallback co tran 6 lookup, tuan tu, suy kenh thi
  // chi kenh do (khong mo tab kenh la), barcode SP thi 0 lookup. Dong bo
  // don roi doc lai; khong toast/log stale.
  const tryResolveViaNhanh = async (code, orderCols, returnCols, returnRowHint = null) => {
    const findSynced = async (orderId, scanKind) => {
      await edgeCall('syncOrderById', { orderId }).catch(() => null);
      const { data: order } = await supabase.from('orders').select(orderCols)
        .eq('id', Number(orderId)).maybeSingle();
      if (!order) return null;
      let returnRows = returnRowHint ? [returnRowHint] : [];
      if (order.ecom_order_id) {
        const { data } = await supabase.from('ecom_return_orders').select(returnCols)
          .eq('original_ecom_order_id', order.ecom_order_id).limit(20);
        if (data?.length) returnRows = data;
      }
      return { order, returnRow: returnRows[0] || null, returnRows, scanKind };
    };
    try {
      if (/^\d+$/.test(code) && code.length <= 12) {
        const byId = await findSynced(Number(code), 'order_id');
        if (byId) return byId;
      }
      const hintChannel = channelFromPlatformName(returnRowHint?.platform_name);
      const allowedChannels = [...new Set((statusDataRef.current?.mappings || [])
        .filter((m) => m.status === 'active'
          && String(m.session_date || '').slice(0, 10) === vnDateKey())
        .map((m) => m.channel))];
      const plan = planUnknownLookupFallback(code, { hintChannel, allowedChannels });
      for (const step of plan) {
        const res = await edgeCallWithExtensionJob('lookup', {
          appId: step.appId, suggestType: step.suggestType, keyword: step.keyword,
        }).catch(() => null);
        const orderId = Number(res?.order?.id || 0);
        if (res?.ok && orderId > 0) {
          const found = await findSynced(
            orderId,
            step.suggestType === 'returnIdOrReturnTrackingNumber' ? 'return_tracking' : 'tracking',
          );
          if (found) return found;
        }
      }
    } catch { /* lang: stale khong bao/log */ }
    return null;
  };

  const notifyProductBarcodeScanned = async (code, inventoryRow = null) => {
    playScanSound('error');
    const text = `Đây là barcode sản phẩm${inventoryRow?.product_name ? ` (${inventoryRow.product_name})` : ''}: ${code}. Bắn mã vận đơn trả/mã gốc để mở đơn; barcode sản phẩm chỉ bắn sau khi đơn đã mở.`;
    setScanMessage({ tone: 'error', text });
    appToast('Barcode sản phẩm — chưa mở đơn.', 'error');
    await appAlert(text, { title: 'Bắn nhầm barcode sản phẩm', confirmLabel: 'Bắn mã đơn' });
    setScanCode('');
    setBarcode('');
    setTimeout(() => (currentRef.current ? barcodeRef.current : scanRef.current)?.focus(), 50);
  };

  // --- Ban ma don: quy ve don goc duy nhat ---------------------------------
  // Quet lai ma cua don dang mo: bo qua. Quet ma don tiep theo: du +
  // khong han che + PC ready thi pipeline (tick nen toi da 1, mo don moi
  // ngay); chua du/han che/PC ngu thi hoi chuyen don. Loi/unknown dang
  // khoa thi khong pipeline/mo don moi toi khi xu ly khay loi.
  const resolveCode = async (rawCode) => {
    const code = String(rawCode || '').trim();
    if (!code || sheetPopup) return;
    if (statusData && !can.process) {
      setScanMessage({ tone: 'error', text: 'Tài khoản không có quyền vào trang Xử lý đơn hoàn nên không tra cứu/tick được.' });
      return;
    }
    const openCurrent = currentRef.current;
    if (openCurrent && isSameOpenOrderCode(code, openCurrent)) {
      setScanCode('');
      setBarcode('');
      setScanMessage({ tone: 'warn', text: `Mã ${code} là của đơn đang mở ${openCurrent.order.id} — bỏ qua, bắn barcode sản phẩm.` });
      setTimeout(() => barcodeRef.current?.focus(), 50);
      return;
    }
    if (openCurrent && pipelineErrorLockRef.current) {
      playScanSound('error');
      setScanMessage({ tone: 'error', text: 'Đang có lỗi/chưa rõ kết quả tick bị ghim ở khay lỗi. Xử lý khay lỗi trước khi mở đơn tiếp theo.' });
      return;
    }
    if (openCurrent && tickingRef.current) {
      const eligible = canPipelineNextOrder({
        current: openCurrent, deviceReady, compact,
        tickInFlight: false, errorLocked: pipelineErrorLockRef.current,
      }).allowed;
      if (!eligible) {
        setScanMessage({ tone: 'warn', text: 'Đơn đang mở đang tick, chưa rõ kết quả. Chờ tick xong rồi bắn đơn tiếp theo.' });
        return;
      }
      // Tick cua don truoc la tick duy nhat dang chay: mo don moi song song.
      // eslint-disable-next-line react-hooks/purity -- event handler
      pipelineTickRef.current = { orderId: openCurrent.order.id, startedAt: Date.now() };
      setPipelineTick(pipelineTickRef.current);
    } else if (openCurrent) {
      const pipeline = canPipelineNextOrder({
        current: openCurrent, deviceReady, compact,
        tickInFlight: false, errorLocked: pipelineErrorLockRef.current,
      });
      if (pipeline.allowed) {
        // Tick nen don du, mo don tiep theo ngay; loi se vao khay ghim + khoa.
        void doTick(openCurrent, {}, true, { pipeline: true });
      } else {
        const summary = summarizeCount(openCurrent.lines || []);
        const ok = await appConfirm(
          `Đơn ${openCurrent.order.id} đang mở (${summary.received}/${summary.expected}${openCurrent.restricted ? ', đơn hạn chế' : ''}). Chuyển sang mã ${code}? Kiểm đếm của đơn đang mở sẽ bỏ.`,
          { title: 'Chuyển đơn?', confirmLabel: 'Chuyển đơn', cancelLabel: 'Ở lại' },
        );
        if (!ok) {
          setScanCode('');
          setBarcode('');
          setTimeout(() => barcodeRef.current?.focus(), 50);
          return;
        }
        openGenRef.current += 1;
        setCurrent(null);
        setReceiveHistory([]);
        setTickUnknownBlocked(false);
      }
    }
    setBusy(true);
    beginScanLoading();
    setCandidates([]);
    setScanMessage(null);
    try {
      const orderCols = 'id, status, sale_channel, depot_id, carrier_name, carrier_code, ecom_order_id';
      const returnCols = 'return_id, platform_name, shop_id, original_ecom_order_id, return_tracking_number, products, nhanh_status_id, nhanh_status_name, ecom_status_name';
      // Song song: cac truy van DB doc lap nhau (gom mo don).
      const queries = [
        supabase.from('ecom_return_orders').select(returnCols).eq('return_tracking_number', code).limit(20),
        supabase.from('ecom_return_orders').select(returnCols).eq('return_id', code).limit(20),
        supabase.from('ecom_return_orders').select(returnCols).eq('original_ecom_order_id', code).limit(20),
        supabase.from('orders').select(orderCols).eq('carrier_code', code).limit(10),
        supabase.from('orders').select(orderCols).eq('ecom_order_id', code).limit(10),
      ];
      if (/^\d+$/.test(code)) {
        queries.push(supabase.from('orders').select(orderCols).eq('id', Number(code)).limit(5));
      }
      const results = await Promise.all(queries);
      const [byReturnTracking, byReturnId, byReturnEcom, byCarrier, byEcom, byId] = results;

      const found = new Map(); // orderId -> candidate (gom nhieu yeu cau tra)
      const addCandidate = (order, returnRow, scanKind) => {
        if (!order?.id) return;
        const key = String(order.id);
        const existing = found.get(key);
        if (!existing) {
          found.set(key, {
            order, returnRow: returnRow || null,
            returnRows: returnRow ? [returnRow] : [], scanKind,
          });
          return;
        }
        if (returnRow && !existing.returnRows.some((r) => String(r.return_id) === String(returnRow.return_id))) {
          existing.returnRows.push(returnRow);
        }
        if (!existing.returnRow && returnRow) existing.returnRow = returnRow;
      };

      const returnRows = [
        ...(byReturnTracking.data || []).map((r) => ({ r, kind: 'return_tracking' })),
        ...(byReturnId.data || []).map((r) => ({ r, kind: 'return_id' })),
        ...(byReturnEcom.data || []).map((r) => ({ r, kind: 'ecom_order' })),
      ];
      // Cac yeu cau tra khac nhau tra don goc song song, khong tuan tu.
      await Promise.all(returnRows.map(async ({ r, kind }) => {
        if (!r.original_ecom_order_id) return;
        const { data: orders } = await supabase.from('orders').select(orderCols)
          .eq('ecom_order_id', r.original_ecom_order_id).limit(5);
        (orders || []).forEach((o) => addCandidate(o, r, kind));
        if (!orders?.length && !found.has(`return:${r.return_id}`)) {
          found.set(`return:${r.return_id}`, {
            order: null, returnRow: r, returnRows: [r], scanKind: kind,
          });
        }
      }));
      (byCarrier.data || []).forEach((o) => addCandidate(o, null, 'tracking'));
      (byEcom.data || []).forEach((o) => addCandidate(o, null, 'ecom_order'));
      (byId?.data || []).forEach((o) => addCandidate(o, null, 'order_id'));

      // Gan TOAN BO yeu cau tra cua don goc (gom/tach, loc huy o logic),
      // song song cho cac ung vien.
      await Promise.all([...found.values()].map(async (cand) => {
        if (!cand.order?.ecom_order_id) return;
        const { data } = await supabase.from('ecom_return_orders').select(returnCols)
          .eq('original_ecom_order_id', cand.order.ecom_order_id).limit(20);
        if (data?.length) {
          cand.returnRows = data;
          cand.returnRow = cand.returnRow || data[0];
        }
      }));

      const list = [...found.values()];
      if (!list.length) {
        // Barcode SP ban nham: bao ngay, khong fallback lookup Nhanh.
        if (isLikelyProductBarcode(code)) {
          await notifyProductBarcodeScanned(code);
          return;
        }
        const inventoryRow = await fetchInventoryByBarcode(code).catch(() => null);
        if (inventoryRow) {
          await notifyProductBarcodeScanned(code, inventoryRow);
          return;
        }
        const viaNhanh = await tryResolveViaNhanh(code, orderCols, returnCols);
        if (viaNhanh) { await openCandidate(viaNhanh, code); return; }
        await notifyOrderNotFound(code);
        return;
      }
      if (list.length > 1) {
        setCameraOpen(false);
        setCandidates(list);
        setCandidateScanCode(code);
        setScanMessage({ tone: 'warn', text: `Mã ${code} khớp nhiều đơn khác nhau. Chọn đúng đơn gốc bên dưới, hệ thống không tự đoán.` });
        return;
      }
      await openCandidate(list[0], code);
    } finally {
      endScanLoading();
      // Tick pipeline cua don truoc khong giu busy cua luong mo don moi.
      if (!tickingRef.current
        || String(pipelineTickRef.current?.orderId) !== String(currentRef.current?.order?.id)) {
        setBusy(false);
      }
    }
  };

  const openCandidate = async (cand, scannedCode) => {
    if (!cand.order) {
      const viaNhanh = await tryResolveViaNhanh(
        scannedCode,
        'id, status, sale_channel, depot_id, carrier_name, carrier_code, ecom_order_id',
        'return_id, platform_name, shop_id, original_ecom_order_id, return_tracking_number, products, nhanh_status_id, nhanh_status_name, ecom_status_name',
        cand.returnRow,
      );
      if (viaNhanh) { await openCandidate(viaNhanh, scannedCode); return; }
      await notifyOrderNotFound(scannedCode);
      return;
    }
    const { order } = cand;
    const returnRows = cand.returnRows?.length ? cand.returnRows : (cand.returnRow ? [cand.returnRow] : []);
    const returnRow = cand.returnRow || returnRows[0] || null;
    const localStatusBlock = returnOrderBlockReason(order.status);
    if (localStatusBlock) {
      setCurrent((prev) => (prev && String(prev.order.id) === String(order.id) ? null : prev));
      await notifyOrderStatusBlocked(order, localStatusBlock);
      return;
    }
    const channel = channelFromSaleChannel(order.sale_channel)
      || channelFromPlatformName(returnRow?.platform_name)
      || returnRows.map((r) => channelFromPlatformName(r.platform_name)).find(Boolean);
    if (!channel) {
      setScanMessage({ tone: 'error', text: 'Không xác định được kênh của đơn gốc, đã chặn để tránh tick sai biên bản.' });
      return;
    }
    const carrierKey = carrierKeyFromName(order.carrier_name || '');
    const depotId = Number(order.depot_id) || null;
    const gen = openGenRef.current + 1;
    openGenRef.current = gen;
    const isStale = () => !mountedRef.current || openGenRef.current !== gen;
    setBusy(true);

    // Nhieu yeu cau tra: gom SL Hoàn theo productId/barcode, loc yeu cau
    // huy, khop mo theo ten thi canh bao + khong auto-tick (logic thuan).
    const allReturnProducts = returnRows.flatMap((r) => (Array.isArray(r.products) ? r.products : []));
    const returnProductImage = (productCode, name) => {
      const matched = allReturnProducts.find((rp) =>
        (rp.sku && productCode && normalizeBarcode(rp.sku) === normalizeBarcode(productCode))
        || (rp.name && name && String(rp.name).trim() === String(name).trim()));
      return pickProductImage(matched);
    };
    const applyExpectations = (baseLines) => {
      const aggregate = aggregateReturnExpectations(returnRows, baseLines);
      const lines = baseLines.map((line, i) => {
        const expectedReturn = aggregate.expectations[i]?.expectedReturn ?? line.quantity;
        return {
          ...line,
          expectedReturn,
          missingDisposition: expectedReturn < line.quantity ? 'receipt' : (line.missingDisposition || 'lost'),
        };
      });
      return { lines, aggregate };
    };
    const rememberImage = (productId, productCode, image) => {
      if (!image) return;
      if (productId != null) productImageCacheRef.current.set(`id:${productId}`, image);
      const code = normalizeBarcode(productCode);
      if (code) productImageCacheRef.current.set(`code:${code}`, image);
    };
    const cachedImage = (productId, productCode) =>
      productImageCacheRef.current.get(`id:${productId}`)
      || productImageCacheRef.current.get(`code:${normalizeBarcode(productCode)}`)
      || '';
    // Dong local provisional tu order_products: du de hien SP + anh (neu co
    // o local/yeu cau tra/danh muc/cache anh da thay) va ban barcode dem
    // truoc; orderProductId/SL chuan van lay tu lookup Nhanh khi doi chieu.
    const buildLocalLines = (dbProducts, inventoryById = new Map()) => (dbProducts || [])
      .filter((row) => row && Number(row.quantity) > 0)
      .map((row) => {
        const productId = row.product_id;
        const inventoryRow = inventoryById.get(String(productId));
        const productCode = row.product_code || inventoryRow?.product_code || '';
        const name = row.product_name || inventoryRow?.product_name || '';
        const quantity = Number(row.quantity);
        const expectedReturn = quantity;
        const image = pickProductImage(row)
          || returnProductImage(productCode, name)
          || pickProductImage(inventoryRow)
          || cachedImage(productId, productCode);
        rememberImage(productId, productCode, image);
        return {
          orderProductId: row.order_product_id ?? null,
          productId,
          productCode,
          barcode: inventoryRow?.product_code || '',
          name,
          image,
          quantity,
          expectedReturn,
          received: 0,
          manualReceived: 0,
          price: Number(row.price || 0),
          missingDisposition: expectedReturn < quantity ? 'receipt' : 'lost',
        };
      });
    // Xoa current provisional cua dung don nay khi doi chieu that bai /
    // da tick truoc: khong de kiem dem tam thanh don dang mo.
    const clearProvisional = () => {
      setCurrent((prev) => (prev && !prev.lookupVerified
        && String(prev.order.id) === String(order.id) ? null : prev));
    };

    // order_products local chay SONG SONG check Don han che: restricted
    // xong la co san dong local de hien ngay, khong cho lookup Nhanh.
    // select('*') de lay ca cot anh neu bang co (khong co thi thoi, anh
    // lay tu nguon khac/cache; lookup ve van co anh Nhanh nhu cu).
    const orderProductsPromise = supabase
      .from('order_products')
      .select('*')
      .eq('order_id', order.id)
      .then(async (res) => {
        const rows = res.data || [];
        // Tra ton kho cho dung cac product_id cua don: can barcode so
        // (product_inventories.product_code) cho nut In barcode, khac SKU.
        const missingIds = rows.map((row) => row.product_id);
        const inventoryById = missingIds.length
          ? await fetchInventoryByProductIds(missingIds).catch(() => new Map())
          : new Map();
        return { data: rows, inventoryById };
      }, () => ({ data: null, inventoryById: new Map() }));

    // Don han che: canh bao ngay khi ban trung, truoc lookup/auto-tick.
    // Restricted chan van giu nguyen: chua qua buoc nay thi chua hien
    // provisional, chua tao job lookup/checkAlready.
    const restrictedCheck = await edgeCall('checkRestricted', {
      scannedCode,
      scanKind: cand.scanKind,
      originalOrderId: order.id,
      returnId: returnRow?.return_id,
      ecomOrderId: order.ecom_order_id,
      trackingNumber: order.carrier_code,
      returnTrackingNumber: returnRow?.return_tracking_number,
    });
    if (isStale()) return;
    if (!restrictedCheck.ok) {
      setBusy(false);
      setScanMessage({ tone: 'error', text: restrictedCheck.error || 'Không kiểm tra được Đơn hạn chế. Đã dừng an toàn.' });
      return;
    }
    const restricted = restrictedCheck.restricted || null;
    if (restricted) { playScanSound('error'); setCameraOpen(false); }
    // Override theo can.restrictedOverride (fallback field rieng cua
    // checkRestricted trong luc backend chuyen doi).
    const canOverrideRestricted = Boolean(restrictedCheck.canOverrideRestricted ?? can.restrictedOverride);

    // Chong tick chong + lookup chay song song: ca hai job duoc tao va
    // danh thuc extension cung luc, extension claim lien tiep trong mot
    // vong. Lookup chi doc nen chay truoc la an toan; tick chi mo khi
    // ca hai deu xong va khop (lookupVerified).
    let suggestType = SUGGEST_TYPES.tracking;
    let keyword = order.carrier_code || scannedCode;
    if (['return_tracking', 'return_id'].includes(cand.scanKind)) {
      suggestType = SUGGEST_TYPES.return;
      keyword = scannedCode;
    } else {
      const activeReturn = returnRows.find((r) => r.return_tracking_number
        && Number(r.nhanh_status_id) !== 3);
      if (activeReturn) {
        suggestType = SUGGEST_TYPES.return;
        keyword = activeReturn.return_tracking_number;
      }
    }
    // Composite inspectOrder (extension >=0.4.8): lookup + histories song
    // song trong cung tab, 1 claim/1 submit. Extension cu/migration chua
    // chay -> fallback hai job cu song song nhu truoc.
    const inspectPromise = edgeCallWithExtensionJob('inspectOrder', {
      appId: RETURN_CHANNELS[channel].appId,
      suggestType,
      keyword,
      originalOrderId: order.id,
      scannedCode,
      scanKind: cand.scanKind,
      returnId: returnRow?.return_id,
    }).then(async (inspect) => {
      if (inspect.code === 'extension_update_required' || inspect.code === 'inspect_unavailable') {
        const [alreadyCheck, lookup] = await Promise.all([
          edgeCallWithExtensionJob('checkAlreadyTicked', {
            originalOrderId: order.id,
            appId: RETURN_CHANNELS[channel].appId,
            scannedCode,
            scanKind: cand.scanKind,
            returnId: returnRow?.return_id,
          }),
          edgeCallWithExtensionJob('lookup', {
            appId: RETURN_CHANNELS[channel].appId,
            suggestType,
            keyword,
          }),
        ]);
        return { alreadyCheck, lookup };
      }
      if (inspect.code === 'already_ticked_on_nhanh' || inspect.code === 'return_history_check_failed') {
        return { alreadyCheck: inspect, lookup: inspect };
      }
      if (!inspect.ok) return { alreadyCheck: { ok: true }, lookup: inspect };
      return { alreadyCheck: { ok: true, records: inspect.records, historiesAt: inspect.historiesAt, amendment: inspect.amendment || null, priorTick: inspect.priorTick || null }, lookup: inspect };
    });
    const alreadyPromise = inspectPromise.then((r) => r.alreadyCheck);
    const lookupPromise = inspectPromise.then((r) => r.lookup);

    // Hien san pham local NGAY (provisional, lookupVerified=false) de ban
    // barcode dem luon trong luc cho Nhanh; auto-tick + nut Tick chi mo
    // khi lookupVerified. Khong co dong local thi giu luong cu: cho lookup.
    const { data: dbProducts, inventoryById } = await orderProductsPromise;
    if (isStale()) return;
    const localBuilt = applyExpectations(buildLocalLines(dbProducts, inventoryById));
    const localLines = localBuilt.lines;
    if (localLines.length) {
      setTickUnknownBlocked(false);
      setReceiveHistory([]);
      setCurrent({
        order,
        returnRow,
        returnRows,
        returnRequestCount: localBuilt.aggregate.requestCount,
        returnRequestAmbiguous: localBuilt.aggregate.ambiguous,
        returnRequestWarnings: localBuilt.aggregate.warnings,
        channel,
        depotId,
        carrierKey,
        lines: localLines,
        scanKind: cand.scanKind,
        scannedCode,
        lookupCarrier: null,
        lookupVerified: false,
        restricted,
        canOverrideRestricted,
      });
      setCandidates([]);
      setScanCode('');
      setScanMessage(restricted ? {
        tone: 'error',
        text: `ĐƠN HẠN CHẾ: ${restricted.reason}. Đã chặn tự tick. Bắn barcode kiểm đếm trước trong lúc đối chiếu Nhanh; ${canOverrideRestricted ? 'đối chiếu xong xác nhận ngoại lệ bằng nút Tick.' : 'bạn thiếu quyền returns.restricted_override, báo người có quyền xử lý.'}`,
      } : null);
      // Mo khoa ban barcode dem truoc (busy chi khoa o quet ma don).
      setBusy(false);
      setTimeout(() => barcodeRef.current?.focus(), 50);
    }

    const alreadyCheck = await alreadyPromise;
    if (isStale()) return;
    if (alreadyCheck.code === 'already_ticked_on_nhanh') {
      clearProvisional();
      setBusy(false);
      await notifyAlreadyTicked(alreadyCheck, order.id);
      return;
    }
    if (!alreadyCheck.ok) {
      clearProvisional();
      setBusy(false);
      playScanSound('error');
      setCameraOpen(false);
      if (noteDeviceError(alreadyCheck)) {
        setScanMessage({ tone: 'error', text: `${nhanhDeviceErrorText(alreadyCheck)} Chưa kiểm tra được lịch sử tick nên WMS chưa cho kiểm đếm/tick.` });
      } else {
        setScanMessage({ tone: 'error', text: alreadyCheck.error || 'Không kiểm tra được lịch sử hoàn trên Nhanh. WMS đã dừng an toàn, chưa tick.' });
        appAlert(alreadyCheck.error || 'Không kiểm tra được lịch sử hoàn trên Nhanh. WMS đã dừng an toàn, chưa tick.');
      }
      setTimeout(() => scanRef.current?.focus(), 50);
      return;
    }

    const amendment = alreadyCheck.amendment || null;
    const lookup = await lookupPromise;
    if (isStale()) return;
    if (!lookup.ok) {
      clearProvisional();
      setBusy(false);
      if (noteDeviceError(lookup)) {
        playScanSound('error');
        setScanMessage({ tone: 'error', text: `${nhanhDeviceErrorText(lookup)} Đơn chưa tra cứu/tick gì trên Nhanh.` });
        setTimeout(() => scanRef.current?.focus(), 50);
      } else if (lookup.code === 'nhanh_lookup_failed') {
        await notifyOrderNotFound(scannedCode, 'Nhanh không trả kết quả tra cứu cho mã này.');
      } else {
        playScanSound('error');
        setScanMessage({ tone: 'error', text: lookup.error || 'Không tra cứu được đơn trên Nhanh.' });
        setTimeout(() => scanRef.current?.focus(), 50);
      }
      return;
    }
    const lookupStatusBlock = returnOrderBlockReason(lookup.order?.status);
    if (lookupStatusBlock) {
      clearProvisional();
      setBusy(false);
      setCurrent((prev) => (prev && String(prev.order.id) === String(order.id) ? null : prev));
      await notifyOrderStatusBlocked(order, lookupStatusBlock);
      return;
    }
    if (Number(lookup.order?.id) !== Number(order.id)) {
      clearProvisional();
      setBusy(false);
      setScanMessage({
        tone: 'error',
        text: `Lookup Nhanh trả đơn ${lookup.order?.id} khác đơn gốc WMS ${order.id}. Đã chặn, kiểm tra lại mã bắn.`,
      });
      return;
    }

    // Dong chuan tu lookup Nhanh (orderProductId, SL, anh Nhanh nhu cu);
    // barcode product_code tu order_products, du phong danh muc ton kho.
    const codeByProduct = new Map((dbProducts || []).map((row) => [String(row.product_id), row]));
    let verifiedInventoryById = inventoryById || new Map();
    const missingVerifiedIds = (lookup.order.products || [])
      .filter((prod) => !verifiedInventoryById.get(String(prod.productId))?.product_code)
      .map((prod) => prod.productId);
    if (missingVerifiedIds.length) {
      const extra = await fetchInventoryByProductIds(missingVerifiedIds).catch(() => new Map());
      if (isStale()) return;
      verifiedInventoryById = new Map([...verifiedInventoryById, ...extra]);
    }
    const verifiedBaseLines = (lookup.order.products || []).map((prod) => {
      const db = codeByProduct.get(String(prod.productId));
      const inventoryRow = verifiedInventoryById.get(String(prod.productId));
      const productCode = db?.product_code || inventoryRow?.product_code || '';
      const quantity = Number(prod.quantity);
      const expectedReturn = quantity;
      const image = prod.image || pickProductImage(prod) || pickProductImage(db)
        || returnProductImage(productCode, prod.name) || pickProductImage(inventoryRow)
        || cachedImage(prod.productId, productCode);
      rememberImage(prod.productId, productCode, image);
      return {
        orderProductId: prod.orderProductId,
        productId: prod.productId,
        productCode,
        barcode: inventoryRow?.product_code || '',
        name: prod.name || db?.product_name || '',
        image,
        quantity,
        expectedReturn,
        received: 0,
        manualReceived: 0,
        price: Number(prod.price || db?.price || 0),
        // Phan thieu mac dinh la mat hang (status 2 Dang khieu nai);
        // doi sang 'receipt' neu khach giu lai / hoan mot phan theo san.
        missingDisposition: 'lost',
      };
    });
    const verifiedBuilt = applyExpectations(verifiedBaseLines);
    const verifiedLines = verifiedBuilt.lines;

    // Gop kiem dem da ban o buoc provisional vao dong chuan theo productId.
    const countedLines = currentRef.current
      && String(currentRef.current.order.id) === String(order.id)
      && !currentRef.current.lookupVerified
      ? currentRef.current.lines
      : localLines;
    const merged = mergeCountedLines(verifiedLines, countedLines);
    let lines = merged.lines;
    let clamped = merged.clamped;
    if (amendment) {
      const applied = applyAmendmentBaseline(lines, amendment.baselineManifest);
      lines = applied.lines;
      clamped = clamped || applied.clamped;
      if (applied.remaining <= 0) {
        clearProvisional();
        setBusy(false);
        await notifyAlreadyTicked({ priorTick: alreadyCheck.priorTick || amendment, records: alreadyCheck.records || [] }, order.id);
        return;
      }
    }

    setDeviceError(null);
    setTickUnknownBlocked(false);
    const nextCurrent = {
      order,
      returnRow,
      returnRows,
      returnRequestCount: verifiedBuilt.aggregate.requestCount,
      returnRequestAmbiguous: verifiedBuilt.aggregate.ambiguous,
      returnRequestWarnings: verifiedBuilt.aggregate.warnings,
      channel,
      depotId,
      carrierKey,
      lines,
      scanKind: cand.scanKind,
      scannedCode,
      lookupCarrier: lookup.order.carrier,
      lookupVerified: true,
      restricted,
      canOverrideRestricted,
      amendment,
      priorTick: alreadyCheck.priorTick || null,
    };
    setCurrent(nextCurrent);
    setCandidates([]);
    setScanCode('');
    setBusy(false);

    const pick = selectHandover(statusDataRef.current?.mappings || mappings, {
      channel, depotId, carrierKey,
    });
    if (!restricted && !clamped && shouldAutoTick(lines, {
      canProcess: can.process,
      handoverStatus: amendment && !amendment.sameDay ? 'none' : (pick?.status || 'none'),
      restricted: false,
      returnRequestAmbiguous: verifiedBuilt.aggregate.ambiguous,
      amendment: Boolean(amendment && !amendment.sameDay),
    })) {
      // Da ban du barcode trong luc cho lookup: doi chieu xong la tu tick
      // ngay, khong bat bam nut Tick.
      playScanSound('complete');
      setScanMessage(null);
      doTick(nextCurrent, {}, true);
      return;
    }
    setScanMessage(amendment ? null : restricted ? {
      tone: 'error',
      text: `ĐƠN HẠN CHẾ: ${restricted.reason}. Đã chặn tự tick. ${canOverrideRestricted ? 'Kiểm đếm xong, xác nhận ngoại lệ bằng nút Tick.' : 'Bạn thiếu quyền returns.restricted_override; báo người có quyền xử lý, không tự tick.'}`,
    } : clamped ? {
      tone: 'warn',
      text: 'Đã đếm vượt SL Hoàn — tách hàng thừa ra.',
    } : verifiedBuilt.aggregate.ambiguous ? {
      tone: 'warn',
      text: `${verifiedBuilt.aggregate.warnings.join(' ')} Không tự tick.`,
    } : summaryComplete(lines) && pick?.status === 'none' ? {
      tone: 'warn', text: 'Chưa map biên bản hôm nay — không tự tick.',
    } : summaryComplete(lines) && pick?.duplicate ? {
      tone: 'warn', text: 'Biên bản hôm nay bị trùng — đã chọn mới nhất.',
    } : null);
    setTimeout(() => barcodeRef.current?.focus(), 50);
  };


  // Cong auto-tick: du hang + khong han che + khong khop mo yeu cau tra
  // + da map tay bien ban hom nay dung to hop. Chua map thi khong auto.
  const autoTickGate = (snapshot, lines) => {
    const pick = selectHandover(statusDataRef.current?.mappings || mappings, {
      channel: snapshot.channel, depotId: snapshot.depotId, carrierKey: snapshot.carrierKey,
    });
    return {
      pick,
      allowed: Boolean(snapshot.lookupVerified) && !pipelineErrorLockRef.current
        && shouldAutoTick(lines, {
          canProcess: can.process,
          handoverStatus: snapshot.amendment && !snapshot.amendment.sameDay ? 'none' : (pick?.status || 'none'),
          restricted: Boolean(snapshot.restricted),
          returnRequestAmbiguous: Boolean(snapshot.returnRequestAmbiguous),
          amendment: Boolean(snapshot.amendment && !snapshot.amendment.sameDay),
        }),
    };
  };
  const tickingOtherOrder = () => tickingRef.current
    && pipelineTickRef.current?.orderId != null
    && String(pipelineTickRef.current.orderId) !== String(currentRef.current?.order?.id);

  // --- Ban barcode san pham --------------------------------------------------
  const handleBarcode = async (raw) => {
    if (!current) return;
    if (tickingRef.current && !tickingOtherOrder()) return;
    if (tickUnknownBlockedRef.current) {
      playScanSound('error');
      setBarcode('');
      setScanMessage({ tone: 'warn', text: 'Job tick của đơn này chưa rõ kết quả trên PC chính chủ. Không bắn thêm/tick lại cho tới khi kiểm tra lịch sử Nhanh và xử lý job bên dưới.' });
      return;
    }
    const normalized = normalizeBarcode(raw);
    // eslint-disable-next-line react-hooks/purity -- event handler, khong phai render
    const now = performance.now();
    if (lastBarcodeRef.current.code === normalized
      && lastBarcodeRef.current.orderId === current.order.id
      && now - lastBarcodeRef.current.at < 300) {
      setBarcode('');
      barcodeRef.current?.focus();
      return;
    }
    lastBarcodeRef.current = { code: normalized, at: now, orderId: current.order.id };
    setBarcode('');

    const commitCounted = (result, kind = 'barcode') => {
      const nextCurrent = { ...current, lines: result.lines };
      setCurrent(nextCurrent);
      focusIncompleteLine(result.lines, result.lineIndex);
      setReceiveHistory((prev) => [...prev, { lineIndex: result.lineIndex, kind }]);
      const gate = autoTickGate(current, result.lines);
      if (gate.allowed) {
        playScanSound('complete');
        setScanMessage(null);
        doTick(nextCurrent, {}, true);
      } else {
        playScanSound('ok');
        setScanMessage(current.restricted && summaryComplete(result.lines)
          ? { tone: 'error', text: `Đủ hàng nhưng ĐƠN HẠN CHẾ: ${current.restricted.reason}. Không tự tick; ${current.canOverrideRestricted ? 'bấm Tick để xác nhận ngoại lệ.' : 'báo người có quyền returns.restricted_override.'}` }
          : current.returnRequestAmbiguous && summaryComplete(result.lines)
            ? { tone: 'warn', text: 'Đủ SL Hoàn nhưng yêu cầu trả khớp chưa rõ — không tự tick, kiểm tra rồi bấm Tick.' }
            : !current.lookupVerified && summaryComplete(result.lines)
              ? null
              : summaryComplete(result.lines) && gate.pick?.status === 'none'
                ? { tone: 'warn', text: 'Đủ hàng nhưng chưa map tay biên bản hôm nay cho tổ hợp này nên không tự tick không biên bản. Map tay hoặc bấm Tick để xác nhận.' }
                : null);
        barcodeRef.current?.focus();
      }
    };

    let result = applyBarcodeScan(current.lines, raw, null);
    if (result.result === 'counted') { commitCounted(result); return; }
    if (result.result === 'over') {
      playScanSound('error');
      setScanMessage({ tone: 'warn', text: `Thừa/trùng: ${current.lines[result.lineIndex].name} đã đủ SL Hoàn. Tách hàng thừa ra, không tick vào đơn này.` });
      barcodeRef.current?.focus();
      return;
    }
    // Khong khop dong nao: tra dung 1 barcode trong ton kho (khong tai
    // 10k) de phan biet bien the dung SP / sai SP / khong nhan dien.
    if (barcodeLookupPendingRef.current) return;
    barcodeLookupPendingRef.current = true;
    try {
      const inventoryRow = await fetchInventoryByBarcode(raw).catch(() => null);
      if (!currentRef.current || String(currentRef.current.order.id) !== String(current.order.id)) return;
      if (inventoryRow) {
        const byCode = new Map([[normalizeBarcode(inventoryRow.product_code || raw), inventoryRow]]);
        result = applyBarcodeScan(currentRef.current.lines, raw, byCode);
        if (result.result === 'counted') { commitCounted(result); return; }
        if (result.result === 'over') {
          playScanSound('error');
          setScanMessage({ tone: 'warn', text: `Thừa/trùng: ${currentRef.current.lines[result.lineIndex].name} đã đủ SL Hoàn.` });
          return;
        }
        playScanSound('error');
        setScanMessage({ tone: 'error', text: `Sai sản phẩm: barcode thuộc ${inventoryRow.product_name || 'sản phẩm khác'}, không thuộc đơn này.` });
        return;
      }
      playScanSound('error');
      setScanMessage({ tone: 'error', text: `Không nhận diện được barcode ${result.code}. Kiểm tra lại tem sản phẩm.` });
    } finally {
      barcodeLookupPendingRef.current = false;
      barcodeRef.current?.focus();
    }
  };

  // O barcode cung nhan ma don tiep theo: ma cua don dang mo bo qua,
  // barcode SP dem hang, ma con lai la don tiep theo (pipeline/hoi
  // chuyen trong resolveCode). Barcode SP tren tem co the la ma 13 so
  // (vd 2000000033563) khac SKU dang hien tren dong don, nen phai tra
  // danh muc san pham truoc khi ket luan la ma don tiep theo; dung SP
  // thi handleBarcode dem theo product_id, sai SP thi bao sai san pham.
  const routeBarcodeInput = async (raw) => {
    const code = String(raw || '').trim();
    if (!code || !currentRef.current) return;
    if (isSameOpenOrderCode(code, currentRef.current)) {
      setBarcode('');
      setScanMessage({ tone: 'warn', text: `Mã ${code} là của đơn đang mở ${currentRef.current.order.id} — bỏ qua, bắn barcode sản phẩm.` });
      barcodeRef.current?.focus();
      return;
    }
    const canon = canonicalBarcode(code);
    const matchesLine = Boolean(canon) && currentRef.current.lines.some(
      (line) => canonicalBarcode(line.productCode) === canon,
    );
    if (matchesLine || isLikelyProductBarcode(code)) {
      void handleBarcode(code);
      return;
    }
    const openOrderId = currentRef.current.order.id;
    const inventoryRow = await fetchInventoryByBarcode(code).catch(() => null);
    if (!currentRef.current || String(currentRef.current.order.id) !== String(openOrderId)) return;
    if (inventoryRow) {
      void handleBarcode(code);
      return;
    }
    setBarcode('');
    void resolveCode(code);
  };

  // Nhan tay tung chiec; du + qua cong auto-tick thi tu tick nhu barcode.
  const handleManualReceive = (index) => {
    if (!current) return;
    if (tickingRef.current && !tickingOtherOrder()) return;
    if (tickUnknownBlockedRef.current) {
      playScanSound('error');
      setScanMessage({ tone: 'warn', text: 'Job tick của đơn này chưa rõ kết quả trên PC chính chủ. Không nhận thêm/tick lại cho tới khi kiểm tra lịch sử Nhanh và xử lý job bên dưới.' });
      return;
    }
    const result = applyManualReceive(current.lines, index);
    if (result.result !== 'counted') return;
    const nextCurrent = { ...current, lines: result.lines };
    setCurrent(nextCurrent);
    focusIncompleteLine(result.lines, result.lineIndex);
    setReceiveHistory((prev) => [...prev, { lineIndex: result.lineIndex, kind: 'manual' }]);
    const gate = autoTickGate(current, result.lines);
    if (gate.allowed) {
      playScanSound('complete');
      setScanMessage(null);
      doTick(nextCurrent, {}, true);
    } else {
      playScanSound('ok');
      setScanMessage(current.restricted && summaryComplete(result.lines)
        ? { tone: 'error', text: `Đủ hàng nhưng ĐƠN HẠN CHẾ: ${current.restricted.reason}. Không tự tick; ${current.canOverrideRestricted ? 'bấm Tick để xác nhận ngoại lệ.' : 'báo người có quyền returns.restricted_override.'}` }
        : !current.lookupVerified && summaryComplete(result.lines)
          ? null
          : null);
      barcodeRef.current?.focus();
    }
  };

  // Hoan tac lan nhan cuoi (barcode/nhan tay), chi khi chua tick don nay.
  const handleUndoReceive = () => {
    if (!current || (tickingRef.current && !tickingOtherOrder())) return;
    const result = undoLastReceive(current.lines, receiveHistory);
    if (result.result !== 'undone') return;
    setCurrent({ ...current, lines: result.lines });
    setActiveLineIndex(result.lineIndex);
    setReceiveHistory(result.history);
    const line = result.lines[result.lineIndex];
    playScanSound('ok');
    setScanMessage({ tone: 'warn', text: `Đã hoàn tác lần nhận cuối: ${line.name} còn ${line.received}/${line.expectedReturn}.` });
    barcodeRef.current?.focus();
  };

  const adjustLine = (index, patch) => {
    setCurrent((prev) => (prev ? {
      ...prev,
      lines: prev.lines.map((l, i) => (i === index ? { ...l, ...patch, ...(patch.missingDisposition ? { userChangedDisposition: true } : {}) } : l)),
    } : prev));
  };
  // Pill Mat hang|Khach giu ap dung toan bo phan thieu.
  const applyDispositionAll = (disposition) => {
    if (!current) return;
    setCurrent({ ...current, lines: applyMissingDisposition(current.lines, disposition) });
  };

  const summary = useMemo(
    () => (current ? summarizeCount(current.lines) : null),
    [current],
  );
  const handoverPick = current ? selectHandover(mappings, {
    channel: current.channel,
    depotId: current.depotId,
    carrierKey: current.carrierKey,
  }) : null;
  const refundStatus = current
    ? summarizeRefundStatus(current.returnRows?.length ? current.returnRows : (current.returnRow ? [current.returnRow] : []))
    : null;
  const refundStatusCls = {
    emerald: 'bg-emerald-100 text-emerald-800',
    sky: 'bg-sky-100 text-sky-800',
    amber: 'bg-amber-100 text-amber-900',
    violet: 'bg-violet-100 text-violet-800',
    slate: 'bg-slate-100 text-slate-700',
  }[refundStatus?.tone] || 'bg-slate-100 text-slate-700';

  // --- Tick hoan --------------------------------------------------------------
  // Pipeline: toi da 1 tick dang chay. Loi/unknown -> khay loi ghim +
  // khoa pipeline/tick tiep toi khi xu ly khay. Thanh cong chi xoa don
  // dang mo neu dung don vua tick (don tiep theo da mo khong bi xoa).
  const pinTickError = (snapshot, res, status, message, lock = true) => {
    const entry = {
      originalOrderId: snapshot.order.id,
      jobId: res?.jobId || res?.job?.id || null,
      status,
      message,
      channel: snapshot.channel,
      depotId: snapshot.depotId,
      carrierKey: snapshot.carrierKey,
    };
    tickErrorTrayRef.current = upsertTickErrorTray(tickErrorTrayRef.current, entry);
    setTickErrorTray(tickErrorTrayRef.current);
    if (lock) {
      pipelineErrorLockRef.current = true;
      setPipelineErrorLocked(true);
    }
    return entry;
  };
  const clearTickErrorForOrder = (orderId) => {
    tickErrorTrayRef.current = tickErrorTrayRef.current
      .filter((row) => String(row.originalOrderId) !== String(orderId));
    setTickErrorTray(tickErrorTrayRef.current);
    if (!tickErrorTrayRef.current.length) {
      pipelineErrorLockRef.current = false;
      setPipelineErrorLocked(false);
    }
  };
  const handleDismissTickError = async (entry) => {
    if (entry.status === 'unknown') {
      const ok = await appConfirm(
        `Job tick đơn ${entry.originalOrderId} chưa rõ kết quả. Bạn đã kiểm tra lịch sử Nhanh và chắc chắn xử lý xong mới mở khóa?`,
        { title: 'Mở khóa job chưa rõ?', confirmLabel: 'Đã kiểm tra, mở khóa' },
      );
      if (!ok) return;
      if (currentRef.current && String(currentRef.current.order.id) === String(entry.originalOrderId)) {
        setTickUnknownBlocked(false);
      }
    }
    tickErrorTrayRef.current = removeTickErrorTrayEntry(
      tickErrorTrayRef.current, entry.jobId || entry.originalOrderId,
    );
    setTickErrorTray(tickErrorTrayRef.current);
    if (!tickErrorTrayRef.current.length) {
      pipelineErrorLockRef.current = false;
      setPipelineErrorLocked(false);
    }
  };

  const doTick = async (snapshot = current, extra = {}, auto = false, options = {}) => {
    if (!snapshot || tickingRef.current) return;
    if (pipelineErrorLockRef.current) {
      appToast('Đang có lỗi/chưa rõ kết quả tick ở khay lỗi — xử lý trước khi tick tiếp.', 'error');
      return;
    }
    if (tickUnknownBlockedRef.current
      && currentRef.current
      && String(currentRef.current.order.id) === String(snapshot.order.id)) return;
    if (!snapshot.lookupVerified) {
      appAlert('Đang đối chiếu đơn trên Nhanh. Bắn barcode kiểm đếm trước; đối chiếu xong mới tick được.');
      return;
    }
    const built = buildTickLines(snapshot.lines);
    if (!built.ok) {
      appAlert(built.errors.join('\n'));
      return;
    }
    const isPipeline = Boolean(options.pipeline);
    tickingRef.current = true;
    if (isPipeline) {
      // eslint-disable-next-line react-hooks/purity -- event handler
      pipelineTickRef.current = { orderId: snapshot.order.id, startedAt: Date.now() };
      setPipelineTick(pipelineTickRef.current);
    }
    setAutoTicking(auto);
    if (!isPipeline) {
      setBusy(true);
      setTickLoadingOrderId(snapshot.order.id);
    }
    const res = await edgeCallWithExtensionJob('tick', {
      originalOrderId: snapshot.order.id,
      returnId: snapshot.returnRow?.return_id || undefined,
      channel: snapshot.channel,
      scannedCode: snapshot.scannedCode,
      scanKind: snapshot.scanKind,
      lines: snapshot.lines.map((l) => ({
        orderProductId: l.orderProductId,
        productId: l.productId,
        productCode: l.productCode,
        name: l.name,
        quantity: l.quantity,
        received: l.received,
        expectedReturn: l.expectedReturn,
        priorReceived: l.priorReceived || 0,
        price: l.price,
        missingDisposition: l.missingDisposition,
      })),
      ...(snapshot.amendment ? { amendment: true, parentJobId: snapshot.amendment.parentJobId } : {}),
      ...extra,
    }, {
      onProgress: (progress) => {
        if (progress?.code !== 'ticked_unverified' || snapshot.amendment) return;
        if (progressTickedRef.current.has(String(snapshot.order.id))) return;
        progressTickedRef.current.add(String(snapshot.order.id));
        // Nhanh da tra ma hoan: dong popup ngay, verify histories chay
        // nen. Ket qua cuoi loi/unknown van vao khay loi + khoa pipeline.
        pipelineTickRef.current = { orderId: snapshot.order.id, startedAt: Date.now() };
        setPipelineTick(pipelineTickRef.current);
        setTickLoadingOrderId((prev) => (
          String(prev) === String(snapshot.order.id) ? null : prev
        ));
        if (currentRef.current && String(currentRef.current.order.id) === String(snapshot.order.id)) {
          setCurrent(null);
          setReceiveHistory([]);
          setScanMessage(null);
          setTimeout(() => scanRef.current?.focus(), 50);
        }
        playScanSound('complete');
        appToast(`Đã tick đơn ${snapshot.order.id} trên Nhanh, đang xác minh nền.`, 'success');
      },
    });
    setBusy(false);
    setTickLoadingOrderId((prev) => (
      String(prev) === String(snapshot.order.id) ? null : prev
    ));
    tickingRef.current = false;
    setTimeout(() => {
      const queued = currentRef.current;
      if (!queued || String(queued.order.id) === String(snapshot.order.id)) return;
      if (autoTickGate(queued, queued.lines).allowed) {
        void doTick(queued, {}, true, { pipeline: true });
      }
    }, 60);
    if (String(pipelineTickRef.current?.orderId) === String(snapshot.order.id)) {
      pipelineTickRef.current = null;
      setPipelineTick(null);
    }
    setAutoTicking(false);
    refreshJobs();
    if (!(res.ok || res.code === 'already_ticked')) progressTickedRef.current.delete(String(snapshot.order.id));
    const sameCurrent = currentRef.current
      && String(currentRef.current.order.id) === String(snapshot.order.id);
    const backgroundTick = isPipeline || !sameCurrent;

    if (noteDeviceError(res)) {
      playScanSound('error');
      pinTickError(snapshot, res, 'failed', nhanhDeviceErrorText(res), backgroundTick);
      if (sameCurrent) {
        setScanMessage({
          tone: 'error',
          text: `${nhanhDeviceErrorText(res)} Đơn chưa tick; kiểm đếm được giữ nguyên, PC chính chủ sẵn sàng xong bấm xác nhận tick lại.`,
        });
      }
      appToast('PC chính chủ chưa sẵn sàng — chưa tick được.', 'error');
      refreshStatus();
      return;
    }
    if (res.code === 'restricted_order') {
      playScanSound('error');
      if (sameCurrent) {
        setCurrent((prev) => (prev ? { ...prev, restricted: res.restricted || prev.restricted, canOverrideRestricted: Boolean(res.canOverrideRestricted ?? can.restrictedOverride) } : prev));
      }
      if (backgroundTick) {
        pinTickError(snapshot, res, 'blocked', res.error || 'Đơn hạn chế — chưa tick.', true);
        appToast(`Đơn ${snapshot.order.id} hạn chế, đã ghim khay lỗi.`, 'error');
      } else if (res.canOverrideRestricted ?? can.restrictedOverride) {
        const ok = await appConfirm(`${res.error}\n\nXác nhận ngoại lệ và tick đơn hạn chế này? Hành động sẽ ghi audit.`);
        if (ok) doTick(snapshot, { ...extra, confirmRestricted: true }, false);
      } else {
        pinTickError(snapshot, res, 'blocked', res.error || 'Đơn hạn chế.', false);
        appAlert(res.error || 'Đơn hạn chế. Báo người có quyền returns.restricted_override xử lý.');
      }
      return;
    }
    if (res.code === 'no_handover_mapping') {
      // Chua map tay bien ban hom nay: pipeline khoa o khay loi, tick tay
      // moi hoi xac nhan khong bien ban. Khong lay bien ban tu Nhanh.
      playScanSound('error');
      if (backgroundTick) {
        pinTickError(snapshot, res, 'blocked', res.error || 'Chưa map tay biên bản hôm nay — chưa tick không biên bản.', true);
        appToast(`Đơn ${snapshot.order.id} chưa map biên bản hôm nay, đã ghim khay lỗi.`, 'error');
      } else {
        const ok = await appConfirm(
          `${res.error || 'Chưa map tay biên bản hôm nay cho tổ hợp này.'}\nVẫn tick không vào biên bản? Enter để Tick.`,
          { title: 'Chưa map biên bản hôm nay', confirmLabel: 'Tick (Enter)' },
        );
        if (ok) doTick(snapshot, { ...extra, noHandoverAck: true }, auto, options);
      }
      return;
    }
    if (res.code === 'already_ticked_on_nhanh') {
      clearTickErrorForOrder(snapshot.order.id);
      if (sameCurrent) {
        await notifyAlreadyTicked(res, snapshot.order.id);
      } else {
        appToast(`Đơn ${snapshot.order.id} đã tick từ trước.`, 'error');
      }
      refreshJobs();
      return;
    }
    if (['order_already_returned', 'order_cancelled'].includes(res.code)) {
      if (sameCurrent) {
        setCurrent(null);
        await notifyOrderStatusBlocked(snapshot.order, {
          code: res.code, status: res.orderStatus || snapshot.order.status,
        });
      } else {
        pinTickError(snapshot, res, 'blocked', res.error || 'Đơn đã hoàn/hủy.', backgroundTick);
        appToast(`Đơn ${snapshot.order.id} đã hoàn/hủy, đã ghim khay lỗi.`, 'error');
      }
      return;
    }
    if (res.ok || res.code === 'already_ticked') {
      setDeviceError(null);
      clearTickErrorForOrder(snapshot.order.id);
      const progressToasted = progressTickedRef.current.delete(String(snapshot.order.id));
      if (!progressToasted) playScanSound('complete');
      const amendmentSheetRequired = (snapshot.amendment && !snapshot.amendment.sameDay)
        || res.job?.amendmentSameDay === false
        || (!snapshot.amendment && res.code === 'amendment_ticked' && res.job?.amendmentSameDay !== true);
      if (amendmentSheetRequired) {
        const deltaLines = res.job?.deltaManifest?.length ? res.job.deltaManifest : snapshot.lines;
        setSheetPopup({
          orderId: snapshot.order.id,
          rows: buildAmendmentSheetRows(snapshot.order.id, deltaLines),
          text: buildAmendmentSheetText(snapshot.order.id, deltaLines),
        });
      }
      if (!progressToasted) appToast(res.code === 'amendment_ticked' ? 'Đã tick bổ sung trên Nhanh.' : res.code === 'lost_ticked' || res.note === 'Đơn tick mất hàng' ? 'Đơn tick mất hàng — Nhanh đã ghi mất hàng (Đang khiếu nại).' : res.code === 'already_ticked' ? 'Đơn đã tick từ trước, không gửi lại.' : auto ? 'Đủ hàng, đã tự tick hoàn trên Nhanh.' : 'Đã tick hoàn trên Nhanh và xác minh lịch sử.', 'success');
      if (sameCurrent) {
        setTickUnknownBlocked(false);
        setCurrent(null);
        setReceiveHistory([]);
        setScanMessage(null);
        if (!amendmentSheetRequired) setTimeout(() => scanRef.current?.focus(), 50);
      }
      return;
    }
    if (res.code === 'duplicate_job' && res.job && ['failed','blocked'].includes(res.job.status)) {
      await handleRetryJob(res.job);
      return;
    }
    if (isExtensionJobUnknownResult(res)) {
      playScanSound('error');
      const text = `${res.error || 'Job tick chưa rõ kết quả trên PC chính chủ.'} Không tick lại đơn ${snapshot.order.id} cho tới khi kiểm tra lịch sử Nhanh.`;
      pinTickError(snapshot, res, 'unknown', text, true);
      if (sameCurrent) {
        setTickUnknownBlocked(true);
        setScanMessage({ tone: 'warn', text });
        if (!backgroundTick) appAlert(text, { title: 'Job tick chưa rõ kết quả' });
      } else {
        appToast(`Đơn ${snapshot.order.id} chưa rõ kết quả tick — đã khóa và ghim khay lỗi.`, 'error');
      }
      refreshJobs();
      refreshStatus();
      return;
    }
    playScanSound('error');
    pinTickError(snapshot, res, 'failed', res.error || 'Tick hoàn thất bại.', backgroundTick);
    if (backgroundTick) {
      appToast(`Đơn ${snapshot.order.id} tick lỗi — đã ghim khay lỗi.`, 'error');
    } else {
      appAlert(res.error || 'Tick hoàn thất bại.');
      setTimeout(() => barcodeRef.current?.focus(), 50);
    }
  };

  const handleTick = async () => {
    if (!current || !summary) return;
    if (current.amendment && summary.received <= 0) { appAlert('Chưa bắn thêm sản phẩm nào để tick bổ sung.'); return; }
    if (pipelineErrorLocked) {
      appAlert('Đang có lỗi/chưa rõ kết quả tick ở khay lỗi. Xử lý khay lỗi trước khi tick tiếp.');
      return;
    }
    if (!current.lookupVerified) {
      appAlert('Đang đối chiếu đơn trên Nhanh. Bắn barcode kiểm đếm trước; đối chiếu xong mới bấm Tick được.');
      return;
    }
    if (tickUnknownBlocked) {
      appAlert('Job tick của đơn này chưa rõ kết quả trên PC chính chủ. Không tick lại cho tới khi kiểm tra lịch sử Nhanh và xử lý job bên dưới.');
      return;
    }
    if (current.restricted && !current.canOverrideRestricted) {
      appAlert(`ĐƠN HẠN CHẾ: ${current.restricted.reason}. Tài khoản của bạn thiếu quyền returns.restricted_override nên không xác nhận ngoại lệ được; báo người có quyền xử lý.`);
      return;
    }
    const handoverLabel = handoverPick?.status === 'matched'
      ? `${handoverPick.handover.handover_label || handoverPick.handover.handover_id}${handoverPick.duplicate ? ' (trùng, chọn mới nhất)' : ''}`
      : 'chưa map tay hôm nay';
    const ok = await appConfirm(
      current.amendment
        ? `Nhận thêm ${summary.received}/${summary.expected} · còn thiếu ${Math.max(0, summary.expected - summary.received)} (${summary.lost} mất · ${summary.receipt} khách giữ).\n${current.amendment.sameDay ? `Tick bổ sung cùng ngày vào biên bản hôm nay: ${handoverLabel}.` : 'Tick bổ sung khác ngày, không vào biên bản.'} Enter để Tick xác nhận.`
        : buildShortTickConfirm({
          summary,
          handoverLabel,
          restrictedReason: current.restricted?.reason || '',
        }),
      { title: current.amendment ? `Tick bổ sung đơn ${current.order.id}?` : `Tick đơn ${current.order.id}?`, confirmLabel: current.amendment ? 'Tick xác nhận (Enter)' : 'Tick (Enter)', cancelLabel: 'Hủy' },
    );
    if (ok) {
      doTick(current, {
        ...(current.restricted ? { confirmRestricted: true } : {}),
        ...((!current.amendment || current.amendment.sameDay) && handoverPick?.status === 'none' ? { noHandoverAck: true } : {}),
      });
    }
  };

  const handleRetryJob = async (job) => {
    if (!can.jobRetry) return;
    let confirmUnknownRetry = false;
    if (job.status === 'unknown') {
      confirmUnknownRetry = await appConfirm(
        'Job chưa rõ kết quả. Hệ thống sẽ đọc lại lịch sử Nhanh trước; nếu chưa có bản ghi hoàn, bạn xác nhận đã kiểm tra tay trên Nhanh để gửi lại?',
      );
      if (!confirmUnknownRetry) return;
    }
    setBusy(true);
    let res = await edgeCallWithExtensionJob('jobRetry', { jobId: job.id, confirmUnknownRetry });
    if (res.code === 'restricted_order') {
      const ok = await appConfirm(`${res.error}\n\nXác nhận ngoại lệ và thử lại job? Hành động sẽ ghi audit.`);
      if (!ok) { setBusy(false); return; }
      res = await edgeCallWithExtensionJob('jobRetry', { jobId: job.id, confirmUnknownRetry, confirmRestricted: true });
    }
    setBusy(false);
    refreshJobs();
    if (res.ok) {
      setDeviceError(null);
      clearTickErrorForOrder(job.originalOrderId);
      if ((job.jobKind === 'amendment' || res.code === 'amendment_ticked')
        && job.amendmentSameDay !== true && res.job?.amendmentSameDay !== true) {
        const deltaLines = res.job?.deltaManifest?.length ? res.job.deltaManifest : (job.deltaManifest || []);
        setSheetPopup({
          orderId: job.originalOrderId,
          rows: buildAmendmentSheetRows(job.originalOrderId, deltaLines),
          text: buildAmendmentSheetText(job.originalOrderId, deltaLines),
        });
      }
      appToast('Job đã tick/xác minh xong.', 'success');
    } else if (res.code === 'already_ticked_on_nhanh') {
      clearTickErrorForOrder(job.originalOrderId);
      await notifyAlreadyTicked(res, job.originalOrderId);
    } else if (noteDeviceError(res)) appAlert(nhanhDeviceErrorText(res));
    else if (isExtensionJobUnknownResult(res)) {
      pinTickError(
        { order: { id: job.originalOrderId }, channel: job.channel, depotId: job.depotId, carrierKey: job.carrierKey },
        { ...res, jobId: job.id }, 'unknown',
        res.error || 'Job thử lại chưa rõ kết quả trên PC chính chủ.', true,
      );
      appAlert(`${res.error || 'Job thử lại chưa rõ kết quả trên PC chính chủ.'} Không thử lại/tick lại cho tới khi kiểm tra lịch sử Nhanh.`, { title: 'Job chưa rõ kết quả' });
    } else appAlert(res.error || 'Thử lại job thất bại.');
  };

  const handleCameraCode = (code) => {
    if (tickUnknownBlockedRef.current && currentRef.current) return;
    if (currentRef.current) routeBarcodeInput(code);
    else void resolveCode(code);
  };

  // --- Render -------------------------------------------------------------------
  const toneCls = {
    ok: 'bg-emerald-50 border-emerald-200 text-emerald-800',
    warn: 'bg-amber-50 border-amber-200 text-amber-800',
    error: 'bg-red-50 border-red-200 text-red-800',
  };

  const renderTickJob = (job) => (
    <div key={job.id} className={`text-sm border rounded-lg px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1 ${job.status === 'failed' || job.status === 'blocked' ? 'border-red-300 bg-red-50' : job.status === 'unknown' ? 'border-amber-300 bg-amber-50' : 'border-slate-100'}`}>
      <span className="font-bold">Đơn {job.originalOrderId}</span>
      <span className="text-slate-500">{RETURN_CHANNELS[job.channel]?.label || job.channel} · {depotLabel(job.depotId)} · {CARRIER_LABELS[job.carrierKey] || job.carrierKey}</span>
      <span className="text-slate-500">{job.handoverId ? `Biên bản ${job.handoverId}` : 'Không biên bản'}</span>
      <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
        job.status === 'ticked' ? 'bg-emerald-100 text-emerald-700'
          : job.status === 'unknown' ? 'bg-amber-100 text-amber-800'
            : job.status === 'failed' ? 'bg-red-100 text-red-700'
              : 'bg-slate-100 text-slate-600'
      }`}>
        {job.jobKind === 'amendment' && job.status === 'ticked' ? 'Tick bổ sung' : (JOB_STATUS_LABEL[job.status] || job.status)}
      </span>
      {job.lastErrorMessage && <span className="text-xs text-red-600 w-full">{job.lastErrorMessage}</span>}
      {job.jobKind === 'amendment' && job.status === 'ticked' && job.deltaManifest?.length > 0 && (
        <button type="button" className="ml-auto px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-bold" onClick={() => setSheetPopup({ orderId: job.originalOrderId, rows: buildAmendmentSheetRows(job.originalOrderId, job.deltaManifest), text: buildAmendmentSheetText(job.originalOrderId, job.deltaManifest) })}>Copy Sheet</button>
      )}
      {['failed', 'unknown', 'blocked'].includes(job.status) && (
        <span className="ml-auto flex items-center gap-2">
          {!can.jobRetry && (
            <span className="text-xs text-red-600 font-semibold">Không có quyền vào trang hoàn</span>
          )}
          <button
            type="button"
            disabled={busy || !can.jobRetry}
            title={can.jobRetry ? '' : 'Không có quyền vào trang hoàn'}
            onClick={() => handleRetryJob(job)}
            className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-bold disabled:opacity-50"
          >
            Thử lại
          </button>
        </span>
      )}
    </div>
  );

  return (
    <div className={`space-y-3 ${compact ? 'p-3' : ''}`}>
      {/* PC/extension cua toi: device ready thi thu gon con trang thai
          gon + nut Quan ly; chi mo khoi ghep/extension khi chua ghep,
          het ready hoac co loi device (ca PC va mobile). */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm px-3 py-2.5">
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
          <Link2 size={18} className="text-slate-500 shrink-0" />
          <span className="font-bold text-slate-900 shrink-0">PC Nhanh của tôi</span>
          {!statusData && !statusError ? (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-slate-100 text-slate-600 truncate min-w-0">
              Đang đọc trạng thái...
            </span>
          ) : deviceReady ? (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-emerald-100 text-emerald-700 truncate min-w-0">
              PC chính chủ đã sẵn sàng{device.deviceName ? ` · ${device.deviceName}` : ''}
              {device.extensionVersion ? ` · extension v${device.extensionVersion}` : ''}
              {device.lastSeenAt ? ` · thấy lúc ${new Date(device.lastSeenAt).toLocaleTimeString('vi-VN')}` : ''}
            </span>
          ) : device.paired ? (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-amber-100 text-amber-800 truncate min-w-0">
              Đã ghép PC{device.deviceName ? ` · ${device.deviceName}` : ''} · CHƯA SẴN SÀNG
              {device.lastSeenAt ? ` · thấy lần cuối ${new Date(device.lastSeenAt).toLocaleString('vi-VN')}` : ''}
            </span>
          ) : (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-red-100 text-red-700 truncate min-w-0">
              Chưa ghép PC chính chủ — ghép PC của bạn trước khi bắn
            </span>
          )}
          <span className="ml-auto flex items-center gap-1 shrink-0">
            {statusData && deviceReady && (
              <button
                type="button"
                onClick={() => setShowDeviceManage((v) => !v)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-xs font-bold"
                aria-expanded={deviceExpanded}
              >
                {showDeviceManage ? 'Thu gọn' : 'Quản lý'}
              </button>
            )}
            <button type="button" onClick={refreshStatus} className="p-2 rounded-lg hover:bg-slate-100" aria-label="Làm mới trạng thái">
              <RefreshCw size={16} />
            </button>
          </span>
        </div>
        {statusError && <p className="text-sm text-red-600 mt-2">{statusError}</p>}
        {extensionUpdateAvailable && (
          <div
            role="alert"
            className="mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border-2 border-yellow-400 bg-yellow-100 px-3 py-2.5 text-sm font-extrabold text-yellow-950 shadow-sm motion-safe:animate-pulse"
          >
            <AlertTriangle size={20} className="shrink-0 text-yellow-700" />
            <span className="min-w-0 flex-1">
              CẦN CẬP NHẬT EXTENSION: đang v{device.extensionVersion}, bản hiện tại v{NHANH_EXTENSION_VERSION}.
              {NHANH_EXTENSION_STORE_URL
                ? ' Bấm để kiểm tra/cài bản mới ngay.'
                : ' Tải ZIP bộ cài, giải nén rồi chạy file .cmd, sau đó bấm Reload trên thẻ extension — không xóa extension để giữ ghép PC.'}
            </span>
            <a
              href={NHANH_EXTENSION_UPDATE_URL}
              {...(NHANH_EXTENSION_STORE_URL
                ? { target: '_blank', rel: 'noreferrer' }
                : { download: true })}
              className="ml-auto px-3 py-2 rounded-lg bg-yellow-500 text-yellow-950 text-sm font-extrabold flex items-center gap-1.5 shrink-0"
            >
              <Download size={16} /> Cập nhật ngay
            </a>
          </div>
        )}
        {deviceExpanded && (
          <>
            {device.paired && (
              <p className="text-xs text-slate-500 mt-1">
                PC: {device.deviceName || 'chưa có tên'}
                {device.extensionVersion ? ` · Extension v${device.extensionVersion}` : ''}
                {' · '}Thấy lần cuối: {device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString('vi-VN') : '—'}
              </p>
            )}
            {!deviceReady && statusData && (
              <p className="text-sm font-semibold text-amber-800 mt-2">
                {deviceError
                  ? deviceError.text
                  : device.paired
                    ? 'PC chính chủ của bạn đã ghép nhưng chưa sẵn sàng. Mở Chrome trên PC đó, bật extension và đăng nhập Nhanh. Trên điện thoại vẫn bắn được: job sẽ chờ PC chính chủ của bạn xử lý, không mượn phiên của người khác.'
                    : 'Chưa ghép PC chính chủ. Ghép PC/extension của chính bạn trước khi bắn mã đơn; tra cứu/tick chỉ chạy bằng phiên Nhanh trên PC đó, không mượn phiên của người khác.'}
              </p>
            )}
            {/* Nut ghep PC cua minh (ca PC/mobile): khoa kem ly do khi
                thieu quyen returns.nhanh_session_manage. */}
            {(!compact || can.deviceManage) && (
              <div className="flex flex-wrap gap-2 mt-3">
                <button
                  type="button"
                  disabled={busy || pairBusy || pairPending || !can.deviceManage}
                  onClick={handlePairDevice}
                  title={can.deviceManage ? '' : 'Thiếu quyền returns.nhanh_session_manage'}
                  className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50 flex items-center gap-1.5"
                >
                  {pairBusy || pairPending ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
                  {pairPending
                    ? pairPendingKind === 'csrf'
                      ? 'Đang chờ extension sẵn sàng...'
                      : pairPendingKind === 'ready'
                        ? 'Đang chờ PC sẵn sàng...'
                        : pairPendingKind === 'unknown'
                          ? 'Đang chờ ghép PC...'
                          : 'Đang chờ đăng nhập Nhanh...'
                    : pairBusy
                      ? 'Đang ghép PC...'
                      : device.paired
                        ? 'Ghép lại PC'
                        : 'Ghép PC'}
                </button>
                <>
                    <button
                      type="button"
                      disabled={busy || pairBusy || pairPending || !can.deviceManage}
                      onClick={handlePair}
                      title={can.deviceManage ? '' : 'Thiếu quyền returns.nhanh_session_manage'}
                      className="px-3 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50"
                    >
                      Tạo mã ghép thủ công
                    </button>
                    <button
                      type="button"
                      disabled={busy || pairBusy || pairPending || !can.deviceManage}
                      onClick={handleWakeDevice}
                      title={can.deviceManage ? '' : 'Thiếu quyền returns.nhanh_session_manage'}
                      className="px-3 py-2 rounded-xl border border-slate-300 text-sm font-bold disabled:opacity-50"
                    >
                      Đánh thức / kiểm tra PC
                    </button>
                    <button
                      type="button"
                      disabled={busy || pairBusy || pairPending || !device.paired || !can.deviceManage}
                      onClick={handleRevoke}
                      title={can.deviceManage ? '' : 'Thiếu quyền returns.nhanh_session_manage'}
                      className="px-3 py-2 rounded-xl border border-red-300 text-red-700 text-sm font-bold disabled:opacity-50"
                    >
                      Thu hồi ghép PC của tôi
                    </button>
                </>
                {compact && can.deviceManage && (
                  <span className="text-xs text-slate-500 font-semibold self-center">
                    Ghép cần Chrome trên PC chính chủ có extension; trên điện thoại vẫn bắn được, job chờ PC chính chủ của bạn — không mượn phiên người khác.
                  </span>
                )}
              </div>
            )}
            {!can.deviceManage && (
              <p className="text-xs text-red-600 font-semibold mt-2">
                Tài khoản thiếu quyền returns.nhanh_session_manage nên chưa tự ghép/kiểm tra/thu hồi PC được. Báo quản lý cấp quyền này cho bạn.
              </p>
            )}
            {pairMessage && (
              <div className={`mt-3 rounded-xl border px-3 py-2.5 text-sm font-semibold ${toneCls[pairMessage.tone] || toneCls.ok}`}>
                {pairMessage.text}
              </div>
            )}
            {compact && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="font-bold text-slate-900">Extension Nhanh tự tick v{NHANH_EXTENSION_VERSION}</span>
                <a
                  href={NHANH_EXTENSION_DOWNLOAD_URL}
                  download
                  className="ml-auto px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm font-bold flex items-center gap-1.5"
                >
                  <Download size={16} /> Tải bộ cài (ZIP)
                </a>
                <span className="w-full text-xs text-slate-500 font-semibold">
                  Trên PC Windows chính chủ: tải ZIP, giải nén rồi chạy file .cmd, làm theo hướng dẫn trong cửa sổ cài đặt, đăng nhập Nhanh rồi mở WMS trên PC đó bấm Ghép PC.
                  SHA-256 ZIP bộ cài: {NHANH_EXTENSION_SHA256_IS_PLACEHOLDER
                    ? <span className="font-bold">chưa có</span>
                    : <span className="font-mono break-all">{NHANH_EXTENSION_SHA256}</span>}
                </span>
              </div>
            )}
            {!compact && (
              <div className={`mt-3 rounded-xl border px-3 py-3 ${showInstallHelp ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900 text-sm">Extension Nhanh tự tick v{NHANH_EXTENSION_VERSION}</span>
                  <a
                    href={NHANH_EXTENSION_DOWNLOAD_URL}
                    download
                    className="ml-auto px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm font-bold flex items-center gap-1.5"
                  >
                    <Download size={16} /> Tải bộ cài (ZIP)
                  </a>
                </div>
                <p className="text-xs text-slate-500 font-semibold mt-1.5">
                  Bộ cài Windows cho PC chính chủ, đóng trong ZIP. Tải ZIP, giải nén rồi chạy file .cmd bên trong.
                  <span className="block mt-1 break-all">
                    SHA-256 ZIP bộ cài: {NHANH_EXTENSION_SHA256_IS_PLACEHOLDER
                      ? <span className="font-bold">chưa có</span>
                      : <span className="font-mono">{NHANH_EXTENSION_SHA256}</span>}
                  </span>
                </p>
                <ol className="text-xs text-slate-600 font-semibold mt-2 space-y-1 list-decimal list-inside">
                  <li>Tải file <span className="font-mono">Cai-WMS-Nhanh-Extension-v{NHANH_EXTENSION_VERSION}.zip</span>, giải nén rồi nhấp đúp file <span className="font-mono">Cai-WMS-Nhanh-Extension-v{NHANH_EXTENSION_VERSION}.cmd</span> bên trong để chạy; nếu Windows SmartScreen hiện cảnh báo, bấm <span className="font-bold">More info → Run anyway</span>, rồi làm theo hướng dẫn trong cửa sổ cài đặt.</li>
                  <li>Khi Chrome mở <span className="font-mono">chrome://extensions</span>: bản mới bật Developer mode rồi Load unpacked bằng đường dẫn bộ cài đã copy; cập nhật chỉ bấm Reload trên thẻ extension, không xóa extension để giữ ghép PC.</li>
                  <li>Đăng nhập Nhanh của bạn, quay lại WMS bấm Ghép PC.</li>
                </ol>
              </div>
            )}
            {pairing && (
              <div className="mt-3 bg-slate-900 text-white rounded-xl p-3">
                <div className="text-xs text-slate-300">Mã ghép của bạn (chỉ hiện một lần, hạn 5 phút) — nhập vào extension trên Chrome của PC chính chủ đã đăng nhập tài khoản Nhanh của bạn:</div>
                <div className="text-2xl font-extrabold tracking-widest mt-1">{pairing.pairingCode}</div>
                <div className="text-xs text-slate-300">Hết hạn: {new Date(pairing.expiresAt).toLocaleTimeString('vi-VN')}</div>
              </div>
            )}
            {/* Owner: danh sach PC/phien tung nguoi neu backend tra,
                chi PC (mobile an quan tri). */}
            {!compact && can.isOwner && ownerSessions.length > 0 && (
              <div className="mt-3 rounded-xl border border-slate-200 px-3 py-3">
                <div className="font-bold text-slate-900 text-sm">PC/phiên Nhanh của từng người</div>
                {ownerSessions.length ? (
                  <div className="space-y-1.5 mt-2">
                    {ownerSessions.map((row, i) => (
                      <div key={row.userId ?? i} className="text-sm border border-slate-100 rounded-lg px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-bold">{row.name || row.email || row.userId || 'Chưa rõ người dùng'}</span>
                        {row.name && row.email && <span className="text-slate-500">{row.email}</span>}
                        <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${row.linked && row.csrfPresent !== false ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>
                          {ownerSessionStatusLabel(row)}
                        </span>
                        <span className="text-xs text-slate-500">
                          Thấy lần cuối: {row.lastCheckedAt ? new Date(row.lastCheckedAt).toLocaleString('vi-VN') : '—'}
                        </span>
                        <button
                          type="button"
                          disabled={busy || !row.linked || row.userId == null || revokingUserId === row.userId}
                          onClick={() => handleRevokeUserSession(row)}
                          className="ml-auto px-2.5 py-1 rounded-lg border border-red-300 text-red-700 text-xs font-bold disabled:opacity-50"
                        >
                          {revokingUserId === row.userId ? 'Đang thu hồi...' : 'Thu hồi'}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-slate-500 mt-1">Chưa có dữ liệu phiên của người dùng nào.</p>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Banner loi device gan khu ban/tick de thay ngay nut ghep lai */}
      {deviceError && (
        <div className="rounded-xl border-2 border-red-300 bg-red-50 px-4 py-3 text-sm font-semibold text-red-800 flex flex-wrap items-center gap-2">
          <ShieldAlert size={18} className="shrink-0" />
          <span className="flex-1 min-w-0">{deviceError.text}</span>
          <button
            type="button"
            disabled={busy || pairBusy || pairPending || !can.deviceManage}
            onClick={handlePairDevice}
            title={can.deviceManage ? '' : 'Thiếu quyền returns.nhanh_session_manage'}
            className="px-3 py-2 rounded-xl bg-red-600 text-white text-sm font-bold disabled:opacity-50 flex items-center gap-1.5"
          >
            {pairBusy || pairPending ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
            Ghép lại PC
          </button>
          {!can.deviceManage && (
            <span className="w-full text-xs">Thiếu quyền returns.nhanh_session_manage — báo quản lý cấp quyền để tự ghép lại PC.</span>
          )}
        </div>
      )}

      {tickErrorTray.length > 0 && (
        <div className="sticky top-[76px] z-20 rounded-xl border-2 border-red-400 bg-red-50 px-3 py-2.5 shadow-md space-y-1.5" role="alert">
          <div className="text-sm font-extrabold text-red-900 flex items-center gap-2">
            <ShieldAlert size={17} /> Khay lỗi tick ({tickErrorTray.length}){pipelineErrorLocked ? ' — đang khóa tick/pipeline' : ''}
          </div>
          {tickErrorTray.map((entry) => (
            <div key={entry.jobId || entry.originalOrderId} className="flex flex-wrap items-center gap-2 text-sm font-semibold text-red-900">
              <span className="min-w-0 flex-1">
                Đơn {entry.originalOrderId} · {entry.status === 'unknown' ? 'chưa rõ kết quả' : entry.status === 'blocked' ? 'bị chặn' : 'lỗi'}: {entry.message}
              </span>
              <button
                type="button"
                onClick={() => handleDismissTickError(entry)}
                className="px-2.5 py-1 rounded-lg border border-red-300 bg-white text-xs font-extrabold shrink-0"
              >
                {entry.status === 'unknown' ? 'Đã kiểm tra Nhanh' : 'Đóng'}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Ban ma don: scan noi bat sticky 56-64px */}
      {!current && (
        <div className="sticky top-2 z-30 bg-white rounded-2xl border-2 border-slate-900 shadow-md p-3">
          <form
            className="flex gap-2"
            onSubmit={(e) => { e.preventDefault(); void resolveCode(scanCode); }}
          >
            <div className="relative flex-1 min-w-0">
              <ScanBarcode size={22} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                ref={scanRef}
                value={scanCode}
                onChange={(e) => setScanCode(e.target.value)}
                placeholder="Bắn mã vận đơn trả / mã gốc"
                aria-label="Bắn mã đơn trả hoặc mã gốc"
                className="w-full h-14 sm:h-16 pl-11 pr-3 text-lg font-bold border border-slate-300 rounded-xl outline-none focus:border-slate-900"
                autoComplete="off"
              />
            </div>
            {compact && (
              <button type="button" disabled={statusData && !can.process} onClick={() => setCameraOpen(true)} className="h-14 sm:h-16 px-4 rounded-xl bg-emerald-600 text-white font-bold flex items-center gap-1.5 disabled:opacity-50" aria-label="Quét mã đơn bằng camera">
                <Camera size={20} /> Quét
              </button>
            )}
            <button type="submit" disabled={busy || (statusData && !can.process)} title={statusData && !can.process ? 'Không có quyền vào trang hoàn' : ''} className="h-14 sm:h-16 px-5 rounded-xl bg-slate-900 text-white font-extrabold disabled:opacity-50">
              {busy ? <Loader2 size={20} className="animate-spin" /> : 'Mở đơn'}
            </button>
          </form>
          {statusData && !deviceReady && (
            <p className="text-xs font-bold text-amber-800 mt-2">
              {device.paired
                ? compact
                  ? 'PC chính chủ chưa sẵn sàng — vẫn bắn được, job chờ PC; không pipeline khi PC ngủ.'
                  : 'PC chính chủ chưa sẵn sàng — mở Chrome, bật extension, đăng nhập Nhanh.'
                : 'Chưa ghép PC chính chủ — ghép ở khối PC Nhanh phía trên trước khi bắn.'}
            </p>
          )}
          {statusData && !can.process && (
            <p className="text-xs font-bold text-red-600 mt-2">Thiếu quyền returns.process.</p>
          )}
        </div>
      )}

      {scanMessage && (
        <div className={`rounded-xl border px-4 py-3 text-sm font-semibold ${toneCls[scanMessage.tone] || toneCls.ok}`}>
          {scanMessage.text}
        </div>
      )}

      {candidates.length > 1 && (
            <div className="space-y-1.5">
              {candidates.map((cand, i) => (
                <button
                  key={i}
                  type="button"
                  disabled={busy || !cand.order}
                  onClick={async () => {
                    beginScanLoading();
                    try {
                      await openCandidate(cand, candidateScanCode || scanCode.trim());
                    } finally {
                      endScanLoading();
                    }
                  }}
                  className="w-full text-left px-3 py-2.5 rounded-xl border border-amber-300 bg-amber-50 text-sm font-semibold disabled:opacity-50"
                >
                  {cand.order
                    ? `Đơn gốc ${cand.order.id} · ${cand.order.ecom_order_id || ''} · ${depotLabel(cand.order.depot_id)} · ${cand.order.carrier_name || ''}${cand.returnRows?.length > 1 ? ` · ${cand.returnRows.length} yêu cầu trả` : ''}`
                    : `Yêu cầu trả ${cand.returnRow?.return_id} (chưa có đơn gốc trong WMS)`}
                </button>
              ))}
            </div>
          )}


      {scanLoading && !current && createPortal((
        <div className="fixed inset-0 z-[990] flex items-center justify-center bg-slate-950/45 backdrop-blur-md" role="status" aria-live="polite" aria-label="Đang tra đơn">
          <div className="flex flex-col items-center gap-3 rounded-3xl bg-white/95 px-8 py-7 shadow-2xl">
            <Loader2 size={44} className="animate-spin text-slate-900" />
            <span className="text-sm font-extrabold text-slate-800">Đang tra đơn...</span>
          </div>
        </div>
      ), document.body)}

      {/* Kiem dem san pham: popup lon tap trung, tick xong current=null
          nen tu dong va focus lai o ban don tiep theo. */}
      {current && createPortal((
        <div className="fixed bottom-0 z-[1000] flex items-center justify-center bg-slate-950/55 backdrop-blur-md p-2 sm:p-4 overflow-hidden" style={{ left: 'var(--wms-content-left, 0px)', right: 'var(--wms-content-right, 0px)', top: 'var(--wms-content-top, 0px)' }} role="dialog" aria-modal="true" aria-label={`Xử lý đơn hoàn ${current.order.id}`}>
        {String(tickLoadingOrderId) === String(current.order.id) && (
          <div className="fixed bottom-0 z-[1010] flex items-center justify-center bg-slate-950/45 backdrop-blur-md" style={{ left: 'var(--wms-content-left, 0px)', right: 'var(--wms-content-right, 0px)', top: 'var(--wms-content-top, 0px)' }} role="status" aria-live="polite" aria-label="Đang tick trên Nhanh">
            <div className="flex flex-col items-center gap-3 rounded-3xl bg-white/95 px-8 py-7 shadow-2xl">
              <Loader2 size={44} className="animate-spin text-slate-900" />
              <span className="text-sm font-extrabold text-slate-800">Đang tick trên Nhanh...</span>
            </div>
          </div>
        )}
        <div className="relative w-full max-w-[var(--wms-return-popup-max,1100px)] max-h-full overflow-y-auto overscroll-contain bg-white rounded-2xl border-2 border-slate-300 shadow-2xl p-3 sm:p-5 lg:p-6 space-y-3">
          {!current.lookupVerified && (
            <div className="pointer-events-none absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900/90 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-lg" role="status" aria-live="polite">
              <Loader2 size={16} className="animate-spin" />
              Đang đối chiếu Nhanh
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Undo2 size={18} className="text-slate-500" />
            <span className="font-extrabold text-lg text-slate-900">Đơn gốc {current.order.id}</span>
            <span className={`text-xs font-extrabold px-2 py-1 rounded-full ${refundStatusCls}`} title="Trạng thái hoàn tiền từ yêu cầu trả hàng đồng bộ Nhanh/sàn">
              Hoàn tiền: {refundStatus?.label || 'Chưa rõ'}
            </span>
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-slate-100 text-slate-700">
              {RETURN_CHANNELS[current.channel].label} · {depotLabel(current.depotId)} · HVC gốc {CARRIER_LABELS[current.carrierKey]}
            </span>
            {current.returnRequestCount > 0 && (
              <span className={`text-xs font-extrabold px-2 py-1 rounded-full ${current.returnRequestCount > 1 ? 'bg-violet-100 text-violet-800' : 'bg-slate-100 text-slate-700'}`}>
                {current.returnRequestCount} yêu cầu trả
              </span>
            )}
            {current.amendment && (
              <span className="text-xs font-extrabold px-2 py-1 rounded-full bg-amber-100 text-amber-900">
                {current.amendment.sameDay ? 'Đã tick một phần hôm nay — tick bổ sung vào biên bản hôm nay' : 'Đã tick một phần khác ngày — tick bổ sung, không biên bản'}
              </span>
            )}
            {current.returnRequestAmbiguous && (
              <span className="text-xs font-extrabold px-2 py-1 rounded-full bg-amber-100 text-amber-900">
                Khớp yêu cầu chưa rõ — không tự tick
              </span>
            )}
            <button
              type="button"
              onClick={() => { openGenRef.current += 1; setCurrent(null); setReceiveHistory([]); setTickUnknownBlocked(false); setScanMessage(null); setTimeout(() => scanRef.current?.focus(), 50); }}
              className="ml-auto px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-bold"
            >
              Hủy đơn này
            </button>
          </div>

          {scanMessage && (
            <div className={`rounded-xl border px-4 py-3 text-sm font-semibold ${toneCls[scanMessage.tone] || toneCls.ok}`}>
              {scanMessage.text}
            </div>
          )}

          {current.restricted && (
            <div className="rounded-xl border-2 border-red-400 bg-red-50 px-3 py-3 text-sm font-extrabold text-red-800 flex gap-2">
              <ShieldAlert size={20} className="shrink-0 mt-0.5" />
              <span>ĐƠN HẠN CHẾ: {current.restricted.reason}
                {current.restricted.expiresAt ? ` · Hạn: ${new Date(current.restricted.expiresAt).toLocaleString('vi-VN')}` : ''}
                <span className="block font-bold mt-1">Đã chặn tự tick. {current.canOverrideRestricted ? 'Xác nhận ngoại lệ bằng nút bên dưới.' : 'Thiếu quyền returns.restricted_override — báo người có quyền xử lý.'}</span>
              </span>
            </div>
          )}
          {current.amendment ? (<>
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">
              Đã tick trước {current.amendment.priorReceived} sản phẩm. Bắn phần mới; hệ thống tự bỏ đơn cũ rồi thêm tổng mới{current.amendment.sameDay ? ' vào biên bản hôm nay.' : ', không vào biên bản.'}
            </div>
            {current.amendment.sameDay && (
              <div className={`rounded-lg border px-3 py-2 text-sm font-bold flex items-center gap-2 ${handoverPick?.status === 'matched' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
                {handoverPick?.status === 'matched'
                  ? <><CheckCircle2 size={16} className="shrink-0" /> Biên bản hôm nay (map tay): {handoverPick.handover.handover_label || handoverPick.handover.handover_id}{handoverPick.duplicate ? ` · trùng ${handoverPick.candidates.length}, chọn mới nhất` : ''}</>
                  : <><AlertTriangle size={16} className="shrink-0" /> Chưa map tay biên bản hôm nay cho {RETURN_CHANNELS[current.channel].label} + {depotLabel(current.depotId)} + {CARRIER_LABELS[current.carrierKey]} — không tự tick.</>}
              </div>
            )}
          </> ) : (
          <div className={`rounded-lg border px-3 py-2 text-sm font-bold flex items-center gap-2 ${handoverPick?.status === 'matched' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
            {handoverPick?.status === 'matched'
              ? <><CheckCircle2 size={16} className="shrink-0" /> Biên bản hôm nay (map tay): {handoverPick.handover.handover_label || handoverPick.handover.handover_id}{handoverPick.duplicate ? ` · trùng ${handoverPick.candidates.length}, chọn mới nhất` : ''}</>
              : <><AlertTriangle size={16} className="shrink-0" /> Chưa map tay biên bản hôm nay cho {RETURN_CHANNELS[current.channel].label} + {depotLabel(current.depotId)} + {CARRIER_LABELS[current.carrierKey]} — không tự tick.</>}
          </div>
          )}
          {current.returnRequestWarnings?.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-bold text-amber-900">
              {current.returnRequestWarnings.join(' ')}
            </div>
          )}

          <form
            className="sticky top-2 z-30 flex gap-2 bg-white/95 backdrop-blur rounded-2xl border-2 border-slate-900 shadow-md p-2"
            onSubmit={(e) => { e.preventDefault(); routeBarcodeInput(barcode); }}
          >
            <div className="relative flex-1 min-w-0">
              <ScanBarcode size={22} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <input
                ref={barcodeRef}
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder={current.restricted ? 'Bắn barcode — đơn hạn chế' : 'Bắn barcode SP / mã đơn tiếp theo'}
                aria-label="Bắn barcode sản phẩm hoặc mã đơn tiếp theo"
                className="w-full h-14 sm:h-16 pl-11 pr-3 text-lg font-bold border border-slate-300 rounded-xl outline-none focus:border-slate-900"
                autoComplete="off"
                disabled={tickUnknownBlocked}
              />
            </div>
            {compact && (
              <button type="button" disabled={statusData && !can.process} onClick={() => setCameraOpen(true)} className="h-14 sm:h-16 px-4 rounded-xl bg-emerald-600 text-white font-bold flex items-center gap-1.5 disabled:opacity-50" aria-label="Quét bằng camera">
                <Camera size={20} /> Quét
              </button>
            )}
            <button type="submit" disabled={tickUnknownBlocked} className="h-14 sm:h-16 px-5 rounded-xl bg-slate-900 text-white font-extrabold disabled:opacity-50">Nhận</button>
          </form>

          {current.lines.some((line) => (current.amendment ? line.expectedReturn : line.quantity) > line.received) && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-extrabold text-slate-500">Phần thiếu toàn bộ:</span>
              <div className="inline-flex rounded-full border border-slate-300 p-0.5 bg-slate-50" role="group" aria-label="Áp dụng phân loại phần thiếu cho toàn bộ">
                <button type="button" onClick={() => applyDispositionAll('lost')} className="px-3 py-1.5 rounded-full text-xs font-extrabold hover:bg-white">Mất hàng</button>
                <button type="button" onClick={() => applyDispositionAll('receipt')} className="px-3 py-1.5 rounded-full text-xs font-extrabold hover:bg-white">Khách giữ</button>
              </div>
              <button
                type="button"
                disabled={!receiveHistory.length}
                onClick={handleUndoReceive}
                className="ml-auto px-3 py-1.5 rounded-full border border-slate-300 text-xs font-extrabold disabled:opacity-40 flex items-center gap-1"
              >
                <Undo2 size={13} /> Hoàn tác nhận cuối
              </button>
            </div>
          )}

          {current.lines.length > 1 && (
            <div className="flex items-center justify-center gap-3" aria-label="Chuyển sản phẩm">
              <button type="button" aria-label="Sản phẩm trước" disabled={activeLineIndex <= 0} onClick={() => setActiveLineIndex((index) => Math.max(0, index - 1))} className="p-2 rounded-full border border-slate-300 bg-white disabled:opacity-35"><ChevronLeft size={20} /></button>
              <div className="flex items-center gap-2">
                {current.lines.map((line, i) => {
                  const complete = Number(line.expectedReturn || 0) <= Number(line.received || 0);
                  return <button key={stableReturnLineKey(current.lines, line, i)} type="button" aria-label={`Sản phẩm ${i + 1}${complete ? ' đã đủ' : ' còn thiếu'}`} onClick={() => setActiveLineIndex(i)} className={`h-2.5 rounded-full transition-all ${i === activeLineIndex ? 'w-8 bg-slate-900' : complete ? 'w-2.5 bg-emerald-500' : 'w-2.5 bg-slate-300'}`} />;
                })}
              </div>
              <span className="text-sm font-extrabold text-slate-600 tabular-nums">{activeLineIndex + 1}/{current.lines.length}</span>
              <button type="button" aria-label="Sản phẩm tiếp theo" disabled={activeLineIndex >= current.lines.length - 1} onClick={() => setActiveLineIndex((index) => Math.min(current.lines.length - 1, index + 1))} className="p-2 rounded-full border border-slate-300 bg-white disabled:opacity-35"><ChevronRight size={20} /></button>
            </div>
          )}
          <div
            ref={productCarouselRef}
            className="flex gap-3 overflow-x-auto snap-x snap-mandatory scroll-smooth pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            onScroll={(event) => {
              if (carouselScrollLockRef.current || current.lines.length < 2) return;
              const carousel = event.currentTarget;
              const index = Math.round(carousel.scrollLeft / Math.max(1, carousel.clientWidth));
              setActiveLineIndex(Math.max(0, Math.min(current.lines.length - 1, index)));
            }}
          >
            {current.lines.map((line, i) => {
              const missing = current.amendment ? Math.max(0, line.expectedReturn - line.received) : line.quantity - line.received;
              const expectedMissing = Math.max(0, line.expectedReturn - line.received);
              const done = line.expectedReturn > 0 && line.received >= line.expectedReturn;
              const imageSizeClass = 'w-32 h-44 sm:w-[min(28vw,var(--wms-return-image-w,280px))] sm:h-[min(46dvh,var(--wms-return-image-h,360px))]';
              const actionOffsetClass = 'sm:pl-[calc(min(28vw,var(--wms-return-image-w,280px))+1.25rem)]';
              return (
                <div key={stableReturnLineKey(current.lines, line, i)} className={`min-w-full snap-center rounded-2xl border px-3 py-3 sm:px-4 sm:py-4 ${done ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200 bg-white'}`}>
                  <div className="flex items-center gap-3 sm:gap-5">
                    {line.image ? (
                      <img src={line.image} alt="" className={`${imageSizeClass} rounded-2xl object-cover shrink-0 border border-slate-200 shadow-sm`} />
                    ) : (
                      <div className={`${imageSizeClass} rounded-2xl bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center text-slate-400`} aria-hidden="true">
                        <PackageSearch size={40} />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className={`font-extrabold text-slate-900 leading-tight line-clamp-3 text-2xl sm:text-3xl`}>{line.name}</div>
                      <div className="text-sm sm:text-base text-slate-600 mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                        <span className="font-mono text-sm sm:text-base font-semibold text-slate-500">{line.productCode || 'Chưa có barcode'}</span>
                        <span className="font-bold">SL Xuất {line.quantity}</span>
                        <span className="font-bold">SL Hoàn {current.amendment ? line.originalExpectedReturn : line.expectedReturn}</span>
                        {current.amendment && <span className="font-bold text-amber-800">Đã tick trước {line.priorReceived} · Nhận thêm {line.received}/{line.expectedReturn} · Tổng sau tick {line.priorReceived + line.received}/{line.originalExpectedReturn}</span>}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className={`text-3xl sm:text-4xl font-extrabold leading-none ${done ? 'text-emerald-700' : 'text-slate-900'}`}>
                        {line.received}<span className="text-slate-400 font-bold">/{line.expectedReturn}</span>
                      </div>
                      <div className={`mt-1 text-[11px] font-bold px-1.5 py-0.5 rounded-full ${done && missing === 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>
                        {done && missing === 0 ? 'Đã đủ phần còn thiếu' : `Còn thiếu ${missing}`}
                      </div>
                    </div>
                  </div>
                  <div className={`flex flex-wrap items-center gap-2 mt-3 ${actionOffsetClass}`}>
                      {missing > 0 && expectedMissing > 0 && (
                        <button
                          type="button"
                          disabled={tickUnknownBlocked}
                          onClick={() => handleManualReceive(i)}
                          title="Tem/barcode mờ: bấm từng chiếc"
                          className="px-5 py-2.5 rounded-full bg-emerald-600 text-white text-sm font-extrabold disabled:opacity-50"
                        >
                          Nhận tay
                        </button>
                      )}
                      {missing > 0 && (
                      <div className="inline-flex rounded-full border border-slate-300 p-0.5 bg-slate-50" role="group" aria-label={`Phân loại phần thiếu ${line.name}`}>
                        <button
                          type="button"
                          aria-pressed={line.missingDisposition === 'lost'}
                          onClick={() => adjustLine(i, { missingDisposition: 'lost' })}
                          className={`px-5 py-2.5 rounded-full text-sm font-extrabold ${line.missingDisposition === 'lost' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
                        >
                          Mất hàng
                        </button>
                        <button
                          type="button"
                          aria-pressed={line.missingDisposition === 'receipt'}
                          onClick={() => adjustLine(i, { missingDisposition: 'receipt' })}
                          className={`px-5 py-2.5 rounded-full text-sm font-extrabold ${line.missingDisposition === 'receipt' ? 'bg-slate-900 text-white' : 'text-slate-600'}`}
                        >
                          Khách giữ
                        </button>
                      </div>
                      )}
                      <button
                        type="button"
                        disabled={!productBarcodeValue(line)}
                        onClick={() => handleQueueBarcodeLabel(line)}
                        title={productBarcodeValue(line) ? `Thêm ${productBarcodeCopies(line)} tem barcode ${productBarcodeValue(line)} vào hàng chờ (đủ 3 tem tự in)` : 'Sản phẩm chưa có barcode số trong tồn kho'}
                        className="px-5 py-2.5 rounded-full border border-slate-900 bg-white text-slate-900 text-sm font-extrabold disabled:opacity-40 flex items-center gap-1.5 hover:bg-slate-900 hover:text-white"
                      >
                        <Printer size={16} /> In barcode{barcodeLabelQueue.length ? ` · chờ ${barcodeLabelQueue.length}/3` : ''}
                      </button>
                  </div>
                </div>
              );
            })}
          </div>


          <div className={`sticky ${compact ? 'bottom-20' : 'bottom-3'} z-20 rounded-2xl border border-slate-300 bg-white/95 backdrop-blur shadow-lg p-2.5 flex flex-wrap items-center gap-2`}>
            {summary && (
              <div className="text-sm font-extrabold text-slate-800 min-w-0">
                {current.amendment ? `Nhận thêm ${summary.received}/${summary.expected}` : `Nhận ${summary.received}/${summary.expected}`} · mất {summary.lost} · khách giữ {summary.receipt}
                <span className="block text-xs font-bold text-slate-500">
                  {current.amendment ? (summary.state === 'complete' ? 'Đủ phần còn thiếu — tự tick bổ sung' : current.amendment.sameDay ? 'Tick bổ sung vào biên bản hôm nay' : 'Tick bổ sung không biên bản') : summary.state === 'complete' ? 'Đủ hàng' : summary.state === 'lost_all' ? 'Mất/khách giữ toàn bộ' : 'Hoàn một phần/thiếu'}
                  {pipelineTick && String(pipelineTick.orderId) !== String(current.order.id) ? ` · đang tick nền đơn ${pipelineTick.orderId}` : ''}
                </span>
              </div>
            )}
            <button
              type="button"
              disabled={!receiveHistory.length}
              onClick={handleUndoReceive}
              className="px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-extrabold disabled:opacity-40 flex items-center gap-1.5"
            >
              <Undo2 size={15} /> Hoàn tác
            </button>
            <button
              type="button"
              disabled={autoTicking || tickUnknownBlocked || pipelineErrorLocked || !current.lookupVerified || !can.process || (current.amendment && summary?.received <= 0) || (current.restricted && !current.canOverrideRestricted)}
              title={pipelineErrorLocked ? 'Xử lý khay lỗi trước' : tickUnknownBlocked ? 'Job tick chưa rõ kết quả — không tick lại' : !current.lookupVerified ? 'Đang đối chiếu Nhanh' : !can.process ? 'Không có quyền vào trang hoàn' : current.restricted && !current.canOverrideRestricted ? 'Thiếu quyền returns.restricted_override' : ''}
              onClick={handleTick}
              className="flex-1 min-w-[160px] py-3.5 rounded-xl bg-slate-900 text-white font-extrabold text-base disabled:opacity-50"
            >
              {pipelineErrorLocked ? 'Khóa — xử lý khay lỗi' : tickUnknownBlocked ? 'Chưa rõ kết quả — không tick lại' : autoTicking && !pipelineTick ? 'Đang tự tick...' : current.restricted ? (current.canOverrideRestricted ? 'Tick ngoại lệ hạn chế' : 'Đơn hạn chế — thiếu quyền') : current.amendment ? 'Tick xác nhận' : 'Tick'}
            </button>
          </div>
          {!can.process && (
            <p className="text-xs text-red-600 font-semibold">Không có quyền vào trang Xử lý đơn hoàn.</p>
          )}
        </div>
        </div>
      ), document.body)}


      {sheetPopup && (
        <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 p-3 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Đơn cần thêm vào Google Sheet">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-lg p-4 space-y-3" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2">
              <span className="font-extrabold text-lg text-slate-900">Đơn cần thêm vào Google Sheet</span>
              <button type="button" onClick={() => setSheetPopup(null)} className="ml-auto p-2 rounded-lg hover:bg-slate-100" aria-label="Đóng"><X size={18} /></button>
            </div>
            <div className="rounded-xl border border-slate-200 divide-y divide-slate-100">
              {sheetPopup.rows.map((row, i) => (
                <div key={i} className="px-3 py-2 text-sm font-semibold text-slate-800">{row.text}</div>
              ))}
            </div>
            <textarea readOnly value={sheetPopup.text} rows={Math.max(2, sheetPopup.rows.length)} className="w-full rounded-xl border border-slate-300 p-3 text-sm font-mono" aria-label="Nội dung copy sang Google Sheet" />
            <div className="flex gap-2">
              <button
                ref={sheetCopyRef}
                type="button"
                className="flex-1 py-3 rounded-xl bg-slate-900 text-white font-extrabold"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(sheetPopup.text);
                    appToast('Đã copy sang clipboard.', 'success');
                  } catch {
                    appToast('Không copy tự động được — bôi đen ô nội dung rồi Ctrl+C.', 'error');
                  }
                }}
              >
                Copy
              </button>
              <button type="button" className="px-5 py-3 rounded-xl border border-slate-300 font-extrabold" onClick={() => setSheetPopup(null)}>Đóng</button>
            </div>
          </div>
        </div>
      )}

      {can.isOwner && (
        <BulkLostTick
          edgeCall={edgeCall}
          edgeCallWithExtensionJob={edgeCallWithExtensionJob}
          canProcess={can.process}
          deviceReady={deviceReady}
          compact={compact}
          refreshJobs={refreshJobs}
        />
      )}

      {/* Phu gon mot hang: han che | bien ban; job full width ben duoi */}
      <div className="space-y-3">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 items-start">
      {/* Don han che: quan tri chi tren PC + quyen returns.restricted_manage.
          PC thieu quyen thi khoa form kem ly do; mobile an han quan tri,
          van thay banner canh bao + chan auto-tick khi ban trung. */}
      {!compact && statusData && (
        <div className="bg-white rounded-2xl border border-red-200 shadow-sm p-3 space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldAlert size={18} className="text-red-600 shrink-0" />
            <span className="font-bold text-slate-900 whitespace-nowrap">Đơn hạn chế</span>
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
              {statusData.restrictedOrders?.length || 0} đang active
            </span>
            <button type="button" onClick={() => setShowRestricted(true)} className="ml-auto px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-bold whitespace-nowrap shrink-0">
              Xem / thêm
            </button>
          </div>
          {showRestricted && (
          <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 p-3 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Đơn hạn chế" onClick={() => setShowRestricted(false)}>
          <div className="w-full max-w-3xl bg-white rounded-2xl shadow-xl p-4 space-y-3 my-auto" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-2">
            <ShieldAlert size={20} className="text-red-600 shrink-0" />
            <span className="font-extrabold text-slate-900">Đơn hạn chế</span>
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">{statusData.restrictedOrders?.length || 0} đang active</span>
            <button type="button" onClick={() => setShowRestricted(false)} className="ml-auto p-2 rounded-lg hover:bg-slate-100" aria-label="Đóng"><X size={18} /></button>
          </div>
          <p className="text-xs text-slate-500 font-semibold">
            Nhập trước mã đơn gốc/trả/sàn/ID nghi ngờ. Nhân viên bắn trúng sẽ bị cảnh báo ngay, chặn auto-tick; chỉ người có quyền returns.restricted_override xác nhận ngoại lệ.
          </p>
          {!can.restrictedManage && (
            <p className="text-xs text-red-600 font-semibold">Tài khoản thiếu quyền returns.restricted_manage nên phần quản trị Đơn hạn chế bị khóa.</p>
          )}
          <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
            <input disabled={!can.restrictedManage} value={restrictedForm.code} onChange={(e) => setRestrictedForm({ ...restrictedForm, code: e.target.value })}
              placeholder="Mã đơn gốc / mã trả / mã sàn / ID" className="md:col-span-2 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold" />
            <select disabled={!can.restrictedManage} value={restrictedForm.codeKind} onChange={(e) => setRestrictedForm({ ...restrictedForm, codeKind: e.target.value })}
              className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold">
              <option value="auto">Tự nhận diện</option>
              <option value="tracking">Mã vận đơn gốc</option>
              <option value="return_tracking">Mã vận đơn trả</option>
              <option value="ecom_order">Mã đơn sàn</option>
              <option value="order_id">ID đơn Nhanh</option>
              <option value="return_id">ID yêu cầu trả</option>
            </select>
            <input disabled={!can.restrictedManage} type="datetime-local" value={restrictedForm.expiresAt}
              onChange={(e) => setRestrictedForm({ ...restrictedForm, expiresAt: e.target.value })}
              className="px-2 py-2 rounded-lg border border-slate-300 text-sm font-semibold" aria-label="Hạn hạn chế" />
            <button type="button" disabled={busy || !can.restrictedManage || !restrictedForm.code.trim() || !restrictedForm.reason.trim()}
              title={can.restrictedManage ? '' : 'Thiếu quyền returns.restricted_manage'}
              onClick={handleSaveRestricted} className="px-3 py-2 rounded-lg bg-red-600 text-white text-sm font-bold disabled:opacity-50">
              Thêm hạn chế
            </button>
            <input disabled={!can.restrictedManage} value={restrictedForm.reason} onChange={(e) => setRestrictedForm({ ...restrictedForm, reason: e.target.value })}
              placeholder="Lý do: nghi tráo hàng, chờ kiểm tra video, khách khiếu nại..."
              className="md:col-span-5 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold" />
          </div>
          {can.restrictedManage && statusData.restrictedOrders?.length ? (
            <div className="space-y-1.5">
              {statusData.restrictedOrders.map((row) => (
                <div key={row.id} className="text-sm border border-red-100 bg-red-50/50 rounded-lg px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-extrabold text-red-800">{row.inputCode}</span>
                  {row.originalOrderId && <span className="text-slate-600">Đơn gốc {row.originalOrderId}</span>}
                  <span className="font-semibold">{row.reason}</span>
                  <span className="text-xs text-slate-500">
                    {row.expiresAt ? `Hạn ${new Date(row.expiresAt).toLocaleString('vi-VN')}` : 'Không hạn'}
                    {row.createdByEmail ? ` · ${row.createdByEmail}` : ''}
                  </span>
                  <button type="button" disabled={busy || !can.restrictedManage} title={can.restrictedManage ? '' : 'Thiếu quyền returns.restricted_manage'} onClick={() => handleDeleteRestricted(row)}
                    className="ml-auto px-2.5 py-1 rounded-lg border border-red-300 text-red-700 text-xs font-bold disabled:opacity-50">
                    Xóa
                  </button>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-slate-500">{can.restrictedManage ? 'Chưa có đơn hạn chế đang active.' : 'Danh sách Đơn hạn chế chỉ hiện với quyền returns.restricted_manage.'}</p>}
          </div>
          </div>
          )}
        </div>
      )}

      {/* Bien ban map tay hom nay: khong lay tu Nhanh, nguoi dung tu map
          moi ngay theo kenh+kho+HVC; xoa/chong trung o form nay. */}
      {!compact && statusData && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 space-y-2 min-w-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <PackageSearch size={18} className="text-slate-500 shrink-0" />
            <span className="font-bold text-slate-900">Biên bản hôm nay (map tay)</span>
            <span className="text-xs font-bold text-slate-500 shrink-0">{todayMappings.length}</span>
            {!todayMappings.length && <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 shrink-0">Chưa map</span>}
            {duplicateMappingCount > 0 && <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700 shrink-0">Trùng {duplicateMappingCount}</span>}
            <button type="button" onClick={() => setShowHandovers(true)} className="ml-auto px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-bold whitespace-nowrap shrink-0">
              Map tay
            </button>
          </div>
          {showHandovers && (
          <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-slate-900/50 p-3 overflow-y-auto" role="dialog" aria-modal="true" aria-label="Biên bản hôm nay map tay" onClick={() => setShowHandovers(false)}>
          <div className="w-full max-w-2xl bg-white rounded-2xl shadow-xl p-4 space-y-3 my-auto" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center gap-2">
            <PackageSearch size={20} className="text-slate-500 shrink-0" />
            <span className="font-extrabold text-slate-900">Biên bản hôm nay (map tay)</span>
            <span className="text-xs font-bold text-slate-500">{todayMappings.length}</span>
            <button type="button" onClick={() => setShowHandovers(false)} className="ml-auto p-2 rounded-lg hover:bg-slate-100" aria-label="Đóng"><X size={18} /></button>
          </div>
          {!can.handoverMappingManage && (
            <p className="text-xs text-red-600 font-semibold">Thiếu quyền returns.handover_mapping_manage.</p>
          )}
          <p className="text-xs text-slate-500 font-semibold">Tự map mỗi ngày theo kênh + kho + HVC gốc. Chưa map tổ hợp nào thì đơn đó không tự tick.</p>
          {todayMappings.length ? (
            <div className="space-y-1.5">
              {todayMappings.map((m) => (
                <div key={m.id} className="text-sm flex flex-wrap gap-x-2 items-center border border-slate-100 rounded-lg px-3 py-2">
                  <span className="font-bold">{RETURN_CHANNELS[m.channel]?.label || m.channel}</span>
                  <span>{depotLabel(m.depot_id)}</span>
                  <span>{CARRIER_LABELS[m.carrier_key] || m.carrier_key}</span>
                  <span className="text-slate-600 font-semibold">→ {m.handover_label || m.handover_id}</span>
                  <button type="button" disabled={busy || !can.handoverMappingManage} title={can.handoverMappingManage ? 'Xóa biên bản map tay này' : 'Thiếu quyền returns.handover_mapping_manage'} onClick={() => handleDeleteMapping(m)} className="ml-auto px-2.5 py-1 rounded-lg border border-red-300 text-red-700 text-xs font-bold disabled:opacity-50">
                    Xóa
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm font-semibold text-amber-800">Chưa map biên bản hôm nay.</p>
          )}
          <div className="grid grid-cols-2 gap-2">
            <select disabled={!can.handoverMappingManage} value={mappingForm.channel} onChange={(e) => handleMappingChannelChange(e.target.value)} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold" aria-label="Kênh">
              {Object.values(RETURN_CHANNELS).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
            <select disabled={!can.handoverMappingManage} value={mappingForm.depotId} onChange={(e) => setMappingForm({ ...mappingForm, depotId: Number(e.target.value) })} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold" aria-label="Kho">
              <option value={180540}>AMELIE</option>
              <option value={225005}>LUNARA</option>
            </select>
            <select disabled={!can.handoverMappingManage} value={mappingForm.carrierKey} onChange={(e) => setMappingForm({ ...mappingForm, carrierKey: e.target.value })} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold" aria-label="HVC gốc">
              {Object.entries(CARRIER_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            <input
              disabled={!can.handoverMappingManage}
              value={mappingForm.handoverId}
              onChange={(e) => setMappingForm({ ...mappingForm, handoverId: e.target.value.replace(/[^\d]/g, '') })}
              placeholder="Mã biên bản hôm nay"
              inputMode="numeric"
              className="px-2 py-2 rounded-lg border border-slate-300 text-sm font-semibold"
              aria-label="Mã biên bản hôm nay"
            />
            <input
              disabled={!can.handoverMappingManage}
              value={mappingForm.handoverLabel}
              onChange={(e) => setMappingForm({ ...mappingForm, handoverLabel: e.target.value })}
              placeholder="Nhãn biên bản (không bắt buộc)"
              className="col-span-2 px-2 py-2 rounded-lg border border-slate-300 text-sm font-semibold"
              aria-label="Nhãn biên bản"
            />
            <button type="button" disabled={busy || !can.handoverMappingManage || !mappingForm.handoverId} title={can.handoverMappingManage ? '' : 'Thiếu quyền returns.handover_mapping_manage'} onClick={handleSaveMapping} className="col-span-2 px-3 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-extrabold disabled:opacity-50">
              Lưu biên bản hôm nay (map tay)
            </button>
          </div>
          </div>
          </div>
          )}
        </div>
      )}

      </div>

      {/* Job tick hom nay full width (gio Viet Nam), qua ngay tu trong */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-3 min-w-0 w-full">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="font-bold text-slate-900 whitespace-nowrap">Job tick hôm nay</span>
          <span className="text-xs font-bold text-slate-500">{jobs.length} job</span>
          {attentionJobCount > 0 && <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">{attentionJobCount} lỗi/chưa rõ</span>}
          <button
            type="button"
            onClick={handleExportJobsExcel}
            disabled={exportingJobs || !jobs.length}
            className="ml-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 text-xs font-bold whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {exportingJobs ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            Xuất Excel
          </button>
          <button type="button" onClick={refreshJobs} className="p-2 rounded-lg hover:bg-slate-100" aria-label="Làm mới job">
            <RefreshCw size={16} />
          </button>
        </div>
        {jobs.length ? (
          <div className="space-y-1.5 mt-2">
            {visibleJobs.map(renderTickJob)}
            {jobs.length > visibleJobs.length || jobsExpanded ? (
              <button type="button" onClick={() => setJobsExpanded((v) => !v)} className="w-full py-2 rounded-lg border border-slate-300 text-sm font-bold hover:bg-slate-50">
                {jobsExpanded ? 'Thu gọn' : `Xem thêm ${jobs.length - visibleJobs.length} job`}
              </button>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-slate-500 mt-2">Hôm nay chưa có job tick nào.</p>
        )}
      </div>

      {/* Job cu loi/chua ro tach rieng, thu gon mac dinh: khong tinh vao
          Job tick hom nay nhung van mo ra xu ly/thu lai duoc. */}
      {oldJobs.length > 0 && (
        <div className="bg-white rounded-2xl border border-amber-200 shadow-sm p-3 min-w-0 w-full">
          <button
            type="button"
            onClick={() => setOldJobsExpanded((v) => !v)}
            className="w-full flex flex-wrap items-center gap-2 text-left"
            aria-expanded={oldJobsExpanded}
          >
            <span className="font-bold text-slate-900">Lỗi/chưa rõ từ hôm trước</span>
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{oldJobs.length} job cũ</span>
            <span className="ml-auto text-xs font-bold text-slate-500">{oldJobsExpanded ? 'Thu gọn' : 'Xem để xử lý'}</span>
          </button>
          {oldJobsExpanded && (
            <div className="space-y-1.5 mt-2">
              {oldJobs.map(renderTickJob)}
            </div>
          )}
        </div>
      )}
      </div>
      {barcodeLabelQueue.length > 0 && createPortal((
        <div
          className={`fixed ${compact ? 'bottom-24' : 'bottom-3'} z-[1100] w-[min(92vw,340px)] rounded-2xl border-2 border-slate-900 bg-white shadow-2xl p-3 space-y-2`}
          style={{ left: 'calc(var(--wms-content-left, 0px) + 12px)' }}
          role="status"
          aria-label={`Hàng chờ tem barcode ${barcodeLabelQueue.length} trên 3 tem`}
        >
          <div className="flex items-center gap-2">
            <Printer size={18} className="text-slate-900 shrink-0" />
            <span className="font-extrabold text-slate-900">Tem barcode đang chờ</span>
            <span className="ml-auto text-sm font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{barcodeLabelQueue.length}/3 tem</span>
          </div>
          <div className="flex gap-1.5" aria-hidden="true">
            {[0, 1, 2].map((slot) => (
              <span key={slot} className={`h-2 flex-1 rounded-full ${slot < Math.min(3, barcodeLabelQueue.length) ? 'bg-emerald-500' : 'bg-slate-200'}`} />
            ))}
          </div>
          <div className="space-y-1 max-h-32 overflow-y-auto">
            {barcodeLabelQueue.map((item) => (
              <div key={item.id || `${item.code}-${item.name}`} className="flex items-center gap-2 text-xs border border-slate-100 rounded-lg px-2 py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block font-bold text-slate-800 truncate">{item.name || 'Sản phẩm'}</span>
                  <span className="block font-mono text-slate-500">{item.code}</span>
                </span>
                <button
                  type="button"
                  aria-label={`Bỏ tem ${item.name || item.code} khỏi hàng chờ`}
                  onClick={() => setBarcodeLabelQueue((queue) => queue.filter((entry) => entry !== item))}
                  className="p-1 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600 shrink-0"
                >
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <p className="text-xs font-semibold text-slate-500">Đủ 3 tem tự mở in. Chưa đủ vẫn in ngay được.</p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handlePrintBarcodeQueueNow}
              className="flex-1 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-extrabold flex items-center justify-center gap-1.5"
            >
              <Printer size={16} /> In ngay ({barcodeLabelQueue.length} tem)
            </button>
            <button
              type="button"
              onClick={async () => { if (await appConfirm(`Xóa ${barcodeLabelQueue.length} tem đang chờ?`)) setBarcodeLabelQueue([]); }}
              className="px-3 py-2.5 rounded-xl border border-slate-300 text-sm font-extrabold text-slate-600"
            >
              Xóa hết
            </button>
          </div>
        </div>
      ), document.body)}
      {compact && (
        <CameraScanner
          open={cameraOpen}
          continuous
          paused={tickUnknownBlocked}
          onClose={() => setCameraOpen(false)}
          onCode={handleCameraCode}
          title={current ? `Bắn barcode · Đơn ${current.order.id}` : 'Bắn mã đơn hoàn'}
          hint={current ? `Đã nhận ${summary?.received || 0}/${summary?.expected || 0}` : 'Mã trả hoặc mã gốc'}
          feedback={scanMessage ? { kind: scanMessage.tone === 'ok' ? 'success' : scanMessage.tone === 'warn' ? 'warning' : 'error', text: scanMessage.text } : null}
        />
      )}
    </div>
  );
}
