import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Loader2, ShieldCheck } from 'lucide-react';
import { supabase } from '../lib/supabase';
import {
  authErrorCodeForError,
  defaultNextPath,
  isApprovedWmsUser,
  safeNextPath,
} from '../lib/authFlow';
import { clearPermCache, markBrowserSessionStarted, writeGateCache } from '../lib/permCache';
import { rememberAccount } from '../lib/rememberedAccounts';

function readCallbackParams() {
  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const get = (key) => search.get(key) || hash.get(key);
  const error = get('error');
  const errorCode = get('error_code');
  const errorDescription = get('error_description');

  return {
    next: search.get('next'),
    code: get('code'),
    flowId: get('sb_flow_id'),
    accessToken: hash.get('access_token'),
    refreshToken: hash.get('refresh_token'),
    type: get('type'),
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

async function acquireCallbackSession(params) {
  if (params.code) {
    // The shared Supabase client has detectSessionInUrl enabled. If it
    // already exchanged the PKCE code, getSession() waits for that
    // initialization and the code has been removed from the URL; do
    // not exchange the single-use code a second time. If the code is
    // still present, exchange it here (also covers a future client
    // configuration where URL detection is disabled).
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
    // Implicit flow: same rule as PKCE. Supabase normally consumes and
    // clears the hash itself; only call setSession when the tokens are
    // still in the hash (for example if URL detection is later turned
    // off), so an unrelated older session is not mistaken for this one.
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

  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) throw error;
  return { session, redirectType: params.type };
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
      // The redirect to /login still happens; a later visit will retry
      // session validation through the normal gates.
    }
  }
}

export default function AuthCallback() {
  const navigate = useNavigate();
  const processPromiseRef = useRef(null);

  useEffect(() => {
    if (processPromiseRef.current) return;
    processPromiseRef.current = (async () => {
      const params = readCallbackParams();
      const isMobileDevice = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
      const nextPath = safeNextPath(params.next, defaultNextPath(isMobileDevice));

      try {
        if (params.authError) throw params.authError;

        const { session, redirectType } = await acquireCallbackSession(params);
        if (!session?.user) throw { code: 'callback_failed' };

        // A recovery/invite link that lands here must set a password
        // before entering the app, even if the account is approved.
        if (redirectType === 'recovery' || redirectType === 'invite') {
          navigate(`/auth/set-password?mode=${redirectType}`, { replace: true });
          return;
        }

        // Re-read the user from Supabase so role/account_status are the
        // current app_metadata values, not a stale session snapshot.
        const { data: { user }, error } = await supabase.auth.getUser();
        if (error || !user) {
          await signOutQuietly(session.user.id);
          throw error || { code: 'callback_failed' };
        }

        if (!isApprovedWmsUser(user)) {
          await signOutQuietly(user.id);
          navigate('/login?auth_error=not_provisioned', { replace: true });
          return;
        }

        try {
          writeGateCache(user.id, user, {});
          rememberAccount(user);
          markBrowserSessionStarted();
        } catch {
          // Layout/FeatureGuard will reload permissions if cache write fails.
        }
        navigate(nextPath, { replace: true });
      } catch (error) {
        // If this attempt left behind a session for an account that WMS
        // has not provisioned (for example Google created/authenticated
        // an unknown email), remove it. An unrelated already-approved
        // session is left alone when the OAuth attempt itself failed.
        try {
          const { data: { session } } = await supabase.auth.getSession();
          if (session?.user && !isApprovedWmsUser(session.user)) {
            await signOutQuietly(session.user.id);
          }
        } catch {
          // Still report the original callback error below.
        }
        navigate(`/login?auth_error=${authErrorCodeForError(error)}`, { replace: true });
      }
    })();
  }, [navigate]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-6 font-sans">
      <div className="w-full max-w-[420px] rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-lg">
        <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-50 text-emerald-700">
          <ShieldCheck size={28} />
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">Đang hoàn tất đăng nhập</h1>
        <p className="mt-2 text-sm font-medium leading-relaxed text-slate-500">
          Hệ thống đang xác thực phiên Google và kiểm tra quyền truy cập WMS.
        </p>
        <Loader2 className="mx-auto mt-6 animate-spin text-emerald-600" size={28} />
      </div>
    </div>
  );
}
