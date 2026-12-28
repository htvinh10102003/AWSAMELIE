import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Copy, RefreshCw, Send } from 'lucide-react';
import { hasPermission, isOwnerUser } from '../lib/permissions';
import ReportSettings from '../components/ReportSettings';
import ScheduledCommands from '../components/ScheduledCommands';
import { QueueCard, QaLogCard } from '../components/BotOpsCards';
import { blockedIdSet, botInvoke } from '../lib/botOps';
import { appAlert, appConfirm } from '../components/AppDialog';

// Bản mobile đầy đủ tính năng bot (Vinh duyệt 27/12/2026 theo bản đồ
// ban-do-mobile-day-du-tinh-nang-bot.md): 6 mục như Admin desktop.
// - Mục nào không có quyền thì ẩn hẳn (luật mobile); admin.zalo_bot chỉ xem.
// - Mode nghe lời chủ chỉ Owner thấy. DB-BOT destructive (chuyển/clear/
//   quay lui) chỉ làm trên PC, mobile chỉ Kiểm tra.
// - Secret (mã bot/khóa AI/khóa kho ảnh) ô password, không hiện lại,
//   lưu xong xóa trắng; khóa listener hiện đúng 1 lần kèm nút sao chép.
// - Form nhiều ô sửa vào draft, thanh Lưu dính đáy, chỉ gửi patch field
//   đã đổi qua save_bot_settings; công tắc đơn lưu ngay từng field.

const inputCls = 'w-full min-h-11 px-3 py-2.5 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-700 bg-white text-slate-900 disabled:bg-slate-50 disabled:text-slate-500';
const btn = 'min-h-11 px-3.5 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-50';
const btnDark = 'min-h-11 px-3.5 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl disabled:opacity-50';
const btnGreen = 'min-h-11 px-3.5 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl disabled:opacity-50 flex items-center justify-center gap-2';
const btnDanger = 'min-h-11 px-3.5 py-2.5 bg-white border border-red-200 text-red-600 text-sm font-bold rounded-xl disabled:opacity-50';
const labelCls = 'block text-xs font-bold text-slate-500 mb-1.5';
const cardCls = 'border border-slate-200 rounded-2xl p-3.5 space-y-3 bg-slate-50/60';
const secretProps = { type: 'password', autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'none', spellCheck: false };

const Toggle = ({ checked, onChange, disabled }) => (
  <button type="button" disabled={disabled} onClick={() => onChange(!checked)} aria-pressed={!!checked}
    className={`shrink-0 w-12 h-7 rounded-full p-0.5 transition-colors disabled:opacity-50 ${checked ? 'bg-green-500' : 'bg-slate-300'}`}>
    <span className={`block w-6 h-6 bg-white rounded-full shadow transition-transform ${checked ? 'translate-x-5' : ''}`} />
  </button>
);
const Badge = ({ ok, children }) => (
  <span className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${ok ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>{children}</span>
);
const ToggleRow = ({ label, desc, checked, onChange, disabled }) => (
  <div className="flex items-center justify-between gap-3">
    <span className="min-w-0">
      <span className="block text-sm font-medium text-slate-800">{label}</span>
      {desc && <span className="block text-xs text-slate-500 mt-0.5">{desc}</span>}
    </span>
    <Toggle checked={checked} onChange={onChange} disabled={disabled} />
  </div>
);

const stable = (v) => JSON.stringify(v ?? null);
const suggestSheetDesc = (sheetName, tabName) => {
  const base = String(sheetName || '').replace(/^báo cáo\s+/i, '').trim() || 'sheet';
  const tab = String(tabName || '').trim();
  const low = tab.toLowerCase();
  const month = tab.match(/^(\d{1,2})\/(\d{4})$/);
  if (month) return `Dữ liệu ${base} tháng ${Number(month[1])}/${month[2]}, tra cứu khi hỏi ${base} tháng ${Number(month[1])}`;
  if (low.includes('nhóm lỗi')) return `Thống kê lỗi ${base} theo nhóm lỗi, tra cứu khi hỏi nhóm lỗi nào nhiều nhất`;
  if (low.includes('lý do hoàn') || low.includes('lí do hoàn')) return `Thống kê lý do hoàn ${base}, tra cứu khi hỏi vì sao đơn hoàn, lý do hoàn nào nhiều nhất`;
  if (low.includes('năng suất')) return `Báo cáo năng suất ${base}, tra cứu khi hỏi năng suất, sản lượng theo ngày hoặc theo người`;
  if (low.includes('tổng hợp')) return `Tổng hợp ${base} theo mã và ngày, tra cứu khi hỏi tổng số theo mã sản phẩm hoặc theo ngày`;
  if (low.startsWith('dssp')) return `Danh sách sản phẩm ${base}, tra cứu khi hỏi mã sản phẩm thuộc ${base}`;
  return `Dữ liệu tab ${tab} của ${sheetName || 'sheet'}, tra cứu khi hỏi về ${low}`;
};

export default function MobileBotSettings({ user, sub: controlledSub, onSubChange, active = true }) {
  const isOwner = isOwnerUser(user);
  const can = (p) => isOwner || hasPermission(user, p);
  const canView = can('admin.zalo_bot');
  const canConnect = can('bot.connect');
  const canResetOwner = can('bot.reset_owner');
  const canAiConfig = can('bot.ai_config');
  const canAiKeys = can('bot.ai_keys');
  const canMembers = can('bot.permissions');
  const canData = can('bot.data_sources');
  const canReports = can('bot.reports');
  const canTelegram = can('bot.telegram');
  const readOnlyNote = canView && !isOwner && !(canConnect || canAiConfig || canMembers || canData || canReports || canTelegram);

  const subs = [
    { id: 'connect', label: 'Kết nối', show: canView || canConnect || canResetOwner },
    { id: 'ai', label: 'Trợ lý AI', show: canView || canAiConfig || canAiKeys },
    { id: 'members', label: 'Thành viên & Quyền bot', show: canView || canMembers },
    { id: 'data', label: 'Nguồn dữ liệu', show: canView || canData },
    { id: 'reports', label: 'Lịch báo cáo & Lịch lệnh', show: canView || canReports },
    { id: 'telegram', label: 'Telegram', show: canView || canTelegram },
  ].filter((x) => x.show);
  const [localSub, setLocalSub] = useState('connect'); const sub = controlledSub || localSub; const setSub = (id) => { setLocalSub(id); onSubChange?.(id); };
  const activeSub = subs.some((x) => x.id === sub) ? sub : (subs[0]?.id || 'connect');

  const [status, setStatus] = useState(null);
  const [baseline, setBaseline] = useState(null);
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const draftRef = useRef(null);
  const baselineRef = useRef(null);
  useEffect(() => { draftRef.current = draft; }, [draft]);
  useEffect(() => { baselineRef.current = baseline; }, [baseline]);

  // Secret / form tạm: không bao giờ nạp giá trị cũ, rời mục là xóa.
  const [botToken, setBotToken] = useState('');
  const [aiKeys, setAiKeys] = useState({ geminiKey: '', groqKey: '', deepseekKey: '' });
  const [imageDbKey, setImageDbKey] = useState('');
  const [listenerSecret, setListenerSecret] = useState('');
  const [copied, setCopied] = useState(false);
  const [pcUserMap, setPcUserMap] = useState('{}');
  const [pcGroupMap, setPcGroupMap] = useState('{}');
  const [pcInterject, setPcInterject] = useState(true);
  const [pcPerHour, setPcPerHour] = useState(3);
  const [openCases, setOpenCases] = useState(() => new Set());
  const [sheetTabs, setSheetTabs] = useState(null);
  const [imageMsg, setImageMsg] = useState('');
  const [directiveText, setDirectiveText] = useState('');
  const [directiveScope, setDirectiveScope] = useState('');
  const [directiveScopeId, setDirectiveScopeId] = useState('');
  const [blockManualId, setBlockManualId] = useState('');
  const [blockedLocal, setBlockedLocal] = useState(() => new Set());

  const dirtyFields = useMemo(() => {
    if (!draft || !baseline) return [];
    return Object.keys(draft).filter((k) => stable(draft[k]) !== stable(baseline[k]));
  }, [draft, baseline]);
  const dirty = dirtyFields.length > 0;

  const applyStatus = (data, resetDraft) => {
    setStatus(data);
    const settings = data?.settings || {};
    const pc = data?.personalChannel;
    if (pc) {
      setPcUserMap(JSON.stringify(pc.userMap || {}, null, 2));
      setPcGroupMap(JSON.stringify(pc.groupMap || {}, null, 2));
      setPcInterject(pc.interjectEnabled !== false);
      setPcPerHour(pc.interjectPerHour ?? 3);
    }
    if (resetDraft || !draftRef.current) {
      setBaseline(settings); setDraft(settings);
    } else {
      // Giữ field đang sửa dở, field sạch nhận giá trị mới từ server.
      const merged = { ...settings };
      Object.keys(draftRef.current).forEach((k) => {
        if (stable(draftRef.current[k]) !== stable(baselineRef.current?.[k])) merged[k] = draftRef.current[k];
      });
      setBaseline(settings); setDraft(merged);
    }
  };

  const loadStatus = async (resetDraft = false) => {
    const data = await botInvoke({ action: 'status' });
    applyStatus(data, resetDraft);
    return data;
  };
  useEffect(() => {
    let alive = true;
    (async () => {
      try { await loadStatus(true); }
      catch (e) { if (alive) setMsg('Lỗi tải trạng thái bot: ' + (e.message || e)); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const run = async (fn, okMsg, { reload = true, resetDraft = false } = {}) => {
    setBusy(true); setMsg('');
    try {
      const data = await fn();
      setMsg(data?.message || okMsg || 'Đã xong.');
      if (reload) await loadStatus(resetDraft);
      return data;
    } catch (e) {
      setMsg('Lỗi: ' + (e.message || e));
      return null;
    } finally { setBusy(false); }
  };
  const patchSave = (patch, okMsg) => run(
    () => botInvoke({ action: 'save_bot_settings', settings: patch }), okMsg);
  const saveDraft = async () => {
    if (!dirty) return;
    const patch = {};
    dirtyFields.forEach((k) => { patch[k] = draft[k]; });
    const data = await run(() => botInvoke({ action: 'save_bot_settings', settings: patch }),
      'Đã lưu cài đặt bot.', { resetDraft: true });
    if (!data) setMsg((m) => m + ' Nội dung đang sửa vẫn giữ nguyên, bấm Lưu lại khi có mạng.');
  };
  const setField = (k, v) => setDraft((d) => ({ ...(d || {}), [k]: v }));

  useEffect(() => { if (!active) { setBotToken(''); setAiKeys({ geminiKey: '', groqKey: '', deepseekKey: '' }); setImageDbKey(''); setListenerSecret(''); } }, [active]);
  useEffect(() => { if (!dirty) return undefined; const h=(e)=>{e.preventDefault();e.returnValue='';}; window.addEventListener('beforeunload',h); return ()=>window.removeEventListener('beforeunload',h); }, [dirty]);
  const switchSub = async (id) => {
    if (id === activeSub) return;
    // Secret không giữ qua mục khác.
    setBotToken(''); setAiKeys({ geminiKey: '', groqKey: '', deepseekKey: '' });
    setImageDbKey(''); setListenerSecret(''); setCopied(false);
    setSub(id);
  };

  if (!subs.length) return null;
  const cfg = draft || {};
  const users = status?.users || [];
  const blocked = blockedIdSet(status, blockedLocal);

  const setBlock = async (zaloId, nextBlocked, name) => {
    const label = name ? `${name} (${zaloId})` : String(zaloId);
    if (!(await appConfirm(nextBlocked
      ? `Block ${label}? Bot sẽ không trả lời người này nữa.`
      : `Bỏ block ${label}? Bot sẽ trả lời người này trở lại.`))) return;
    const data = await run(() => botInvoke({ action: 'set_block', zaloId: String(zaloId), blocked: nextBlocked }),
      nextBlocked ? `Đã block ${label}.` : `Đã bỏ block ${label}.`);
    if (data) {
      setBlockedLocal((prev) => {
        const next = new Set(prev);
        if (nextBlocked) next.add(String(zaloId)); else next.delete(String(zaloId));
        return next;
      });
      setBlockManualId('');
    }
  };

  // ---------- Kết nối ----------
  const connectTab = (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <Badge ok={status?.tokenConfigured}>{status?.tokenConfigured ? 'Đã cài mã bot' : 'Chưa cài mã bot'}</Badge>
        <Badge ok={status?.groupConfigured}>{status?.groupConfigured ? 'Đã ghi mã nhóm' : 'Chưa ghi mã nhóm'}</Badge>
        <button type="button" disabled={busy} onClick={() => run(() => loadStatus(), 'Đã kiểm tra lại trạng thái bot.', { reload: false })} className={btn}>
          <span className="inline-flex items-center gap-1.5"><RefreshCw size={15} /> Kiểm tra lại</span>
        </button>
      </div>

      <ToggleRow label="Bot đang hoạt động" desc="Tắt là bot ngừng trả lời và gửi báo cáo"
        checked={!!cfg.enabled} disabled={busy || !canConnect}
        onChange={(c) => patchSave({ enabled: c }, c ? 'Đã bật bot.' : 'Đã tắt bot.')} />
      {!canConnect && <p className="text-xs text-slate-500">Chỉ xem: cần quyền bot.connect để đổi kết nối.</p>}

      {canConnect && (
        <>
          <div>
            <label className={labelCls} htmlFor="mb-bot-token">Mã bot Zalo (dán để thay, không hiện lại mã cũ)</label>
            <input id="mb-bot-token" {...secretProps} value={botToken} onChange={(e) => setBotToken(e.target.value)}
              placeholder="Dán mã bot Zalo vào đây" className={inputCls} />
          </div>
          <button type="button" disabled={busy || !botToken.trim()} className={`${btnDark} w-full`}
            onClick={async () => {
              const data = await run(() => botInvoke({ action: 'save_token', token: botToken.trim() }),
                'Đã lưu mã bot. Mời bot vào nhóm kho rồi nhắc tên bot trong nhóm một lần.');
              if (data) setBotToken('');
            }}>Lưu mã bot</button>
          <button type="button" disabled={busy} className={`${btnGreen} w-full`}
            onClick={() => run(() => botInvoke({ action: 'test' }), 'Đã gửi tin thử vào nhóm.')}>
            <Send size={16} /> Gửi tin thử vào nhóm
          </button>
          <button type="button" disabled={busy} className={`${btn} w-full`}
            onClick={async () => {
              if (await appConfirm('Đổi nhóm thông báo? Nhắc bot trong nhóm mới trong ít phút tới để đặt làm nhóm nhận báo cáo. Nhóm cũ sẽ không nhận nữa.'))
                run(() => botInvoke({ action: 'reset_group' }), 'Đã mở đổi nhóm: nhắc bot trong nhóm mới.');
            }}>Đổi nhóm thông báo</button>
        </>
      )}
      {canResetOwner && (
        <button type="button" disabled={busy} className={`${btnDanger} w-full`}
          onClick={async () => {
            if (!(await appConfirm('Đặt lại chủ bot? Chủ hiện tại mất quyền chủ ngay, ai gõ toilachu trong nhóm trước sẽ thành chủ mới.'))) return;
            if (!(await appConfirm('Xác nhận lần 2: chắc chắn đặt lại chủ bot?'))) return;
            run(() => botInvoke({ action: 'reset_owner' }), 'Đã đặt lại chủ bot: gõ toilachu trong nhóm để ghi chủ mới.');
          }}>Đặt lại chủ bot</button>
      )}

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Nhóm nhận cảnh báo phốt Threads</div>
        <div className="text-sm text-slate-600">
          {status?.scandalGroupConfigured ? (status.scandalGroupName || 'Đã gán nhóm') : 'Chưa gán (cảnh báo sẽ chờ, không gửi vào nhóm mặc định)'}
        </div>
        {canConnect && (
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={btn}
              onClick={() => run(() => botInvoke({ action: 'scandal_assign_start' }), 'Đang chờ gán nhóm phốt: nhắc tên bot trong nhóm đích trong vòng 10 phút.')}>
              {status?.scandalGroupConfigured ? 'Đổi nhóm phốt' : 'Gán nhóm phốt'}
            </button>
            <button type="button" disabled={busy} className={btn}
              onClick={() => run(() => botInvoke({ action: 'scandal_assign_cancel' }), 'Đã hủy chờ gán nhóm phốt.')}>Hủy chờ gán</button>
            {status?.scandalGroupConfigured && (
              <button type="button" disabled={busy} className={btnDanger}
                onClick={async () => {
                  if (await appConfirm('Gỡ nhóm phốt? Cảnh báo phốt sẽ chờ gán nhóm mới, không gửi vào nhóm mặc định.'))
                    run(() => botInvoke({ action: 'scandal_unassign' }), 'Đã gỡ nhóm phốt.');
                }}>Gỡ gán</button>
            )}
          </div>
        )}
      </div>

      <QueueCard canWrite={canConnect} pendingCount={status?.queuePending} failedCount={status?.queueFailed}
        onChanged={() => loadStatus().catch(() => {})} />

      <div className={cardCls}>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-bold text-slate-900 flex-1 min-w-40">Kênh acc phụ (listener zca-js)</span>
          <Badge ok={status?.personalChannel?.enabled}>{status?.personalChannel?.enabled ? 'Đang bật' : 'Đang tắt'}</Badge>
          <span className="text-xs text-slate-500">{status?.personalChannel?.secretConfigured ? 'Đã có khóa listener' : 'Chưa có khóa listener'}</span>
        </div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Acc phụ chỉ là tai/miệng thử nghiệm, dùng chung bộ não bot chính thức; bot cũ vẫn chạy chính.
          Map uid cá nhân (xem trong log listener) sang mã người của bot, threadId nhóm sang mã nhóm của bot.
          Chưa map thì server từ chối, không trả lời.
        </p>
        {users.length > 0 && (
          <div className="text-xs text-slate-500 break-words">Mã người bot đã biết: {users.map((u) => `${u.name} = ${u.id}`).join(' · ')}</div>
        )}
        <div>
          <label className={labelCls} htmlFor="mb-pc-user">Map người {'{ uid cá nhân: mã người bot }'}</label>
          <textarea id="mb-pc-user" rows={4} spellCheck={false} autoCapitalize="none" disabled={!canConnect}
            value={pcUserMap} onChange={(e) => setPcUserMap(e.target.value)} className={`${inputCls} font-mono`} />
        </div>
        <div>
          <label className={labelCls} htmlFor="mb-pc-group">Map nhóm {'{ threadId: mã nhóm bot }'}</label>
          <textarea id="mb-pc-group" rows={4} spellCheck={false} autoCapitalize="none" disabled={!canConnect}
            value={pcGroupMap} onChange={(e) => setPcGroupMap(e.target.value)} className={`${inputCls} font-mono`} />
        </div>
        <ToggleRow label="Tự chen vào nhóm" desc="Khi câu hỏi kho hỏi chung/không rõ hỏi ai; hỏi đích danh người khác hoặc chat thường thì acc phụ im"
          checked={pcInterject} disabled={!canConnect} onChange={setPcInterject} />
        <div>
          <label className={labelCls} htmlFor="mb-pc-hour">Tối đa lần chen mỗi nhóm mỗi giờ</label>
          <input id="mb-pc-hour" type="number" min="0" max="20" inputMode="numeric" disabled={!canConnect}
            value={pcPerHour} onChange={(e) => setPcPerHour(e.target.value)} className={inputCls} />
        </div>
        {canConnect && (
          <>
            <div className="flex flex-wrap gap-2">
              {[true, false].map((en) => (
                <button key={String(en)} type="button" disabled={busy} className={en ? btnGreen : btn}
                  onClick={() => {
                    let userMap; let groupMap;
                    try { userMap = JSON.parse(pcUserMap || '{}'); } catch (e) { setMsg('Lỗi: map người chưa đúng JSON (' + e.message + '). Chưa gửi lên server.'); return; }
                    try { groupMap = JSON.parse(pcGroupMap || '{}'); } catch (e) { setMsg('Lỗi: map nhóm chưa đúng JSON (' + e.message + '). Chưa gửi lên server.'); return; }
                    if (!userMap || typeof userMap !== 'object' || Array.isArray(userMap) || !groupMap || typeof groupMap !== 'object' || Array.isArray(groupMap)) {
                      setMsg('Lỗi: map người/nhóm phải là object JSON dạng { "uid": "mã" }. Chưa gửi lên server.'); return;
                    }
                    run(() => botInvoke({
                      action: 'personal_channel_save',
                      config: { enabled: en, userMap, groupMap, interjectEnabled: pcInterject, interjectPerHour: Number(pcPerHour) || 0 },
                    }), en ? 'Đã lưu map và bật kênh acc phụ.' : 'Đã lưu map và tắt kênh acc phụ.');
                  }}>{en ? 'Lưu map + Bật kênh' : 'Lưu map + Tắt kênh'}</button>
              ))}
            </div>
            <button type="button" disabled={busy} className={`${btnDark} w-full`}
              onClick={async () => {
                if (!(await appConfirm('Tạo/đổi khóa listener? Khóa cũ hết hiệu lực ngay, listener phải dán khóa mới vào .env rồi chạy lại mới nối được.'))) return;
                if (!(await appConfirm('Xác nhận lần 2: khóa mới chỉ hiện đúng một lần ở màn hình này. Tiếp tục?'))) return;
                const data = await run(() => botInvoke({ action: 'personal_channel_rotate_secret' }),
                  'Đã tạo khóa listener mới.');
                if (data?.secret) { setListenerSecret(data.secret); setCopied(false); }
              }}>Tạo / đổi khóa listener</button>
          </>
        )}
        {listenerSecret && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
            <div className="text-sm font-bold text-amber-800">Khóa mới chỉ hiện lần này: dán vào FORWARD_SECRET trong file .env của listener rồi chạy lại. Không gửi khóa qua chat. Rời mục này là mất, muốn xem lại phải tạo khóa mới.</div>
            <input readOnly value={listenerSecret} onFocus={(e) => e.target.select()} aria-label="Khóa listener mới"
              className={`${inputCls} font-mono`} autoComplete="off" />
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnDark}
                onClick={async () => {
                  try { await navigator.clipboard.writeText(listenerSecret); setCopied(true); }
                  catch { setMsg('Lỗi: không sao chép tự động được, chạm giữ vào ô khóa để sao chép tay.'); }
                }}><span className="inline-flex items-center gap-1.5"><Copy size={15} /> {copied ? 'Đã sao chép' : 'Sao chép khóa'}</span></button>
              <button type="button" className={btn} onClick={() => { setListenerSecret(''); setCopied(false); }}>Ẩn khóa</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  // ---------- Trợ lý AI ----------
  const modelOrder = [...new Set([...(cfg.modelOrder || []), 'gemini', 'groq', 'deepseek'])]
    .filter((m) => ['gemini', 'groq', 'deepseek'].includes(m));
  const moveModel = (i, dir) => {
    const o = [...modelOrder];
    [o[i + dir], o[i]] = [o[i], o[i + dir]];
    patchSave({ modelOrder: o }, 'Đã đổi thứ tự ưu tiên model.');
  };
  const cases = cfg.caseMemory || [];
  const setCase = (i, p) => setField('caseMemory', cases.map((c, j) => (j === i ? { ...c, ...p } : c)));

  const aiTab = (
    <div className="space-y-3">
      <ToggleRow label="Trợ lý AI trả lời trong nhóm" desc="Tắt thì bot chỉ chạy lệnh cứng"
        checked={!!cfg.aiEnabled} disabled={busy || !canAiConfig}
        onChange={(c) => patchSave({ aiEnabled: c }, c ? 'Đã bật trợ lý AI.' : 'Đã tắt trợ lý AI.')} />

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Khóa API AI</div>
        <div className="flex flex-wrap gap-2">
          <Badge ok={status?.geminiConfigured}>Gemini: {status?.geminiConfigured ? 'đã cài khóa' : 'chưa cài khóa'}</Badge>
          <Badge ok={status?.groqConfigured}>Groq: {status?.groqConfigured ? 'đã cài khóa' : 'chưa cài khóa'}</Badge>
          <Badge ok={status?.deepseekConfigured}>DeepSeek Flash: {status?.deepseekConfigured ? 'đã cài khóa' : 'chưa cài khóa'}</Badge>
        </div>
        {canAiKeys ? (
          <>
            {[['geminiKey', 'Khóa Gemini API', status?.geminiConfigured], ['groqKey', 'Khóa Groq API dự phòng', status?.groqConfigured], ['deepseekKey', 'Khóa DeepSeek API (bản Flash rẻ)', status?.deepseekConfigured]].map(([k, label, configured]) => (
              <div key={k}>
                <label className={labelCls} htmlFor={`mb-${k}`}>{label}{configured ? ' (đã cài, dán để thay)' : ''}</label>
                <input id={`mb-${k}`} {...secretProps} value={aiKeys[k]}
                  onChange={(e) => setAiKeys((s) => ({ ...s, [k]: e.target.value }))}
                  placeholder={configured ? 'Đã cài khóa, dán để thay' : `Dán ${label.toLowerCase()} vào đây`} className={inputCls} />
              </div>
            ))}
            <button type="button" disabled={busy || !Object.values(aiKeys).some((v) => v.trim())} className={`${btnDark} w-full`}
              onClick={async () => {
                const data = await run(() => botInvoke({
                  action: 'save_ai_keys',
                  geminiKey: aiKeys.geminiKey.trim(), groqKey: aiKeys.groqKey.trim(), deepseekKey: aiKeys.deepseekKey.trim(),
                }), 'Đã lưu khóa AI.');
                if (data) setAiKeys({ geminiKey: '', groqKey: '', deepseekKey: '' });
              }}>Lưu khóa AI</button>
          </>
        ) : <p className="text-xs text-slate-500">Chỉ xem trạng thái khóa: cần quyền bot.ai_keys để dán khóa mới.</p>}
      </div>

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Chế độ chửi của trợ lý AI</div>
        <div className="flex flex-wrap gap-2">
          {[['off', 'Tắt'], ['vui', 'Chửi vui'], ['matday', 'Chửi mất dạy']].map(([mode, label]) => (
            <button key={mode} type="button" disabled={busy || !canAiConfig}
              onClick={() => run(() => botInvoke({ action: 'save_swearing', mode }), 'Đã đặt chế độ chửi: ' + label)}
              className={`min-h-11 px-3.5 py-2.5 text-sm font-bold rounded-xl border disabled:opacity-50 ${(status?.swearing || 'off') === mode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300'}`}>{label}</button>
          ))}
        </div>
        <div className="text-sm font-bold text-slate-900 pt-1">Trả lời ngoài chủ đề kho</div>
        <div className="flex flex-wrap gap-2">
          {[['off', 'Tắt'], ['on', 'Bật']].map(([mode, label]) => (
            <button key={mode} type="button" disabled={busy || !canAiConfig}
              onClick={() => run(() => botInvoke({ action: 'save_offtopic', mode }), 'Đã ' + (mode === 'on' ? 'bật' : 'tắt') + ' trả lời ngoài chủ đề kho')}
              className={`min-h-11 px-3.5 py-2.5 text-sm font-bold rounded-xl border disabled:opacity-50 ${(status?.offTopic || 'off') === mode ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-700 border-slate-300'}`}>{label}</button>
          ))}
        </div>
        {!canAiConfig && <p className="text-xs text-slate-500">Chỉ xem: cần quyền bot.ai_config để đổi.</p>}
      </div>

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Thứ tự ưu tiên model AI</div>
        <p className="text-xs text-slate-500">Hết hạn mức tự chuyển model sau.</p>
        {modelOrder.map((m, i) => (
          <div key={m} className="flex items-center gap-2 bg-white border border-slate-200 rounded-xl px-3 py-2">
            <span className="text-sm font-bold text-slate-400">{i + 1}.</span>
            <span className="flex-1 min-w-0">
              <span className="block text-sm font-bold text-slate-900">{{ gemini: 'Gemini', groq: 'Groq', deepseek: 'DeepSeek Flash' }[m] || m}</span>
              <span className="block text-xs text-slate-500">{status?.[m + 'Configured'] ? 'Đã cài khóa' : 'Chưa cài khóa'}</span>
            </span>
            <button type="button" disabled={busy || !canAiConfig || i === 0} onClick={() => moveModel(i, -1)} className={btn}>Lên</button>
            <button type="button" disabled={busy || !canAiConfig || i === modelOrder.length - 1} onClick={() => moveModel(i, 1)} className={btn}>Xuống</button>
          </div>
        ))}
      </div>

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Cấu hình cứng AI</div>
        {[['aiName', 'Tên bot'], ['aiBirth', 'Ngày sinh'], ['aiOwner', 'Chủ sở hữu'], ['aiFunction', 'Chức năng'], ['aiModelDisplay', 'Tên model hiển thị khi được hỏi (để trống thì nói thật)']].map(([k, label]) => (
          <div key={k}>
            <label className={labelCls} htmlFor={`mb-${k}`}>{label}</label>
            <input id={`mb-${k}`} value={cfg[k] || ''} disabled={!canAiConfig}
              onChange={(e) => setField(k, e.target.value)} className={inputCls} />
          </div>
        ))}
        <p className="text-xs text-slate-500">Sửa xong bấm Lưu ở thanh dính đáy màn hình.</p>
      </div>

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Bộ nhớ case dùng chung</div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Đúc kết tình huống hay gặp, viết càng ngắn càng tốt. Bot chỉ đọc tối đa 3 case khớp từ khóa.
          Case hệ thống xóa sẽ tự bổ sung lại, muốn dừng thì tắt. Không ghi thông tin khách hay bí mật.
        </p>
        {cases.map((c, i) => {
          const id = c.id || i;
          const open = openCases.has(id);
          return (
            <div key={id} className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="flex items-center gap-2">
                <input type="checkbox" className="accent-emerald-600 w-5 h-5 shrink-0" checked={c.on !== false}
                  disabled={!canAiConfig} aria-label="Bật/tắt case"
                  onChange={(e) => setCase(i, { on: e.target.checked })} />
                <button type="button" aria-expanded={open}
                  onClick={() => setOpenCases((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
                  className="flex-1 min-w-0 flex items-center gap-1.5 text-left min-h-11">
                  {open ? <ChevronDown size={16} className="shrink-0 text-slate-500" /> : <ChevronRight size={16} className="shrink-0 text-slate-500" />}
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-slate-900 truncate">{c.q || c.k || 'Case mới chưa viết'}</span>
                    <span className="block text-xs text-slate-500 truncate">{c.on !== false ? 'Đang dùng' : 'Đã tắt'} · ~{Math.ceil(((c.q || '').length + (c.a || '').length) / 4)} token khi khớp{c.k ? ' · ' + c.k : ''}</span>
                  </span>
                </button>
                {canAiConfig && (
                  <button type="button" disabled={busy} className={btnDanger}
                    onClick={async () => {
                      if (await appConfirm('Xóa case này khỏi bản đang sửa? Bấm Lưu ở thanh đáy mới áp dụng; case hệ thống sẽ tự bổ sung lại, muốn dừng hẳn thì tắt thay vì xóa.'))
                        setField('caseMemory', cases.filter((_, j) => j !== i));
                    }}>Xóa</button>
                )}
              </div>
              {open && (
                <>
                  <div>
                    <label className={labelCls}>Từ khóa (tối đa 120 ký tự)</label>
                    <input value={c.k || ''} maxLength={120} disabled={!canAiConfig}
                      placeholder="Từ khóa cách nhau dấu phẩy, vd đóng gói, đã chuyển"
                      onChange={(e) => setCase(i, { k: e.target.value })} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>Tình huống mẫu (tối đa 160 ký tự)</label>
                    <input value={c.q || ''} maxLength={160} disabled={!canAiConfig}
                      placeholder="Tình huống mẫu, viết ngắn"
                      onChange={(e) => setCase(i, { q: e.target.value })} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>Cách hiểu/tra/trả lời đúng (tối đa 240 ký tự)</label>
                    <textarea value={c.a || ''} maxLength={240} rows={3} disabled={!canAiConfig}
                      placeholder="Cách hiểu/tra/trả lời đúng, viết ngắn nhất"
                      onChange={(e) => setCase(i, { a: e.target.value })} className={inputCls} />
                  </div>
                </>
              )}
            </div>
          );
        })}
        {canAiConfig && (
          <button type="button" disabled={busy} className={btn}
            onClick={() => {
              const id = 'case-' + Date.now();
              setOpenCases((prev) => new Set(prev).add(id));
              setField('caseMemory', [...cases, { id, k: '', q: '', a: '', on: true }]);
            }}>Thêm case</button>
        )}
      </div>

      {isOwner && (
        <div className={cardCls}>
          <div className="text-sm font-bold text-slate-900">Mode nghe lời chủ</div>
          <p className="text-xs text-slate-500 leading-relaxed">
            Chỉ Owner bật/tắt và lưu lời. Chỉ thị chỉ đổi câu trả lời của bot, không sửa database hay tự thực hiện thao tác đơn.
            Nếu chỉ thị bảo báo bừa, bot tự gắn ghi chú báo bừa ở cuối.
          </p>
          <ToggleRow label="Mode nghe lời chủ" checked={!!status?.ownerMode?.enabled} disabled={busy}
            onChange={(c) => run(
              () => botInvoke({ action: 'save_owner_mode', ownerMode: { ...(status?.ownerMode || { directives: [] }), enabled: c } }),
              c ? 'Đã bật mode nghe lời chủ.' : 'Đã tắt mode nghe lời chủ.')} />
          {(status?.ownerMode?.directives || []).map((d, i) => (
            <div key={d.id || i} className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
              <div className="flex items-start gap-2">
                <input type="checkbox" className="accent-emerald-600 w-5 h-5 shrink-0 mt-0.5" checked={d.enabled !== false}
                  aria-label="Bật/tắt chỉ thị"
                  onChange={(e) => {
                    const directives = (status.ownerMode.directives || []).map((x, j) => (j === i ? { ...x, enabled: e.target.checked } : x));
                    run(() => botInvoke({ action: 'save_owner_mode', ownerMode: { ...status.ownerMode, directives } }), 'Đã cập nhật chỉ thị.');
                  }} />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-slate-900 break-words">{d.text}</span>
                  <span className="block text-xs text-slate-500">{(d.scopeName || d.scope) ? `Phạm vi: ${d.scopeName || d.scope}${d.scopeId ? ' · đã gắn ID' : ''} · ` : ''}{d.id}</span>
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <select disabled={busy} value={d.scopeId || ''} aria-label="Gắn ID thành viên"
                  onChange={(e) => {
                    const member = users.find((u) => String(u.id) === e.target.value);
                    const directives = (status.ownerMode.directives || []).map((x, j) => (j === i
                      ? { ...x, scopeId: member ? String(member.id) : '', scopeName: member ? member.name : (x.scopeName || x.scope || ''), scope: member ? member.name : (x.scope || x.scopeName || '') }
                      : x));
                    run(() => botInvoke({ action: 'save_owner_mode', ownerMode: { ...status.ownerMode, directives } }),
                      member ? 'Đã gắn ID thành viên cho lời chủ.' : 'Đã bỏ gắn ID, giữ phạm vi theo tên.');
                  }}
                  className={`${inputCls} flex-1 min-w-44`}>
                  <option value="">Theo tên</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
                <button type="button" disabled={busy} className={btnDanger}
                  onClick={async () => {
                    if (!(await appConfirm('Xóa chỉ thị này?'))) return;
                    const directives = (status.ownerMode.directives || []).filter((_, j) => j !== i);
                    run(() => botInvoke({ action: 'save_owner_mode', ownerMode: { ...status.ownerMode, directives } }), 'Đã xóa lời chủ.');
                  }}>Xóa</button>
              </div>
            </div>
          ))}
          <div>
            <label className={labelCls} htmlFor="mb-directive">Thêm lời chủ</label>
            <input id="mb-directive" value={directiveText} maxLength={300}
              onChange={(e) => setDirectiveText(e.target.value)}
              placeholder="Lời chủ, vd riêng chị Thảo em cứ báo bừa đi nhé" className={inputCls} />
          </div>
          <select value={directiveScopeId} aria-label="Phạm vi thành viên"
            onChange={(e) => {
              const member = users.find((u) => String(u.id) === e.target.value);
              setDirectiveScopeId(member ? String(member.id) : '');
              if (member) setDirectiveScope(member.name);
            }} className={inputCls}>
            <option value="">Tất cả / nhập tên tự do</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <input value={directiveScope} maxLength={80} aria-label="Phạm vi theo tên"
            onChange={(e) => { setDirectiveScope(e.target.value); setDirectiveScopeId(''); }}
            placeholder="Phạm vi, vd chị Thảo" className={inputCls} />
          <button type="button" disabled={busy || !directiveText.trim()} className={`${btnDark} w-full`}
            onClick={async () => {
              const cur = status?.ownerMode || { enabled: false, directives: [] };
              const ownerMode = {
                enabled: true,
                directives: [...(cur.directives || []), {
                  id: 'chu-' + Date.now().toString(36), text: directiveText.trim(),
                  scope: directiveScope.trim(), scopeId: directiveScopeId, scopeName: directiveScope.trim(),
                  enabled: true, createdAt: new Date().toISOString(), createdByName: 'Owner',
                }],
              };
              const data = await run(() => botInvoke({ action: 'save_owner_mode', ownerMode }), 'Đã lưu lời chủ và bật mode.');
              if (data) { setDirectiveText(''); setDirectiveScope(''); setDirectiveScopeId(''); }
            }}>Lưu lời chủ</button>
        </div>
      )}

      <QaLogCard />
    </div>
  );

  // ---------- Thành viên & Quyền bot ----------
  const allowed = cfg.allowedUsers || [];
  const membersTab = (
    <div className="space-y-3">
      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Quyền của bot</div>
        {[['permReadDb', 'Đọc toàn bộ database'], ['permNhanhEdit', 'Sửa đơn Nhanh (ghi chú/trạng thái)'], ['permSendOrder', 'Gửi đơn sang hãng']].map(([k, label]) => (
          <ToggleRow key={k} label={label} checked={!!cfg[k]} disabled={busy || !canMembers}
            onChange={(c) => patchSave({ [k]: c }, `Đã ${c ? 'bật' : 'tắt'}: ${label}.`)} />
        ))}
        <p className="text-xs text-slate-500 leading-relaxed">
          Ai cũng yêu cầu hủy/in/sửa/gửi đơn được. Bot luôn hỏi xác nhận trong nhóm; chỉ chủ bot và người được chọn
          dưới đây trả lời xác nhận mới thực hiện, không trả lời thì không làm.
        </p>
        {!canMembers && <p className="text-xs text-slate-500">Chỉ xem: cần quyền bot.permissions để đổi.</p>}
      </div>

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Thành viên đã tương tác với bot</div>
        {users.length === 0
          ? <p className="text-sm text-slate-500">Chưa có ai tương tác với bot.</p>
          : users.map((u) => {
            const isBlocked = blocked.has(String(u.id));
            return (
              <div key={u.id} className="bg-white border border-slate-200 rounded-xl p-3 space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex-1 min-w-40">
                    <span className="block text-sm font-bold text-slate-900 break-words">{u.name || '(chưa có tên)'}</span>
                    <span className="block text-xs text-slate-400 break-all">ID {u.id}</span>
                  </span>
                  {isBlocked && <span className="px-2.5 py-1 rounded-lg text-xs font-bold bg-red-50 text-red-700 border border-red-200">Đã block</span>}
                </div>
                <ToggleRow label="Được xác nhận thao tác đơn" checked={allowed.includes(u.id)}
                  disabled={busy || !canMembers}
                  onChange={(c) => patchSave(
                    { allowedUsers: c ? [...allowed, u.id] : allowed.filter((x) => x !== u.id) },
                    c ? `Đã cho ${u.name || u.id} xác nhận thao tác đơn.` : `Đã bỏ quyền xác nhận của ${u.name || u.id}.`)} />
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className={labelCls}>Danh xưng</label>
                    <input value={cfg.xungHo?.[u.id] || ''} disabled={!canMembers} placeholder="Vd Chị"
                      onChange={(e) => setField('xungHo', { ...(cfg.xungHo || {}), [u.id]: e.target.value })} className={inputCls} />
                  </div>
                  <div>
                    <label className={labelCls}>Tên cứng</label>
                    <input value={cfg.fixedNames?.[u.id] || ''} disabled={!canMembers} placeholder="Vd Thủy"
                      onChange={(e) => setField('fixedNames', { ...(cfg.fixedNames || {}), [u.id]: e.target.value })} className={inputCls} />
                  </div>
                </div>
                {canMembers && (
                  <button type="button" disabled={busy} className={`${isBlocked ? btn : btnDanger} w-full`}
                    onClick={() => setBlock(u.id, !isBlocked, u.name)}>
                    {isBlocked ? 'Bỏ block' : 'Block người này'}
                  </button>
                )}
              </div>
            );
          })}
        {canMembers && (
          <div className="space-y-2 pt-1">
            <label className={labelCls} htmlFor="mb-block-id">Block theo mã Zalo (người chưa có trong danh sách)</label>
            <input id="mb-block-id" value={blockManualId} inputMode="numeric" autoCapitalize="none"
              onChange={(e) => setBlockManualId(e.target.value)} placeholder="Nhập mã Zalo ID" className={inputCls} />
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy || !blockManualId.trim()} className={btnDanger}
                onClick={() => setBlock(blockManualId.trim(), true)}>Block mã này</button>
              <button type="button" disabled={busy || !blockManualId.trim()} className={btn}
                onClick={() => setBlock(blockManualId.trim(), false)}>Bỏ block mã này</button>
            </div>
          </div>
        )}
        <p className="text-xs text-slate-500">Danh xưng/tên cứng sửa xong bấm Lưu ở thanh dính đáy màn hình.</p>
      </div>
    </div>
  );

  // ---------- Nguồn dữ liệu ----------
  const sheets = cfg.sheets || [];
  const setSheet = (i, p) => setField('sheets', sheets.map((sh, j) => (j === i ? { ...sh, ...p } : sh)));
  const listTabs = async (i, sh) => {
    if (sheetTabs?.row === i && !sheetTabs.loading) { setSheetTabs(null); return; }
    if (!String(sh.url || '').includes('spreadsheets/d/')) { setMsg('Lỗi: dán đường dẫn Google Sheet vào dòng này trước đã.'); return; }
    setSheetTabs({ row: i, tabs: [], loading: true, error: '' });
    try {
      const d = await botInvoke({ action: 'list_sheet_tabs', url: sh.url });
      setSheetTabs({ row: i, tabs: d.tabs || [], loading: false, error: '' });
    } catch (e) { setSheetTabs({ row: i, tabs: [], loading: false, error: e.message || String(e) }); }
  };
  const saveImageDb = async () => {
    const url = String(cfg.imageDbUrl || '').trim().replace(/\/+$/, '');
    if (!url) { setImageMsg('Dán URL project Supabase ảnh sản phẩm vào ô trước đã.'); return; }
    setBusy(true); setImageMsg('Đang lưu cấu hình...');
    try {
      if (stable(cfg.imageDbUrl) !== stable(baseline?.imageDbUrl)) {
        await botInvoke({ action: 'save_bot_settings', settings: { imageDbUrl: url } });
      }
      if (imageDbKey.trim()) {
        const d = await botInvoke({ action: 'save_image_db_key', imageDbKey: imageDbKey.trim(), key: imageDbKey.trim() });
        setImageDbKey('');
        setImageMsg(d.message || 'Đã lưu cấu hình và khóa database ảnh sản phẩm.');
      } else {
        setImageMsg('Đã lưu URL. Chưa nhập khóa mới nên giữ nguyên khóa đã cài trước đó (nếu có).');
      }
      await loadStatus();
    } catch (e) { setImageMsg('Lỗi: ' + (e.message || e)); }
    finally { setBusy(false); }
  };
  const embedImages = async () => {
    setBusy(true);
    try {
      let total = 0;
      for (let round = 0; round < 400; round++) {
        const d = await botInvoke({ action: 'embed_product_images', limit: 16 });
        total += Number(d?.done || 0);
        setImageMsg(d?.message || `Đã tạo vector ${total} ảnh...`);
        if (d?.quota || !d?.remaining) break;
        if (!d?.done && d?.failed) break;
      }
      await loadStatus();
    } catch (e) { setImageMsg('Lỗi: ' + (e.message || e)); }
    finally { setBusy(false); }
  };
  const checkBotDb = async () => {
    setBusy(true);
    try {
      const d = await botInvoke({ action: 'bot_db_status' });
      const missing = Object.entries(d.tables || {}).filter(([, v]) => v !== true).map(([k]) => k);
      const active = (d.active || []).join(', ') || 'chưa nhóm nào (đang ở DB chính)';
      setImageMsg(missing.length
        ? `DB-BOT còn thiếu bảng: ${missing.join(', ')}. Chạy supabase/db_bot_schema.sql trong SQL Editor của project ảnh trước.`
        : `DB-BOT đủ bảng. Nhóm đang chạy bên DB-BOT: ${active}.`);
    } catch (e) { setImageMsg('Lỗi: ' + (e.message || e)); }
    finally { setBusy(false); }
  };

  const dataTab = (
    <div className="space-y-3">
      {!canData && <p className="text-xs text-slate-500">Chỉ xem: cần quyền bot.data_sources để đổi nguồn dữ liệu.</p>}
      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Google Sheet liên kết</div>
        <p className="text-xs text-slate-500">AI tự chọn sheet theo mô tả để tra cứu. Sheet cần chia sẻ "Bất kỳ ai có đường dẫn đều xem được".</p>
        {sheets.map((sh, i) => (
          <div key={i} className="bg-white border border-slate-200 rounded-xl p-3 space-y-2">
            <div>
              <label className={labelCls}>Tên sheet</label>
              <input value={sh.name || ''} disabled={!canData} placeholder="Tên sheet, vd Báo cáo KCS"
                onChange={(e) => setSheet(i, { name: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Đường dẫn Google Sheet</label>
              <input value={sh.url || ''} disabled={!canData} placeholder="Đường dẫn Google Sheet" autoCapitalize="none"
                onChange={(e) => setSheet(i, { url: e.target.value })} className={inputCls} />
            </div>
            <div>
              <label className={labelCls}>Mô tả dữ liệu</label>
              <input value={sh.description || ''} disabled={!canData} placeholder="Mô tả dữ liệu, tra cứu gì ở đây"
                onChange={(e) => setSheet(i, { description: e.target.value })} className={inputCls} />
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} className={btn} onClick={() => listTabs(i, sh)}>
                {sheetTabs?.row === i && sheetTabs.loading ? 'Đang tải...' : 'Liệt kê tab'}
              </button>
              {canData && (
                <button type="button" disabled={busy} className={btnDanger}
                  onClick={async () => {
                    if (await appConfirm(`Xóa sheet "${sh.name || 'chưa đặt tên'}" khỏi bản đang sửa? Bấm Lưu ở thanh đáy mới áp dụng.`))
                      setField('sheets', sheets.filter((_, j) => j !== i));
                  }}>Xóa</button>
              )}
            </div>
            {sheetTabs?.row === i && (
              <div className="space-y-2">
                {sheetTabs.loading
                  ? <p className="text-sm text-slate-500">Đang đọc danh sách tab...</p>
                  : sheetTabs.error
                    ? <p className="text-sm font-bold text-red-600">{sheetTabs.error}</p>
                    : (
                      <div className="flex flex-wrap gap-1.5">
                        {sheetTabs.tabs.map((tab) => {
                          const added = sheets.some((x) => String(x.url || '').includes(`gid=${tab.gid}`)
                            && String(x.url || '').split('/d/')[1]?.split('/')[0] === String(tab.url).split('/d/')[1]?.split('/')[0]);
                          return (
                            <span key={tab.gid} className="inline-flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg pl-2.5 pr-1 py-1 text-xs font-bold text-slate-700">
                              {tab.name}
                              {canData && (
                                <button type="button" disabled={added} className="min-h-9 px-2 rounded-md bg-white border border-slate-300 text-xs font-bold disabled:opacity-50"
                                  onClick={() => {
                                    const row = { name: `${sh.name || 'Sheet'} - ${tab.name}`, url: tab.url, description: suggestSheetDesc(sh.name, tab.name) };
                                    setField('sheets', [...sheets, row]);
                                    setMsg(`Đã thêm dòng "${row.name}" với mô tả gợi ý, sửa lại nếu cần rồi bấm Lưu ở thanh đáy.`);
                                  }}>{added ? 'Đã thêm' : '+ Thêm'}</button>
                              )}
                            </span>
                          );
                        })}
                      </div>
                    )}
                <p className="text-xs text-slate-500">Thêm tab sẽ tạo dòng riêng có mã gid, mô tả tự gợi ý theo tên tab và sửa được. Dòng không có mã gid thì bot quét tất cả tab.</p>
              </div>
            )}
          </div>
        ))}
        {canData && (
          <button type="button" disabled={busy} className={btn}
            onClick={() => setField('sheets', [...sheets, { name: '', url: '', description: '' }])}>Thêm sheet</button>
        )}
      </div>

      <div className={cardCls}>
        <div className="text-sm font-bold text-slate-900">Nhận diện ảnh sản phẩm</div>
        <p className="text-xs text-slate-500 leading-relaxed">
          Database ảnh nằm ở project Supabase riêng. Dán Project URL và khóa service_role của project riêng vào đây,
          lưu xong bấm đồng bộ để kéo ảnh sản phẩm từ Nhanh về. Khóa chỉ lưu ở server, không hiện lại.
        </p>
        <div className="flex flex-wrap gap-2">
          <Badge ok={status?.imageDbConfigured}>{status?.imageDbConfigured ? 'Đã nối kho ảnh' : 'Chưa nối kho ảnh'}</Badge>
          {status?.embedMissing !== null && status?.embedMissing !== undefined && (
            <span className="px-3 py-1.5 rounded-lg text-xs font-bold border bg-slate-50 text-slate-600 border-slate-200">Ảnh thiếu vector: {status.embedMissing}</span>
          )}
        </div>
        <div>
          <label className={labelCls} htmlFor="mb-image-url">URL project Supabase ảnh</label>
          <input id="mb-image-url" value={cfg.imageDbUrl || ''} disabled={!canData} autoCapitalize="none"
            onChange={(e) => setField('imageDbUrl', e.target.value)} placeholder="https://xxxx.supabase.co" className={inputCls} />
        </div>
        {canData && (
          <div>
            <label className={labelCls} htmlFor="mb-image-key">Khóa service_role{status?.imageDbConfigured ? ' (đã cài, dán để thay)' : ''}</label>
            <input id="mb-image-key" {...secretProps} value={imageDbKey}
              onChange={(e) => setImageDbKey(e.target.value)}
              placeholder={status?.imageDbConfigured ? 'Đã cài khóa, dán để thay' : 'Dán khóa service_role vào đây'} className={inputCls} />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          {canData && <button type="button" disabled={busy} className={btnDark} onClick={saveImageDb}>Lưu cấu hình ảnh</button>}
          {canData && (
            <button type="button" disabled={busy} className={btn}
              onClick={async () => {
                setBusy(true); setImageMsg('Đang đồng bộ ảnh sản phẩm từ Nhanh, chờ một lúc...');
                try {
                  const d = await botInvoke({ action: 'sync_product_images' });
                  const count = d?.synced ?? d?.count ?? d?.total;
                  setImageMsg(d?.message || (count != null ? `Đã đồng bộ ${count} sản phẩm từ Nhanh.` : 'Đã đồng bộ ảnh sản phẩm từ Nhanh.'));
                  await loadStatus();
                } catch (e) { setImageMsg('Lỗi: ' + (e.message || e)); }
                finally { setBusy(false); }
              }}>Đồng bộ ảnh từ Nhanh</button>
          )}
          {canData && <button type="button" disabled={busy} className={btn} onClick={embedImages}>Tạo vector ảnh</button>}
          <button type="button" disabled={busy} className={btn} onClick={checkBotDb}>Kiểm tra DB-BOT</button>
        </div>
        <p className="text-xs text-slate-500">
          Chuyển data/clear bản cũ/quay lui DB-BOT là thao tác nặng, chỉ làm trên máy tính (Admin desktop), mobile chỉ kiểm tra.
        </p>
        {imageMsg && (
          <div className={`p-3 rounded-xl text-sm font-bold border ${imageMsg.startsWith('Lỗi') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>{imageMsg}</div>
        )}
      </div>
    </div>
  );

  // ---------- Lịch báo cáo & Lịch lệnh / Telegram ----------
  const reportsTab = (
    <div className="[&_input]:text-base [&_select]:text-base [&_textarea]:text-base [&_button]:min-h-11 [&_input]:max-w-full [&_select]:max-w-full">
      <ScheduledCommands readOnly={!canReports} mobile />
      <ReportSettings readOnly={!canReports} mobile isOwner={isOwner} />
    </div>
  );
  const telegramTab = (
    <div className="space-y-3">
      <ToggleRow label="Bot Telegram" desc="Bot in đơn sàn từ xa. Cài đặt chi tiết (email máy in, lọc đơn) dùng lệnh /setting ngay trong Telegram. Tắt ở đây thì bot không xử lý tin nhắn nữa."
        checked={status?.telegramEnabled !== false} disabled={busy || !canTelegram}
        onChange={(c) => run(() => botInvoke({ action: 'save_telegram_enabled', enabled: c }),
          c ? 'Đã bật bot Telegram.' : 'Đã tắt bot Telegram.')} />
      {!canTelegram && <p className="text-xs text-slate-500">Chỉ xem: cần quyền bot.telegram để bật/tắt.</p>}
    </div>
  );

  return (
    <div className="space-y-3 pb-2">
      <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
        {subs.map(({ id, label }) => (
          <button key={id} type="button" onClick={() => switchSub(id)}
            className={`min-h-11 px-3 py-2 rounded-xl text-[13px] font-bold whitespace-nowrap border ${activeSub === id ? 'bg-slate-900 text-white border-slate-900' : 'bg-white text-slate-600 border-slate-200'}`}>{label}{dirty ? ' •' : ''}</button>
        ))}
      </div>
      {readOnlyNote && (
        <div className="p-3 rounded-xl text-sm font-bold bg-slate-50 border border-slate-200 text-slate-600">
          Quyền admin.zalo_bot là quyền xem: mục nào chưa có quyền bot.* tương ứng thì chỉ xem, không sửa được.
        </div>
      )}
      {msg && (
        <div className={`p-3 rounded-xl font-bold text-sm border whitespace-pre-line ${msg.startsWith('Lỗi') ? 'bg-red-50 border-red-200 text-red-700' : 'bg-emerald-50 border-emerald-200 text-emerald-700'}`}>{msg}</div>
      )}
      {!status
        ? <div className="text-sm text-slate-500 py-4 text-center">Đang tải trạng thái bot...</div>
        : (
          <>
            {activeSub === 'connect' && connectTab}
            {activeSub === 'ai' && aiTab}
            {activeSub === 'members' && membersTab}
            {activeSub === 'data' && dataTab}
            <div className={activeSub === 'reports' ? '' : 'hidden'}>{reportsTab}</div>
            {activeSub === 'telegram' && telegramTab}
          </>
        )}
      {dirty && (
        <div className="sticky bottom-20 z-20 flex items-center gap-2 bg-slate-900 text-white rounded-2xl p-3 shadow-lg">
          <span className="flex-1 text-sm font-bold">Có thay đổi chưa lưu</span>
          <button type="button" disabled={busy} className="min-h-11 px-3.5 py-2.5 bg-white/10 border border-white/30 text-white text-sm font-bold rounded-xl disabled:opacity-50"
            onClick={() => setDraft(baseline)}>Hoàn tác</button>
          <button type="button" disabled={busy} className="min-h-11 px-4 py-2.5 bg-emerald-600 text-white text-sm font-bold rounded-xl disabled:opacity-50"
            onClick={saveDraft}>{busy ? 'Đang lưu...' : 'Lưu thay đổi'}</button>
        </div>
      )}
    </div>
  );
}
