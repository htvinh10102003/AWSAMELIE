import { useState } from 'react';
import UserAvatar from '../components/UserAvatar';
import { findRememberedAccount, forgetRememberedAccount, readRememberedAccounts, rememberAccount } from '../lib/rememberedAccounts';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { writeGateCache, markBrowserSessionStarted } from '../lib/permCache';
import {
  PASSWORD_SET_MESSAGE,
  RECOVERY_NEUTRAL_MESSAGE,
  defaultNextPath,
  isRateLimitAuthError,
  mapAuthError,
  safeNextPath,
} from '../lib/authFlow';
import {
  Lock,
  Mail,
  Eye,
  EyeOff,
  ArrowLeft,
  ShieldCheck,
  Fingerprint,
  PackageCheck,
  CheckCircle2,
  Box,
  Search,
  UserRound,
  X
} from 'lucide-react';

//  COMPONENT ITEM TÍNH NĂNG
function FeatureItem({ text }) {
  return (
    <div className="flex items-start gap-3">
      <div className="mt-1 flex-shrink-0 bg-white/20 p-1 rounded-full">
        <CheckCircle2 size={16} className="text-white" />
      </div>
      <p className="text-slate-200 font-medium leading-relaxed">{text}</p>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#FFC107" d="M43.6 20.1H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.7-.4-3.9z" />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3l5.7-5.7C34.3 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.1H42V20H24v8h11.3c-.8 2.3-2.3 4.3-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.7-.4-3.9z" />
    </svg>
  );
}

export default function Login() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

  // === STATES QUẢN LÝ ĐĂNG NHẬP ===
  const [mode, setMode] = useState(() => (searchParams.get('mode') === 'forgot' ? 'forgot' : 'login'));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberedAccounts, setRememberedAccounts] = useState(() => readRememberedAccounts());
  const [loginStep, setLoginStep] = useState(() => (readRememberedAccounts().length ? 'accounts' : 'email'));
  const [selectedAccount, setSelectedAccount] = useState(null);

  // === STATES PHẢN HỒI HỆ THỐNG ===
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const sessionExpired = searchParams.get('session_expired') === '1';
  const passwordSet = searchParams.get('password_set') === '1';
  const authErrorCode = searchParams.get('auth_error');
  const authErrorMessage = authErrorCode ? mapAuthError(authErrorCode, 'login') : '';

  const isMobileDevice = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  const nextPath = safeNextPath(location.state?.from, defaultNextPath(isMobileDevice));

  const chooseAccount = (account) => {
    setSelectedAccount(account);
    setEmail(account.email);
    setPassword('');
    setError('');
    setLoginStep('password');
  };
  const handleFindAccount = (e) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    // Chỉ hiện hồ sơ đã từng đăng nhập trên chính máy này. Email lạ vẫn
    // sang bước mật khẩu như nhau, không dò được tài khoản có tồn tại hay không.
    chooseAccount(findRememberedAccount(cleanEmail) || { email: cleanEmail, name: cleanEmail.split('@')[0], avatarUrl: null });
  };
  const removeRemembered = (accountEmail) => {
    const rows = forgetRememberedAccount(accountEmail);
    setRememberedAccounts(rows);
    if (!rows.length) setLoginStep('email');
  };

  // XỬ LÝ ĐĂNG NHẬP BẰNG EMAIL/MẬT KHẨU
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    try {
      const { error: loginError } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });

      if (loginError) {
        setError(mapAuthError(loginError, 'login'));
        return;
      }

      // Dang nhap xong: tai cung quyen vao cache (ghi de cache cu) de
      // cac trang sau mo tu cache ngay, khong doi server. Loi thi bo qua
      // — Layout se tai tuoi lai luc mount, gate se tai blocking khi miss.
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          writeGateCache(user.id, user, {});
          rememberAccount(user);
          markBrowserSessionStarted();
        }
      } catch {
        // Bỏ qua, tải lại ở Layout/gate.
      }
      // Trả về đúng nơi người dùng tới từ đó nếu hợp lệ (ví dụ /mobile
      // khi đăng xuất từ điện thoại); nếu không, mobile về /mobile và
      // mặc định về trang Xin chào.
      navigate(nextPath, { replace: true });
    } catch (loginError) {
      setError(mapAuthError(loginError, 'login'));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setGoogleLoading(true);
    setError('');
    setMessage('');
    let redirecting = false;

    try {
      const redirectTo = `${window.location.origin}/auth/callback?next=${encodeURIComponent(nextPath)}`;
      const { data, error: googleError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo,
          queryParams: { prompt: 'select_account' },
        },
      });
      if (googleError) throw googleError;
      if (data?.url) {
        // Supabase has started the browser redirect to Google; keep the
        // loading state instead of flashing an error while unloading.
        redirecting = true;
        return;
      }
      setError(mapAuthError({ code: 'callback_failed' }, 'google'));
    } catch (googleError) {
      setError(mapAuthError(googleError, 'google'));
    } finally {
      if (!redirecting) setGoogleLoading(false);
    }
  };

  // XỬ LÝ QUÊN MẬT KHẨU
  // Sửa 15/11/2026: trước đây gọi supabase.resetPasswordForEmail (thiếu
  // .auth.) nên hàm là undefined -> ném TypeError ngay, không có request
  // nào tới Supabase (nhật ký Auth không thấy gì) và nút kẹt mãi ở
  // "Đang gửi yêu cầu...". Giờ gọi đúng supabase.auth.resetPasswordForEmail
  // và bọc try/catch/finally + giới hạn chờ 20 giây để nút không bao giờ kẹt.
  // Thông báo luôn trung tính: thành công, email không có tài khoản và
  // cả lỗi rate limit đều hiện cùng một câu, để form không bị dùng dò
  // xem email nào có tài khoản WMS hay vừa xin đặt lại mật khẩu.
  const handleForgotPassword = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    const timeoutMs = 20000;
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    });

    try {
      const { error: resetError } = await Promise.race([
        supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/auth/set-password?mode=recovery`,
        }),
        timeoutPromise,
      ]);

      if (!resetError || isRateLimitAuthError(resetError) || resetError.code === 'user_not_found') {
        setMessage(RECOVERY_NEUTRAL_MESSAGE);
      } else {
        setError(mapAuthError(resetError, 'recovery_request'));
      }
    } catch (err) {
      setError(mapAuthError(err, 'recovery_request'));
    } finally {
      clearTimeout(timeoutId);
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full bg-slate-50 font-sans antialiased overflow-hidden selection:bg-slate-500/30">
      
      {/* ================= PHẦN TRÁI: HÌNH ẢNH & GIỚI THIỆU (BRANDING) ================= */}
      <div className="hidden lg:flex relative w-1/2 flex-col justify-between overflow-hidden">
        
        {/* Ảnh nền tĩnh - Ảnh nhà kho chất lượng cao */}
        <div 
          className="absolute inset-0 z-0 bg-cover bg-center bg-no-repeat"
          style={{ backgroundImage: "url('https://images.unsplash.com/photo-1586528116311-ad8dd3c8310d?q=80&w=2070&auto=format&fit=crop')" }}
        />
        
        {/* Overlay gradient tối kết hợp màu Cam đậm để dễ đọc chữ */}
        <div className="absolute inset-0 z-10 bg-slate-900/90" />

        <div className="relative z-20 flex flex-col pt-12 px-12 xl:px-16">
          {/* Logo */}
          <div className="flex items-center gap-3 mb-20">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-slate-900 shadow-sm border border-white/10">
              <PackageCheck size={24} className="text-white" />
            </div>
            <span className="text-2xl font-bold text-white tracking-wider">WMS</span>
          </div>

          <h1 className="text-4xl xl:text-5xl font-bold text-white leading-tight tracking-tight mb-6">
            Kiểm soát kho vận <br />
            <span className="text-white">
              Toàn diện & Chính xác
            </span>
          </h1>
          
          <p className="text-lg text-slate-300 max-w-lg leading-relaxed mb-10">
            Hệ thống quản trị kho nội bộ, đồng bộ dữ liệu thời gian thực và tự động hóa quy trình nghiệp vụ cho doanh nghiệp.
          </p>
          
          <div className="space-y-6 max-w-md">
            <FeatureItem text="Tích hợp API Nhanh.vn, tự động đồng bộ đơn hàng và tồn kho." />
            <FeatureItem text="Quản lý nhập - xuất - tồn, quản lý đơn in, đơn đi, đơn trả" />
            <FeatureItem text="Báo cáo thống kê, kiểm kê hàng hóa, tốc độ đóng gói." />
          </div>
        </div>

        <div className="relative z-20 text-sm text-slate-400 font-medium pb-8 px-12 xl:px-16 flex items-center justify-between">
          <span>© {new Date().getFullYear()} Vinh Studio WMS Team.</span>
          <div className="flex gap-4">
            <a href="mailto:contact@vinhstudio.io.vn" className="hover:text-white transition-colors">Hỗ trợ</a>
          </div>
        </div>
      </div>

      {/* ================= PHẦN PHẢI: FORM ĐĂNG NHẬP ================= */}
      <div className="flex w-full lg:w-1/2 items-center justify-center p-6 sm:p-12 relative bg-white lg:bg-slate-50">
        
        {/* Background Bubbles (Đốm sáng Cam mờ) */}
        <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
          <div className="absolute top-[-10%] right-[-5%] w-[400px] h-[400px] rounded-full bg-slate-500/10 blur-[100px]" />
          <div className="absolute bottom-[-10%] left-[-10%] w-[400px] h-[400px] rounded-full bg-slate-400/10 blur-[100px]" />
        </div>

        {/* Card Đăng nhập */}
        <div className="relative z-10 w-full max-w-[420px]">
          
          <div className="bg-white rounded-2xl border border-slate-200 p-8 sm:p-10 shadow-lg transition-all">
            
            {mode === 'login' ? (
              <div className="animate-in fade-in slide-in-from-bottom-4 duration-500">
                <div className="mb-8">
                  <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 mb-4 lg:hidden">
                    <Box size={24} />
                  </div>
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">
                    Chào mừng trở lại!
                  </h2>
                  <p className="mt-2 text-sm font-medium text-slate-500">
                    Vui lòng đăng nhập để truy cập hệ thống WMS.
                  </p>
                </div>

                {sessionExpired && (
                  <div className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm font-semibold text-amber-800">
                    Phiên làm việc đã hết hạn, vui lòng đăng nhập lại.
                  </div>
                )}

                {passwordSet && !authErrorMessage && (
                  <div className="mb-6 flex items-start gap-2 rounded-xl border border-green-200 bg-green-50 p-3.5 text-sm font-semibold text-green-700">
                    <CheckCircle2 size={18} className="mt-0.5 flex-shrink-0" />
                    <span>{PASSWORD_SET_MESSAGE}</span>
                  </div>
                )}

                {authErrorMessage && (
                  <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-semibold text-red-600">
                    <p>{authErrorMessage}</p>
                    {authErrorCode === 'link_expired' && (
                      <button
                        type="button"
                        onClick={() => {
                          setMode('forgot');
                          setError('');
                          setMessage('');
                        }}
                        className="mt-2 font-bold text-red-700 underline underline-offset-2 hover:text-red-800"
                      >
                        Yêu cầu liên kết mới
                      </button>
                    )}
                  </div>
                )}

                {error && (
                  <div className="mb-6 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-semibold text-red-600 animate-shake">
                    {error}
                  </div>
                )}

                {loginStep === 'accounts' ? (
                  <div className="space-y-3">
                    <p className="text-sm font-semibold text-slate-600">Tài khoản đã đăng nhập trên máy này</p>
                    {rememberedAccounts.map((account) => (
                      <div key={account.email} className="relative">
                        <button type="button" onClick={() => chooseAccount(account)} className="flex w-full items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 pr-11 text-left transition hover:border-emerald-300 hover:bg-emerald-50">
                          <UserAvatar avatarUrl={account.avatarUrl} name={account.name} email={account.email} size={48} />
                          <span className="min-w-0"><span className="block truncate font-bold text-slate-900">{account.name}</span><span className="block truncate text-sm text-slate-500">{account.email}</span></span>
                        </button>
                        <button type="button" aria-label={`Xóa ${account.email} khỏi máy này`} title="Xóa khỏi máy này" onClick={() => removeRemembered(account.email)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-slate-400 hover:bg-white hover:text-red-600"><X size={16} /></button>
                      </div>
                    ))}
                    <button type="button" onClick={() => { setEmail(''); setSelectedAccount(null); setLoginStep('email'); }} className="flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 py-3.5 text-sm font-bold text-slate-700 hover:bg-slate-50"><UserRound size={18} /> Dùng tài khoản khác</button>
                    <p className="text-center text-xs text-slate-500">Chỉ lưu tên, email và ảnh đại diện trên máy này; không lưu mật khẩu.</p>
                  </div>
                ) : loginStep === 'email' ? (
                  <form onSubmit={handleFindAccount} className="space-y-5">
                    <div>
                      <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-600">Tài khoản Email</label>
                      <div className="relative">
                        <input type="email" required autoFocus value={email} onChange={(e) => { setEmail(e.target.value); if (error) setError(''); }} placeholder="dev@vinhstudio.io.vn" className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3.5 pl-11 pr-4 text-sm font-semibold text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-600/20" />
                        <Mail size={18} className="absolute left-4 top-3.5 text-slate-400" />
                      </div>
                    </div>
                    <button type="submit" className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-4 text-sm font-bold text-white shadow-md transition hover:bg-emerald-700"><Search size={18} /> Tìm tài khoản</button>
                    {rememberedAccounts.length > 0 && <button type="button" onClick={() => setLoginStep('accounts')} className="w-full text-sm font-bold text-emerald-700 hover:underline">Quay lại danh sách tài khoản</button>}
                  </form>
                ) : (
                <form onSubmit={handleLogin} className="space-y-5">
                  <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3">
                    <UserAvatar avatarUrl={selectedAccount?.avatarUrl} name={selectedAccount?.name || email} email={email} size={52} />
                    <div className="min-w-0 flex-1"><p className="truncate font-bold text-slate-900">{selectedAccount?.name || email.split('@')[0]}</p><p className="truncate text-sm text-slate-500">{email}</p></div>
                    <button type="button" onClick={() => { setPassword(''); setError(''); setLoginStep(rememberedAccounts.length ? 'accounts' : 'email'); }} className="text-sm font-bold text-emerald-700 hover:underline">Đổi</button>
                  </div>
                  {/* Mật khẩu */}
                  <div>
                    <div className="mb-2 flex items-center justify-between">
                      <label className="block text-xs font-bold uppercase tracking-wider text-slate-600">
                        Mật khẩu
                      </label>
                      <button
                        type="button"
                        onClick={() => {
                          setMode('forgot');
                          setError('');
                          setMessage('');
                        }}
                        className="text-xs font-bold text-emerald-700 transition hover:text-emerald-800 hover:underline"
                      >
                        Quên mật khẩu?
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        type={showPassword ? 'text' : 'password'}
                        required
                        value={password}
                        onChange={(e) => {
                          setPassword(e.target.value);
                          if (error) setError('');
                        }}
                        placeholder="••••••••"
                        className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3.5 pl-11 pr-11 text-sm font-semibold text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-600/20"
                      />
                      <Lock
                        size={18}
                        className="absolute left-4 top-3.5 text-slate-400"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3.5 top-3.5 text-slate-400 transition hover:text-slate-600"
                      >
                        {showPassword ? (
                          <EyeOff size={18} />
                        ) : (
                          <Eye size={18} />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || googleLoading}
                    className="mt-6 flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-4 text-sm font-bold text-white shadow-md transition-all disabled:opacity-50 disabled:pointer-events-none"
                  >
                    {loading ? (
                      'Đang xác thực...'
                    ) : (
                      <>
                        <Fingerprint size={18} />
                        Đăng nhập
                      </>
                    )}
                  </button>
                </form>
                )}

                <div className="my-6 flex items-center gap-3" aria-hidden="true">
                  <span className="h-px flex-1 bg-slate-200" />
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">hoặc</span>
                  <span className="h-px flex-1 bg-slate-200" />
                </div>

                <button
                  type="button"
                  onClick={handleGoogleLogin}
                  disabled={loading || googleLoading}
                  className="flex w-full items-center justify-center gap-3 rounded-xl border border-slate-300 bg-white py-3.5 text-sm font-bold text-slate-700 shadow-sm transition-all hover:bg-slate-50 disabled:pointer-events-none disabled:opacity-50"
                >
                  <GoogleIcon />
                  {googleLoading ? 'Đang chuyển tới Google...' : 'Đăng nhập bằng Google'}
                </button>
                <p className="mt-3 text-center text-xs font-medium leading-relaxed text-slate-500">
                  Chỉ email đã được cấp tài khoản WMS mới đăng nhập được bằng Google.
                </p>
              </div>
            ) : (
              /* Giao diện quên mật khẩu */
              <div className="animate-in fade-in slide-in-from-right-4 duration-500">
                <div className="mb-8">
                  <button
                    type="button"
                    onClick={() => {
                      setMode('login');
                      setError('');
                      setMessage('');
                    }}
                    className="inline-flex items-center gap-2 text-xs font-bold text-slate-500 transition hover:text-slate-900"
                  >
                    <ArrowLeft size={14} /> Quay lại đăng nhập
                  </button>
                </div>

                <div className="mb-8 text-center">
                  <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-600 shadow-md">
                    <ShieldCheck size={28} className="text-white" />
                  </div>
                  <h2 className="text-3xl font-bold tracking-tight text-slate-900">
                    Khôi phục truy cập
                  </h2>
                  <p className="mt-2 text-sm font-medium text-slate-500 px-4">
                    Nhập email của bạn. Nếu email có tài khoản WMS, liên kết đặt lại mật khẩu sẽ được gửi tới hộp thư.
                  </p>
                </div>

                {error && (
                  <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-semibold text-red-600">
                    {error}
                  </div>
                )}
                {message && (
                  <div className="mb-6 rounded-xl border border-green-200 bg-green-50 p-3.5 text-sm font-semibold text-green-600">
                    {message}
                  </div>
                )}

                <form onSubmit={handleForgotPassword} className="space-y-5">
                  <div>
                    <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-600">
                      Email doanh nghiệp
                    </label>
                    <div className="relative">
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => {
                          setEmail(e.target.value);
                          if (error) setError('');
                        }}
                        placeholder="admin@vinhstudio.io.vn"
                        className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3.5 pl-11 pr-4 text-sm font-semibold text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-600/20"
                      />
                      <Mail
                        size={18}
                        className="absolute left-4 top-3.5 text-slate-400"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-4 text-sm font-bold text-white shadow-md transition-all disabled:opacity-50 disabled:pointer-events-none"
                  >
                    {loading ? 'Đang gửi yêu cầu...' : 'Nhận liên kết khôi phục'}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Animation CSS (Lắc nhẹ khi lỗi) */}
      <style>{`
        @keyframes shake {
          0%, 100% { transform: translateX(0); }
          20% { transform: translateX(-6px); }
          40% { transform: translateX(6px); }
          60% { transform: translateX(-4px); }
          80% { transform: translateX(4px); }
        }
        .animate-shake {
          animation: shake 0.4s ease-in-out;
        }
      `}</style>
    </div>
  );
}