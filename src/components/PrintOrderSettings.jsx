// Cài đặt in đơn dùng chung cho trang Đơn hàng và Admin > Vận hành đơn:
// cảnh báo khách/SĐT khi in (rule CRUD) + vùng overlay ghi chú lên nhãn
// sàn. Mẫu bill lấy từ Nhanh.vn; lọc & ưu tiên ở Admin.
// Xem: tài khoản có quyền in/Đơn hàng (RLS chặn phía DB).
// Sửa: canEdit = config.edit_sensitive (RLS cũng chặn phía DB).
import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, MapPin, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  ALERT_CHANNELS, validateAlertRuleInput, alertRulePayload, findDuplicateRule,
} from '../lib/printCustomerAlerts';
import {
  DEFAULT_LOCATION_OVERLAY_CONFIG,
  LOCATION_OVERLAY_CONFIG_KEY,
  LOCATION_OVERLAY_SURFACES,
  formatLocationOverlayLine,
  normalizeLocationOverlayConfig,
} from '../lib/locationOverlay';

const EMPTY_FORM = { customer_name: '', phone: '', note: '', channels: ['all'], enabled: true };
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
          Đơn khớp tên hoặc SĐT (khớp một trong hai) sẽ hiện hộp xác nhận trước khi in và in ghi chú to lên nhãn sàn/bill.
          Tên so khớp toàn bộ sau khi bỏ dấu; SĐT so khớp toàn bộ số (+84 đổi về 0).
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
                </p>
                <p className="text-sm text-slate-700">{r.note}</p>
                <p className="text-xs text-slate-400">
                  {r.updated_by ? `Sửa bởi ${r.updated_by}` : ''}{r.updated_at ? ` · ${new Date(r.updated_at).toLocaleString('vi-VN')}` : ''}
                </p>
              </div>
              {canEdit && (
                <div className="flex items-center gap-2">
                  <button onClick={() => handleToggleEnabled(r)} disabled={saving} className="px-3 py-1.5 bg-white border border-slate-300 text-xs font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50">
                    {r.enabled ? 'Tắt' : 'Bật'}
                  </button>
                  <button onClick={() => { setEditingId(r.id); setForm({ customer_name: r.customer_name || '', phone: r.phone || '', note: r.note || '', channels: Array.isArray(r.channels) && r.channels.length ? r.channels : ['all'], enabled: r.enabled }); setMsg(''); }} disabled={saving} className="px-3 py-1.5 bg-white border border-slate-300 text-xs font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50">Sửa</button>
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
              <input value={form.customer_name} onChange={(e) => setForm({ ...form, customer_name: e.target.value })} placeholder="Tên khách (ví dụ Nguyễn Văn A)" className={inputCls} />
              <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="SĐT (ví dụ 0901234567 hoặc +84901234567)" className={inputCls} />
            </div>
            <textarea value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Nội dung nhắc khi in (bắt buộc, tối đa 500 ký tự; nhãn in tối đa vài dòng đầu)" rows={2} className={inputCls} />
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
          const update = (key, value) => setLocationCfg((prev) => ({
            ...prev,
            [locationSurface]: { ...prev[locationSurface], [key]: value === '' ? '' : Number(value) },
          }));
          return (
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-5 items-start">
              <div className="space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {[
                    ['x', 'X (pt)', 0, 500, 1],
                    ['yTop', 'Y từ trên (pt)', 0, 700, 1],
                    ['width', 'Chiều rộng (pt)', 90, 340, 1],
                    ['fontSize', 'Cỡ chữ', 7, 14, 0.5],
                  ].map(([key, label, min, max, step]) => (
                    <label key={key} className="block">
                      <span className="text-xs font-bold text-slate-500 block mb-1">{label}</span>
                      <input type="number" min={min} max={max} step={step} value={cfg[key]} disabled={!canEdit}
                        onChange={(e) => update(key, e.target.value)}
                        className={`${inputCls} disabled:opacity-50`} />
                    </label>
                  ))}
                </div>
                {canEdit ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <button onClick={handleSaveLocationOverlay} disabled={saving} className="px-4 py-2 bg-slate-900 text-white text-sm font-bold rounded-lg hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2">
                      <Save size={15} /> Lưu khung vị trí
                    </button>
                    <button type="button" disabled={saving}
                      onClick={() => setLocationCfg((prev) => ({ ...prev, [locationSurface]: { ...DEFAULT_LOCATION_OVERLAY_CONFIG[locationSurface] } }))}
                      className="px-4 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50 flex items-center gap-2">
                      <RotateCcw size={15} /> Mặc định gọn
                    </button>
                    {locationMsg && <span className="text-sm font-medium text-slate-700">{locationMsg}</span>}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">Tài khoản chỉ xem trước; lưu cần quyền config.edit_sensitive.</p>
                )}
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
