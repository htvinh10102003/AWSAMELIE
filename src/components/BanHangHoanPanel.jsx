import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, CheckCircle2, Download, Link2, Loader2, PackageSearch, RefreshCw,
  Camera, ScanBarcode, ShieldAlert, Undo2,
} from 'lucide-react';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from '../lib/supabase';
import {
  NHANH_EXTENSION_DOWNLOAD_URL, NHANH_EXTENSION_ID, NHANH_EXTENSION_SHA256,
  NHANH_EXTENSION_VERSION,
  NHANH_LINK_POLL_INTERVAL_MS, NHANH_LINK_TIMEOUT_MS, buildNhanhLinkMessage,
  classifyNhanhLinkResponse, hasNewNhanhSession, isNhanhLinkPollExpired,
  nhanhSessionBaseline, pingNhanhExtension, sendExtensionMessage,
} from '../lib/nhanhExtension';
import CameraScanner from './CameraScanner';
import { appAlert, appConfirm, appToast } from './AppDialog';
import {
  CARRIER_LABELS, RETURN_CHANNELS, SUGGEST_TYPES, applyBarcodeScan,
  buildTickLines, carrierKeyFromName, channelFromPlatformName,
  channelFromSaleChannel, depotLabel, normalizeBarcode, selectHandover,
  shouldAutoTick, summarizeCount,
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
//   gio thay cookie/CSRF.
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

const JOB_STATUS_LABEL = {
  queued: 'Đang chờ gửi',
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

export default function BanHangHoanPanel({ compact = false }) {
  const [statusData, setStatusData] = useState(null);
  const [statusError, setStatusError] = useState('');
  const [pairing, setPairing] = useState(null);
  // Lien ket Nhanh 1 cham qua extension: linkBusy = dang ping/tao ma/gui,
  // linkPending = extension dang cho dang nhap, panel poll status toi ~5 phut.
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkPending, setLinkPending] = useState(false);
  const [linkMessage, setLinkMessage] = useState(null); // {tone, text}
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [handovers, setHandovers] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [canRetry, setCanRetry] = useState(false);
  const [busy, setBusy] = useState(false);

  const [scanCode, setScanCode] = useState('');
  const [candidates, setCandidates] = useState([]);
  const [current, setCurrent] = useState(null); // {order, returnRow, channel, depotId, carrierKey, lines, scanKind, scannedCode}
  const [barcode, setBarcode] = useState('');
  const [scanMessage, setScanMessage] = useState(null); // {tone, text}
  const [chosenHandoverId, setChosenHandoverId] = useState('');
  const [inventoryByCode, setInventoryByCode] = useState(new Map());

  const [restrictedForm, setRestrictedForm] = useState({ code: '', codeKind: 'auto', reason: '', expiresAt: '' });
  const [mappingForm, setMappingForm] = useState({
    channel: 'tiktok', depotId: 180540, carrierKey: 'JT', handoverId: '', status: 'active',
  });

  const scanRef = useRef(null);
  const barcodeRef = useRef(null);
  const tickingRef = useRef(false);
  const lastBarcodeRef = useRef({ code: '', at: 0, orderId: null });
  const [autoTicking, setAutoTicking] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const currentRef = useRef(null);
  useEffect(() => { currentRef.current = current; }, [current]);
  const mountedRef = useRef(true);
  const linkPollTimerRef = useRef(null);
  const linkPollGenRef = useRef(0);
  // Unmount: huy poll lien ket, chan moi setState/toast den muon.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      linkPollGenRef.current += 1;
      if (linkPollTimerRef.current) clearTimeout(linkPollTimerRef.current);
      linkPollTimerRef.current = null;
    };
  }, []);

  const session = statusData?.session;
  const mappings = useMemo(() => statusData?.mappings || [], [statusData]);

  const refreshStatus = useCallback(async () => {
    const res = await edgeCall('status');
    if (res.ok) {
      setStatusData(res);
      setStatusError('');
    } else {
      setStatusError(res.error || 'Không đọc được trạng thái phiên Nhanh.');
    }
  }, []);

  const refreshJobs = useCallback(async () => {
    const res = await edgeCall('listJobs');
    if (res.ok) {
      setJobs(res.jobs || []);
      setCanRetry(Boolean(res.canRetry));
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
    // Danh muc barcode de phan biet sai SP vs khong nhan dien.
    (async () => {
      const map = new Map();
      for (let from = 0; from < 10000; from += 1000) {
        const { data } = await supabase
          .from('product_inventories')
          .select('product_id, product_code, product_name')
          .range(from, from + 999);
        (data || []).forEach((row) => {
          const code = normalizeBarcode(row.product_code);
          if (code) map.set(code, row);
        });
        if (!data || data.length < 1000) break;
      }
      if (!cancelled) setInventoryByCode(map);
    })();
    return () => { cancelled = true; };
  }, [refreshStatus, refreshJobs]);

  // --- Quan tri phien (Owner) ---------------------------------------------
  const handlePair = async () => {
    setBusy(true);
    const res = await edgeCall('pair');
    setBusy(false);
    if (res.ok) setPairing(res);
    else appAlert(res.error || 'Không tạo được mã ghép.');
  };

  const stopLinkPoll = useCallback(() => {
    linkPollGenRef.current += 1;
    if (linkPollTimerRef.current) clearTimeout(linkPollTimerRef.current);
    linkPollTimerRef.current = null;
    if (mountedRef.current) setLinkPending(false);
  }, []);

  // Extension dang cho Owner dang nhap Nhanh (hoac chua phan hoi): poll
  // status toi ~5 phut, chi bao thanh cong khi thay phien MOI so voi
  // baseline (tranh bao gia khi phien cu dang linked san).
  const startLinkPoll = useCallback((baseline, message) => {
    stopLinkPoll();
    const gen = linkPollGenRef.current;
    const startedAt = Date.now();
    setLinkPending(true);
    setLinkMessage({ tone: 'warn', text: message });
    const tick = async () => {
      if (!mountedRef.current || linkPollGenRef.current !== gen) return;
      const res = await edgeCall('status');
      if (!mountedRef.current || linkPollGenRef.current !== gen) return;
      if (res.ok) {
        setStatusData(res);
        setStatusError('');
        if (hasNewNhanhSession(res.session, baseline)) {
          stopLinkPoll();
          setPairing(null);
          setLinkMessage({ tone: 'ok', text: 'Đã liên kết phiên Nhanh qua extension.' });
          appToast('Đã liên kết phiên Nhanh.', 'success');
          refreshStatus();
          return;
        }
      }
      if (isNhanhLinkPollExpired(startedAt)) {
        stopLinkPoll();
        setLinkMessage({
          tone: 'error',
          text: 'Hết ~5 phút chờ liên kết, chưa thấy phiên Nhanh mới (mã ghép có thể đã hết hạn). Kiểm tra đã đăng nhập đúng tài khoản Nhanh dịch vụ trên Chrome này, rồi bấm Liên kết Nhanh để tạo mã mới — hoặc dùng Tạo mã ghép thủ công.',
        });
        appToast('Chưa liên kết được phiên Nhanh sau ~5 phút chờ.', 'error');
        return;
      }
      linkPollTimerRef.current = setTimeout(tick, NHANH_LINK_POLL_INTERVAL_MS);
    };
    linkPollTimerRef.current = setTimeout(tick, NHANH_LINK_POLL_INTERVAL_MS);
  }, [refreshStatus, stopLinkPoll]);

  // Lien ket 1 cham: ping extension -> tao ma ghep -> gui thang cho
  // extension (ma khong hien tren man hinh, khong log). Chua cai extension
  // thi hien huong dan tai/cai (PC) va giu nguyen ma ghep thu cong.
  const handleLinkNhanh = async () => {
    if (linkBusy || linkPending) return;
    setLinkBusy(true);
    setLinkMessage(null);
    setShowInstallHelp(false);
    // Ma ghep thu cong dang hien (neu co) se bi vo hieu khi tao ma moi.
    setPairing(null);
    try {
      // Baseline phien truoc khi lien ket de poll nhan dien phien moi.
      let baseline = nhanhSessionBaseline(statusData?.session);
      const statusRes = await edgeCall('status');
      if (!mountedRef.current) return;
      if (statusRes.ok) {
        setStatusData(statusRes);
        setStatusError('');
        baseline = nhanhSessionBaseline(statusRes.session);
      }

      const ping = await pingNhanhExtension();
      if (!mountedRef.current) return;
      if (!ping.installed) {
        setShowInstallHelp(true);
        setLinkMessage({
          tone: 'warn',
          text: compact
            ? 'Chưa thấy extension Liên kết Nhanh trên trình duyệt này. Mở WMS trên PC bằng Chrome để tải/cài extension và bấm Liên kết Nhanh, hoặc dùng Tạo mã ghép thủ công.'
            : 'Chưa thấy extension Liên kết Nhanh trên Chrome này. Tải/cài extension theo hướng dẫn bên dưới rồi bấm Liên kết Nhanh lại — hoặc dùng Tạo mã ghép thủ công.',
        });
        appToast('Chưa thấy extension Liên kết Nhanh.', 'error');
        return;
      }

      const pairRes = await edgeCall('pair');
      if (!mountedRef.current) return;
      if (!pairRes.ok || !pairRes.pairingCode) {
        appAlert(pairRes.error || 'Không tạo được mã ghép để gửi cho extension.');
        return;
      }
      const message = buildNhanhLinkMessage({
        pairingCode: pairRes.pairingCode,
        supabaseUrl: SUPABASE_URL,
        anonKey: SUPABASE_ANON_KEY,
      });
      if (!message) {
        appAlert('Thiếu cấu hình Supabase (URL/anon key) nên chưa gửi được yêu cầu liên kết cho extension.');
        return;
      }

      const sent = await sendExtensionMessage(message, { timeoutMs: NHANH_LINK_TIMEOUT_MS });
      if (!mountedRef.current) return;
      if (!sent.ok) {
        if (sent.reason === 'timeout') {
          // Extension co the van dang xu ly: khong ket luan that bai,
          // chuyen sang poll status nhu nhanh pendingLogin.
          startLinkPoll(baseline, 'Extension chưa phản hồi kết quả liên kết. WMS đang tự kiểm tra trạng thái phiên tối đa ~5 phút — giữ Chrome mở, hoàn tất đăng nhập Nhanh nếu được yêu cầu.');
        } else {
          setShowInstallHelp(true);
          setLinkMessage({
            tone: 'error',
            text: 'Không gửi được yêu cầu tới extension. Kiểm tra extension còn bật trên Chrome này rồi thử lại, hoặc dùng Tạo mã ghép thủ công.',
          });
          appToast('Không gửi được yêu cầu tới extension.', 'error');
        }
        return;
      }

      const result = classifyNhanhLinkResponse(sent.response);
      if (result.kind === 'ok') {
        setPairing(null);
        setLinkMessage({ tone: 'ok', text: 'Đã liên kết phiên Nhanh qua extension.' });
        appToast('Đã liên kết phiên Nhanh.', 'success');
        refreshStatus();
      } else if (result.kind === 'pendingLogin') {
        startLinkPoll(baseline, 'Extension đang chờ đăng nhập Nhanh. Hoàn tất đăng nhập tài khoản Nhanh dịch vụ trên Chrome này; WMS tự kiểm tra tối đa ~5 phút, không cần bấm lại.');
      } else if (result.kind === 'csrf_missing') {
        setLinkMessage({
          tone: 'error',
          text: 'Extension chưa lấy được CSRF của Nhanh nên chưa lưu phiên. Mở trang Nhanh, đăng nhập rồi tải lại trang và bấm Liên kết Nhanh lại; nếu vẫn thiếu, mở popup extension dán CSRF và dùng Tạo mã ghép thủ công.',
        });
        appToast('Chưa lấy được CSRF của Nhanh, chưa liên kết được.', 'error');
      } else {
        setLinkMessage({
          tone: 'error',
          text: `${result.message} Thử bấm Liên kết Nhanh lại, hoặc dùng Tạo mã ghép thủ công.`,
        });
        appToast('Liên kết Nhanh thất bại.', 'error');
      }
    } finally {
      if (mountedRef.current) setLinkBusy(false);
    }
  };

  const handleCheck = async () => {
    setBusy(true);
    const res = await edgeCall('check');
    setBusy(false);
    appToast(res.ok ? 'Phiên Nhanh còn sống.' : (res.error || 'Phiên Nhanh không còn dùng được.'), res.ok ? 'success' : 'error');
    refreshStatus();
  };

  const handleRevoke = async () => {
    if (!(await appConfirm('Thu hồi phiên Nhanh trong WMS? Cookie đã mã hóa sẽ bị xóa; muốn thu hồi thật cần đăng xuất/đổi mật khẩu tài khoản dịch vụ trên Nhanh.'))) return;
    setBusy(true);
    const res = await edgeCall('revoke');
    setBusy(false);
    appToast(res.ok ? 'Đã thu hồi phiên trong WMS.' : (res.error || 'Thu hồi thất bại.'), res.ok ? 'success' : 'error');
    refreshStatus();
  };

  const handleLoadHandovers = async () => {
    setBusy(true);
    const res = await edgeCall('listHandovers');
    setBusy(false);
    if (res.ok) {
      setHandovers(res.handovers || []);
      setStatusData((prev) => (prev ? { ...prev, mappings: res.mappings || prev.mappings } : prev));
      appToast(`Đã lấy ${res.handovers?.length || 0} biên bản Nhận HVC hoàn về từ Nhanh.`, 'success');
    } else {
      appAlert(res.error || 'Không lấy được danh sách biên bản.');
    }
  };

  const handleSaveMapping = async () => {
    const handover = handovers.find((h) => String(h.id) === String(mappingForm.handoverId));
    setBusy(true);
    const res = await edgeCall('saveMapping', {
      channel: mappingForm.channel,
      depotId: Number(mappingForm.depotId),
      carrierKey: mappingForm.carrierKey,
      handoverId: Number(mappingForm.handoverId),
      handoverLabel: handover?.label || '',
      status: mappingForm.status,
    });
    setBusy(false);
    if (res.ok) {
      appToast('Đã lưu mapping biên bản.', 'success');
      refreshStatus();
    } else {
      appAlert(res.error || 'Không lưu được mapping.');
    }
  };

  const handleSaveRestricted = async () => {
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
  const notifyOrderNotFound = async (code, detail) => {
    const text = `Không thấy đơn với mã đã bắn: ${code}. ${detail || 'Kiểm tra lại mã hoặc chờ đồng bộ rồi bắn lại.'} Chưa tick gì trên Nhanh.`;
    playScanSound('error');
    setScanMessage({ tone: 'error', text });
    appToast(`Không thấy đơn: ${code}`, 'error');
    await appAlert(text, { title: 'Không thấy đơn', confirmLabel: 'Bắn mã khác' });
    setScanCode('');
    setTimeout(() => scanRef.current?.focus(), 50);
  };

  // --- Ban ma don: quy ve don goc duy nhat ---------------------------------
  const resolveCode = async (rawCode) => {
    const code = String(rawCode || '').trim();
    if (!code) return;
    setBusy(true);
    setCandidates([]);
    setScanMessage(null);
    try {
      const orderCols = 'id, status, sale_channel, depot_id, carrier_name, carrier_code, ecom_order_id';
      const returnCols = 'return_id, platform_name, shop_id, original_ecom_order_id, return_tracking_number, products, nhanh_status_name';
      const queries = [
        supabase.from('ecom_return_orders').select(returnCols).eq('return_tracking_number', code).limit(10),
        supabase.from('ecom_return_orders').select(returnCols).eq('return_id', code).limit(10),
        supabase.from('ecom_return_orders').select(returnCols).eq('original_ecom_order_id', code).limit(10),
        supabase.from('orders').select(orderCols).eq('carrier_code', code).limit(10),
        supabase.from('orders').select(orderCols).eq('ecom_order_id', code).limit(10),
      ];
      if (/^\d+$/.test(code)) {
        queries.push(supabase.from('orders').select(orderCols).eq('id', Number(code)).limit(5));
      }
      const results = await Promise.all(queries);
      const [byReturnTracking, byReturnId, byReturnEcom, byCarrier, byEcom, byId] = results;

      const found = new Map(); // orderId -> candidate
      const addCandidate = (order, returnRow, scanKind) => {
        if (!order?.id) return;
        const key = String(order.id);
        const existing = found.get(key);
        if (!existing || (returnRow && !existing.returnRow)) {
          found.set(key, { order, returnRow: returnRow || existing?.returnRow || null, scanKind });
        }
      };

      const returnRows = [
        ...(byReturnTracking.data || []).map((r) => ({ r, kind: 'return_tracking' })),
        ...(byReturnId.data || []).map((r) => ({ r, kind: 'return_id' })),
        ...(byReturnEcom.data || []).map((r) => ({ r, kind: 'ecom_order' })),
      ];
      for (const { r, kind } of returnRows) {
        if (r.original_ecom_order_id) {
          const { data: orders } = await supabase.from('orders').select(orderCols)
            .eq('ecom_order_id', r.original_ecom_order_id).limit(5);
          (orders || []).forEach((o) => addCandidate(o, r, kind));
          if (!orders?.length) {
            // Co yeu cau tra nhung chua co don goc trong WMS: giu ung vien
            // mo de bao ro, khong suy kho/HVC tu ma tra.
            found.set(`return:${r.return_id}`, { order: null, returnRow: r, scanKind: kind });
          }
        }
      }
      (byCarrier.data || []).forEach((o) => addCandidate(o, null, 'tracking'));
      (byEcom.data || []).forEach((o) => addCandidate(o, null, 'ecom_order'));
      (byId?.data || []).forEach((o) => addCandidate(o, null, 'order_id'));

      // Gan them yeu cau tra cho ung vien chi co don goc (de lay SL ky vong).
      for (const cand of found.values()) {
        if (cand.order && !cand.returnRow && cand.order.ecom_order_id) {
          const { data } = await supabase.from('ecom_return_orders').select(returnCols)
            .eq('original_ecom_order_id', cand.order.ecom_order_id).limit(5);
          if (data?.length === 1) cand.returnRow = data[0];
          else if (data?.length > 1) cand.returnRow = data[0];
        }
      }

      const list = [...found.values()];
      if (!list.length) {
        await notifyOrderNotFound(code);
        return;
      }
      if (list.length > 1) {
        setCameraOpen(false);
        setCandidates(list);
        setScanMessage({ tone: 'warn', text: `Mã ${code} khớp nhiều đơn khác nhau. Chọn đúng đơn gốc bên dưới, hệ thống không tự đoán.` });
        return;
      }
      await openCandidate(list[0], code);
    } finally {
      setBusy(false);
    }
  };

  const openCandidate = async (cand, scannedCode) => {
    if (!cand.order) {
      await notifyOrderNotFound(
        scannedCode,
        'Có yêu cầu trả nhưng chưa tìm thấy đơn gốc trong WMS. Không suy kho/HVC từ mã trả; chờ đồng bộ đơn gốc rồi bắn lại.',
      );
      return;
    }
    const { order, returnRow } = cand;
    const channel = channelFromSaleChannel(order.sale_channel)
      || channelFromPlatformName(returnRow?.platform_name);
    if (!channel) {
      setScanMessage({ tone: 'error', text: 'Không xác định được kênh của đơn gốc, đã chặn để tránh tick sai biên bản.' });
      return;
    }
    const carrierKey = carrierKeyFromName(order.carrier_name || '');
    const depotId = Number(order.depot_id) || null;

    // Don han che: canh bao ngay khi ban trung, truoc lookup/auto-tick.
    const restrictedCheck = await edgeCall('checkRestricted', {
      scannedCode,
      scanKind: cand.scanKind,
      originalOrderId: order.id,
      returnId: returnRow?.return_id,
      ecomOrderId: order.ecom_order_id,
      trackingNumber: order.carrier_code,
      returnTrackingNumber: returnRow?.return_tracking_number,
    });
    if (!restrictedCheck.ok) {
      setScanMessage({ tone: 'error', text: restrictedCheck.error || 'Không kiểm tra được Đơn hạn chế. Đã dừng an toàn.' });
      return;
    }
    const restricted = restrictedCheck.restricted || null;
    if (restricted) { playScanSound('error'); setCameraOpen(false); }

    // Lookup Nhanh de lay orderProductId/productInfor (DB khong co
    // orderProductId). suggestType da xac minh: ma tra / ma van don goc.
    let suggestType = SUGGEST_TYPES.tracking;
    let keyword = order.carrier_code || scannedCode;
    if (['return_tracking', 'return_id'].includes(cand.scanKind)) {
      suggestType = SUGGEST_TYPES.return;
      keyword = scannedCode;
    } else if (returnRow?.return_tracking_number) {
      suggestType = SUGGEST_TYPES.return;
      keyword = returnRow.return_tracking_number;
    }
    setBusy(true);
    const lookup = await edgeCall('lookup', {
      appId: RETURN_CHANNELS[channel].appId,
      suggestType,
      keyword,
    });
    setBusy(false);
    if (!lookup.ok) {
      if (lookup.code === 'nhanh_lookup_failed') {
        await notifyOrderNotFound(scannedCode, 'Nhanh không trả kết quả tra cứu cho mã này.');
      } else {
        playScanSound('error');
        setScanMessage({ tone: 'error', text: lookup.error || 'Không tra cứu được đơn trên Nhanh.' });
        setTimeout(() => scanRef.current?.focus(), 50);
      }
      return;
    }
    if (Number(lookup.order?.id) !== Number(order.id)) {
      setScanMessage({
        tone: 'error',
        text: `Lookup Nhanh trả đơn ${lookup.order?.id} khác đơn gốc WMS ${order.id}. Đã chặn, kiểm tra lại mã bắn.`,
      });
      return;
    }

    // Barcode product_code tu order_products (theo product_id), du phong
    // danh muc ton kho.
    const { data: dbProducts } = await supabase
      .from('order_products')
      .select('product_id, product_code, product_name, quantity, price')
      .eq('order_id', order.id);
    const codeByProduct = new Map((dbProducts || []).map((p) => [String(p.product_id), p]));

    const returnProducts = Array.isArray(returnRow?.products) ? returnRow.products : [];
    const lines = (lookup.order.products || []).map((p) => {
      const db = codeByProduct.get(String(p.productId));
      const productCode = db?.product_code
        || [...inventoryByCode.values()].find((row) => String(row.product_id) === String(p.productId))?.product_code
        || '';
      const matchedReturn = returnProducts.find((rp) =>
        (rp.sku && normalizeBarcode(rp.sku) === normalizeBarcode(productCode))
        || (rp.name && p.name && String(rp.name).trim() === String(p.name).trim()));
      const expectedReturn = matchedReturn
        ? Math.min(Number(matchedReturn.quantity || p.quantity), Number(p.quantity))
        : Number(p.quantity);
      return {
        orderProductId: p.orderProductId,
        productId: p.productId,
        productCode,
        name: p.name || db?.product_name || '',
        image: p.image || '',
        quantity: Number(p.quantity),
        expectedReturn,
        received: 0,
        manualReceived: 0,
        price: Number(p.price || db?.price || 0),
        // Phan thieu mac dinh la mat hang (status 2 Dang khieu nai);
        // doi sang 'receipt' neu khach giu lai / hoan mot phan theo san.
        missingDisposition: expectedReturn < Number(p.quantity) ? 'receipt' : 'lost',
      };
    });

    setCurrent({
      order,
      returnRow,
      channel,
      depotId,
      carrierKey,
      lines,
      scanKind: cand.scanKind,
      scannedCode,
      lookupCarrier: lookup.order.carrier,
      restricted,
      canOverrideRestricted: Boolean(restrictedCheck.canOverrideRestricted),
    });
    setCandidates([]);
    setScanCode('');
    setChosenHandoverId('');
    setScanMessage(restricted ? {
      tone: 'error',
      text: `ĐƠN HẠN CHẾ: ${restricted.reason}. Đã chặn tự tick. ${restrictedCheck.canOverrideRestricted ? 'Kiểm đếm xong, xác nhận ngoại lệ bằng nút bên dưới.' : 'Báo Manager/Owner xử lý, không tự tick.'}`,
    } : {
      tone: 'ok',
      text: `Đơn gốc ${order.id} · ${RETURN_CHANNELS[channel].label} · ${depotLabel(depotId)} · HVC gốc ${CARRIER_LABELS[carrierKey]}. Bắn barcode từng sản phẩm.`,
    });
    setTimeout(() => barcodeRef.current?.focus(), 50);
  };

  // --- Ban barcode san pham --------------------------------------------------
  const handleBarcode = (raw) => {
    if (!current || tickingRef.current) return;
    const normalized = normalizeBarcode(raw);
    // eslint-disable-next-line react-hooks/purity -- event handler, khong phai render
    const now = performance.now();
    // Chong may quet gui Enter hai lan cung barcode trong 300ms; ban nhieu
    // chiec cung SKU cach nhau hon muc nay van cong binh thuong.
    if (lastBarcodeRef.current.code === normalized
      && lastBarcodeRef.current.orderId === current.order.id
      && now - lastBarcodeRef.current.at < 300) {
      setBarcode('');
      barcodeRef.current?.focus();
      return;
    }
    lastBarcodeRef.current = { code: normalized, at: now, orderId: current.order.id };
    const result = applyBarcodeScan(current.lines, raw, inventoryByCode);
    setBarcode('');
    if (result.result === 'counted') {
      const nextCurrent = { ...current, lines: result.lines };
      setCurrent(nextCurrent);
      const line = result.lines[result.lineIndex];
      if (shouldAutoTick(result.lines, {
        canProcess: Boolean(statusData?.canProcess),
        handoverStatus: handoverPick?.status || 'none',
        restricted: Boolean(current.restricted),
      })) {
        playScanSound('complete');
        setScanMessage({ tone: 'ok', text: `Đủ hàng ${line.received}/${line.expectedReturn}. Đang tự tick hoàn trên Nhanh...` });
        // Auto-tick du, khong can bam xac nhan. Nut xac nhan tay van giu
        // cho barcode kho quet / partial / mat.
        doTick(nextCurrent, handoverPick?.status === 'none' ? { noHandoverAck: true } : {}, true);
      } else {
        playScanSound('ok');
        setScanMessage(current.restricted && summaryComplete(result.lines) ? { tone: 'error', text: `Đủ hàng nhưng ĐƠN HẠN CHẾ: ${current.restricted.reason}. Không tự tick; ${current.canOverrideRestricted ? 'bấm xác nhận ngoại lệ.' : 'báo Manager/Owner.'}` } : { tone: 'ok', text: `Đã nhận: ${line.name} (${line.received}/${line.expectedReturn})` });
        barcodeRef.current?.focus();
      }
    } else if (result.result === 'over') {
      playScanSound('error');
      setScanMessage({ tone: 'warn', text: `Thừa/trùng: ${current.lines[result.lineIndex].name} đã đủ kỳ vọng. Tách hàng thừa ra, không tick vào đơn này.` });
      barcodeRef.current?.focus();
    } else if (result.result === 'wrong_item') {
      playScanSound('error');
      setScanMessage({ tone: 'error', text: `Sai sản phẩm: barcode thuộc ${result.knownProduct?.product_name || 'sản phẩm khác'}, không thuộc đơn này.` });
      barcodeRef.current?.focus();
    } else {
      playScanSound('error');
      setScanMessage({ tone: 'error', text: `Không nhận diện được barcode ${result.code}. Kiểm tra tem hoặc xác nhận tay có lý do.` });
      barcodeRef.current?.focus();
    }
  };

  const adjustLine = (index, patch) => {
    setCurrent((prev) => ({
      ...prev,
      lines: prev.lines.map((l, i) => (i === index ? { ...l, ...patch } : l)),
    }));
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

  // --- Tick hoan --------------------------------------------------------------
  const doTick = async (snapshot = current, extra = {}, auto = false) => {
    if (!snapshot || tickingRef.current) return;
    const built = buildTickLines(snapshot.lines);
    if (!built.ok) {
      appAlert(built.errors.join('\n'));
      return;
    }
    tickingRef.current = true;
    setAutoTicking(auto);
    setBusy(true);
    const res = await edgeCall('tick', {
      originalOrderId: snapshot.order.id,
      returnId: snapshot.returnRow?.return_id || undefined,
      channel: snapshot.channel,
      scannedCode: snapshot.scannedCode,
      scanKind: snapshot.scanKind,
      handoverId: chosenHandoverId ? Number(chosenHandoverId) : undefined,
      lines: snapshot.lines.map((l) => ({
        orderProductId: l.orderProductId,
        productId: l.productId,
        productCode: l.productCode,
        name: l.name,
        quantity: l.quantity,
        received: l.received,
        price: l.price,
        missingDisposition: l.missingDisposition,
      })),
      ...extra,
    });
    setBusy(false);
    tickingRef.current = false;
    setAutoTicking(false);
    refreshJobs();

    if (res.code === 'restricted_order') {
      playScanSound('error');
      setCurrent((prev) => (prev ? { ...prev, restricted: res.restricted || prev.restricted, canOverrideRestricted: Boolean(res.canOverrideRestricted) } : prev));
      if (res.canOverrideRestricted) {
        const ok = await appConfirm(`${res.error}\n\nXác nhận ngoại lệ và tick đơn hạn chế này? Hành động sẽ ghi audit.`);
        if (ok) doTick(snapshot, { ...extra, confirmRestricted: true }, false);
      } else {
        appAlert(res.error || 'Đơn hạn chế. Báo Manager/Owner xử lý.');
      }
      return;
    }
    if (res.code === 'no_handover_mapping') {
      const ok = await appConfirm(`${res.error}\n\nVẫn tick không vào biên bản?`);
      if (ok) doTick(snapshot, { ...extra, noHandoverAck: true }, auto);
      return;
    }
    if (res.code === 'already_ticked_on_nhanh') {
      const ok = await appConfirm(`${res.error}\n\nTick lại sẽ cập nhật bản ghi hoàn hiện tại trên Nhanh. Tiếp tục?`);
      if (ok) doTick(snapshot, { ...extra, confirmRetick: true }, auto);
      return;
    }
    if (res.ok || res.code === 'already_ticked') {
      playScanSound('complete');
      appToast(res.code === 'already_ticked' ? 'Đơn đã tick từ trước, không gửi lại.' : auto ? 'Đủ hàng, đã tự tick hoàn trên Nhanh.' : 'Đã tick hoàn trên Nhanh và xác minh lịch sử.', 'success');
      setCurrent(null);
      setScanMessage(null);
      setTimeout(() => scanRef.current?.focus(), 50);
      return;
    }
    playScanSound('error');
    appAlert(res.error || 'Tick hoàn thất bại.');
    setTimeout(() => barcodeRef.current?.focus(), 50);
    if (res.job?.status === 'unknown') {
      setScanMessage({ tone: 'warn', text: 'Job chưa rõ kết quả: không bắn/tick lại đơn này cho tới khi kiểm tra lịch sử Nhanh và xử lý job bên dưới.' });
    }
  };

  const handleTick = async () => {
    if (!current || !summary) return;
    const stateLabel = {
      complete: 'Hoàn đủ toàn bộ',
      partial: 'Hoàn một phần',
      lost_all: 'Mất/khách giữ toàn bộ',
      pending: 'Chưa bắn sản phẩm nào',
    }[summary.state];
    const handoverText = handoverPick?.status === 'matched'
      ? `Biên bản: ${handoverPick.handover.handover_label || handoverPick.handover.handover_id}`
      : handoverPick?.status === 'ambiguous'
        ? 'Biên bản: nhiều biên bản trùng tổ hợp, cần chọn tay'
        : 'Biên bản: KHÔNG có biên bản khớp — tick sẽ không vào biên bản nào';
    if (current.restricted && !current.canOverrideRestricted) {
      appAlert(`ĐƠN HẠN CHẾ: ${current.restricted.reason}. Tài khoản của bạn không được xác nhận ngoại lệ; báo Manager/Owner xử lý.`);
      return;
    }
    const restrictedText = current.restricted ? `\n\nĐƠN HẠN CHẾ: ${current.restricted.reason}. Đây là xác nhận ngoại lệ, sẽ ghi audit.` : '';
    const ok = await appConfirm(
      `${stateLabel}. Nhận thực tế ${summary.received}/${summary.expected}, mất ${summary.lost} (Đang khiếu nại), khách giữ ${summary.receipt}.\n${handoverText}${restrictedText}\n\nXác nhận tick hoàn trên Nhanh?`,
    );
    if (ok) doTick(current, current.restricted ? { confirmRestricted: true } : {});
  };

  const handleRetryJob = async (job) => {
    let confirmUnknownRetry = false;
    if (job.status === 'unknown') {
      confirmUnknownRetry = await appConfirm(
        'Job chưa rõ kết quả. Hệ thống sẽ đọc lại lịch sử Nhanh trước; nếu chưa có bản ghi hoàn, bạn xác nhận đã kiểm tra tay trên Nhanh để gửi lại?',
      );
      if (!confirmUnknownRetry) return;
    }
    setBusy(true);
    let res = await edgeCall('jobRetry', { jobId: job.id, confirmUnknownRetry });
    if (res.code === 'restricted_order') {
      const ok = await appConfirm(`${res.error}\n\nXác nhận ngoại lệ và thử lại job? Hành động sẽ ghi audit.`);
      if (!ok) { setBusy(false); return; }
      res = await edgeCall('jobRetry', { jobId: job.id, confirmUnknownRetry, confirmRestricted: true });
    }
    setBusy(false);
    refreshJobs();
    if (res.ok) appToast('Job đã tick/xác minh xong.', 'success');
    else appAlert(res.error || 'Thử lại job thất bại.');
  };

  const handleCameraCode = (code) => {
    if (busy || tickingRef.current) return;
    if (currentRef.current) handleBarcode(code);
    else resolveCode(code);
  };

  // --- Render -------------------------------------------------------------------
  const toneCls = {
    ok: 'bg-emerald-50 border-emerald-200 text-emerald-800',
    warn: 'bg-amber-50 border-amber-200 text-amber-800',
    error: 'bg-red-50 border-red-200 text-red-800',
  };

  return (
    <div className={`space-y-4 ${compact ? 'p-3' : ''}`}>
      {/* Trang thai phien */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Link2 size={18} className="text-slate-500" />
          <span className="font-bold text-slate-900">Phiên web Nhanh</span>
          {session?.linked ? (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-emerald-100 text-emerald-700">
              Đã liên kết{session.accountLabelMasked ? ` · ${session.accountLabelMasked}` : ''}
              {session.csrfPresent ? '' : ' · THIẾU CSRF'}
            </span>
          ) : (
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-red-100 text-red-700">
              Chưa liên kết — báo Owner liên kết bằng extension
            </span>
          )}
          <button type="button" onClick={refreshStatus} className="ml-auto p-2 rounded-lg hover:bg-slate-100" aria-label="Làm mới trạng thái">
            <RefreshCw size={16} />
          </button>
        </div>
        {statusError && <p className="text-sm text-red-600 mt-2">{statusError}</p>}
        {session?.linked && (
          <p className="text-xs text-slate-500 mt-1">
            Kiểm tra gần nhất: {session.lastCheckedAt ? new Date(session.lastCheckedAt).toLocaleString('vi-VN') : '—'}
            {session.cookieExpiresAt ? ` · Cookie hết hạn dự kiến: ${new Date(session.cookieExpiresAt).toLocaleString('vi-VN')}` : ''}
          </p>
        )}
        {statusData?.canManageSession && (
          <>
            <div className="flex flex-wrap gap-2 mt-3">
              <button type="button" disabled={busy || linkBusy || linkPending} onClick={handleLinkNhanh} className="px-3 py-2 rounded-xl bg-emerald-600 text-white text-sm font-bold disabled:opacity-50 flex items-center gap-1.5">
                {linkBusy || linkPending ? <Loader2 size={16} className="animate-spin" /> : <Link2 size={16} />}
                {linkPending ? 'Đang chờ đăng nhập Nhanh...' : linkBusy ? 'Đang liên kết...' : 'Liên kết Nhanh'}
              </button>
              <button type="button" disabled={busy || linkBusy || linkPending} onClick={handlePair} className="px-3 py-2 rounded-xl bg-slate-900 text-white text-sm font-bold disabled:opacity-50">
                Tạo mã ghép thủ công
              </button>
              <button type="button" disabled={busy || linkBusy || linkPending || !session?.linked} onClick={handleCheck} className="px-3 py-2 rounded-xl border border-slate-300 text-sm font-bold disabled:opacity-50">
                Kiểm tra phiên
              </button>
              <button type="button" disabled={busy || linkBusy || linkPending || !session?.linked} onClick={handleRevoke} className="px-3 py-2 rounded-xl border border-red-300 text-red-700 text-sm font-bold disabled:opacity-50">
                Thu hồi phiên
              </button>
            </div>
            {linkMessage && (
              <div className={`mt-3 rounded-xl border px-3 py-2.5 text-sm font-semibold ${toneCls[linkMessage.tone] || toneCls.ok}`}>
                {linkMessage.text}
              </div>
            )}
          </>
        )}
        {!compact && (
          <div className={`mt-3 rounded-xl border px-3 py-3 ${showInstallHelp ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900 text-sm">Extension Liên kết Nhanh v{NHANH_EXTENSION_VERSION}</span>
                  <a
                    href={NHANH_EXTENSION_DOWNLOAD_URL}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto px-3 py-1.5 rounded-lg bg-slate-900 text-white text-sm font-bold flex items-center gap-1.5"
                  >
                    <Download size={16} /> Tải extension
                  </a>
                </div>
                <p className="text-xs text-slate-500 font-semibold mt-1.5">
                  File tải dự kiến, sẽ dùng sau khi Owner duyệt upload — trước lúc đó link có thể chưa tải được.
                  <span className="block mt-1 break-all">SHA-256: <span className="font-mono">{NHANH_EXTENSION_SHA256}</span></span>
                </p>
                <ol className="text-xs text-slate-600 font-semibold mt-2 space-y-1 list-decimal list-inside">
                  <li>Tải file zip ở trên rồi giải nén thành thư mục.</li>
                  <li>Chrome mở <span className="font-mono">chrome://extensions</span>, bật Developer mode, bấm Load unpacked và chọn thư mục vừa giải nén.</li>
                  <li>Kiểm tra ID extension là <span className="font-mono break-all">{NHANH_EXTENSION_ID}</span>.</li>
                  <li>Đăng nhập tài khoản Nhanh dịch vụ trên Chrome này, quay lại WMS bấm Liên kết Nhanh.</li>
            </ol>
          </div>
        )}
        {pairing && (
          <div className="mt-3 bg-slate-900 text-white rounded-xl p-3">
            <div className="text-xs text-slate-300">Mã ghép (chỉ hiện một lần, hạn 5 phút) — nhập vào extension trên Chrome đã đăng nhập tài khoản Nhanh dịch vụ:</div>
            <div className="text-2xl font-extrabold tracking-widest mt-1">{pairing.pairingCode}</div>
            <div className="text-xs text-slate-300">Hết hạn: {new Date(pairing.expiresAt).toLocaleTimeString('vi-VN')}</div>
          </div>
        )}
      </div>

      {/* Ban ma don */}
      {!current && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
          <label className="font-bold text-slate-900 flex items-center gap-2">
            <ScanBarcode size={18} /> Bắn mã đơn trả / mã gốc
          </label>
          <form
            className="flex gap-2 mt-3"
            onSubmit={(e) => { e.preventDefault(); resolveCode(scanCode); }}
          >
            <input
              ref={scanRef}
              value={scanCode}
              onChange={(e) => setScanCode(e.target.value)}
              placeholder="Mã vận đơn trả, mã vận đơn gốc, mã đơn sàn hoặc ID đơn Nhanh"
              className="flex-1 min-w-0 px-4 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-900"
              autoComplete="off"
            />
            {compact && (
              <button type="button" onClick={() => setCameraOpen(true)} className="px-4 py-3 rounded-xl bg-emerald-600 text-white font-bold flex items-center gap-1.5" aria-label="Quét mã đơn bằng camera">
                <Camera size={19} /> Quét
              </button>
            )}
            <button type="submit" disabled={busy} className="px-4 py-3 rounded-xl bg-slate-900 text-white font-bold disabled:opacity-50">
              {busy ? <Loader2 size={18} className="animate-spin" /> : 'Tra cứu'}
            </button>
          </form>
          {candidates.length > 1 && (
            <div className="mt-3 space-y-2">
              {candidates.map((cand, i) => (
                <button
                  key={i}
                  type="button"
                  disabled={busy || !cand.order}
                  onClick={() => openCandidate(cand, scanCode.trim())}
                  className="w-full text-left px-3 py-2.5 rounded-xl border border-amber-300 bg-amber-50 text-sm font-semibold disabled:opacity-50"
                >
                  {cand.order
                    ? `Đơn gốc ${cand.order.id} · ${cand.order.ecom_order_id || ''} · ${depotLabel(cand.order.depot_id)} · ${cand.order.carrier_name || ''}`
                    : `Yêu cầu trả ${cand.returnRow?.return_id} (chưa có đơn gốc trong WMS)`}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {scanMessage && (
        <div className={`rounded-xl border px-4 py-3 text-sm font-semibold ${toneCls[scanMessage.tone] || toneCls.ok}`}>
          {scanMessage.text}
        </div>
      )}

      {/* Kiem dem san pham */}
      {current && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Undo2 size={18} className="text-slate-500" />
            <span className="font-bold text-slate-900">Đơn gốc {current.order.id}</span>
            <span className="text-xs font-bold px-2 py-1 rounded-full bg-slate-100 text-slate-700">
              {RETURN_CHANNELS[current.channel].label} · {depotLabel(current.depotId)} · HVC gốc {CARRIER_LABELS[current.carrierKey]}
            </span>
            {current.returnRow?.return_id && (
              <span className="text-xs font-bold px-2 py-1 rounded-full bg-slate-100 text-slate-700">
                Yêu cầu trả {current.returnRow.return_id}
              </span>
            )}
            <button
              type="button"
              onClick={() => { setCurrent(null); setScanMessage(null); setTimeout(() => scanRef.current?.focus(), 50); }}
              className="ml-auto px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-bold"
            >
              Hủy đơn này
            </button>
          </div>

          {current.restricted && (
            <div className="rounded-xl border-2 border-red-400 bg-red-50 px-3 py-3 text-sm font-extrabold text-red-800 flex gap-2">
              <ShieldAlert size={20} className="shrink-0 mt-0.5" />
              <span>ĐƠN HẠN CHẾ: {current.restricted.reason}
                {current.restricted.expiresAt ? ` · Hạn: ${new Date(current.restricted.expiresAt).toLocaleString('vi-VN')}` : ''}
                <span className="block font-bold mt-1">Đã chặn tự tick. {current.canOverrideRestricted ? 'Manager/Owner xác nhận ngoại lệ bằng nút bên dưới.' : 'Báo Manager/Owner xử lý.'}</span>
              </span>
            </div>
          )}
          {handoverPick?.status === 'matched' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800 flex gap-2">
              <CheckCircle2 size={16} className="shrink-0 mt-0.5" />
              Biên bản tự chọn: {handoverPick.handover.handover_label || handoverPick.handover.handover_id}
            </div>
          )}
          {handoverPick?.status === 'none' && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 flex gap-2">
              <AlertTriangle size={16} className="shrink-0 mt-0.5" />
              Không có biên bản khớp tổ hợp {RETURN_CHANNELS[current.channel].label} + {depotLabel(current.depotId)} + {CARRIER_LABELS[current.carrierKey]}.
              Vẫn tick được nhưng đơn sẽ không vào biên bản nào.
            </div>
          )}
          {handoverPick?.status === 'ambiguous' && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 space-y-2">
              <div className="flex gap-2"><ShieldAlert size={16} className="shrink-0 mt-0.5" /> Nhiều biên bản cùng tổ hợp đang active. Chọn tay một biên bản và báo quản lý sửa mapping.</div>
              <select
                value={chosenHandoverId}
                onChange={(e) => setChosenHandoverId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white"
              >
                <option value="">— Chọn biên bản —</option>
                {handoverPick.candidates.map((c) => (
                  <option key={c.id} value={c.handover_id}>{c.handover_label || c.handover_id}</option>
                ))}
              </select>
            </div>
          )}

          <form
            className="flex gap-2"
            onSubmit={(e) => { e.preventDefault(); handleBarcode(barcode); }}
          >
            <input
              ref={barcodeRef}
              value={barcode}
              onChange={(e) => setBarcode(e.target.value)}
              placeholder={current.restricted ? 'Bắn barcode kiểm đếm — đơn hạn chế, không tự tick' : 'Bắn barcode sản phẩm — đủ hàng tự tick'}
              className="flex-1 min-w-0 px-4 py-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-900"
              autoComplete="off"
              disabled={busy || autoTicking}
            />
            {compact && (
              <button type="button" onClick={() => setCameraOpen(true)} className="px-4 py-3 rounded-xl bg-emerald-600 text-white font-bold flex items-center gap-1.5" aria-label="Quét barcode sản phẩm bằng camera">
                <Camera size={19} /> Quét
              </button>
            )}
            <button type="submit" disabled={busy || autoTicking} className="px-4 py-3 rounded-xl bg-slate-900 text-white font-bold">Nhận</button>
          </form>

          <div className="space-y-2">
            {current.lines.map((line, i) => {
              const missing = line.quantity - line.received;
              const done = line.received >= line.expectedReturn;
              return (
                <div key={line.orderProductId} className={`rounded-xl border p-3 ${done ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'}`}>
                  <div className="flex gap-3">
                    {line.image ? <img src={line.image} alt="" className="w-12 h-12 rounded-lg object-cover shrink-0" /> : null}
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-slate-900 text-sm">{line.name}</div>
                      <div className="text-xs text-slate-500">
                        Barcode: {line.productCode || 'chưa có mã — xác nhận tay'} · SL xuất {line.quantity} · Kỳ vọng hoàn {line.expectedReturn}
                      </div>
                      <div className="text-sm font-bold mt-1">
                        Đã nhận {line.received}/{line.expectedReturn}
                        {missing > 0 && (
                          <span className="text-amber-700"> · Còn thiếu {missing} ({line.missingDisposition === 'receipt' ? 'khách giữ' : 'mất — Đang khiếu nại'})</span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 mt-2">
                    <button
                      type="button"
                      onClick={() => adjustLine(i, { received: Math.max(0, line.received - 1) })}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm font-bold"
                    >−1</button>
                    <button
                      type="button"
                      disabled={line.received >= line.expectedReturn}
                      onClick={() => adjustLine(i, { received: line.received + 1, manualReceived: line.manualReceived + 1 })}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 text-sm font-bold disabled:opacity-40"
                    >+1 tay</button>
                    <select
                      value={line.missingDisposition}
                      onChange={(e) => adjustLine(i, { missingDisposition: e.target.value })}
                      className="px-2 py-1.5 rounded-lg border border-slate-300 text-sm font-semibold bg-white"
                      aria-label="Phân loại phần thiếu"
                    >
                      <option value="lost">Thiếu = mất hàng (Đang khiếu nại)</option>
                      <option value="receipt">Thiếu = khách giữ / hoàn một phần</option>
                    </select>
                    {line.manualReceived > 0 && (
                      <span className="text-xs text-slate-500">({line.manualReceived} chiếc xác nhận tay)</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {summary && (
            <div className="text-sm font-semibold text-slate-700">
              Tổng: nhận {summary.received}/{summary.expected} · mất {summary.lost} · khách giữ {summary.receipt}
              {' · '}{summary.state === 'complete' ? 'Đủ hàng' : summary.state === 'lost_all' ? 'Mất/khách giữ toàn bộ' : 'Hoàn một phần/thiếu'}
            </div>
          )}
          <button
            type="button"
            disabled={busy || !statusData?.canProcess || (current.restricted && !current.canOverrideRestricted)}
            onClick={handleTick}
            className={`w-full py-3.5 rounded-xl bg-slate-900 text-white font-extrabold text-base disabled:opacity-50 ${compact ? 'sticky bottom-20 z-20 shadow-lg' : ''}`}
          >
            {autoTicking ? 'Đủ hàng — đang tự tick...' : busy ? 'Đang xử lý...' : current.restricted ? (current.canOverrideRestricted ? 'Xác nhận ngoại lệ đơn hạn chế' : 'Đơn hạn chế — cần Manager/Owner') : 'Xác nhận tay / tick ngoại lệ'}
          </button>
          <p className="text-xs text-slate-500 font-semibold">{current.restricted ? 'Đơn hạn chế không tự tick dù bắn đủ barcode.' : 'Bắn đủ barcode sẽ tự tick, không cần bấm nút.'} Barcode khó quét hoặc thiếu/mất thì dùng xác nhận tay ở trên.</p>
          {!statusData?.canProcess && (
            <p className="text-xs text-red-600 font-semibold">Tài khoản thiếu quyền returns.process nên không tick được.</p>
          )}
        </div>
      )}

      {/* Don han che: chi quan ly (them/list/xoa) tren PC. Mobile van thay
          banner canh bao + chan auto-tick khi ban trung o phan kiem dem. */}
      {!compact && statusData?.canManageRestricted && (
        <div className="bg-white rounded-2xl border-2 border-red-200 shadow-sm p-4 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldAlert size={18} className="text-red-600" />
            <span className="font-bold text-slate-900">Đơn hạn chế</span>
            <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">
              {statusData.restrictedOrders?.length || 0} đang active
            </span>
          </div>
          <p className="text-xs text-slate-500 font-semibold">
            Nhập trước mã đơn gốc/trả/sàn/ID nghi ngờ. Nhân viên bắn trúng sẽ bị cảnh báo ngay, chặn auto-tick; chỉ Manager/Owner xác nhận ngoại lệ.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
            <input value={restrictedForm.code} onChange={(e) => setRestrictedForm({ ...restrictedForm, code: e.target.value })}
              placeholder="Mã đơn gốc / mã trả / mã sàn / ID" className="md:col-span-2 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold" />
            <select value={restrictedForm.codeKind} onChange={(e) => setRestrictedForm({ ...restrictedForm, codeKind: e.target.value })}
              className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold">
              <option value="auto">Tự nhận diện</option>
              <option value="tracking">Mã vận đơn gốc</option>
              <option value="return_tracking">Mã vận đơn trả</option>
              <option value="ecom_order">Mã đơn sàn</option>
              <option value="order_id">ID đơn Nhanh</option>
              <option value="return_id">ID yêu cầu trả</option>
            </select>
            <input type="datetime-local" value={restrictedForm.expiresAt}
              onChange={(e) => setRestrictedForm({ ...restrictedForm, expiresAt: e.target.value })}
              className="px-2 py-2 rounded-lg border border-slate-300 text-sm font-semibold" aria-label="Hạn hạn chế" />
            <button type="button" disabled={busy || !restrictedForm.code.trim() || !restrictedForm.reason.trim()}
              onClick={handleSaveRestricted} className="px-3 py-2 rounded-lg bg-red-600 text-white text-sm font-bold disabled:opacity-50">
              Thêm hạn chế
            </button>
            <input value={restrictedForm.reason} onChange={(e) => setRestrictedForm({ ...restrictedForm, reason: e.target.value })}
              placeholder="Lý do: nghi tráo hàng, chờ kiểm tra video, khách khiếu nại..."
              className="md:col-span-5 px-3 py-2 rounded-lg border border-slate-300 text-sm font-semibold" />
          </div>
          {statusData.restrictedOrders?.length ? (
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
                  <button type="button" disabled={busy} onClick={() => handleDeleteRestricted(row)}
                    className="ml-auto px-2.5 py-1 rounded-lg border border-red-300 text-red-700 text-xs font-bold disabled:opacity-50">
                    Xóa
                  </button>
                </div>
              ))}
            </div>
          ) : <p className="text-sm text-slate-500">Chưa có đơn hạn chế đang active.</p>}
        </div>
      )}

      {/* Mapping bien ban */}
      {statusData?.canManageMapping && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 space-y-3">
          <div className="flex items-center gap-2">
            <PackageSearch size={18} className="text-slate-500" />
            <span className="font-bold text-slate-900">Mapping biên bản phiên hiện tại</span>
            <button type="button" disabled={busy} onClick={handleLoadHandovers} className="ml-auto px-3 py-1.5 rounded-lg border border-slate-300 text-sm font-bold disabled:opacity-50">
              Lấy biên bản từ Nhanh
            </button>
          </div>
          {mappings.length ? (
            <div className="space-y-1.5">
              {mappings.map((m) => (
                <div key={m.id} className="text-sm flex flex-wrap gap-x-2 items-center border border-slate-100 rounded-lg px-3 py-2">
                  <span className="font-bold">{RETURN_CHANNELS[m.channel]?.label || m.channel}</span>
                  <span>{depotLabel(m.depot_id)}</span>
                  <span>{CARRIER_LABELS[m.carrier_key] || m.carrier_key}</span>
                  <span className="text-slate-500">→ {m.handover_label || m.handover_id}</span>
                  <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${m.status === 'active' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{m.status}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-slate-500">Chưa có mapping nào. Đơn bắn vào sẽ cảnh báo không biên bản (vẫn tick được).</p>
          )}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2">
            <select value={mappingForm.channel} onChange={(e) => setMappingForm({ ...mappingForm, channel: e.target.value })} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold">
              {Object.values(RETURN_CHANNELS).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
            <select value={mappingForm.depotId} onChange={(e) => setMappingForm({ ...mappingForm, depotId: Number(e.target.value) })} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold">
              <option value={180540}>AMELIE</option>
              <option value={225005}>LUNARA</option>
            </select>
            <select value={mappingForm.carrierKey} onChange={(e) => setMappingForm({ ...mappingForm, carrierKey: e.target.value })} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold">
              {Object.entries(CARRIER_LABELS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </select>
            {handovers.length ? (
              <select value={mappingForm.handoverId} onChange={(e) => setMappingForm({ ...mappingForm, handoverId: e.target.value })} className="px-2 py-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold">
                <option value="">— Biên bản —</option>
                {handovers.map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}
              </select>
            ) : (
              <input
                value={mappingForm.handoverId}
                onChange={(e) => setMappingForm({ ...mappingForm, handoverId: e.target.value })}
                placeholder="Mã biên bản"
                inputMode="numeric"
                className="px-2 py-2 rounded-lg border border-slate-300 text-sm font-semibold"
              />
            )}
            <button type="button" disabled={busy || !mappingForm.handoverId} onClick={handleSaveMapping} className="px-3 py-2 rounded-lg bg-slate-900 text-white text-sm font-bold disabled:opacity-50">
              Lưu mapping
            </button>
          </div>
        </div>
      )}

      {/* Job gan day */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
        <div className="flex items-center gap-2">
          <span className="font-bold text-slate-900">Job tick gần đây</span>
          <button type="button" onClick={refreshJobs} className="ml-auto p-2 rounded-lg hover:bg-slate-100" aria-label="Làm mới job">
            <RefreshCw size={16} />
          </button>
        </div>
        {jobs.length ? (
          <div className="space-y-1.5 mt-2">
            {jobs.map((job) => (
              <div key={job.id} className="text-sm border border-slate-100 rounded-lg px-3 py-2 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-bold">Đơn {job.originalOrderId}</span>
                <span className="text-slate-500">{RETURN_CHANNELS[job.channel]?.label || job.channel} · {depotLabel(job.depotId)} · {CARRIER_LABELS[job.carrierKey] || job.carrierKey}</span>
                <span className="text-slate-500">{job.handoverId ? `Biên bản ${job.handoverId}` : 'Không biên bản'}</span>
                <span className={`text-xs font-bold px-2 py-0.5 rounded-full ${
                  job.status === 'ticked' ? 'bg-emerald-100 text-emerald-700'
                    : job.status === 'unknown' ? 'bg-amber-100 text-amber-800'
                      : job.status === 'failed' ? 'bg-red-100 text-red-700'
                        : 'bg-slate-100 text-slate-600'
                }`}>
                  {JOB_STATUS_LABEL[job.status] || job.status}
                </span>
                {job.lastErrorMessage && <span className="text-xs text-red-600 w-full">{job.lastErrorMessage}</span>}
                {canRetry && ['failed', 'unknown', 'blocked'].includes(job.status) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleRetryJob(job)}
                    className="ml-auto px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-bold disabled:opacity-50"
                  >
                    Thử lại
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-slate-500 mt-2">Chưa có job tick nào.</p>
        )}
      </div>
      {compact && (
        <CameraScanner
          open={cameraOpen}
          continuous
          paused={busy || autoTicking}
          onClose={() => setCameraOpen(false)}
          onCode={handleCameraCode}
          title={current ? `Bắn barcode · Đơn ${current.order.id}` : 'Bắn mã đơn hoàn'}
          hint={current ? `Đã nhận ${summary?.received || 0}/${summary?.expected || 0} · Đủ hàng tự tick` : 'Mã trả hoặc mã gốc · Biên bản tự chọn'}
          feedback={scanMessage ? { kind: scanMessage.tone === 'ok' ? 'success' : scanMessage.tone === 'warn' ? 'warning' : 'error', text: scanMessage.text } : null}
        />
      )}
    </div>
  );
}
