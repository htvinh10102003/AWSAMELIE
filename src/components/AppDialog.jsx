/* eslint-disable react-refresh/only-export-components */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';

const Ctx = createContext(null);
let bridge = null;

function call(method, options) {
  if (!bridge) return Promise.resolve(method === 'confirm' || method === 'danger' ? false : null);
  return bridge[method](options);
}
export const appAlert = (message, options = {}) => call('alert', { message, ...options });
export const appConfirm = (message, options = {}) => call('confirm', { message, ...options });
export const appDanger = (message, options = {}) => call('danger', { message, twoStep: true, ...options });
export const appPrompt = (message, options = {}) => call('prompt', { message, ...options });
export const appToast = (message, tone = 'info', options = {}) => bridge?.toast(typeof tone === 'object' ? { message, tone: tone.type || 'info', ...tone } : { message, tone, ...options });
export const useAppDialog = () => useContext(Ctx);

export function AppDialogProvider({ children }) {
  const [dialog, setDialog] = useState(null);
  const [step, setStep] = useState(1);
  const [value, setValue] = useState('');
  const [toasts, setToasts] = useState([]);
  const queue = useRef([]);
  const active = useRef(null);

  const showNext = useCallback(() => {
    if (active.current || !queue.current.length) return;
    active.current = queue.current.shift();
    setStep(1);
    setValue(active.current.options.defaultValue || '');
    setDialog(active.current);
  }, []);
  const enqueue = useCallback((kind, options = {}) => new Promise((resolve) => {
    queue.current.push({ kind, options: typeof options === 'string' ? { message: options } : options, resolve });
    showNext();
  }), [showNext]);
  const toast = useCallback(({ message, tone = 'info', detail }) => {
    const id = Date.now() + Math.random();
    setToasts((v) => [...v.slice(-3), { id, message: String(message || ''), tone, detail }]);
    setTimeout(() => setToasts((v) => v.filter((t) => t.id !== id)), detail ? 9000 : 4500);
  }, []);
  const api = useMemo(() => ({
    alert: (o) => enqueue('alert', o),
    confirm: (o) => enqueue('confirm', o),
    danger: (o) => enqueue('danger', o),
    prompt: (o) => enqueue('prompt', o),
    toast,
  }), [enqueue, toast]);

  useEffect(() => { bridge = api; return () => { if (bridge === api) bridge = null; }; }, [api]);

  const finish = (result) => {
    const current = active.current;
    active.current = null;
    setDialog(null);
    current?.resolve(result);
    setTimeout(showNext, 0);
  };
  const accept = () => {
    if (!dialog) return;
    if (dialog.kind === 'danger' && dialog.options.twoStep && step === 1) { setStep(2); return; }
    finish(dialog.kind === 'prompt' ? value : true);
  };
  const cancel = () => finish(dialog?.kind === 'prompt' ? null : false);

  useEffect(() => {
    if (!dialog) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && dialog.kind !== 'danger') cancel();
      if (e.key === 'Enter' && dialog.kind === 'alert') accept();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const o = dialog?.options || {};
  const danger = dialog?.kind === 'danger';
  const confirmLabel = step === 2 ? (o.secondConfirmLabel || 'Xác nhận lần 2') : (o.confirmLabel || (dialog?.kind === 'alert' ? 'Đã hiểu' : 'Xác nhận'));
  const message = step === 2 ? (o.secondMessage || 'Xác nhận lần 2: thao tác này không thể hoàn tác. Tiếp tục?') : o.message;

  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="fixed z-[1050] bottom-20 sm:bottom-5 right-3 left-3 sm:left-auto sm:w-[380px] space-y-2 pointer-events-none" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`pointer-events-auto rounded-2xl border bg-white shadow-xl px-4 py-3 flex gap-3 ${t.tone === 'error' ? 'border-red-200' : t.tone === 'success' ? 'border-emerald-200' : 'border-slate-200'}`}>
            {t.tone === 'success' ? <CheckCircle2 className="text-emerald-600 shrink-0" size={20} /> : t.tone === 'error' ? <AlertTriangle className="text-red-600 shrink-0" size={20} /> : <Info className="text-blue-600 shrink-0" size={20} />}
            <div className="min-w-0 flex-1 text-sm font-semibold text-slate-800 whitespace-pre-wrap break-words">
              {t.message}
              {t.detail && <button type="button" className="block mt-1 text-blue-700 font-bold" onClick={() => appAlert(t.detail, { title: 'Chi tiết' })}>Xem chi tiết</button>}
            </div>
            <button type="button" aria-label="Đóng thông báo" className="shrink-0 text-slate-400" onClick={() => setToasts((v) => v.filter((x) => x.id !== t.id))}><X size={17} /></button>
          </div>
        ))}
      </div>
      {dialog && (
        <div className="fixed inset-0 z-[1100] bg-slate-950/55 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-3" role="dialog" aria-modal="true" aria-label={o.title || 'Thông báo'} onMouseDown={(e) => { if (e.target === e.currentTarget && !danger && dialog.kind !== 'alert') cancel(); }}>
          <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="p-5 sm:p-6">
              <div className="flex items-start gap-3">
                <span className={`w-10 h-10 rounded-2xl flex items-center justify-center shrink-0 ${danger ? 'bg-red-50 text-red-600' : 'bg-emerald-50 text-emerald-700'}`}>
                  {danger ? <AlertTriangle size={21} /> : <Info size={21} />}
                </span>
                <div className="min-w-0 flex-1">
                  <h3 className="font-bold text-slate-900 text-base">{o.title || (danger ? 'Xác nhận thao tác quan trọng' : dialog.kind === 'confirm' ? 'Xác nhận' : 'Thông báo')}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-600 whitespace-pre-wrap break-words">{String(message || '')}</p>
                </div>
                {dialog.kind !== 'danger' && <button type="button" aria-label="Đóng" onClick={cancel} className="text-slate-400 hover:text-slate-700"><X size={19} /></button>}
              </div>
              {dialog.kind === 'prompt' && (
                <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} className="mt-4 w-full min-h-11 px-3 text-base border border-slate-300 rounded-xl outline-none focus:border-slate-900" />
              )}
            </div>
            <div className="px-5 sm:px-6 pb-5 sm:pb-6 flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              {dialog.kind !== 'alert' && <button type="button" onClick={cancel} className="min-h-11 px-5 rounded-xl border border-slate-300 bg-white text-sm font-bold text-slate-700">{o.cancelLabel || 'Hủy'}</button>}
              <button type="button" autoFocus={dialog.kind !== 'prompt'} onClick={accept} className={`min-h-11 px-5 rounded-xl text-sm font-bold text-white ${danger ? 'bg-red-600 hover:bg-red-700' : 'bg-slate-900 hover:bg-slate-800'}`}>{confirmLabel}</button>
            </div>
          </div>
        </div>
      )}
    </Ctx.Provider>
  );
}
