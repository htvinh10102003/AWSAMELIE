import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { setRecoveryValid } from '../lib/maintenance';

// Ô nhập mã khôi phục bảo trì (Google Authenticator) trên trang 404:
// dùng chung cho cả bản desktop (Maintenance404) và mobile
// (MaintenanceMobile). Nhập đúng mã 6 số thì cho qua tới trang đăng nhập
// (cờ localStorage 10 phút, chỉ khi chưa đăng nhập); mã không tự đăng
// nhập, vẫn cần mật khẩu mới vào được app.
export default function MaintenanceRecoveryForm({ tone = 'light' }) {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [msg, setMsg] = useState('');
  const [msgOk, setMsgOk] = useState(false);

  const submit = async () => {
    const clean = code.replace(/\D/g, '');
    if (clean.length !== 6) {
      setMsg('Nhập đủ 6 số của mã khôi phục.');
      setMsgOk(false);
      return;
    }
    setVerifying(true);
    setMsg('');
    try {
      const { data, error } = await supabase.functions.invoke('maintenance-recovery', {
        body: { action: 'verify', code: clean },
      });
      if (error) throw error;
      if (data?.success) {
        setRecoveryValid();
        setMsg('Mã đúng — đang mở trang đăng nhập...');
        setMsgOk(true);
        navigate('/login');
      } else {
        setMsg(data?.message || 'Mã khôi phục không đúng, thử lại.');
        setMsgOk(false);
      }
    } catch (e) {
      setMsg('Lỗi: ' + (e.message || e));
      setMsgOk(false);
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="mt-8 w-full max-w-xs mx-auto">
      <p className={`text-sm font-medium ${tone === 'dark' ? 'text-white/85' : 'text-slate-500'}`}>Have a recovery code? Enter it here.</p>
      <div className="flex items-center gap-2 mt-2">
        <input
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          value={code}
          maxLength={6}
          placeholder="123456"
          onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
          className="flex-1 min-w-0 px-3 py-2.5 text-center text-lg font-bold tracking-[0.3em] border border-slate-300 rounded-xl outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900 bg-white text-slate-900"
        />
        <button
          onClick={submit}
          disabled={verifying}
          className="px-4 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-800 disabled:opacity-50 shrink-0"
        >
          {verifying ? '...' : 'Verify'}
        </button>
      </div>
      {msg && (
        <p className={`text-xs font-bold mt-2 ${msgOk ? 'text-emerald-600' : 'text-red-600'}`}>{msg}</p>
      )}
    </div>
  );
}
