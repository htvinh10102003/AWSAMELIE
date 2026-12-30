import { RefreshCw, RotateCcw, Save } from 'lucide-react';

// Controls dùng chung cho Cài đặt in đơn (mặc định) và popup preview
// trước khi in (chỉnh cho lần in này / lưu mặc định). Một nguồn logic
// X/Y/rộng/cỡ chữ, tránh setting và popup lệch nhau.
export default function LocationOverlayControls({
  cfg,
  onChange,
  onReset,
  canSave = false,
  onSave,
  saving = false,
  message = '',
  disabled = false,
  saveLabel = 'Lưu cấu hình',
}) {
  const fields = [
    ['x', 'X (pt)', 0, 500, 1],
    ['yTop', 'Y từ trên (pt)', 0, 700, 1],
    ['width', 'Chiều rộng (pt)', 90, 340, 1],
    ['fontSize', 'Cỡ chữ', 7, 14, 0.5],
  ];
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        {fields.map(([key, label, min, max, step]) => (
          <label key={key} className="text-sm font-medium text-slate-700">
            {label}
            <input
              type="number"
              min={min}
              max={max}
              step={step}
              value={cfg?.[key] ?? ''}
              disabled={disabled}
              onChange={(e) => onChange({ [key]: e.target.value === '' ? '' : Number(e.target.value) })}
              className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg text-sm outline-none focus:border-emerald-600 disabled:opacity-50"
            />
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={onReset}
          disabled={disabled}
          className="px-3 py-2 bg-white border border-slate-300 text-sm font-bold rounded-lg hover:bg-slate-50 disabled:opacity-50 flex items-center gap-2"
        >
          <RotateCcw size={15} /> Mặc định gọn
        </button>
        {canSave ? (
          <button
            type="button"
            onClick={onSave}
            disabled={disabled || saving}
            className="px-3 py-2 bg-slate-900 text-white text-sm font-bold rounded-lg hover:bg-slate-800 disabled:opacity-50 flex items-center gap-2"
          >
            {saving ? <RefreshCw size={15} className="animate-spin" /> : <Save size={15} />} {saveLabel}
          </button>
        ) : (
          <span className="text-xs text-slate-500">Chỉnh tại đây chỉ áp dụng lần in này; lưu chung cần quyền config.edit_sensitive.</span>
        )}
        {message && <span className="text-sm font-medium text-slate-700">{message}</span>}
      </div>
    </div>
  );
}
