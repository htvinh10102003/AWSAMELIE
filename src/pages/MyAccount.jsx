import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Save,
  ShieldAlert,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { isOwnerUser } from '../lib/permissions';
import { getUserRole, roleLabel } from '../lib/roles';
import ProfileAvatarSection from '../components/ProfileAvatarSection';
import UserAvatar from '../components/UserAvatar';

// Trang "Tai khoan cua toi" dung chung cho moi tai khoan da dang nhap.
// Khong di qua /admin (page.admin.view) de nhan vien thuong van doi duoc
// anh dai dien, ten hien thi va mat khau cua chinh minh. Chi ghi
// user_metadata.full_name/avatar_url va mat khau qua Supabase Auth; khong
// bao gio ghi role/quyen (app_metadata) tu trang nay.
export default function MyAccount() {
  const [user, setUser] = useState(null);
  const [loadingUser, setLoadingUser] = useState(true);
  const [profileName, setProfileName] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [profilePassword, setProfilePassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const loadUser = useCallback(async () => {
    const { data } = await supabase.auth.getUser();
    const fresh = data?.user || null;
    setUser(fresh);
    setProfileName(fresh?.user_metadata?.full_name || '');
    setLoadingUser(false);
    return fresh;
  }, []);

  useEffect(() => {
    let cancelled = false;
    supabase.auth.getUser().then(({ data }) => {
      if (cancelled) return;
      const fresh = data?.user || null;
      setUser(fresh);
      setProfileName(fresh?.user_metadata?.full_name || '');
      setLoadingUser(false);
    });
    return () => { cancelled = true; };
  }, []);

  const handleUpdateProfile = async (event) => {
    event.preventDefault();
    if (!user) return;
    if (!profileName.trim()) {
      setMessage({ type: 'error', text: 'Tên hiển thị không được để trống.' });
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const updates = { data: { full_name: profileName.trim() } };
      if (profilePassword) {
        if (!currentPassword) throw new Error('Vui lòng nhập mật khẩu hiện tại để được phép đổi mật khẩu mới.');
        if (profilePassword.length < 6) throw new Error('Mật khẩu mới phải có ít nhất 6 ký tự.');
        const { error: verifyError } = await supabase.auth.signInWithPassword({
          email: user.email,
          password: currentPassword,
        });
        if (verifyError) throw new Error('Mật khẩu hiện tại không chính xác!');
        updates.password = profilePassword;
      }
      const { error } = await supabase.auth.updateUser(updates);
      if (error) throw error;
      setProfilePassword('');
      setCurrentPassword('');
      await loadUser();
      setMessage({ type: 'success', text: 'Đã cập nhật hồ sơ cá nhân thành công!' });
    } catch (err) {
      setMessage({ type: 'error', text: `Lỗi: ${err.message}` });
    } finally {
      setSaving(false);
    }
  };

  if (loadingUser) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4">
        <Loader2 className="h-10 w-10 animate-spin text-emerald-600" />
        <p className="text-sm font-semibold text-slate-500">Đang tải tài khoản...</p>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-10">
        <p className="rounded-2xl border border-red-200 bg-red-50 p-5 font-bold text-red-700">
          Chưa đăng nhập. Vui lòng đăng nhập lại để mở Tài khoản của tôi.
        </p>
      </div>
    );
  }

  const displayName = user.user_metadata?.full_name || 'Chưa cập nhật tên';
  const role = getUserRole(user);
  const owner = isOwnerUser(user);

  return (
    <div className="mx-auto w-full max-w-2xl px-4 py-8 sm:px-6 sm:py-10">
      <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
        <div className="mb-8 flex flex-col items-center gap-6 border-b border-slate-200 pb-8 sm:flex-row sm:items-start">
          <div className="relative shrink-0">
            <UserAvatar
              avatarUrl={user.user_metadata?.avatar_url}
              name={displayName}
              email={user.email}
              size={96}
            />
            {owner && (
              <div className="absolute -bottom-2 -right-2 rounded-full border-2 border-white bg-amber-500 p-1.5 text-white">
                <ShieldAlert size={14} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1 text-center sm:text-left">
            <h1 className="break-words text-2xl font-bold text-slate-800">{displayName}</h1>
            <p className="mt-1 break-all text-sm font-medium text-slate-500">{user.email}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2 sm:justify-start">
              <span className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-bold uppercase tracking-widest text-slate-600">
                Quyền: {roleLabel(role)}
              </span>
              {owner && (
                <span className="flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-bold uppercase tracking-widest text-amber-700 shadow-sm">
                  <ShieldAlert size={12} /> Cấp cao nhất (Owner)
                </span>
              )}
            </div>
          </div>
        </div>

        <ProfileAvatarSection />

        {message && (
          <div className={`mb-8 flex gap-2 rounded-xl border p-4 text-sm font-bold shadow-sm ${message.type === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-red-200 bg-red-50 text-red-700'}`}>
            {message.type === 'success'
              ? <CheckCircle2 size={18} className="shrink-0" />
              : <AlertCircle size={18} className="shrink-0" />}
            {message.text}
          </div>
        )}

        <form onSubmit={handleUpdateProfile} className="space-y-6">
          <div>
            <label htmlFor="my-account-name" className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-500">
              Họ và tên hiển thị
            </label>
            <input
              id="my-account-name"
              type="text"
              value={profileName}
              onChange={(event) => setProfileName(event.target.value)}
              className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 font-medium outline-none transition focus:border-slate-700 focus:bg-white focus:ring-2 focus:ring-slate-500/20"
              placeholder="Nhập tên..."
            />
          </div>

          <div className="space-y-6 border-t border-slate-100 pt-6">
            <h2 className="flex items-center gap-2 text-sm font-bold text-slate-800">
              <KeyRound size={16} className="text-slate-400" /> Đổi mật khẩu
            </h2>
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div>
                <label htmlFor="my-account-current-password" className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-500">
                  Mật khẩu hiện tại
                </label>
                <div className="relative">
                  <input
                    id="my-account-current-password"
                    type={showCurrentPassword ? 'text' : 'password'}
                    value={currentPassword}
                    onChange={(event) => setCurrentPassword(event.target.value)}
                    autoComplete="current-password"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 pr-10 font-medium outline-none transition focus:border-slate-700 focus:bg-white focus:ring-2 focus:ring-slate-500/20"
                    placeholder="Bắt buộc nếu muốn đổi..."
                  />
                  <button
                    type="button"
                    aria-label={showCurrentPassword ? 'Ẩn mật khẩu hiện tại' : 'Hiện mật khẩu hiện tại'}
                    onClick={() => setShowCurrentPassword((value) => !value)}
                    className="absolute right-4 top-3.5 text-slate-400 hover:text-slate-600"
                  >
                    {showCurrentPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
              <div>
                <label htmlFor="my-account-new-password" className="mb-2 block text-xs font-bold uppercase tracking-wider text-slate-500">
                  Mật khẩu mới
                </label>
                <div className="relative">
                  <input
                    id="my-account-new-password"
                    type={showPassword ? 'text' : 'password'}
                    value={profilePassword}
                    onChange={(event) => setProfilePassword(event.target.value)}
                    autoComplete="new-password"
                    className="w-full rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 pr-10 font-medium outline-none transition focus:border-slate-700 focus:bg-white focus:ring-2 focus:ring-slate-500/20"
                    placeholder="Bỏ trống nếu không đổi..."
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Ẩn mật khẩu mới' : 'Hiện mật khẩu mới'}
                    onClick={() => setShowPassword((value) => !value)}
                    className="absolute right-4 top-3.5 text-slate-400 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={saving}
              className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3.5 text-sm font-bold text-white shadow-md transition-all hover:bg-emerald-700 disabled:opacity-50"
            >
              {saving ? <Loader2 size={18} className="animate-spin" /> : <Save size={18} />}
              Lưu Thay Đổi
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
