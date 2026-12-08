import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Loader2, Lock, ShieldAlert, Bug, ShieldX } from 'lucide-react';
import { isOwnerUser, canAccessLockedPage, canAccessRoute } from '../lib/permissions';

// Bao tri / khoa tinh nang — FAIL-CLOSED (Batch 1, 2026-12-07):
// - Doc loi cau hinh hoac parse JSON loi => coi nhu DANG KHOA (tru Owner).
// - Owner bypass khoa nhu truoc; nguoi co grant le cho dung trang do
//   (canAccessLockedPage) cung duoc qua khoa — goi vai tro KHONG thang khoa.
// - Khoi DEBUG INFO chi hien cho Owner (truoc day hien cho moi nguoi bi khoa).
// - Dang tai thi chi hien spinner, khong flash noi dung con.
//
// Gate quyen trang (2026-12-08): ngoai khoa bao tri, trang chi mo khi
// user co quyen trang tuong ung ('page.<featureId>.<subFeatureId>' neu
// co sub, khong thi 'page.<featureId>') — tinh theo effectivePermissions
// (goi vai tro + quyen le - quyen bi tat). Route nao chua map quyen trong
// catalog thi khong chan (fail-open). Prop allowPermissions (mang) cho
// route mo duoc bang bat ky 1 trong nhieu quyen (vd /order-report: co 1
// trong 2 quyen bao cao la vao duoc). Man "khong co quyen" khong hien
// debug info cho ai (Owner luon qua gate nen khong gap man nay).
export default function FeatureGuard({ featureId, subFeatureId, allowPermissions, children }) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [hasGrantOverride, setHasGrantOverride] = useState(false);
  const [hasPageAccess, setHasPageAccess] = useState(false);
  const [debugInfo, setDebugInfo] = useState('');

  useEffect(() => {
    checkLockStatus();
  }, [featureId, subFeatureId]);

  const checkLockStatus = async () => {
    setLoading(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();

      // 1. Kiem tra Owner (app_metadata — xem src/lib/permissions.js).
      const ownerCheck = isOwnerUser(user);
      setIsOwner(ownerCheck);

      // 1b. Grant le thang khoa: 'page.<featureId>' hoac
      // 'page.<featureId>.<subFeatureId>' trong app_metadata.permissions.
      const pageId = subFeatureId ? `page.${featureId}.${subFeatureId}` : `page.${featureId}`;
      setHasGrantOverride(canAccessLockedPage(user, pageId));

      // 1c. Gate quyen trang: phai co quyen trang tuong ung moi mo duoc
      // (tinh tu user moi lay tu server — getUser() nen tat quyen co
      // hieu luc ngay, khong doi dang nhap lai). Kiem tra doc lap voi
      // khoa bao tri o duoi.
      setHasPageAccess(canAccessRoute(user, pageId, allowPermissions));

      // 2. Lay du lieu tu bang system_configs chuan theo cau truc JSON
      const configKey = `feature_lock_${featureId}`;
      const { data, error } = await supabase
        .from('system_configs')
        .select('value')
        .eq('key', configKey)
        .maybeSingle();

      let debugText = `Đang check Key: ${configKey} | Sub: ${subFeatureId}\n`;
      if (error) debugText += `Lỗi SQL: ${error.message}\n`;
      debugText += `Value DB: ${data ? data.value : 'null'}`;

      // Doc cau hinh loi (SQL loi) => FAIL-CLOSED: coi nhu dang khoa.
      if (error) {
        debugText += `\nKhông đọc được cấu hình khóa -> mặc định KHÓA (fail-closed).`;
        setIsLocked(true);
        setDebugInfo(debugText);
        setLoading(false);
        return;
      }

      if (data && data.value) {
        try {
          const config = JSON.parse(data.value);
          let locked = false;

          // Kiem tra khoa Me (Vi du khoa nguyen menu Dashboard)
          if (config.isLocked === true || config.isLocked === 'true') {
            locked = true;
          }
          // Neu Me khong khoa, thi kiem tra khoa Con (subs)
          else if (subFeatureId && config.subs && config.subs[subFeatureId]) {
            const subConfig = config.subs[subFeatureId];
            if (subConfig.isLocked === true || subConfig.isLocked === 'true') {
              locked = true;
            }
          }

          setIsLocked(locked);
        } catch (parseError) {
          // Parse JSON loi => FAIL-CLOSED: coi nhu dang khoa.
          debugText += `\nLỗi Parse JSON: ${parseError.message} -> mặc định KHÓA (fail-closed).`;
          setIsLocked(true);
        }
      } else {
        setIsLocked(false);
      }

      setDebugInfo(debugText);

    } catch (err) {
      console.error("[FeatureGuard] Lỗi hệ thống:", err);
      setDebugInfo(`Lỗi Try/Catch: ${err.message}`);
      // Loi khong xac dinh => FAIL-CLOSED (tru Owner, van bypass o duoi).
      setIsLocked(true);
    }
    setLoading(false);
  };

  if (loading) {
    return (
      <div className="w-full h-full min-h-[60vh] flex flex-col items-center justify-center">
        <Loader2 className="animate-spin text-indigo-500 mb-2" size={32} />
        <p className="text-slate-400 font-medium text-sm">Đang tải tính năng...</p>
      </div>
    );
  }

  //  CHAN TRUY CAP: Tinh nang BI KHOA va nguoi dung KHONG PHAI OWNER va
  // KHONG CO grant le cho dung trang nay.
  if (isLocked && !isOwner && !hasGrantOverride) {
    return (
      <div className="w-full h-full min-h-[60vh] flex flex-col items-center justify-center animate-in fade-in zoom-in duration-300">
        <div className="bg-white p-10 rounded-2xl border border-slate-200 shadow-sm text-center max-w-lg">
          <div className="w-20 h-20 bg-slate-50 text-slate-400 flex items-center justify-center rounded-full mx-auto mb-6 shadow-inner border border-slate-100">
            <Lock size={36} strokeWidth={2.5} />
          </div>
          <h2 className="text-2xl font-bold text-slate-800 tracking-tight mb-2">Tính năng đang bảo trì</h2>
          <p className="text-slate-500 font-medium leading-relaxed mb-6">
            Tính năng này tạm thời bị khóa để nâng cấp hoặc xử lý sự cố. Vui lòng quay lại sau hoặc liên hệ Quản trị viên.
          </p>

          {/* DEBUG INFO CHI CHO OWNER — khong lo thong tin cau hinh cho nguoi bi khoa. */}
          {isOwner && (
            <div className="mt-6 text-left bg-slate-800 p-4 rounded-xl overflow-auto text-xs text-emerald-400 font-mono">
              <div className="flex items-center gap-1 mb-2 text-white"><Bug size={12}/> DEBUG INFO (Dành cho Admin):</div>
              <pre className="whitespace-pre-wrap">{debugInfo}</pre>
            </div>
          )}
        </div>
      </div>
    );
  }

  //  CHAN TRUY CAP: Khong khoa bao tri nhung user KHONG CO quyen trang
  // nay (bi tat quyen le, hoac vai tro khong co). Owner luon qua gate
  // nen khong gap man nay; khong hien debug info.
  if (!hasPageAccess) {
    return (
      <div className="w-full h-full min-h-[60vh] flex flex-col items-center justify-center animate-in fade-in zoom-in duration-300">
        <div className="bg-white p-10 rounded-2xl border border-slate-200 shadow-sm text-center max-w-lg">
          <div className="w-20 h-20 bg-red-50 text-red-400 flex items-center justify-center rounded-full mx-auto mb-6 shadow-inner border border-red-100">
            <ShieldX size={36} strokeWidth={2.5} />
          </div>
          <h2 className="text-2xl font-bold text-slate-800 tracking-tight mb-2">Không có quyền truy cập</h2>
          <p className="text-slate-500 font-medium leading-relaxed mb-6">
            Tài khoản của bạn không có quyền mở trang này. Vui lòng liên hệ Owner để được cấp quyền.
          </p>
          <button onClick={() => navigate('/')} className="px-6 py-3 bg-slate-800 text-white rounded-xl font-bold hover:bg-slate-900 transition-colors">Quay lại trang chủ</button>
        </div>
      </div>
    );
  }

  //  CHO PHEP TRUY CAP
  return (
    <>
      {/* Canh bao cho Owner biet tinh nang nay dang khoa voi nguoi khac */}
      {isLocked && isOwner && (
        <div className="mb-4 inline-flex items-center gap-2 px-3 py-1.5 bg-amber-100 text-amber-800 text-xs font-bold rounded-lg border border-amber-200 shadow-sm animate-in slide-in-from-top-2">
          <ShieldAlert size={14} /> CHẾ ĐỘ TEST (OWNER BYPASS): Tính năng này hiện đang bị khóa đối với Admin và User.
        </div>
      )}

      {children}
    </>
  );
}
// Hook nhe cho khoa cap con TRONG trang (tab / muc / modal con): doc cung key
// feature_lock_<featureId> va cung cau truc JSON nhu FeatureGuard, owner duoc
// bypass. Dung de AN muc con khi bi khoa thay vi hien ca man hinh bao tri
// (man hinh do chi hop cho khoa ca trang). FAIL-CLOSED: trong luc dang tai
// thi coi nhu DANG KHOA doi voi nguoi khong phai Owner (isLocked=true ban
// dau), de khong flash noi dung chua khoa; doc/parse loi cung coi nhu khoa.
export function useFeatureLocks(featureId) {
  const [state, setState] = useState({ loading: true, isOwner: false, isLocked: true, subs: {} });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        const isOwner = isOwnerUser(user);
        const { data, error } = await supabase
          .from('system_configs')
          .select('value')
          .eq('key', `feature_lock_${featureId}`)
          .maybeSingle();
        let isLocked = false;
        let subs = {};
        if (error) {
          // Doc loi -> fail-closed (tru Owner, van bypass qua isOwner).
          isLocked = true;
        } else if (data && data.value) {
          try {
            const config = JSON.parse(data.value);
            isLocked = config.isLocked === true || config.isLocked === 'true';
            subs = config.subs || {};
          } catch (e) { isLocked = true; /* JSON loi -> coi nhu khoa */ }
        }
        if (!cancelled) setState({ loading: false, isOwner, isLocked, subs });
      } catch (err) {
        // Loi khong xac dinh -> fail-closed, giu isOwner cu (false) de an toan.
        if (!cancelled) setState((s) => ({ ...s, loading: false, isLocked: true }));
      }
    })();
    return () => { cancelled = true; };
  }, [featureId]);

  return state;
}

// Kiem tra 1 sub co bi khoa khong (chap nhan true hoac 'true', nhu FeatureGuard).
export function isSubLocked(subs, subFeatureId) {
  const sub = subs && subFeatureId ? subs[subFeatureId] : null;
  return sub ? (sub.isLocked === true || sub.isLocked === 'true') : false;
}
