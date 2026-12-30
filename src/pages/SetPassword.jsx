import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  ShieldAlert,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  EXPIRED_AUTH_LINK_MESSAGE,
  MIN_NEW_PASSWORD_LENGTH,
  isExpiredAuthLinkError,
  mapAuthError,
  validateNewPassword,
} from '../lib/authFlow';
import { clearPermCache } from '../lib/permCache';

function readSetPasswordParams() {
  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const get = (key) => search.get(key) || hash.get(key);
  const error = get('error');
  const errorCode = get('error_code');
  const errorDescription = get('error_description');
  const type = get('type');
  const requestedMode = search.get('mode');

  return {
    mode: requestedMode === 'invite' || requestedMode === 'recovery'
      ? requestedMode
      : type === 'invite' || type === 'recovery'
        ? type
        : 'recovery',
    code: get('code'),
    flowId: get('sb_flow_id'),
    accessToken: hash.get('access_token'),
    refreshToken: hash.get('refresh_token'),
    type,
    authError: error || errorCode || errorDescription
      ? { error, code: errorCode, error_description: errorDescription }
      : null,
  };
}

function codeStillInUrl(code) {
  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return search.get('code') === code || hash.get('code') === code;
}

function accessTokenStillInHash(accessToken) {
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  return hash.get('access_token') === accessToken;
}

function waitForAuthSession(timeoutMs = 5000) {
  return new Promise((resolve) => {
    let settled = false;
    let subscription;
    const finish = (session) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      subscription?.unsubscribe();
      resolve(session || null);
    };
    const timeoutId = setTimeout(() => finish(null), timeoutMs);
    const result = supabase.auth.onAuthStateChange((event, session) => {
      if (
        session &&
        (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED')
      ) {
        finish(session);
      }
    });
    subscription = result.data.subscription;
  });
}

async function acquireSetPasswordSession(params) {
  if (params.authError) throw params.authError;

  if (params.code) {
    // Supabase may already have exchanged the PKCE code during client
    // initialization and removed it from the URL. Only exchange here
    // when the code is still present, so it is never used twice and an
    // older unrelated session is not mistaken for the link session.
    const { data: { session } } = await supabase.auth.getSession();
    if (session && !codeStillInUrl(params.code)) {
      return { session, redirectType: params.type };
    }
    const { data, error } = await supabase.auth.exchangeCodeForSession(
      params.code,
      params.flowId ? { flowId: params.flowId } : undefined,
    );
    if (error) throw error;
    return { session: data.session, redirectType: data.redirectType || params.type };
  }

  if (params.accessToken && params.refreshToken) {
    // Implicit invite/recovery links put the session in the hash.
    // Supabase normally consumes and clears it; setSession is only the
    // fallback for when the tokens are still present.
    const { data: { session } } = await supabase.auth.getSession();
    if (session && !accessTokenStillInHash(params.accessToken)) {
      return { session, redirectType: params.type };
    }
    const { data, error } = await supabase.auth.setSession({
      access_token: params.accessToken,
      refresh_token: params.refreshToken,
    });
    if (error) throw error;
    return { session: data.session, redirectType: params.type };
  }

  // The lazy route can mount after Supabase has already consumed and
  // cleared the link parameters, so an existing session here is the
  // link session. If it has not arrived yet, wait briefly for the
  // PASSWORD_RECOVERY/SIGNED_IN event before declaring the link dead.
  const { data: { session } } = await supabase.auth.getSession();
  if (session) return { session, redirectType: params.type };
  const waitedSession = await waitForAuthSession();
  return { session: waitedSession, redirectType: params.type };
}

async function signOutQuietly(userId) {
  clearPermCache(userId);
  try {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) await supabase.auth.signOut({ scope: 'local' });
  } catch {
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch {
      // Navigation to /login still happens below.
    }
  }
}

export default function SetPassword() {
  const navigate = useNavigate();
  const [params] = useState(readSetPasswordParams);
  const [mode, setMode] = useState(params.mode);
  const [status, setStatus] = useState('checking'); // checking | ready | submitting | link_error
  const [userId, setUserId] = useState('');
  const [userEmail, setUserEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [error, setError] = useState('');
  const [linkError, setLinkError] = useState('');
  const acquirePromiseRef = useRef(null);

  useEffect(() => {
    let active = true;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active || params.authError || !session?.user) return;
      if (event !== 'PASSWORD_RECOVERY' && event !== 'SIGNED_IN') return;
      setUserId(session.user.id || '');
      setUserEmail(session.user.email || '');
      setStatus((current) => (current === 'checking' ? 'ready' : current));
    });

    if (!acquirePromiseRef.current) {
      acquirePromiseRef.current = acquireSetPasswordSession(params);
    }
    acquirePromiseRef.current
      .then(({ session, redirectType }) => {
        if (!active) return;
        if (!session?.user) {
          setLinkError(EXPIRED_AUTH_LINK_MESSAGE);
          setStatus('link_error');
          return;
        }
        if (redirectType === 'invite' || redirectType === 'recovery') {
          setMode(redirectType);
        }
        setUserId(session.user.id || '');
        setUserEmail(session.user.email || '');
        setStatus((current) => (current === 'checking' ? 'ready' : current));
      })
      .catch((acquireError) => {
        if (!active) return;
        setLinkError(
          isExpiredAuthLinkError(acquireError)
            ? EXPIRED_AUTH_LINK_MESSAGE
            : mapAuthError(acquireError, 'set_password'),
        );
        setStatus('link_error');
      });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [params]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (status !== 'ready') return;

    const validation = validateNewPassword(password, confirmation);
    if (!validation.ok) {
      setError(validation.error);
      return;
    }

    setStatus('submitting');
    setError('');
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) throw updateError;

      // Deliberately end the invite/recovery session instead of
      // entering the app with it: the emailed link session should not
      // remain usable after the password has been set. The login page
      // confirms success via ?password_set=1.
      await signOutQuietly(userId);
      navigate('/login?password_set=1', { replace: true });
    } catch (updateError) {
      if (isExpiredAuthLinkError(updateError)) {
        setLinkError(EXPIRED_AUTH_LINK_MESSAGE);
        setStatus('link_error');
      } else {
        setError(mapAuthError(updateError, 'set_password'));
        setStatus('ready');
      }
    }
  };

  const handleCancel = async () => {
    await signOutQuietly(userId);
    navigate('/login', { replace: true });
  };

  const isInvite = mode === 'invite';

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-10 font-sans">
      <div className="w-full max-w-[440px] rounded-2xl border border-slate-200 bg-white p-8 shadow-lg sm:p-10">
        {status === 'checking' && (
          <div className="text-center">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
              <KeyRound size={28} />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Đang kiểm tra liên kết</h1>
            <p className="mt-2 text-sm font-medium leading-relaxed text-slate-500">
              Hệ thống đang xác thực phiên từ liên kết {isInvite ? 'mời' : 'đặt lại mật khẩu'}.
            </p>
            <Loader2 className="mx-auto mt-6 animate-spin text-emerald-600" size={28} />
          </div>
        )}

        {status === 'link_error' && (
          <div className="text-center">
            <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-red-50 text-red-600">
              <ShieldAlert size={28} />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">Liên kết không còn hiệu lực</h1>
            <p className="mt-3 text-sm font-medium leading-relaxed text-slate-600">{linkError}</p>
            <p className="mt-2 text-sm font-medium leading-relaxed text-slate-500">
              {isInvite
                ? 'Bạn có thể yêu cầu quản trị viên gửi lại lời mời, hoặc dùng chức năng quên mật khẩu nếu email đã có tài khoản WMS.'
                : 'Hãy yêu cầu một liên kết đặt lại mật khẩu mới.'}
            </p>
            <button
              type="button"
              onClick={() => navigate('/login?mode=forgot', { replace: true })}
              className="mt-7 flex w-full items-center justify-center rounded-xl bg-emerald-600 px-4 py-3.5 text-sm font-bold text-white shadow-md transition hover:bg-emerald-700"
            >
              Quên mật khẩu
            </button>
            <button
              type="button"
              onClick={() => navigate('/login', { replace: true })}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3.5 text-sm font-bold text-slate-700 transition hover:bg-slate-50"
            >
              <ArrowLeft size={16} /> Quay lại đăng nhập
            </button>
          </div>
        )}

        {(status === 'ready' || status === 'submitting') && (
          <>
            <div className="mb-8 text-center">
              <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-600 shadow-md">
                <KeyRound size={28} className="text-white" />
              </div>
              <h1 className="text-3xl font-bold tracking-tight text-slate-900">
                {isInvite ? 'Đặt mật khẩu tài khoản' : 'Đặt lại mật khẩu'}
              </h1>
              <p className="mt-2 text-sm font-medium leading-relaxed text-slate-500">
                {userEmail ? (
                  <>Đặt mật khẩu cho <span className="font-bold text-slate-700">{userEmail}</span>.</>
                ) : (
                  'Đặt mật khẩu mới cho tài khoản WMS của bạn.'
                )}
              </p>
            </div>

            {error && (
              <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-semibold text-red-600">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5">
              <div>
                <label htmlFor="new-password" className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Mật khẩu mới
                </label>
                <div className="relative">
                  <input
                    id="new-password"
                    type={showPasswords ? 'text' : 'password'}
                    required
                    minLength={MIN_NEW_PASSWORD_LENGTH}
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (error) setError('');
                    }}
                    placeholder="Ít nhất 8 ký tự"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3.5 pl-11 pr-11 text-sm font-semibold text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-600/20"
                  />
                  <Lock size={18} className="absolute left-4 top-3.5 text-slate-400" />
                  <button
                    type="button"
                    aria-label={showPasswords ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                    onClick={() => setShowPasswords((current) => !current)}
                    className="absolute right-3.5 top-3.5 text-slate-400 transition hover:text-slate-600"
                  >
                    {showPasswords ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="confirm-password" className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-600">
                  Nhập lại mật khẩu mới
                </label>
                <div className="relative">
                  <input
                    id="confirm-password"
                    type={showPasswords ? 'text' : 'password'}
                    required
                    minLength={MIN_NEW_PASSWORD_LENGTH}
                    autoComplete="new-password"
                    value={confirmation}
                    onChange={(event) => {
                      setConfirmation(event.target.value);
                      if (error) setError('');
                    }}
                    placeholder="Nhập lại mật khẩu"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3.5 pl-11 pr-4 text-sm font-semibold text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-600/20"
                  />
                  <Lock size={18} className="absolute left-4 top-3.5 text-slate-400" />
                </div>
                <p className="mt-2 text-xs font-medium text-slate-500">
                  Mật khẩu mới cần ít nhất {MIN_NEW_PASSWORD_LENGTH} ký tự.
                </p>
              </div>

              <button
                type="submit"
                disabled={status === 'submitting'}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-4 text-sm font-bold text-white shadow-md transition-all hover:bg-emerald-700 disabled:pointer-events-none disabled:opacity-50"
              >
                {status === 'submitting' ? (
                  <>
                    <Loader2 size={18} className="animate-spin" /> Đang đặt mật khẩu...
                  </>
                ) : (
                  'Đặt mật khẩu'
                )}
              </button>
            </form>

            <p className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm font-medium leading-relaxed text-slate-600">
              Sau khi đặt xong, hệ thống sẽ đăng xuất phiên từ liên kết này và đưa bạn về trang đăng nhập để đăng nhập lại bằng mật khẩu mới.
            </p>

            <button
              type="button"
              disabled={status === 'submitting'}
              onClick={handleCancel}
              className="mt-5 inline-flex items-center gap-2 text-xs font-bold text-slate-500 transition hover:text-slate-900 disabled:opacity-50"
            >
              <ArrowLeft size={14} /> Hủy và quay lại đăng nhập
            </button>
          </>
        )}
      </div>
    </div>
  );
}
