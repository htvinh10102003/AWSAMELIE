import { useState } from 'react';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { writeGateCache, markBrowserSessionStarted } from '../lib/permCache';
import TurnstileWidget, { TURNSTILE_SITE_KEY } from '../components/TurnstileWidget';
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
  Box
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

export default function Login() {
  // === STATES QUẢN LÝ ĐĂNG NHẬP ===
  const [mode, setMode] = useState('login'); 
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);

  // === STATES PHẢN HỒI HỆ THỐNG ===
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [captchaToken, setCaptchaToken] = useState(null);
  const [searchParams] = useSearchParams();
  const sessionExpired = searchParams.get('session_expired') === '1';

  const navigate = useNavigate();
  const location = useLocation();

  // ️ XỬ LÝ ĐĂNG NHẬP
  const handleLogin = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    if (TURNSTILE_SITE_KEY && !captchaToken) {
      setError('Vui lòng hoàn tất xác minh trước khi đăng nhập.');
      setLoading(false);
      return;
    }

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
      ...(captchaToken ? { options: { captchaToken } } : {}),
    });

    if (error) {
      setError(
        error.message === 'Invalid login credentials'
          ? 'Sai tài khoản hoặc mật khẩu!'
          : error.message
      );
    } else {
      // Dang nhap xong: tai cung quyen vao cache (ghi de cache cu) de
      // cac trang sau mo tu cache ngay, khong doi server. Loi thi bo qua
      // — Layout se tai tuoi lai luc mount, gate se tai blocking khi miss.
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (user) {
          writeGateCache(user.id, user, {});
          markBrowserSessionStarted();
        }
      } catch (e) { /* bo qua, tai lai o Layout/gate */ }
      // Trả về đúng nơi người dùng tới từ đó (ví dụ /mobile khi đăng xuất
      // từ giao diện điện thoại), nếu không thì điện thoại tự về /mobile,
      // còn máy tính giữ nguyên về /admin như trước.
      const from = location.state?.from;
      const validFrom = typeof from === 'string' && from.startsWith('/') && !from.startsWith('//') && from !== '/login' ? from : null;
      const isMobileDevice = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
      navigate(validFrom || (isMobileDevice ? '/mobile' : '/admin'), { replace: true });
    }
    setLoading(false);
  };

  // ️ XỬ LÝ QUÊN MẬT KHẨU
  // Sửa 15/11/2026: trước đây gọi supabase.resetPasswordForEmail (thiếu
  // .auth.) nên hàm là undefined -> ném TypeError ngay, không có request
  // nào tới Supabase (nhật ký Auth không thấy gì) và nút kẹt mãi ở
  // "Đang gửi yêu cầu...". Giờ gọi đúng supabase.auth.resetPasswordForEmail
  // và bọc try/catch/finally + giới hạn chờ 20 giây để nút không bao giờ kẹt.
  const handleForgotPassword = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    if (TURNSTILE_SITE_KEY && !captchaToken) {
      setError('Vui lòng hoàn tất xác minh trước khi gửi yêu cầu.');
      setLoading(false);
      return;
    }

    const timeoutMs = 20000;
    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Hết thời gian chờ (20 giây). Máy chủ gửi mail không trả lời, vui lòng thử lại.')), timeoutMs);
    });

    try {
      const { error } = await Promise.race([
        supabase.auth.resetPasswordForEmail(email, {
          redirectTo: `${window.location.origin}/admin`,
          ...(captchaToken ? { captchaToken } : {}),
        }),
        timeoutPromise,
      ]);

      if (error) {
        setError(`Lỗi gửi mail: ${error.message}`);
      } else {
        setMessage(' Đã gửi link đặt lại mật khẩu!');
      }
    } catch (err) {
      setError(`Lỗi gửi mail: ${err?.message || 'Không gửi được yêu cầu, vui lòng thử lại.'}`);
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

                {error && (
                  <div className="mb-6 flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-semibold text-red-600 animate-shake">
                    ️ {error}
                  </div>
                )}

                <form onSubmit={handleLogin} className="space-y-5">
                  {/* Email */}
                  <div>
                    <label className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-600">
                      Tài khoản Email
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
                        placeholder="dev@vinhstudio.io.vn"
                        className="w-full rounded-xl border border-slate-200 bg-slate-50 py-3.5 pl-11 pr-4 text-sm font-semibold text-slate-900 placeholder-slate-400 outline-none transition-all focus:border-emerald-600 focus:bg-white focus:ring-4 focus:ring-emerald-600/20"
                      />
                      <Mail
                        size={18}
                        className="absolute left-4 top-3.5 text-slate-400"
                      />
                    </div>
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

                  {/* Ghi nhớ đăng nhập */}
                  <div className="flex items-center pt-1">
                    <label className="flex cursor-pointer select-none items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 transition-colors">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-600"
                      />
                      Duy trì đăng nhập
                    </label>
                  </div>

                  {TURNSTILE_SITE_KEY ? (
                    <TurnstileWidget onToken={setCaptchaToken} onExpire={() => setCaptchaToken(null)} />
                  ) : null}

                  <button
                    type="submit"
                    disabled={loading}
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
                    Nhập email của bạn, chúng tôi sẽ gửi liên kết để đặt lại mật khẩu.
                  </p>
                </div>

                {error && (
                  <div className="mb-6 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-semibold text-red-600">
                    ️ {error}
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

                  {TURNSTILE_SITE_KEY ? (
                    <TurnstileWidget onToken={setCaptchaToken} onExpire={() => setCaptchaToken(null)} />
                  ) : null}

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