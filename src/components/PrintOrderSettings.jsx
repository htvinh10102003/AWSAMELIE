// Cài đặt in đơn dùng chung cho trang Đơn hàng và Admin > Vận hành đơn:
// cảnh báo khách/SĐT khi in (rule CRUD) + vùng overlay ghi chú lên nhãn
// sàn. Mẫu bill lấy từ Nhanh.vn; lọc & ưu tiên ở Admin.
// Xem: tài khoản có quyền in/Đơn hàng (RLS chặn phía DB).
// Sửa: canEdit = config.edit_sensitive (RLS cũng chặn phía DB).
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, MapPin, Plus, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  ALERT_CHANNELS, ALERT_ACTIONS, BILL_NOTE_MODES, alertActionOfRule, billNoteModeOfRule,
  validateAlertRuleInput, alertRulePayload, findDuplicateRule,
  DEFAULT_BILL_NOTE_HTML, BILL_NOTE_STYLE_PRESETS, normalizeBillNoteStyle, renderBillNoteHtml,
  BILL_NOTE_POSITION_SURFACES, DEFAULT_BILL_NOTE_POSITION, normalizeBillNotePosition,
} from '../lib/printCustomerAlerts';
import {
  DEFAULT_LOCATION_OVERLAY_CONFIG,
  LOCATION_OVERLAY_CONFIG_KEY,
  LOCATION_OVERLAY_SURFACES,
  formatLocationOverlayLine,
  normalizeLocationOverlayConfig,
} from '../lib/locationOverlay';
import LocationOverlayControls from './LocationOverlayControls';

const EMPTY_FORM = { customer_name: '', phone: '', note: '', action: 'both', bill_note_mode: 'fixed', bill_note_text: '', bill_note_marker: '#', bill_note_template: '{value}', bill_note_html: DEFAULT_BILL_NOTE_HTML, bill_note_style: { ...BILL_NOTE_STYLE_PRESETS[0].style }, bill_note_position: normalizeBillNotePosition(null), sample_note: 'HPW #4435', channels: ['all'], enabled: true };
const inputCls = 'w-full px-3 py-2 border border-slate-200 rounded-lg text-sm outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 font-medium';

export default function PrintOrderSettings({ canEdit = false, userEmail = '' }) {
  const [rules, setRules] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [form, setForm] = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [overlayCfg, setOverlayCfg] = useState(null);
  const [overlayMsg, setOverlayMsg] = useState('');
  const [locationSurface, setLocationSurface] = useState('shopee');
  const [locationCfg, setLocationCfg] = useState(() => normalizeLocationOverlayConfig(null));
  const [locationMsg, setLocationMsg] = useState('');
  const [noteSurface, setNoteSurface] = useState('bill');
  const noteDragRef = useRef(null);

  const load = async () => {
    const { data, error } = await supabase.from('print_customer_alerts')
      .select('*').order('created_at', { ascending: true });
    if (error) { setLoadError(error.message); setRules([]); return; }
    setLoadError('');
    setRules(data || []);
  };

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- tải rule khi mở panel
    load();
    supabase.from('system_configs').select('value')
      .eq('key', 'print_alert_overlay_config').maybeSingle()
      .then(({ data }) => {
        let parsed;
        try { parsed = JSON.parse(data?.value || '{}'); } catch { parsed = {}; }
        setOverlayCfg({ x: 10, yTop: '', width: '', fontSize: 14, maxLines: 3, ...(parsed.default || {}) });
      })
      .catch(() => setOverlayCfg({ x: 10, yTop: '', width: '', fontSize: 14, maxLines: 3 }));
    supabase.from('system_configs').select('value')
      .eq('key', LOCATION_OVERLAY_CONFIG_KEY).maybeSingle()
      .then(({ data }) => setLocationCfg(normalizeLocationOverlayConfig(data?.value)))
      .catch(() => setLocationCfg(normalizeLocationOverlayConfig(null)));
  }, []);

  const toggleChannel = (id) => {
    setForm((f) => {
      if (id === 'all') return { ...f, channels: ['all'] };
      const rest = f.channels.filter((c) => c !== 'all' && c !== id);
      const next = f.channels.includes(id) ? rest : [...rest, id];
      return { ...f, channels: next.length ? next : ['all'] };
    });
  };

  const handleSave = async () => {
    const err = validateAlertRuleInput(form);
    if (err) { setMsg(err); return; }
    const payload = alertRulePayload(form, userEmail || undefined);
    const dup = findDuplicateRule(rules || [], payload, editingId);
    if (dup) { setMsg('Đã có rule giống hệt (tên/SĐT + nội dung + kênh), không lưu trùng.'); return; }
    setSaving(true); setMsg('');
    try {
      if (editingId) {
        const { error } = await supabase.from('print_customer_alerts')
          .update(payload).eq('id', editingId);
        if (error) throw error;
      } else {
        const { error } = await supabase.from('print_customer_alerts')
          .insert({ ...payload, created_by: userEmail || null });
        if (error) throw error;
      }
      setForm(EMPTY_FORM); setEditingId(null);
      setMsg('Đã lưu rule cảnh báo.');
      await load();
    } catch (e) { setMsg('Lỗi: ' + e.message); }
    setSaving(false);
  };

  const handleDelete = async (rule) => {
    setSaving(true); setMsg('');
    const { error } = await supabase.from('print_customer_alerts')
      .delete().eq('id', rule.id);
    if (error) setMsg('Lỗi: ' + error.message);
    else { setMsg('Đã xóa rule.'); if (editingId === rule.id) { setEditingId(null); setForm(EMPTY_FORM); } await load(); }
    setSaving(false);
  };

  const handleToggleEnabled = async (rule) => {
    const { error } = await supabase.from('print_customer_alerts')
      .update({ enabled: !rule.enabled, updated_by: userEmail || null }).eq('id', rule.id);
    if (error) setMsg('Lỗi: ' + error.message);
    else await load();
  };

  const handleSaveOverlay = async () => {
    const num = (v) => (v === '' || v === null || v === undefined ? null : Number(v));
    const cfg = {
      default: {
        x: num(overlayCfg.x) ?? 10,
        yTop: num(overlayCfg.yTop),
        width: num(overlayCfg.width),
        fontSize: Math.min(20, Math.max(10, num(overlayCfg.fontSize) || 14)),
        maxLines: Math.min(4, Math.max(1, num(overlayCfg.maxLines) || 3)),
      },
    };
    setSaving(true); setOverlayMsg('');
    const { error } = await supabase.from('system_configs')
      .upsert({ key: 'print_alert_overlay_config', value: JSON.stringify(cfg) }, { onConflict: 'key' });
    setOverlayMsg(error ? 'Lỗi: ' + error.message : 'Đã lưu vùng ghi chú trên nhãn.');
    setSaving(false);
  };

  const handleSaveLocationOverlay = async () => {
    const cfg = normalizeLocationOverlayConfig(locationCfg);
    setSaving(true); setLocationMsg('');
    const { error } = await supabase.from('system_configs')
      .upsert({ key: LOCATION_OVERLAY_CONFIG_KEY, value: JSON.stringify(cfg) }, { onConflict: 'key' });
    if (!error) setLocationCfg(cfg);
    setLocationMsg(error ? 'Lỗi: ' + error.message : 'Đã lưu vị trí khung sản phẩm + kệ.');
    setSaving(false);
  };


  const noteMeta = BILL_NOTE_POSITION_SURFACES.find((m) => m.id === noteSurface) || BILL_NOTE_POSITION_SURFACES[0];
  const setNotePos = (patch) => setForm((f) => {
    const cur = normalizeBillNotePosition(f.bill_note_position);
    return { ...f, bill_note_position: normalizeBillNotePosition({ ...cur, [noteMeta.id]: { ...cur[noteMeta.id], ...patch } }) };
  });
  const startNoteDrag = (mode, pos) => (e) => {
    e.preventDefault(); e.stopPropagation();
    const page = e.currentTarget.closest('[data-note-page]');
    if (!page) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    noteDragRef.current = { mode, startX: e.clientX, startY: e.clientY, rect: page.getBoundingClientRect(), pos: { ...pos } };
  };
  const moveNoteDrag = (e) => {
    const d = noteDragRef.current;
    if (!d) return;
    const dx = ((e.clientX - d.startX) / d.rect.width) * noteMeta.pageWidth;
    const dy = ((e.clientY - d.startY) / d.rect.height) * noteMeta.pageHeight;
    if (d.mode === 'resize') setNotePos({ width: Math.round(d.pos.width + dx) });
    else setNotePos({ x: Math.round(d.pos.x + dx), yTop: Math.round(d.pos.yTop + dy) });
  };
  const endNoteDrag = () => { noteDragRef.current = null; };

  if (rules === null) {
    return <p className="text-sm text-slate-500 flex items-center gap-2"><Loader2 size={15} className="animate-spin" /> Đang tải cài đặt in đơn...</p>;
  }

  return (
    <div className="space-y-8">
      <div>
        <h3 className="text-sm font-bold text-slate-800 mb-1 flex items-center gap-2">
          <AlertTriangle size={16} className="text-amber-600" /> Cảnh báo khách / SĐT khi in
        </h3>
        <p className="text-xs text-slate-500 mb-4">
          Đơn khớp tên hoặc SĐT (khớp một trong hai) sẽ chạy hành động đã chọn: nhắc nhở trước khi in, chèn ghi chú to lên nhãn sàn/bill, hoặc cả hai.
          Không có dấu * thì khớp toàn bộ; *cụm* là chứa cụm, cụm* là bắt đầu bằng, *cụm là kết thúc bằng. Tên bỏ dấu khi so khớp; SĐT +84 đổi về 0.
          Một đơn khớp nhiều rule chèn bill thì chỉ in một khung của rule mạnh nhất: khớp toàn bộ mạnh hơn bắt đầu/kết thúc bằng, mạnh hơn chứa cụm; rule trích dữ liệu riêng của đơn mạnh hơn rule cố định cùng mức khớp.
          {!canEdit && ' Tài khoản của bạn chỉ xem, sửa cần quyền config.edit_sensitive.'}
        </p>
        {loadError && (
          <p className="text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 mb-4">
            Không tải được danh sách cảnh báo: {loadError}. Nếu chưa chạy migration 20261228_print_customer_alerts.sql thì các cửa in đang dừng theo fail-closed.
          </p>
        )}
        <div className="space-y-2 mb-5">
          {rules.length === 0 && !loadError && <p className="text-sm text-slate-400">Chưa có rule cảnh báo nào.</p>}
          {rules.map((r) => (
            <div key={r.id} className={`flex flex-wrap items-center gap-3 p-3 rounded-xl border ${r.enabled ? 'bg-amber-50/60 border-amber-200' : 'bg-slate-50 border-slate-200 opacity-70'}`}>
              <div className="flex-1 min-w-[220px]">
                <p className="text-sm font-bold text-slate-800">
                  {r.customer_name || '—'}{r.phone ? ` · ${r.phone}` : ''}
                  <span className="ml-2 text-xs font-medium text-slate-500">
                    {(Array.isArray(r.channels) ? r.channels : ['all']).map((c) => ALERT_CHANNELS.find((a) => a.id === c)?.label || c).join(', ')}
                  </span>
                  <span className="ml-2 px-2 py-0.5 rounded-full bg-white border border-amber-300 text-[11px] font-bold text-amber-800">
                    {ALERT_ACTIONS.find((a) => a.id === alertActionOfRule(r))?.label}
                  </span>
                </p>
                <p className="text-sm text-slate-700">{r.note}</p>
                {alertActionOfRule(r) !== 'remind' && (
                  <p className="text-xs font-semibold text-amber-800">
                    Chèn bill: {billNoteModeOfRule(r) === 'extract'
                      ? `trích sau “${r.bill_note_marker || '#'}” theo mẫu “${r.bill_note_template || '{value}'}”`
                      : `“${r.bill_note_text || r.note}”`} · khung {normalizeBillNoteStyle(r.bill_note_style).icon} · vị trí Bill X{normalizeBillNotePosition(r.bill_note_position).bill.x}/Y{normalizeBillNotePosition(r.bill_note_position).bill.yTop}/rộng {normalizeBillNotePosition(r.bill_note_position).bill.width}
                  </p>
                )}
                <p className="text-xs text-slate-400">
                  {r.updated_by ? `Sửa bởi ${r.updated_by}` : ''}{r.updated_at ? ` · ${new Date(r.updated_at).toLocaleString('vi-VN')}` : ''}
                </p>
              </div>
              {canEdit && (
                <div className="flex items-center gap-2">
                  <button onClick={() => handleToggleEnabled(r)} disabled={saving} className="px-3 py-1.5 bg-white border border-slate-300 text-xs font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50">
                    {r.enabled ? 'Tắt' : 'Bật'}
                  </button>
                  <button onClick={() => { setEditingId(r.id); setForm({ customer_name: r.customer_name || '', phone: r.phone || '', note: r.note || '', action: alertActionOfRule(r), bill_note_mode: billNoteModeOfRule(r), bill_note_text: r.bill_note_text || '', bill_note_marker: r.bill_note_marker || '#', bill_note_template: r.bill_note_template || '{value}', bill_note_html: r.bill_note_html || DEFAULT_BILL_NOTE_HTML, bill_note_style: normalizeBillNoteStyle(r.bill_note_style), bill_note_position: normalizeBillNotePosition(r.bill_note_position), sample_note: 'HPW #4435', channels: Array.isArray(r.channels) && r.channels.length ? r.channels : ['all'], enabled: r.enabled }); setMsg(''); }} disabled={saving} className="px-3 py-1.5 bg-white border border-slate-300 text-xs font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50">Sửa</button>
                  <button onClick={() => handleDelete(r)} disabled={saving} className="px-3 py-1.5 bg-white border border-red-300 text-red-600 text-xs font-bold rounded-lg hover:bg-red-50 disabled:opacity-50 flex items-center gap-1">
                    <Trash2 size={13} /> Xóa
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        {canEdit && (
          <div className="border border-slate-200 rounded-2xl p-4 space-y-3 bg-white">
            <p className="text-sm font-bold text-slate-800">{editingId ? 'Sửa rule' : 'Thêm rule'} (ít nhất tên hoặc SĐT)</p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} placeholder="Tên khách hoặc *cụm tên* (ví dụ *Nguyễn*)" className={inputCls} />
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="SĐT hoặc *cụm số* (ví dụ 0901234567, *0901*)" className={inputCls} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-500">Hành động:</span>
              {ALERT_ACTIONS.map((a) => (
                <button key={a.id} type="button" onClick={() => setForm({ ...form, action: a.id })}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${form.action === a.id ? 'bg-amber-600 text-white border-amber-600' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                  {a.label}
                </button>
              ))}
            </div>
            {form.action !== 'note' && (
              <label className="block">
                <span className="text-xs font-bold text-slate-500 block mb-1">Nội dung nhắc nhở trước khi in</span>
                <textarea value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Ví dụ: Kiểm tra kỹ địa chỉ quốc tế trước khi in" rows={2} className={inputCls} />
              </label>
            )}
            {form.action !== 'remind' && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-bold text-slate-600">Nội dung chèn lên bill:</span>
                  {BILL_NOTE_MODES.map((m) => (
                    <button key={m.id} type="button" onClick={() => setForm({ ...form, bill_note_mode: m.id })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${form.bill_note_mode === m.id ? 'bg-amber-600 text-white border-amber-600' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                      {m.label}
                    </button>
                  ))}
                </div>
                {form.bill_note_mode === 'fixed' ? (
                  <textarea value={form.bill_note_text} onChange={(e) => setForm({ ...form, bill_note_text: e.target.value })}
                    placeholder="Ghi cố định lên mọi bill khớp rule, ví dụ: HPW - kiểm tra địa chỉ China" rows={2} className={inputCls} />
                ) : (
                  <>
                    <div className="grid grid-cols-1 md:grid-cols-[160px_1fr] gap-3">
                      <label className="block">
                        <span className="text-xs font-bold text-slate-500 block mb-1">Dấu mốc</span>
                        <input value={form.bill_note_marker} onChange={(e) => setForm({ ...form, bill_note_marker: e.target.value })} placeholder="#" className={inputCls} />
                      </label>
                      <label className="block">
                        <span className="text-xs font-bold text-slate-500 block mb-1">Mẫu chèn bill</span>
                        <input value={form.bill_note_template} onChange={(e) => setForm({ ...form, bill_note_template: e.target.value })} placeholder="{value} hoặc HPW #{value}" className={inputCls} />
                      </label>
                    </div>
                    <p className="text-xs text-slate-500">Hệ thống lấy dãy đầu tiên ngay sau dấu mốc trong ghi chú đơn. Không có dấu mốc/dãy thì không chèn, không tự đoán.</p>
                    <label className="block">
                      <span className="text-xs font-bold text-slate-500 block mb-1">Ghi chú đơn mẫu để xem trước</span>
                      <input value={form.sample_note} onChange={(e) => setForm({ ...form, sample_note: e.target.value })} placeholder="HPW #4435" className={inputCls} />
                    </label>
                  </>
                )}
                <div className="space-y-3 rounded-xl border border-amber-300 bg-white p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-bold text-slate-600">Form mẫu ghi chú:</span>
                    {BILL_NOTE_STYLE_PRESETS.map((preset) => (
                      <button key={preset.id} type="button"
                        onClick={() => setForm({ ...form, bill_note_style: { ...preset.style } })}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold border bg-white border-slate-300 text-slate-700 hover:bg-slate-50">
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {[['borderColor', 'Màu viền'], ['backgroundColor', 'Màu nền'], ['textColor', 'Màu chữ']].map(([key, label]) => (
                      <label key={key} className="block">
                        <span className="text-xs font-bold text-slate-500 block mb-1">{label}</span>
                        <input type="color" value={normalizeBillNoteStyle(form.bill_note_style)[key]}
                          onChange={(e) => setForm({ ...form, bill_note_style: { ...normalizeBillNoteStyle(form.bill_note_style), [key]: e.target.value } })}
                          className="h-10 w-full cursor-pointer rounded-lg border border-slate-200 bg-white p-1" />
                      </label>
                    ))}
                    <label className="block">
                      <span className="text-xs font-bold text-slate-500 block mb-1">Dấu nổi bật</span>
                      <input value={normalizeBillNoteStyle(form.bill_note_style).icon} maxLength={3}
                        onChange={(e) => setForm({ ...form, bill_note_style: { ...normalizeBillNoteStyle(form.bill_note_style), icon: e.target.value } })}
                        className={inputCls} />
                    </label>
                    {[['borderWidth', 'Độ dày viền', 1, 8], ['fontSize', 'Cỡ chữ', 10, 28], ['iconSize', 'Cỡ dấu !', 18, 48]].map(([key, label, min, max]) => (
                      <label key={key} className="block">
                        <span className="text-xs font-bold text-slate-500 block mb-1">{label}: {normalizeBillNoteStyle(form.bill_note_style)[key]}</span>
                        <input type="range" min={min} max={max} value={normalizeBillNoteStyle(form.bill_note_style)[key]}
                          onChange={(e) => setForm({ ...form, bill_note_style: { ...normalizeBillNoteStyle(form.bill_note_style), [key]: Number(e.target.value) } })}
                          className="w-full accent-amber-600" />
                      </label>
                    ))}
                  </div>
                  <label className="block">
                    <span className="text-xs font-bold text-slate-500 block mb-1">HTML mẫu an toàn — dùng {'{note}'} cho nội dung chèn</span>
                    <textarea value={form.bill_note_html} rows={3} spellCheck={false}
                      onChange={(e) => setForm({ ...form, bill_note_html: e.target.value })}
                      placeholder={DEFAULT_BILL_NOTE_HTML} className={`${inputCls} font-mono text-xs`} />
                    <span className="text-[11px] text-slate-400">Chỉ giữ div/span/b/strong/br và style trình bày an toàn; script, link, ảnh, sự kiện onclick… tự bị loại.</span>
                  </label>
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-slate-600">Vị trí khung trên bill/nhãn (lưu theo rule này):</span>
                      {BILL_NOTE_POSITION_SURFACES.map((m) => (
                        <button key={m.id} type="button" onClick={() => setNoteSurface(m.id)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${noteSurface === m.id ? 'bg-amber-600 text-white border-amber-600' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                          {m.label}
                        </button>
                      ))}
                    </div>
                    {(() => {
                      const meta = BILL_NOTE_POSITION_SURFACES.find((m) => m.id === noteSurface) || BILL_NOTE_POSITION_SURFACES[0];
                      const positions = normalizeBillNotePosition(form.bill_note_position);
                      const pos = positions[meta.id];
                      const style = normalizeBillNoteStyle(form.bill_note_style);
                      const html = renderBillNoteHtml(form, { description: form.sample_note });
                      const setPos = setNotePos;
                      const onPointer = (mode) => startNoteDrag(mode, pos);
                      const onMove = moveNoteDrag;
                      const endDrag = endNoteDrag;
                      return (
                        <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4 items-start">
                          <div data-note-page className="relative mx-auto w-full max-w-[300px] overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm touch-none select-none"
                            style={{ aspectRatio: `${meta.pageWidth} / ${meta.pageHeight}`, containerType: 'inline-size' }}
                            onPointerMove={onMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
                            <div className="absolute left-[8%] right-[8%] top-[4%] h-[9%] bg-[repeating-linear-gradient(90deg,#111_0_2px,transparent_2px_5px)]" />
                            <div className="absolute left-[8%] right-[8%] top-[15%] border-t border-slate-300 pt-2 text-[10px] font-bold text-slate-500">
                              {meta.id === 'bill' ? 'BILL NHANH · THÔNG TIN ĐƠN' : meta.id === 'k80' ? 'BILL K80 · THÔNG TIN ĐƠN' : 'MÃ VẬN ĐƠN · ĐỊA CHỈ · QR'}
                            </div>
                            {meta.id === 'k80' ? (
                              <div className="absolute left-[8%] right-[8%] border-t border-dashed border-slate-400 pt-1 text-[10px] text-slate-400" style={{ top: `${(meta.contentBottom / meta.pageHeight) * 100}%` }}>Cuối nội dung bill</div>
                            ) : (
                              <div className="absolute left-[8%] right-[8%] bottom-[5%] border-t border-slate-300 pt-2 text-[10px] text-slate-400">Chỉ dẫn giao hàng / COD</div>
                            )}
                            {html ? (
                              <div role="button" aria-label="Kéo để chọn vị trí khung ghi chú" title="Kéo khung để chọn vị trí"
                                onPointerDown={onPointer('move')}
                                className="absolute flex cursor-move items-center gap-[3cqw] break-words"
                                style={{
                                  left: `${(pos.x / meta.pageWidth) * 100}%`, top: `${(((meta.id === 'k80' && pos.anchor !== 'page' ? meta.contentBottom + pos.yTop : pos.yTop)) / meta.pageHeight) * 100}%`,
                                  width: `${(pos.width / meta.pageWidth) * 100}%`,
                                  border: `${style.borderWidth}px solid ${style.borderColor}`, backgroundColor: style.backgroundColor,
                                  color: style.textColor, fontSize: `${(style.fontSize / meta.pageWidth) * 100}cqw`, fontWeight: 800, padding: '2.5cqw',
                                }}>
                                <span className="flex shrink-0 items-center justify-center rounded-full text-white"
                                  style={{ width: `${((style.iconSize + 14) / meta.pageWidth) * 100}cqw`, height: `${((style.iconSize + 14) / meta.pageWidth) * 100}cqw`, backgroundColor: style.borderColor, fontSize: `${(style.iconSize / meta.pageWidth) * 100}cqw`, lineHeight: 1 }}>
                                  {style.icon}
                                </span>
                                <span className="min-w-0" dangerouslySetInnerHTML={{ __html: html }} />
                                <span aria-hidden="true" title="Kéo để đổi chiều rộng" onPointerDown={onPointer('resize')}
                                  className="absolute -bottom-2 -right-2 h-5 w-5 cursor-ew-resize rounded-full border-2 border-white bg-amber-600 shadow" />
                              </div>
                            ) : <p className="absolute inset-x-3 bottom-3 text-sm font-bold text-slate-500">Chưa trích được nội dung từ ghi chú mẫu</p>}
                          </div>
                          <div className="space-y-3">
                            <div className="grid grid-cols-3 gap-3">
                              {[['x', 'X (pt)'], ['yTop', meta.id === 'k80' ? 'Y dưới nội dung (pt)' : 'Y từ trên (pt)'], ['width', 'Chiều rộng (pt)']].map(([key, label]) => (
                                <label key={key} className="block">
                                  <span className="text-xs font-bold text-slate-500 block mb-1">{label}</span>
                                  <input type="number" value={pos[key]} onChange={(e) => setPos({ [key]: Number(e.target.value) })} className={inputCls} />
                                </label>
                              ))}
                            </div>
                            <p className="text-xs text-slate-500">Kéo khung trên preview để đặt vị trí, kéo chấm cam ở góc để đổi chiều rộng. Mỗi mặt in (Bill A6/K80/Shopee/TikTok/Lazada) lưu vị trí riêng trong rule này; K80 rộng 80mm, dài theo nội dung nên Y là khoảng cách từ cuối nội dung bill (8pt là ngay dưới bill, số âm là kéo lên trên phần cuối bill); trang thật khác khổ tự co ngang theo tỉ lệ.</p>
                            <div className="flex flex-wrap gap-2">
                              <button type="button" onClick={() => setPos({ ...DEFAULT_BILL_NOTE_POSITION[meta.id] })}
                                className="px-3 py-1.5 rounded-lg text-xs font-bold border bg-white border-slate-300 text-slate-700 hover:bg-slate-50">Mặc định mặt này</button>
                              <button type="button" onClick={() => setForm((f) => ({ ...f, bill_note_position: Object.fromEntries(BILL_NOTE_POSITION_SURFACES.map((m) => [m.id, { ...pos }])) }))}
                                className="px-3 py-1.5 rounded-lg text-xs font-bold border bg-white border-slate-300 text-slate-700 hover:bg-slate-50">Áp vị trí này cho mọi mặt in</button>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-slate-500">Kênh:</span>
              {ALERT_CHANNELS.map((c) => (
                <button key={c.id} type="button" onClick={() => toggleChannel(c.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${form.channels.includes(c.id) ? 'bg-slate-900 text-white border-slate-900' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                  {c.label}
                </button>
              ))}
              <label className="flex items-center gap-2 text-xs font-bold text-slate-600 ml-2 cursor-pointer">
                <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="w-4 h-4 accent-slate-700" /> Bật rule
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button onClick={handleSave} disabled={saving} className="px-4 py-2 bg-slate-900 text-white text-sm font-bold rounded-lg hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2">
                <Plus size={15} /> {editingId ? 'Lưu thay đổi' : 'Thêm rule'}
              </button>
              {editingId && (
                <button onClick={() => { setEditingId(null); setForm(EMPTY_FORM); }} className="px-4 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg text-slate-700 hover:bg-slate-50">Hủy sửa</button>
              )}
              {msg && <span className="text-sm font-medium text-slate-700">{msg}</span>}
            </div>
          </div>
        )}
        {!canEdit && msg && <p className="text-sm font-medium text-slate-700">{msg}</p>}
      </div>

      <div className="border-t border-slate-200 pt-6">
        <h3 className="text-sm font-bold text-slate-800 mb-1 flex items-center gap-2">
          <MapPin size={16} className="text-emerald-600" /> Khung sản phẩm + vị trí kệ
        </h3>
        <p className="text-xs text-slate-500 mb-4">
          Áp dụng cho Bill có vị trí và In mã sàn chèn vị trí. X/Y tính từ góc trên-trái (pt).
          Mặc định hộp nhỏ nằm ở vùng nội dung phụ, tránh barcode, địa chỉ, QR và COD.
          Sản phẩm chưa gán kệ sẽ in rõ “Chưa có vị trí”.
        </p>
        <div className="flex flex-wrap gap-2 mb-4">
          {LOCATION_OVERLAY_SURFACES.map((surface) => (
            <button key={surface.id} type="button" onClick={() => setLocationSurface(surface.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold border ${locationSurface === surface.id ? 'bg-emerald-600 border-emerald-600 text-white' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
              {surface.label}
            </button>
          ))}
        </div>
        {(() => {
          const meta = LOCATION_OVERLAY_SURFACES.find((surface) => surface.id === locationSurface);
          const cfg = locationCfg[locationSurface];
          const sample = [
            { name: 'LAHEA 710 - Xanh cốm - L', quantity: 1, location: 'K-4' },
            { name: 'THORA 719 - Tím ren trắng - M', quantity: 1, location: 'K-4' },
            { name: 'BROWNY 810 - Xanh baby - L', quantity: 1, location: 'K-7' },
            { name: 'QUILA 834 - Tím - L', quantity: 1, location: '' },
          ];
          return (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-5 items-start">
              <div className="space-y-4">
                <LocationOverlayControls
                  cfg={cfg}
                  disabled={!canEdit}
                  onChange={(patch) => setLocationCfg((prev) => ({
                    ...prev,
                    [locationSurface]: { ...prev[locationSurface], ...patch },
                  }))}
                  onReset={() => setLocationCfg((prev) => ({ ...prev, [locationSurface]: { ...DEFAULT_LOCATION_OVERLAY_CONFIG[locationSurface] } }))}
                  canSave={canEdit}
                  onSave={handleSaveLocationOverlay}
                  saving={saving}
                  message={locationMsg}
                  saveLabel="Lưu khung vị trí"
                />
                <p className="text-xs text-slate-500">
                  Đây là vị trí mặc định. Khi in bill/mã sàn có vị trí, popup xem trước trên trang thật cho kéo khung lại trước khi in.
                </p>
              </div>
              <div>
                <p className="text-xs font-bold text-slate-500 mb-2">Xem trước {meta.label}</p>
                <div className="relative mx-auto w-full max-w-[300px] overflow-hidden rounded-lg border border-slate-300 bg-white shadow-sm"
                  style={{ aspectRatio: `${meta.pageWidth} / ${meta.pageHeight}`, containerType: 'inline-size' }}>
                  <div className="absolute left-[8%] right-[8%] top-[4%] h-[9%] bg-[repeating-linear-gradient(90deg,#111_0_2px,transparent_2px_5px)]" />
                  <div className="absolute left-[8%] right-[8%] top-[15%] border-t border-slate-300 pt-2 text-[10px] font-bold text-slate-500">
                    {locationSurface === 'bill' ? 'BILL NHANH · THÔNG TIN ĐƠN' : 'MÃ VẬN ĐƠN · ĐỊA CHỈ · QR'}
                  </div>
                  <div className="absolute left-[8%] right-[8%] bottom-[5%] border-t border-slate-300 pt-2 text-[10px] text-slate-400">
                    Chỉ dẫn giao hàng / COD
                  </div>
                  <div className="absolute border border-black bg-white px-1 py-0.5 font-bold leading-[1.22] text-slate-950 shadow-sm"
                    style={{
                      left: `${(cfg.x / meta.pageWidth) * 100}%`,
                      top: `${(cfg.yTop / meta.pageHeight) * 100}%`,
                      width: `${(cfg.width / meta.pageWidth) * 100}%`,
                      fontSize: `${(cfg.fontSize / meta.pageWidth) * 100}cqw`,
                    }}>
                    {sample.map((line) => <div key={line.name}>{formatLocationOverlayLine(line)}</div>)}
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </div>

      <div className="border-t border-slate-200 pt-6">
        <h3 className="text-sm font-bold text-slate-800 mb-1">Vùng ghi chú to trên nhãn sàn</h3>
        <p className="text-xs text-slate-500 mb-4">
          Mặc định khung ở dải đáy nhãn để tránh barcode/QR phía trên. Đơn vị pt tính từ góc trên-trái;
          để trống Y/chiều rộng thì tự đặt đáy nhãn và gần hết chiều ngang. Phải in thử nhãn thật từng sàn
          để chắc khung không che barcode/COD/địa chỉ trước khi dùng chính thức.
        </p>
        {overlayCfg && (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              ['x', 'X (pt)'], ['yTop', 'Y từ trên (pt, trống = đáy)'], ['width', 'Chiều rộng (pt, trống = tự)'],
              ['fontSize', 'Cỡ chữ 10–20'], ['maxLines', 'Số dòng tối đa 1–4'],
            ].map(([key, label]) => (
              <label key={key} className="block">
                <span className="text-xs font-bold text-slate-500 block mb-1">{label}</span>
                <input type="number" value={overlayCfg[key] ?? ''} disabled={!canEdit}
                  onChange={(e) => setOverlayCfg({ ...overlayCfg, [key]: e.target.value })}
                  className={`${inputCls} disabled:opacity-50`} />
              </label>
            ))}
          </div>
        )}
        {canEdit && (
          <div className="flex items-center gap-3 mt-4">
            <button onClick={handleSaveOverlay} disabled={saving || !overlayCfg} className="px-4 py-2 bg-slate-900 text-white text-sm font-bold rounded-lg hover:bg-slate-800 disabled:opacity-50">Lưu vùng ghi chú</button>
            {overlayMsg && <span className="text-sm font-medium text-slate-700">{overlayMsg}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
