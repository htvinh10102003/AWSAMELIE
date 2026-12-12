import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import CameraScanner from '../components/CameraScanner';
import {
  classifyOrderStatus, orderStatusName, normalizeScannedCode,
  mergeOrderLines, applyProductScan, packProgress,
} from '../lib/packing';
import {
  Package, Camera, ScanBarcode, Volume2, VolumeX, CheckCircle2,
  XCircle, AlertTriangle, Hand, RotateCcw, Loader2, History,
} from 'lucide-react';

// Trang Đóng gói đơn hàng (/packing-orders) — thiết kế ưu tiên điện
// thoại: quét mã vận đơn (hoặc ID đơn Nhanh) -> quét barcode sản phẩm
// đủ số lượng -> tự chuyển đơn sang Đã đóng gói (40) trên Nhanh + ghi
// log người đóng. Quét bằng camera (liên tục, không đóng giữa chừng)
// hoặc máy quét mã vạch cắm máy tính (gõ vào ô + Enter).
// embedded=true khi nằm trong tab Đóng gói của giao diện điện thoại
// (/mobile): bỏ khung trang + thẻ tiêu đề (vỏ điện thoại đã có).
const CHANNEL_NAMES = { 1: 'Admin', 2: 'Website', 10: 'API', 20: 'Facebook', 21: 'Instagram', 41: 'Lazada', 42: 'Shopee', 43: 'Sendo', 45: 'Tiki', 48: 'TikTok', 49: 'Zalo OA' };

function escapeLike(q) {
  return q.replace(/[\\%_]/g, (c) => '\\' + c);
}
function fmtTimeVN(iso) {
  const d = new Date(new Date(iso).getTime() + 7 * 60 * 60 * 1000);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export default function PackingOrders({ embedded = false }) {
  const [scanMode, setScanMode] = useState('carrier'); // 'carrier' | 'nhanhId'
  const [input, setInput] = useState('');
  const [phase, setPhase] = useState('scanOrder'); // 'scanOrder' | 'packing'
  const [order, setOrder] = useState(null);
  const [lines, setLines] = useState([]);
  const [scanned, setScanned] = useState({});
  const [banner, setBanner] = useState(null); // {kind, text}
  const [busy, setBusy] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [history, setHistory] = useState([]);
  const [sessionOrders, setSessionOrders] = useState([]); // đơn trong phiên (đơn ghép > 1)
  const [manualOpen, setManualOpen] = useState(false);
  const [manualTicks, setManualTicks] = useState({});
  const [userName, setUserName] = useState('');
  const [productInput, setProductInput] = useState('');
  // Tra người đóng gói (chỉ bản máy tính).
  const [lookupInput, setLookupInput] = useState('');
  const [lookupResults, setLookupResults] = useState([]);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupMsg, setLookupMsg] = useState('');
  // Khóa đơn đang đóng + kiểm tra ngầm trạng thái Nhanh.
  const lockOrderIdsRef = useRef([]);
  const verifyRef = useRef({}); // { [orderId]: { status, done } }

  const inputRef = useRef(null);
  const productInputRef = useRef(null);
  const audioRef = useRef(null);
  const barcodeCacheRef = useRef(new Map());
  const chainRef = useRef(Promise.resolve());
  // Trạng thái mới nhất cho handler bất đồng bộ (camera quét liên tục).
  const stateRef = useRef({});
  stateRef.current = { phase, order, sessionOrders, lines, scanned, scanMode, busy, manualOpen };

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      const u = data?.user;
      if (u) setUserName(u.user_metadata?.full_name || (u.email || '').split('@')[0] || '');
    }).catch(() => {});
    focusInput();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function focusInput() {
    // Máy tính có máy quét: giữ focus ở ô nhập. Điện thoại thì không
    // (tránh bật bàn phím che màn hình).
    if (window.matchMedia && window.matchMedia('(pointer: fine)').matches) {
      setTimeout(() => {
        const target = stateRef.current.phase === 'packing' ? productInputRef.current : inputRef.current;
        target?.focus();
      }, 50);
    }
  }

  function playSound(type) {
    if (!soundOn) return;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!audioRef.current) audioRef.current = new AudioContext();
      const ctx = audioRef.current;
      if (ctx.state === 'suspended') ctx.resume();
      const tone = (freq, at, dur, wave = 'sine', slideTo = null) => {
        const osc = ctx.createOscillator(); const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.type = wave; osc.frequency.setValueAtTime(freq, ctx.currentTime + at);
        if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + at + dur);
        gain.gain.setValueAtTime(0.9, ctx.currentTime + at);
        gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + at + dur);
        osc.start(ctx.currentTime + at); osc.stop(ctx.currentTime + at + dur);
      };
      if (type === 'success') tone(1200, 0, 0.15);
      else if (type === 'warning') { tone(900, 0, 0.1, 'triangle'); tone(900, 0.15, 0.1, 'triangle'); }
      else if (type === 'error') tone(250, 0, 0.35, 'sawtooth', 100);
      else if (type === 'complete') { tone(880, 0, 0.14); tone(1174, 0.14, 0.14); tone(1568, 0.28, 0.22); }
    } catch (e) { /* trình duyệt chặn âm thanh — bỏ qua */ }
  }

  function showBanner(kind, text) {
    setBanner({ kind, text });
  }

  // Xếp hàng xử lý mã quét: camera bắn mã liên tục, xử lý tuần tự để
  // không chồng chéo tra cứu/đếm. Đang gửi đóng gói (busy) thì bỏ mã
  // đến (quét lại sau) để tránh mã sản phẩm bị hiểu thành mã đơn mới.
  function enqueueCode(rawCode) {
    const code = normalizeScannedCode(rawCode);
    if (!code) return;
    chainRef.current = chainRef.current.then(async () => {
      const st = stateRef.current;
      if (st.busy || st.manualOpen) return;
      try {
        if (st.phase === 'scanOrder') await handleOrderCode(code);
        else await handleProductBarcode(code);
      } catch (e) {
        console.error('Lỗi xử lý mã quét:', e);
        showBanner('error', 'Có lỗi khi xử lý mã quét: ' + (e.message || e));
        playSound('error');
      }
    });
  }

  async function handleOrderCode(code) {
    const st = stateRef.current;
    setBusy(true);
    try {
      const select = 'id, carrier_code, status, sale_channel, ecom_order_id, created_at, order_products (product_id, product_code, product_name, quantity)';
      // Tra mã vận đơn bằng eq (dùng index idx_orders_carrier_code,
      // mã trong DB đều viết hoa) thay vì ilike quét toàn bảng.
      // Không ra thì thử lại ilike một lần cho chắc.
      let data = null;
      if (st.scanMode === 'nhanhId') {
        const r = await supabase.from('orders').select(select).eq('id', code).order('created_at', { ascending: false }).limit(5);
        if (r.error) throw r.error;
        data = r.data;
      } else {
        const r = await supabase.from('orders').select(select).eq('carrier_code', code).order('created_at', { ascending: false }).limit(20);
        if (r.error) throw r.error;
        data = r.data;
        if (!data || data.length === 0) {
          const r2 = await supabase.from('orders').select(select).ilike('carrier_code', escapeLike(code)).order('created_at', { ascending: false }).limit(20);
          if (r2.error) throw r2.error;
          data = r2.data;
        }
      }
      if (!data || data.length === 0) {
        showBanner('error', st.scanMode === 'nhanhId'
          ? `Không tìm thấy đơn Nhanh ID ${code}. Kiểm tra lại mã hoặc đổi kiểu quét.`
          : `Không tìm thấy đơn với mã vận đơn ${code}. Đơn chưa đồng bộ, hoặc thử đổi sang quét ID đơn Nhanh.`);
        playSound('error');
        return;
      }
      if (st.scanMode !== 'nhanhId' && data.length > 1) {
        // Đơn ghép: cùng mã vận đơn, nhiều đơn. Chỉ đóng theo mã vận
        // đơn khi TẤT CẢ còn đóng được; một phần hủy/đã đóng/lỗi thì
        // báo trạng thái không hợp lệ, nhân viên báo quản lý và đóng
        // từng đơn theo ID Nhanh (Vinh chốt 12/12).
        const bad = data.filter((o) => classifyOrderStatus(o.status) !== 'packable');
        if (bad.length > 0) {
          const detail = data.map((o) => `ID ${o.id}: ${orderStatusName(o.status)}`).join(' · ');
          showBanner('error', `Mã vận đơn ${code} có ${data.length} đơn ghép nhưng trạng thái không hợp lệ (${detail}). Báo quản lý kiểm tra, hoặc đóng từng đơn theo ID Nhanh.`);
          playSound('error');
          return;
        }
        await startPacking(data);
        return;
      }
      await startPacking([data[0]]);
    } finally {
      setBusy(false);
      // Luồng Vinh chốt: quét mã vận đơn xong tự đóng camera để nhìn
      // danh sách sản phẩm; bấm nút quét sản phẩm mới mở camera tiếp.
      setCameraOpen(false);
      focusInput();
    }
  }

  async function acquireLock(orderId) {
    try {
      const { data, error } = await supabase.functions.invoke('nhanh-order-actions', {
        body: { action: 'packLock', orderId: String(orderId) },
      });
      if (error) return { ok: true }; // lỗi mạng: không chặn đóng gói, chốt vẫn kiểm tra lại
      if (data && data.success === false && data.code === 'locked') {
        return { ok: false, message: data.message };
      }
      return { ok: true };
    } catch (e) {
      return { ok: true };
    }
  }

  // Khóa tất cả đơn trong phiên (đơn ghép khóa từng đơn); một đơn bị
  // người khác khóa thì nhả các đơn đã khóa và báo.
  async function acquireLocks(orderIds) {
    const locked = [];
    for (const id of orderIds) {
      const r = await acquireLock(id);
      if (!r.ok) {
        for (const doneId of locked) {
          supabase.functions.invoke('nhanh-order-actions', {
            body: { action: 'packUnlock', orderId: doneId },
          }).catch(() => {});
        }
        return r;
      }
      locked.push(String(id));
    }
    lockOrderIdsRef.current = locked;
    return { ok: true };
  }

  function releaseLock() {
    const ids = lockOrderIdsRef.current;
    lockOrderIdsRef.current = [];
    for (const orderId of ids) {
      supabase.functions.invoke('nhanh-order-actions', {
        body: { action: 'packUnlock', orderId },
      }).catch(() => {});
    }
  }

  // Nhịp tim gia hạn khóa mỗi 30 giây khi đang đóng; rời trang thì nhả.
  useEffect(() => {
    if (phase !== 'packing' || sessionOrders.length === 0) return undefined;
    const id = setInterval(() => {
      for (const o of sessionOrders) acquireLock(o.id);
    }, 30000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, sessionOrders]);

  useEffect(() => () => { releaseLock(); }, []);

  async function startPacking(foundList) {
    const list = Array.isArray(foundList) ? foundList : [foundList];
    const first = list[0];
    const label = first.carrier_code || `ID ${first.id}`;
    if (list.length === 1) {
      const cls = classifyOrderStatus(first.status);
      if (cls === 'cancelled') {
        showBanner('error', `Đơn ${label} đã bị hủy (${orderStatusName(first.status)}). Không đóng gói.`);
        playSound('error');
        return;
      }
      if (cls === 'packed') {
        showBanner('warning', `Đơn ${label} đã đóng gói rồi — trạng thái hiện tại: ${orderStatusName(first.status)}.`);
        playSound('warning');
        return;
      }
      if (cls === 'error') {
        showBanner('error', `Đơn ${label} lỗi trạng thái: ${orderStatusName(first.status)} (${first.status}) — không đóng được, báo quản lý.`);
        playSound('error');
        return;
      }
    }
    const merged = mergeOrderLines(list.flatMap((o) => o.order_products || []));
    if (merged.length === 0) {
      showBanner('error', `Đơn ${label} không có sản phẩm nào trong hệ thống — báo quản lý kiểm tra.`);
      playSound('error');
      return;
    }
    // Khóa mọi đơn trong phiên: người khác đang đóng thì báo, không vào.
    const lock = await acquireLocks(list.map((o) => o.id));
    if (!lock.ok) {
      showBanner('error', lock.message || 'Đơn đang được người khác đóng gói. Vui lòng kiểm tra lại.');
      playSound('error');
      return;
    }
    // Kiểm tra ngầm trạng thái thật trên Nhanh từng đơn (không hiện
    // gì); đơn nào đã hủy thì chặn ở bước chốt.
    verifyRef.current = {};
    for (const o of list) {
      const oid = String(o.id);
      verifyRef.current[oid] = { status: null, done: false };
      supabase.functions.invoke('nhanh-order-actions', {
        body: { action: 'packVerify', orderId: oid },
      }).then(({ data }) => {
        if (verifyRef.current[oid]) {
          verifyRef.current[oid] = { status: data?.data?.status ?? null, done: true };
        }
      }).catch(() => {
        if (verifyRef.current[oid]) verifyRef.current[oid].done = true;
      });
    }
    setSessionOrders(list);
    setOrder(first);
    setLines(merged);
    setScanned({});
    setProductInput('');
    setPhase('packing');
    const totalQty = merged.reduce((s, l) => s + l.quantity, 0);
    showBanner('info', list.length > 1
      ? `Đơn ghép ${list.length} đơn (${list.map((o) => `ID ${o.id}`).join(' + ')}) cùng mã vận đơn ${label} — quét barcode sản phẩm: 0/${totalQty}.`
      : `Đơn ${label} (${orderStatusName(first.status)}) — quét barcode sản phẩm: 0/${totalQty}.`);
    playSound('success');
    focusInput();
  }

  async function handleProductBarcode(barcode) {
    const st = stateRef.current;
    if (!st.order) return;
    let hit = barcodeCacheRef.current.get(barcode);
    if (hit === undefined) {
      const { data, error } = await supabase
        .from('product_inventories')
        .select('product_id, product_name')
        .eq('product_code', barcode)
        .limit(2);
      if (error) throw error;
      hit = !data || data.length === 0 ? null
        : data.length > 1 ? 'ambiguous'
        : { productId: String(data[0].product_id), productName: data[0].product_name || '' };
      barcodeCacheRef.current.set(barcode, hit);
    }
    if (!hit) {
      showBanner('error', `Mã vạch ${barcode} không có trong hệ thống sản phẩm. Kiểm tra lại tem, hoặc dùng Đóng tay.`);
      playSound('error');
      return;
    }
    if (hit === 'ambiguous') {
      showBanner('error', `Mã vạch ${barcode} trùng nhiều sản phẩm trong hệ thống — báo quản lý, hoặc dùng Đóng tay.`);
      playSound('error');
      return;
    }
    const r = applyProductScan(st.lines, st.scanned, hit.productId);
    if (!r.ok) {
      showBanner('error', r.reason === 'over'
        ? `Sản phẩm ${hit.productName} đã đủ số lượng, quét thừa không tính.`
        : `Sản phẩm ${hit.productName} không có trong đơn này. Kiểm tra lại hàng.`);
      playSound('error');
      return;
    }
    setScanned(r.scanned);
    stateRef.current = { ...stateRef.current, scanned: r.scanned };
    const prog = packProgress(st.lines, r.scanned);
    if (r.complete) {
      await submitPack(false, r.scanned);
    } else {
      showBanner('success', `Đúng ${hit.productName} — đã quét ${prog.done}/${prog.needed}.`);
      playSound('success');
    }
  }

  async function submitPack(manual, scannedOverride) {
    const st = stateRef.current;
    const list = st.sessionOrders && st.sessionOrders.length > 0 ? st.sessionOrders : (st.order ? [st.order] : []);
    if (list.length === 0 || st.busy) return;
    const scanMap = scannedOverride || st.scanned;
    // Kiểm tra ngầm đã xong và Nhanh báo đơn nào trạng thái không đóng
    // được (hủy/đã đóng/lỗi) thì chặn chốt cả phiên tại đây.
    for (const ord of list) {
      const v = verifyRef.current[String(ord.id)];
      if (v?.done && v.status !== null && ![54, 55, 56, 57, 42].includes(Number(v.status))) {
        const label = ord.carrier_code || `ID ${ord.id}`;
        showBanner('error', [58, 63, 64].includes(Number(v.status))
          ? `Đơn ${label} (ID ${ord.id}) đã bị hủy trên Nhanh, không đóng gói. Báo quản lý kiểm tra, hoặc đóng từng đơn theo ID Nhanh.`
          : `Đơn ${label} (ID ${ord.id}) trạng thái trên Nhanh là ${orderStatusName(v.status)}, không đóng được. Báo quản lý kiểm tra, hoặc đóng từng đơn theo ID Nhanh.`);
        playSound('error');
        setCameraOpen(false);
        resetToScanOrder();
        focusInput();
        return;
      }
    }
    setBusy(true);
    try {
      // Phân bổ số đã quét gộp cho từng đơn trong phiên ghép.
      const pool = { ...scanMap };
      const results = [];
      for (const ord of list) {
        const ordLines = mergeOrderLines(ord.order_products || []);
        const items = ordLines.map((l) => {
          const alloc = Math.min(pool[l.productId] || 0, l.quantity);
          pool[l.productId] = (pool[l.productId] || 0) - alloc;
          return {
            productId: l.productId,
            productCode: l.productCode,
            productName: l.productName,
            quantity: l.quantity,
            scannedQuantity: manual ? l.quantity : alloc,
          };
        });
        let result = { ord, items, ok: false, message: '', code: null, data: null };
        try {
          const { data, error } = await supabase.functions.invoke('nhanh-order-actions', {
            body: { action: 'pack', orderId: String(ord.id), items, manual },
          });
          if (error) {
            let msg = error.message || 'Không gọi được máy chủ đóng gói.';
            try {
              const body = await error.context?.json?.();
              if (body?.message) msg = body.message;
            } catch (e) { /* giữ msg mặc định */ }
            result.message = msg;
          } else if (!data?.success) {
            result.message = data?.message || 'Đóng gói thất bại.';
            result.code = data?.code || null;
          } else {
            result.ok = true;
            result.data = data.data;
          }
        } catch (e) {
          result.message = e.message || String(e);
        }
        results.push(result);
      }
      const okList = results.filter((r) => r.ok);
      const failList = results.filter((r) => !r.ok);
      if (okList.length > 0) {
        setHistory((prev) => [
          ...okList.map((r) => ({
            orderId: String(r.ord.id),
            label: r.ord.carrier_code || `ID ${r.ord.id}`,
            at: new Date().toISOString(),
            manual,
            qty: r.items.reduce((s, i) => s + i.quantity, 0),
          })),
          ...prev,
        ].slice(0, 30));
      }
      if (failList.length === 0) {
        const label = list[0].carrier_code || `ID ${list[0].id}`;
        const warn = okList.map((r) => r.data?.logWarning).filter(Boolean)[0];
        showBanner('success', list.length > 1
          ? `Đã đóng gói đơn ghép ${list.length} đơn (${list.map((o) => `ID ${o.id}`).join(' + ')}) mã vận đơn ${label}${manual ? ' (đóng tay)' : ''}.${warn ? ` Lưu ý: ${warn}` : ''}`
          : `Đã đóng gói đơn ${label}${manual ? ' (đóng tay)' : ''}.${okList[0]?.data?.alreadyLogged ? ' (log giữ người đóng đầu tiên)' : ''}${warn ? ` Lưu ý: ${warn}` : ''}`);
        playSound('complete');
        resetToScanOrder();
        return;
      }
      // Một phần lỗi: giữ phiên với các đơn lỗi để thử lại/đóng tay,
      // trừ trường hợp hủy/đã đóng/khóa thì thoát phiên.
      const hardFail = failList.some((r) => ['cancelled', 'packed', 'locked'].includes(r.code));
      showBanner('error', failList.map((r) => `ID ${r.ord.id}: ${r.message}`).join(' ')
        + (okList.length > 0 ? ` (${okList.length} đơn đã đóng xong)` : ''));
      playSound('error');
      if (hardFail) {
        resetToScanOrder();
        return;
      }
      const failOrders = failList.map((r) => r.ord);
      lockOrderIdsRef.current = failOrders.map((o) => String(o.id));
      setSessionOrders(failOrders);
      setOrder(failOrders[0]);
      const failLines = mergeOrderLines(failOrders.flatMap((o) => o.order_products || []));
      setLines(failLines);
      const capped = {};
      for (const l of failLines) capped[l.productId] = Math.min(scanMap[l.productId] || 0, l.quantity);
      setScanned(capped);
    } catch (e) {
      showBanner('error', 'Đóng gói thất bại: ' + (e.message || e));
      playSound('error');
    } finally {
      setBusy(false);
      setCameraOpen(false);
      focusInput();
    }
  }

  function resetToScanOrder() {
    releaseLock();
    verifyRef.current = {};
    setPhase('scanOrder');
    setOrder(null);
    setSessionOrders([]);
    setLines([]);
    setScanned({});
    setManualOpen(false);
    setInput('');
    setProductInput('');
  }

  async function handleLookupPacker(e) {
    e.preventDefault();
    const q = lookupInput.trim();
    if (!q || lookupBusy) return;
    setLookupBusy(true);
    setLookupMsg('');
    setLookupResults([]);
    try {
      const cols = 'order_id, carrier_code, packed_by_email, packed_by_name, items, manual, packed_at';
      let { data } = await supabase.from('packing_logs').select(cols).eq('order_id', q).limit(1);
      if (!data || data.length === 0) {
        ({ data } = await supabase.from('packing_logs').select(cols).eq('carrier_code', q).order('packed_at', { ascending: false }).limit(10));
      }
      if (data && data.length > 0) {
        setLookupResults(data.map((row) => ({ source: 'log', ...row })));
        return;
      }
      // Đơn đóng trước khi có log: xem tên người đóng lưu trên đơn.
      let ord = null;
      let r = await supabase.from('orders').select('id, carrier_code, status, packed_at, packed_by_name').eq('id', q).limit(1);
      ord = r.data?.[0] || null;
      if (!ord) {
        r = await supabase.from('orders').select('id, carrier_code, status, packed_at, packed_by_name').eq('carrier_code', q).order('created_at', { ascending: false }).limit(1);
        ord = r.data?.[0] || null;
      }
      if (ord && (ord.packed_by_name || ord.packed_at)) {
        setLookupResults([{
          source: 'order', order_id: ord.id, carrier_code: ord.carrier_code,
          packed_by_name: ord.packed_by_name, packed_by_email: null,
          packed_at: ord.packed_at, manual: null, items: [],
        }]);
      } else if (ord) {
        setLookupMsg(`Đơn ${ord.carrier_code || ord.id} chưa có dữ liệu người đóng (trạng thái: ${orderStatusName(ord.status)}).`);
      } else {
        setLookupMsg(`Không tìm thấy đơn với mã ${q}.`);
      }
    } catch (err) {
      setLookupMsg('Lỗi tra cứu: ' + (err.message || err));
    } finally {
      setLookupBusy(false);
    }
  }

  function openManual() {
    const ticks = {};
    for (const l of lines) ticks[l.productId] = (scanned[l.productId] || 0) >= l.quantity;
    setManualTicks(ticks);
    setManualOpen(true);
  }
  const manualAllTicked = lines.length > 0 && lines.every((l) => manualTicks[l.productId]);

  const prog = packProgress(lines, scanned);
  const bannerStyle = {
    success: 'bg-emerald-50 border-emerald-300 text-emerald-900',
    error: 'bg-red-50 border-red-300 text-red-900',
    warning: 'bg-amber-50 border-amber-300 text-amber-900',
    info: 'bg-sky-50 border-sky-300 text-sky-900',
  };
  const BannerIcon = banner?.kind === 'success' ? CheckCircle2
    : banner?.kind === 'warning' ? AlertTriangle
    : banner?.kind === 'error' ? XCircle : Package;

  return (
    <div className={embedded ? '' : 'p-4 sm:p-6'}>
      <div className={embedded ? 'space-y-4' : 'max-w-2xl mx-auto space-y-4'}>
        {embedded ? (
          <div className="flex items-center justify-between gap-3 px-1">
            <p className="text-sm text-slate-600">
              Đóng gói đơn hàng{userName ? <> · Người đóng: <strong className="text-slate-900">{userName}</strong></> : null}
            </p>
            <button
              type="button"
              onClick={() => setSoundOn(!soundOn)}
              className="p-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 cursor-pointer shrink-0"
              aria-label={soundOn ? 'Tắt tiếng' : 'Bật tiếng'}
            >
              {soundOn ? <Volume2 size={20} /> : <VolumeX size={20} />}
            </button>
          </div>
        ) : (
        <div className="rounded-2xl px-5 py-5 bg-slate-900 border border-slate-900 shadow-md flex items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">Đóng gói đơn hàng</h1>
            <p className="text-sm text-slate-300 mt-1">
              Quét mã vận đơn, quét đủ barcode sản phẩm, đơn tự chuyển Đã đóng gói trên Nhanh.
              {userName ? <> Người đóng: <strong className="text-white">{userName}</strong>.</> : null}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSoundOn(!soundOn)}
            className="p-2.5 rounded-xl bg-white/10 hover:bg-white/20 text-white cursor-pointer shrink-0"
            aria-label={soundOn ? 'Tắt tiếng' : 'Bật tiếng'}
          >
            {soundOn ? <Volume2 size={20} /> : <VolumeX size={20} />}
          </button>
        </div>
        )}

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 space-y-3">
          {/* Ô chọn kiểu quét ở trên; bên dưới ô nhập dài + nút biểu
              tượng quét barcode cạnh ô (Vinh chốt 12/12). */}
          <select
            value={scanMode}
            onChange={(e) => setScanMode(e.target.value)}
            disabled={phase === 'packing'}
            className="w-full text-base font-bold border border-slate-300 rounded-xl px-3 py-3 bg-white disabled:opacity-50"
            aria-label="Kiểu quét"
          >
            <option value="carrier">Mã vận đơn</option>
            <option value="nhanhId">ID đơn Nhanh</option>
          </select>
          <form
            onSubmit={(e) => { e.preventDefault(); if (phase === 'scanOrder') { enqueueCode(input); setInput(''); } }}
            className="flex gap-2"
          >
            <input
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={phase === 'packing'}
              placeholder={scanMode === 'nhanhId' ? 'Nhập ID đơn Nhanh...' : 'Nhập mã vận đơn...'}
              className="flex-1 min-w-0 text-lg font-medium border-2 border-slate-300 rounded-xl px-4 py-3.5 outline-none focus:border-emerald-600 disabled:bg-slate-50 disabled:text-slate-400"
              autoComplete="off"
              autoCapitalize="characters"
            />
            <button
              type="button"
              onClick={() => setCameraOpen(true)}
              disabled={phase === 'packing'}
              className="shrink-0 w-14 flex items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-md disabled:opacity-40 cursor-pointer"
              aria-label="Quét mã vận đơn bằng camera"
            >
              <ScanBarcode size={26} />
            </button>
          </form>
          {/* Ô barcode sản phẩm + nút biểu tượng quét cạnh ô (khi đang đóng) */}
          {phase === 'packing' && (
            <form
              onSubmit={(e) => { e.preventDefault(); enqueueCode(productInput); setProductInput(''); }}
              className="flex gap-2"
            >
              <input
                ref={productInputRef}
                value={productInput}
                onChange={(e) => setProductInput(e.target.value)}
                placeholder="Barcode sản phẩm..."
                className="flex-1 min-w-0 text-lg font-medium border-2 border-emerald-300 rounded-xl px-4 py-3.5 outline-none focus:border-emerald-600"
                autoComplete="off"
                autoCapitalize="characters"
              />
              <button
                type="button"
                onClick={() => setCameraOpen(true)}
                disabled={busy}
                className="shrink-0 w-14 flex items-center justify-center bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-md disabled:opacity-50 cursor-pointer"
                aria-label="Quét barcode sản phẩm bằng camera"
              >
                <ScanBarcode size={26} />
              </button>
            </form>
          )}
          <p className="text-xs text-slate-500">
            {phase === 'packing'
              ? 'Đang đóng gói: quét barcode trên tem từng sản phẩm, đủ số lượng là tự chốt.'
              : 'Quét mã vận đơn trên tem, hoặc đổi kiểu quét sang ID đơn Nhanh nếu quét không ra.'}
          </p>
        </div>

        {banner && (
          <div className={`flex items-start gap-3 rounded-2xl border-2 px-4 py-3.5 font-bold ${bannerStyle[banner.kind]}`}>
            <BannerIcon size={22} className="shrink-0 mt-0.5" />
            <p className="text-base leading-snug">{banner.text}</p>
          </div>
        )}

        {phase === 'packing' && order && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="font-mono font-bold text-lg text-slate-900">{order.carrier_code || `ID ${order.id}`}</p>
              {sessionOrders.length > 1
                ? <span className="text-xs font-bold bg-violet-100 text-violet-800 border border-violet-200 rounded-full px-2.5 py-1">Đơn ghép {sessionOrders.length} đơn</span>
                : <span className="text-xs font-bold bg-sky-100 text-sky-800 border border-sky-200 rounded-full px-2.5 py-1">{orderStatusName(order.status)}</span>}
              <span className="text-sm text-slate-500">
                {sessionOrders.length > 1
                  ? sessionOrders.map((o) => `ID ${o.id}${o.ecom_order_id ? ` · Mã sàn ${o.ecom_order_id}` : ''}`).join('  |  ')
                  : <>ID {order.id} · {CHANNEL_NAMES[String(order.sale_channel)] || 'Kênh ' + order.sale_channel}{order.ecom_order_id ? ` · Mã sàn ${order.ecom_order_id}` : ''}</>}
              </span>
            </div>
            <div>
              <div className="flex justify-between text-sm font-bold text-slate-700 mb-1">
                <span>Tiến độ quét</span>
                <span>{prog.done}/{prog.needed} sản phẩm</span>
              </div>
              <div className="h-3 bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all"
                  style={{ width: prog.needed ? `${Math.round((prog.done / prog.needed) * 100)}%` : '0%' }}
                />
              </div>
            </div>
            <ul className="divide-y divide-slate-100">
              {lines.map((l) => {
                const done = scanned[l.productId] || 0;
                const full = done >= l.quantity;
                return (
                  <li key={l.productId} className={`py-3 flex items-center gap-3 ${full ? 'opacity-70' : ''}`}>
                    {full
                      ? <CheckCircle2 size={24} className="text-emerald-600 shrink-0" />
                      : <Package size={24} className="text-slate-400 shrink-0" />}
                    <div className="flex-1 min-w-0">
                      <p className="font-bold text-slate-900 leading-snug">{l.productName || l.productCode}</p>
                      <p className="text-xs text-slate-500 font-mono">{l.productCode}</p>
                    </div>
                    <p className={`text-2xl font-black tabular-nums ${full ? 'text-emerald-600' : 'text-slate-900'}`}>
                      {done}<span className="text-slate-400 text-lg">/{l.quantity}</span>
                    </p>
                  </li>
                );
              })}
            </ul>
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={openManual}
                disabled={busy}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-3.5 bg-amber-500 hover:bg-amber-600 text-white font-bold rounded-xl disabled:opacity-50 cursor-pointer"
              >
                <Hand size={18} /> Đóng tay
              </button>
              <button
                type="button"
                onClick={() => { resetToScanOrder(); showBanner('info', 'Đã bỏ đơn đang đóng, quét mã vận đơn tiếp theo.'); focusInput(); }}
                disabled={busy}
                className="flex-1 flex items-center justify-center gap-2 px-4 py-3.5 bg-white border-2 border-slate-300 hover:bg-slate-50 text-slate-700 font-bold rounded-xl disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw size={18} /> Bỏ đơn này
              </button>
            </div>
          </div>
        )}

        {!embedded && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 space-y-3">
            <p className="font-bold text-slate-900 flex items-center gap-2"><History size={18} /> Tra người đóng gói</p>
            <form onSubmit={handleLookupPacker} className="flex gap-2">
              <input
                value={lookupInput}
                onChange={(e) => setLookupInput(e.target.value)}
                placeholder="Nhập ID đơn Nhanh hoặc mã vận đơn..."
                className="flex-1 min-w-0 text-base font-medium border-2 border-slate-300 rounded-xl px-3 py-3 outline-none focus:border-emerald-600"
                autoComplete="off"
                autoCapitalize="characters"
              />
              <button
                type="submit"
                disabled={lookupBusy || !lookupInput.trim()}
                className="shrink-0 px-5 py-3 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl disabled:opacity-50 cursor-pointer flex items-center gap-2"
              >
                {lookupBusy ? <Loader2 size={18} className="animate-spin" /> : 'Tra'}
              </button>
            </form>
            {lookupMsg && <p className="text-sm font-medium text-slate-700">{lookupMsg}</p>}
            {lookupResults.map((lookupResult) => (
              <div key={lookupResult.order_id} className="border border-emerald-200 bg-emerald-50 rounded-2xl px-4 py-3 space-y-1.5">
                <p className="font-mono font-bold text-slate-900">{lookupResult.carrier_code || `ID ${lookupResult.order_id}`}<span className="text-sm text-slate-500 font-sans font-medium"> · ID {lookupResult.order_id}</span></p>
                <p className="text-sm text-slate-800">Người đóng: <strong>{lookupResult.packed_by_name || '—'}</strong>{lookupResult.packed_by_email ? <span className="text-slate-500"> ({lookupResult.packed_by_email})</span> : null}</p>
                <p className="text-sm text-slate-800">Ngày giờ đóng: <strong>{lookupResult.packed_at ? new Date(lookupResult.packed_at).toLocaleString('vi-VN') : '—'}</strong>
                  {lookupResult.manual === true && <span className="ml-2 text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 rounded-full px-2 py-0.5">Đóng tay</span>}
                  {lookupResult.manual === false && <span className="ml-2 text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-full px-2 py-0.5">Quét barcode</span>}
                </p>
                {Array.isArray(lookupResult.items) && lookupResult.items.length > 0 && (
                  <ul className="text-sm text-slate-700 pt-1 space-y-0.5">
                    {lookupResult.items.map((it, i) => (
                      <li key={i} className="flex justify-between gap-2"><span className="truncate">{it.productName || it.productCode}</span><span className="font-bold shrink-0">x{it.quantity}</span></li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}

        {history.length > 0 && (
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4">
            <p className="font-bold text-slate-900 flex items-center gap-2 mb-2"><History size={18} /> Đã đóng trong phiên này ({history.length})</p>
            <ul className="divide-y divide-slate-100">
              {history.map((h, i) => (
                <li key={`${h.orderId}-${i}`} className="py-2 flex items-center gap-3 text-sm">
                  <CheckCircle2 size={18} className="text-emerald-600 shrink-0" />
                  <span className="font-mono font-bold flex-1 truncate">{h.label}</span>
                  {h.manual && <span className="text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 rounded-full px-2 py-0.5">Đóng tay</span>}
                  <span className="text-slate-500">{h.qty} SP · {fmtTimeVN(h.at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Popup đóng tay: tick từng sản phẩm để xác nhận đã cho vào hộp */}
      {manualOpen && order && (
        <div className="fixed inset-0 z-[60] bg-slate-900/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setManualOpen(false)}>
          <div className="bg-white w-full max-w-lg rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="p-5 space-y-4">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Đóng tay {sessionOrders.length > 1 ? `đơn ghép ${sessionOrders.length} đơn ` : 'đơn '}{order.carrier_code || `ID ${order.id}`}</h2>
                <p className="text-sm text-slate-500 mt-1">Dùng khi thiếu sản phẩm, tem hỏng hoặc quét không ra. Tick xác nhận từng sản phẩm đã cho vào hộp, log sẽ ghi rõ là đóng tay.</p>
              </div>
              <ul className="space-y-2">
                {lines.map((l) => {
                  const done = scanned[l.productId] || 0;
                  const ticked = !!manualTicks[l.productId];
                  return (
                    <li key={l.productId}>
                      <label className={`flex items-center gap-3 border-2 rounded-2xl px-4 py-3.5 cursor-pointer ${ticked ? 'border-emerald-500 bg-emerald-50' : 'border-slate-200'}`}>
                        <input
                          type="checkbox"
                          checked={ticked}
                          onChange={(e) => setManualTicks((prev) => ({ ...prev, [l.productId]: e.target.checked }))}
                          className="w-6 h-6 accent-emerald-600 shrink-0"
                        />
                        <span className="flex-1 min-w-0">
                          <span className="block font-bold text-slate-900 leading-snug">{l.productName || l.productCode}</span>
                          <span className="block text-xs text-slate-500">Đã quét {done}/{l.quantity}</span>
                        </span>
                        <span className="text-xl font-black tabular-nums text-slate-900">x{l.quantity}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setManualOpen(false)}
                  disabled={busy}
                  className="flex-1 px-4 py-3.5 bg-white border-2 border-slate-300 hover:bg-slate-50 text-slate-700 font-bold rounded-xl disabled:opacity-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="button"
                  onClick={async () => { await submitPack(true); }}
                  disabled={busy || !manualAllTicked}
                  className="flex-[2] px-4 py-3.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl disabled:opacity-50 cursor-pointer flex items-center justify-center gap-2"
                >
                  {busy ? <Loader2 size={18} className="animate-spin" /> : <CheckCircle2 size={18} />}
                  Xác nhận đóng gói
                </button>
              </div>
              {!manualAllTicked && <p className="text-xs text-slate-500 text-center">Tick đủ tất cả sản phẩm mới xác nhận được.</p>}
            </div>
          </div>
        </div>
      )}

      <CameraScanner
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCode={enqueueCode}
        feedback={banner}
        title={phase === 'packing' ? 'Quét barcode sản phẩm' : scanMode === 'nhanhId' ? 'Quét ID đơn Nhanh' : 'Quét mã vận đơn'}
        hint={phase === 'packing' && order ? `Đơn ${order.carrier_code || order.id} · đã quét ${prog.done}/${prog.needed}` : 'Đưa mã vạch vào khung xanh'}
      />
    </div>
  );
}
