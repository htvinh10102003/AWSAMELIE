import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Check, CheckCircle2, Copy, KeyRound, Loader2, LogIn, Save, ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { hasPermission } from '../lib/permissions';
import {
  NHANH_OAUTH_CALLBACK_PATH,
  NHANH_VERIFY_CODE_STORAGE_KEY,
  clearPendingNhanhAccessCode,
  isValidNhanhVerifyCode,
  loadPendingNhanhAccessCode,
  parseNhanhAccessCode,
  savePendingNhanhAccessCode,
} from '../lib/nhanhOAuth';

function captureCallbackCode() {
  const { accessCode, error } = parseNhanhAccessCode(window.location.search);
  let verifyCode = '';
  try { verifyCode = window.localStorage.getItem(NHANH_VERIFY_CODE_STORAGE_KEY) || ''; } catch { /* ignore */ }

  if (accessCode) {
    savePendingNhanhAccessCode(window.sessionStorage, accessCode, verifyCode);
  }
  // Cat accessCode khoi thanh dia chi ngay; popup van giu code trong
  // sessionStorage cua tab de copy/luu, ke ca khi phai dang nhap lai.
  if (window.location.search || window.location.hash) {
    window.history.replaceState(null, '', NHANH_OAUTH_CALLBACK_PATH);
  }

  const pending = loadPendingNhanhAccessCode(window.sessionStorage);
  return {
    accessCode: pending?.accessCode || accessCode,
    verifyCode: pending?.verifyCode || (isValidNhanhVerifyCode(verifyCode) ? verifyCode : ''),
    error,
  };
}

export default function NhanhAuthCallback() {
  const navigate = useNavigate();
  const inputRef = useRef(null);
  const [captured] = useState(captureCallbackCode);
  const [authState, setAuthState] = useState('checking');
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [message, setMessage] = useState('');

  const canSave = useMemo(
    () => Boolean(captured.accessCode && captured.verifyCode && authState === 'owner' && !saving && !saved),
    [authState, captured.accessCode, captured.verifyCode, saved, saving],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (cancelled) return;
        if (error || !user) {
          setAuthState('signed-out');
          return;
        }
        setAuthState(hasPermission(user, 'owner.view_rotate_secrets') ? 'owner' : 'not-owner');
      } catch {
        if (!cancelled) setAuthState('signed-out');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const handleCopy = async () => {
    if (!captured.accessCode) return;
    try {
      await navigator.clipboard.writeText(captured.accessCode);
    } catch {
      inputRef.current?.focus();
      inputRef.current?.select();
      document.execCommand?.('copy');
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  };

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setMessage('');
    try {
      const { data, error } = await supabase.functions.invoke('nhanh-auth', {
        body: {
          access_code: captured.accessCode,
          verify_code: captured.verifyCode,
        },
      });
      if (error || data?.error) throw new Error(data?.error || error?.message || 'Không lưu được token Nhanh.');
      clearPendingNhanhAccessCode(window.sessionStorage);
      try { window.localStorage.removeItem(NHANH_VERIFY_CODE_STORAGE_KEY); } catch { /* ignore */ }
      setSaved(true);
      setMessage('Đã đổi Access Code lấy token và lưu vào WMS.');
    } catch (error) {
      setMessage(error?.message || 'Không lưu được token Nhanh. Hãy copy Access Code và thử lại trong Admin.');
    } finally {
      setSaving(false);
    }
  };

  const goLogin = () => {
    navigate('/login', {
      replace: true,
      state: { from: { pathname: NHANH_OAUTH_CALLBACK_PATH } },
    });
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950/40 px-4 py-8 font-sans">
      <div role="dialog" aria-modal="true" aria-labelledby="nhanh-access-code-title" className="w-full max-w-[560px] rounded-3xl border border-slate-200 bg-white p-6 shadow-2xl sm:p-8">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-700">
          {saved ? <CheckCircle2 size={30} /> : <KeyRound size={30} />}
        </div>

        <h1 id="nhanh-access-code-title" className="text-center text-2xl font-bold tracking-tight text-slate-900">
          {saved ? 'Đã lưu token Nhanh' : 'Access code của bạn là'}
        </h1>

        {captured.accessCode ? (
          <>
            <div className="mt-5 flex flex-col gap-2 sm:flex-row">
              <input
                ref={inputRef}
                type="text"
                readOnly
                value={captured.accessCode}
                onFocus={(event) => event.currentTarget.select()}
                aria-label="Access Code Nhanh"
                className="min-w-0 flex-1 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 font-mono text-sm font-semibold text-slate-900 outline-none focus:border-amber-500 focus:ring-2 focus:ring-amber-500/20"
              />
              <button type="button" onClick={handleCopy} className="inline-flex items-center justify-center gap-2 rounded-xl border border-amber-300 bg-white px-4 py-3 text-sm font-bold text-amber-800 transition hover:bg-amber-50">
                {copied ? <Check size={16} /> : <Copy size={16} />}
                {copied ? 'Đã copy' : 'Sao chép'}
              </button>
            </div>
            <p className="mt-3 text-center text-xs font-medium leading-relaxed text-slate-500">
              Access Code chỉ dùng một lần và hết hạn nhanh. Đừng gửi mã này cho người khác.
            </p>
          </>
        ) : (
          <div className="mt-5 flex gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-medium leading-relaxed text-red-800">
            <AlertTriangle className="mt-0.5 shrink-0" size={18} />
            <span>{captured.error ? 'Nhanh không cấp Access Code. Hãy quay lại Admin và mở lại link cấp quyền.' : 'Không thấy Access Code trong link callback, hoặc mã đã hết hạn. Hãy quay lại Admin và cấp quyền lại.'}</span>
          </div>
        )}

        {captured.accessCode && !captured.verifyCode && !saved && (
          <div className="mt-4 flex gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-medium leading-relaxed text-amber-900">
            <AlertTriangle className="mt-0.5 shrink-0" size={18} />
            <span>Trình duyệt này không có mã Verify Code đã tạo trong Admin nên WMS chưa tự lưu được. Hãy copy Access Code, quay lại đúng trình duyệt đã mở link cấp quyền rồi dán vào Admin.</span>
          </div>
        )}

        {authState === 'checking' && captured.accessCode && !saved && (
          <p className="mt-5 flex items-center justify-center gap-2 text-sm font-semibold text-slate-500">
            <Loader2 className="animate-spin" size={17} /> Đang kiểm tra phiên đăng nhập WMS…
          </p>
        )}

        {authState === 'signed-out' && captured.accessCode && !saved && (
          <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-medium leading-relaxed text-slate-700">
            Bạn chưa đăng nhập WMS. Access Code vẫn được giữ trong tab này; đăng nhập bằng tài khoản Owner xong sẽ quay lại popup để lưu.
          </div>
        )}

        {authState === 'not-owner' && captured.accessCode && !saved && (
          <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm font-medium leading-relaxed text-slate-700">
            Tài khoản WMS hiện tại không có quyền lưu token Nhanh. Hãy copy Access Code hoặc đăng nhập lại bằng tài khoản Owner.
          </div>
        )}

        {message && (
          <p className={`mt-5 rounded-2xl border p-4 text-sm font-semibold leading-relaxed ${saved ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800'}`}>
            {message}
          </p>
        )}

        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          {saved ? (
            <Link to="/admin" className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white transition hover:bg-emerald-700">
              <ShieldCheck size={17} /> Về Admin
            </Link>
          ) : authState === 'signed-out' || authState === 'not-owner' ? (
            <button type="button" onClick={goLogin} disabled={!captured.accessCode} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-bold text-white transition hover:bg-slate-800 disabled:opacity-50">
              <LogIn size={17} /> Đăng nhập Owner để lưu
            </button>
          ) : (
            <button type="button" onClick={handleSave} disabled={!canSave} className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-sm font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:opacity-50">
              {saving ? <Loader2 className="animate-spin" size={17} /> : <Save size={17} />}
              {saving ? 'Đang lưu…' : 'Lưu vào WMS'}
            </button>
          )}
          {!saved && (
            <Link to="/admin" className="inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-bold text-slate-700 transition hover:bg-slate-50">
              Mở Admin
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
