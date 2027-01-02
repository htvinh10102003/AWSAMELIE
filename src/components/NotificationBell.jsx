import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, CheckCheck, Printer, Send, Trash2, X } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { supabase, SUPABASE_URL, SUPABASE_ANON_KEY } from '../lib/supabase';
import { getUserRole, isOwnerUser } from '../lib/roles';
import { appAlert, appConfirm, appToast } from './AppDialog';
import {
  BARCODE_LABEL_QUEUE_EVENT,
  BARCODE_LABEL_QUEUE_KEY,
  USER_NOTIFICATION_EVENT,
  normalizeBarcodeLabelQueue,
  readBarcodeLabelQueue,
  writeBarcodeLabelQueue,
} from '../lib/barcodeLabelQueue';
import { openProductBarcodeLabelsPrint } from '../lib/productBarcodePrint';

// Chuong thong bao canh ten nguoi dung / cai dat / dang xuat o chan
// sidebar (variant='sidebar', Layout truyen vi tri panel theo le trai/
// phai/tren + sidebar mo/thu). Tren /mobile chuong nam trong header
// (variant='mobile-header') de khong che bottom nav/Cai dat. Thong bao rieng tung thanh
// vien (bang user_notifications, RLS chi nguoi nhan doc) + hang cho tem
// barcode 3 tem/hang treo trong chuong; panel tem tu thu xuong sau vai
// giay, badge van giu so thong bao chua doc + so tem dang cho.
export default function NotificationBell({ variant = 'sidebar', panelClassName = '', buttonClassName = '' }) {
  const location = useLocation();
  const isSidebar = variant === 'sidebar';
  const isMobileHeader = variant === 'mobile-header';
  // Moi shell chi mount mot chuong: desktop o sidebar, mobile o header.
  // Chi ban dang hien thi moi duoc chay effect: hai ban cung dang ky
  // mot kenh realtime trung ten se nem loi "cannot add postgres_changes
  // callbacks after subscribe()" va lam sap ca trang (31/12/2026).
  const isActiveBell = isSidebar || (isMobileHeader && location.pathname === '/mobile');
  const [user, setUser] = useState(null);
  const [open, setOpen] = useState(false);
  const [queuePreviewOpen, setQueuePreviewOpen] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [queue, setQueue] = useState(() => readBarcodeLabelQueue());
  const [members, setMembers] = useState([]);
  const [compose, setCompose] = useState({ userId: '', title: '', body: '' });
  const [sending, setSending] = useState(false);
  const panelRef = useRef(null);
  const queuePreviewTimerRef = useRef(null);
  const queuePreviewPausedRef = useRef(false);
  const queueIdsRef = useRef(null);
  const userRef = useRef(null);
  useEffect(() => { userRef.current = user; }, [user]);

  const canSend = !!user && (isOwnerUser(user) || ['manager', 'admin', 'super_admin', 'owner'].includes(getUserRole(user)));
  const unread = useMemo(() => notifications.filter((n) => !n.read_at).length, [notifications]);
  const badge = unread + queue.length;

  const clearQueuePreviewTimer = useCallback(() => {
    if (queuePreviewTimerRef.current) window.clearTimeout(queuePreviewTimerRef.current);
    queuePreviewTimerRef.current = null;
  }, []);
  const scheduleQueuePreviewHide = useCallback(() => {
    clearQueuePreviewTimer();
    if (queuePreviewPausedRef.current) return;
    queuePreviewTimerRef.current = window.setTimeout(() => {
      queuePreviewTimerRef.current = null;
      setQueuePreviewOpen(false);
    }, 4500);
  }, [clearQueuePreviewTimer]);
  const showQueuePreview = useCallback(() => {
    setQueuePreviewOpen(true);
    scheduleQueuePreviewHide();
  }, [scheduleQueuePreviewHide]);

  const loadNotifications = useCallback(async (me) => {
    if (!me) { setNotifications([]); return; }
    const { data, error } = await supabase
      .from('user_notifications')
      .select('id, title, body, kind, created_by_email, read_at, created_at')
      .eq('user_id', me.id)
      .order('created_at', { ascending: false })
      .limit(50);
    if (!error && Array.isArray(data)) setNotifications(data);
  }, []);

  useEffect(() => {
    let alive = true;
    supabase.auth.getUser().then(({ data }) => {
      if (!alive) return;
      setUser(data?.user || null);
      loadNotifications(data?.user || null);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => {
      const next = session?.user || null;
      setUser(next);
      loadNotifications(next);
      if (!next) setOpen(false);
    });
    return () => { alive = false; sub?.subscription?.unsubscribe?.(); };
  }, [loadNotifications]);

  // Realtime: thong bao moi gui cho minh hien ngay, khong can tai lai trang.
  useEffect(() => {
    if (!isActiveBell || !user?.id) return undefined;
    const channel = supabase
      .channel(`user-notifications-${variant}-${user.id}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'user_notifications', filter: `user_id=eq.${user.id}`,
      }, () => loadNotifications(userRef.current))
      .subscribe();
    const poll = setInterval(() => loadNotifications(userRef.current), 60000);
    return () => { supabase.removeChannel(channel); clearInterval(poll); };
  }, [isActiveBell, variant, user?.id, loadNotifications]);

  // Hang cho tem: dong bo cung tab (CustomEvent) + tab khac (storage).
  // Them tem thi panel tem hien thoang tren chuong roi tu thu xuong sau
  // vai giay; badge van giu so tem, bam chuong mo lai panel day du.
  useEffect(() => {
    if (!isActiveBell) return undefined;
    const applyQueue = (value) => {
      const next = normalizeBarcodeLabelQueue(value);
      const previousIds = queueIdsRef.current;
      const nextIds = new Set(next.map((item) => item.id));
      queueIdsRef.current = nextIds;
      setQueue(next);
      if (!next.length) {
        clearQueuePreviewTimer();
        setQueuePreviewOpen(false);
        return;
      }
      const hasNewLabel = previousIds === null || next.some((item) => !previousIds.has(item.id));
      if (hasNewLabel) showQueuePreview();
    };
    applyQueue(readBarcodeLabelQueue());
    const onQueue = (event) => applyQueue(event.detail);
    const onStorage = (event) => {
      if (event.key !== BARCODE_LABEL_QUEUE_KEY) return;
      try { applyQueue(JSON.parse(event.newValue || '[]')); } catch { /* bo qua */ }
    };
    window.addEventListener(BARCODE_LABEL_QUEUE_EVENT, onQueue);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(BARCODE_LABEL_QUEUE_EVENT, onQueue);
      window.removeEventListener('storage', onStorage);
      clearQueuePreviewTimer();
    };
  }, [isActiveBell, clearQueuePreviewTimer, showQueuePreview]);

  // Thong bao he thong cho chinh minh (vd du 3 tem barcode): ghi vao
  // bang de con nam trong chuong, loi ghi thi van hien tam tren may nay.
  useEffect(() => {
    if (!isActiveBell) return undefined;
    const onNotify = async (event) => {
      const detail = event.detail || {};
      const me = userRef.current;
      if (!me || !detail.title) return;
      const temp = {
        id: `local-${Date.now()}`,
        title: detail.title,
        body: detail.body || '',
        kind: detail.kind || 'info',
        created_by_email: me.email || null,
        read_at: null,
        created_at: new Date().toISOString(),
      };
      setNotifications((prev) => [temp, ...prev].slice(0, 50));
      const { data, error } = await supabase.from('user_notifications').insert({
        user_id: me.id,
        target_email: me.email || null,
        title: temp.title,
        body: temp.body,
        kind: temp.kind,
        created_by: me.id,
        created_by_email: me.email || null,
      }).select('id, title, body, kind, created_by_email, read_at, created_at').single();
      if (!error && data) {
        setNotifications((prev) => [data, ...prev.filter((n) => n.id !== temp.id && n.id !== data.id)].slice(0, 50));
      }
    };
    window.addEventListener(USER_NOTIFICATION_EVENT, onNotify);
    return () => window.removeEventListener(USER_NOTIFICATION_EVENT, onNotify);
  }, [isActiveBell]);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (panelRef.current && !panelRef.current.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // Danh sach thanh vien de gui thong bao tung nguoi (chi quan tri).
  useEffect(() => {
    if (!open || !canSend || members.length) return;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const res = await fetch(`${SUPABASE_URL}/functions/v1/manage-users`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${session?.access_token}`,
            apikey: SUPABASE_ANON_KEY,
          },
          body: JSON.stringify({ action: 'list' }),
        });
        const data = await res.json();
        if (res.ok && Array.isArray(data.users)) {
          setMembers(data.users.filter((u) => u.email).map((u) => ({
            id: u.id,
            email: u.email,
            name: u.user_metadata?.full_name || u.user_metadata?.name || u.email,
          })));
        }
      } catch { /* khong tai duoc danh sach thi an form gui */ }
    })();
  }, [open, canSend, members.length]);

  if (!user) return null;
  if (['/login', '/tra-cuu-cuoc'].includes(location.pathname)) return null;
  // Desktop chuong nam trong sidebar, mobile nam trong header; khong
  // render ban noi de tranh che bottom nav va tranh 2 chuong cung luc.
  if (!isActiveBell) return null;

  const markAllRead = async () => {
    const ids = notifications.filter((n) => !n.read_at && !String(n.id).startsWith('local-')).map((n) => n.id);
    setNotifications((prev) => prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() })));
    if (ids.length) {
      await supabase.from('user_notifications')
        .update({ read_at: new Date().toISOString() })
        .in('id', ids)
        .eq('user_id', user.id);
    }
  };

  const printQueueNow = () => {
    if (!queue.length) return;
    const result = openProductBarcodeLabelsPrint(queue);
    if (!result.ok) { appAlert(result.error); return; }
    writeBarcodeLabelQueue([]);
    appToast(`Đang mở in ${result.copies} tem barcode`, 'success');
  };

  const sendToMember = async () => {
    const target = members.find((m) => m.id === compose.userId);
    if (!target || !compose.title.trim()) { appAlert('Chọn thành viên và nhập tiêu đề thông báo.'); return; }
    setSending(true);
    const { error } = await supabase.from('user_notifications').insert({
      user_id: target.id,
      target_email: target.email,
      title: compose.title.trim(),
      body: compose.body.trim(),
      kind: 'message',
      created_by: user.id,
      created_by_email: user.email || null,
    });
    setSending(false);
    if (error) { appAlert(`Không gửi được thông báo: ${error.message}`); return; }
    setCompose({ userId: '', title: '', body: '' });
    appToast(`Đã gửi thông báo cho ${target.name}`, 'success');
    if (target.id === user.id) loadNotifications(user);
  };

  const fmtTime = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };

  // Mobile: neo panel theo màn hình (cách 2 mép 8px, dưới header),
  // không neo vào nút chuông vì chuông nằm trước nút làm mới nên
  // panel 92vw bị đẩy tràn trái, bị cắt mất.
  const panelPositionClass = isSidebar
    ? panelClassName
    : 'fixed left-2 right-2 top-[calc(64px+env(safe-area-inset-top))] mx-auto';
  const panelWidthClass = isSidebar ? 'w-[min(92vw,360px)]' : 'w-auto max-w-[360px]';
  const queueCard = queue.length > 0 ? (
          <div className="px-4 py-3 border-b border-slate-100 bg-amber-50/60">
            <div className="flex items-center gap-2">
              <Printer size={16} className="text-slate-900" />
              <span className="font-extrabold text-slate-900 text-sm">Tem barcode đang chờ</span>
              <span className="ml-auto text-xs font-extrabold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">{queue.length}/3 tem</span>
            </div>
            <div className="flex gap-1.5 mt-2" aria-hidden="true">
              {[0, 1, 2].map((slot) => (
                <span key={slot} className={`h-2 flex-1 rounded-full ${slot < Math.min(3, queue.length) ? 'bg-emerald-500' : 'bg-slate-200'}`} />
              ))}
            </div>
            <div className="space-y-1 mt-2 max-h-32 overflow-y-auto">
              {queue.map((item) => (
                <div key={item.id} className="flex items-center gap-2 text-xs bg-white border border-slate-100 rounded-lg px-2 py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-bold text-slate-800 truncate">{item.name || 'Sản phẩm'}</span>
                    <span className="block font-mono text-slate-500">{item.code}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`Bỏ tem ${item.name || item.code} khỏi hàng chờ`}
                    onClick={() => writeBarcodeLabelQueue(queue.filter((entry) => entry.id !== item.id))}
                    className="p-1 rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600 shrink-0"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
            <p className="text-xs font-semibold text-slate-500 mt-2">Đủ 3 tem tự mở in và báo vào chuông. Chưa đủ vẫn in ngay được.</p>
            <div className="flex gap-2 mt-2">
              <button type="button" onClick={printQueueNow} className="flex-1 py-2.5 rounded-xl bg-slate-900 text-white text-sm font-extrabold flex items-center justify-center gap-1.5">
                <Printer size={16} /> In ngay ({queue.length} tem)
              </button>
              <button
                type="button"
                onClick={async () => { if (await appConfirm(`Xóa ${queue.length} tem đang chờ?`)) writeBarcodeLabelQueue([]); }}
                className="px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-extrabold text-slate-600 flex items-center gap-1"
              >
                <Trash2 size={15} /> Xóa hết
              </button>
            </div>
          </div>
  ) : null;

  return (
    <div ref={panelRef} className='no-print relative shrink-0 font-sans text-slate-900'>
      {!open && queue.length > 0 && (
        <div
          aria-hidden={!queuePreviewOpen}
          onMouseEnter={() => { queuePreviewPausedRef.current = true; clearQueuePreviewTimer(); }}
          onMouseLeave={() => { queuePreviewPausedRef.current = false; if (queuePreviewOpen) scheduleQueuePreviewHide(); }}
          onFocus={() => { queuePreviewPausedRef.current = true; clearQueuePreviewTimer(); }}
          onBlur={() => { queuePreviewPausedRef.current = false; if (queuePreviewOpen) scheduleQueuePreviewHide(); }}
          className={`${panelPositionClass} z-[1200] ${panelWidthClass} overflow-hidden rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl transition-all duration-300 ${queuePreviewOpen ? 'opacity-100 translate-y-0 scale-100 pointer-events-auto' : `opacity-0 ${isMobileHeader ? '-translate-y-2' : 'translate-y-3'} scale-95 pointer-events-none`}`}
        >
          {queueCard}
        </div>
      )}

      {open && (
        <div className={`${panelPositionClass} z-[1200] ${panelWidthClass} max-h-[min(78dvh,640px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl`}>
          <div className="sticky top-0 bg-white border-b border-slate-100 px-4 py-3 flex items-center gap-2 z-10">
            <Bell size={18} className="text-slate-900" />
            <span className="font-extrabold text-slate-900">Thông báo</span>
            {unread > 0 && <span className="text-xs font-extrabold px-2 py-0.5 rounded-full bg-red-100 text-red-700">{unread} chưa đọc</span>}
            <button type="button" onClick={markAllRead} className="ml-auto text-xs font-bold text-slate-500 hover:text-slate-900 flex items-center gap-1">
              <CheckCheck size={14} /> Đọc hết
            </button>
            <button type="button" aria-label="Đóng thông báo" onClick={() => setOpen(false)} className="p-1 rounded-lg hover:bg-slate-100 text-slate-500">
              <X size={16} />
            </button>
          </div>

          {queueCard}

          <div className="divide-y divide-slate-100">
            {notifications.length === 0 && (
              <p className="px-4 py-6 text-sm font-semibold text-slate-400 text-center">Chưa có thông báo nào.</p>
            )}
            {notifications.map((n) => (
              <div key={n.id} className={`px-4 py-3 ${n.read_at ? '' : 'bg-blue-50/60'}`}>
                <div className="flex items-start gap-2">
                  {!n.read_at && <span className="mt-1.5 w-2 h-2 rounded-full bg-red-500 shrink-0" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-extrabold text-slate-900 leading-snug">{n.title}</p>
                    {n.body && <p className="text-sm text-slate-600 mt-0.5 whitespace-pre-wrap break-words">{n.body}</p>}
                    <p className="text-xs font-semibold text-slate-400 mt-1">
                      {fmtTime(n.created_at)}{n.created_by_email && n.created_by_email !== user.email ? ` · ${n.created_by_email}` : ''}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {canSend && members.length > 0 && (
            <div className="border-t border-slate-100 px-4 py-3 space-y-2 bg-slate-50/70">
              <p className="text-sm font-extrabold text-slate-900">Gửi thông báo cho thành viên</p>
              <select
                value={compose.userId}
                onChange={(e) => setCompose((c) => ({ ...c, userId: e.target.value }))}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 placeholder:text-slate-400"
              >
                <option value="">Chọn thành viên…</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.email})</option>)}
              </select>
              <input
                value={compose.title}
                onChange={(e) => setCompose((c) => ({ ...c, title: e.target.value }))}
                placeholder="Tiêu đề thông báo"
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 placeholder:text-slate-400"
              />
              <textarea
                value={compose.body}
                onChange={(e) => setCompose((c) => ({ ...c, body: e.target.value }))}
                placeholder="Nội dung (không bắt buộc)"
                rows={2}
                className="w-full px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900 placeholder:text-slate-400 resize-none"
              />
              <button
                type="button"
                disabled={sending}
                onClick={sendToMember}
                className="w-full py-2.5 rounded-xl bg-slate-900 text-white text-sm font-extrabold flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <Send size={15} /> {sending ? 'Đang gửi…' : 'Gửi thông báo'}
              </button>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        aria-label={badge ? `Thông báo, ${unread} chưa đọc, ${queue.length} tem barcode đang chờ` : 'Thông báo'}
        title="Thông báo"
        onClick={() => { clearQueuePreviewTimer(); setQueuePreviewOpen(false); setOpen((v) => !v); }}
        className={isSidebar
          ? `relative p-2 rounded-lg transition-colors hover:bg-slate-100/50 ${buttonClassName}`
          : 'relative w-10 h-10 rounded-lg bg-white/10 text-white flex items-center justify-center hover:bg-white/20 active:bg-white/25'}
      >
        <Bell size={isSidebar ? 18 : 20} />
        {badge > 0 && (
          <span className={isSidebar
            ? 'absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white'
            : 'absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-slate-900'}>
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>
    </div>
  );
}
