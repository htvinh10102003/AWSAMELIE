import { useState, useLayoutEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Loader2, ShieldX } from 'lucide-react';
import {
  canAccessRoute,
  canAccessRouteFromPermissions,
} from '../lib/permissions';
import {
  readGateCache,
  writeGateCache,
  markStaleGateCache,
  isFreshBrowserSession,
  markBrowserSessionStarted,
} from '../lib/permCache';

// Gate quyen trang — KHONG con khoa tinh nang (da go 2026-12-09 theo
// yeu cau cua Vinh: chi con phan quyen tick theo tai khoan):
// - Trang chi mo khi user co quyen trang tuong ung
//   ('page.<featureId>.<subFeatureId>' neu co sub, khong thi
//   'page.<featureId>') — tinh theo effectivePermissions (goi vai tro
//   + quyen le - quyen bi tat). Route nao chua map quyen trong catalog
//   thi khong chan (fail-open). Prop allowPermissions (mang) cho route
//   mo duoc bang bat ky 1 trong nhieu quyen (vd /order-report: co 1
//   trong 2 quyen bao cao la vao duoc). Man "khong co quyen" khong hien
//   debug info cho ai (Owner luon qua gate nen khong gap man nay).
// - Dang tai thi chi hien spinner, khong flash noi dung con.
//
// Cache-first (2026-12-08): gate quyet dinh tu cache quyen localStorage
// truoc (khong doi getUser() moi lan mo trang) roi revalidate ngam bang
// getUser() tuoi — neu quyen doi thi cap nhat cache + danh gia lai gate
// ngay (bi tat quyen -> bi day ra man "khong co quyen" luon, khong doi
// toi lan mo trang sau). Cache miss / phien trinh duyet moi (mo trinh
// duyet lai) / dang nhap lai -> tai tuoi (blocking) nhu cu. Revalidate
// loi mang -> giu quyet dinh tu cache, danh dau cache cu de lan sau tai
// lai; khong co cache ma server loi -> chan (man "khong co quyen").

// Pure: quyet dinh gate tu 1 cache entry (khong can user object).
function decisionsFromCache(entry, pageId, allowPermissions) {
  const perms = entry?.permissions || [];
  const isOwner = entry?.isOwner === true;
  return {
    hasPageAccess: canAccessRouteFromPermissions(perms, isOwner, pageId, allowPermissions),
  };
}

export default function FeatureGuard({ featureId, subFeatureId, allowPermissions, children }) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [hasPageAccess, setHasPageAccess] = useState(false);

  // useLayoutEffect (khong phai useEffect) de quyet dinh tu cache truoc
  // khi trinh duyet ve — tranh nhap nhay spinner 1 frame moi lan mo trang.
  useLayoutEffect(() => {
    let cancelled = false;
    const pageId = subFeatureId ? `page.${featureId}.${subFeatureId}` : `page.${featureId}`;

    const applyDecisions = (d) => {
      if (cancelled) return;
      setHasPageAccess(d.hasPageAccess);
      setLoading(false);
    };

    // Lay user tuoi tu server, cap nhat cache + gate.
    // blocking=true: khong co cache (miss / phien moi) — loi thi chan.
    // blocking=false: revalidate ngam sau khi da ve tu cache — loi thi
    // giu quyet dinh tu cache + danh dau cache cu.
    const revalidate = async (user, { blocking }) => {
      try {
        const { data: { user: fresh } } = await supabase.auth.getUser();
        if (cancelled) return null;
        if (!fresh) {
          // Phien mat giua chung: Layout se da ve /login.
          if (blocking) {
            applyDecisions({ hasPageAccess: false });
          }
          return null;
        }
        // Cap nhat cache gate bang du lieu tuoi.
        writeGateCache(fresh.id, fresh, {});

        const freshDecisions = {
          hasPageAccess: canAccessRoute(fresh, pageId, allowPermissions),
        };
        applyDecisions(freshDecisions);
        return freshDecisions;
      } catch (err) {
        console.error("[FeatureGuard] Lỗi hệ thống:", err);
        if (blocking) {
          // Khong co cache ma server loi => chan.
          applyDecisions({ hasPageAccess: false });
        } else {
          // Revalidate ngam loi -> giu quyet dinh tu cache, danh dau cache cu de lan mo trang sau tai lai (blocking).
          markStaleGateCache(user?.id);
        }
        return null;
      }
    };

    const gate = async () => {
      // Session doc tu bo nho cuc bo (khong goi mang khi token con han).
      const { data: { session } } = await supabase.auth.getSession();
      if (cancelled) return;
      const user = session?.user || null;
      if (!user) {
        // Het phien: fail-closed (man "khong co quyen"); Layout se da ve /login.
        applyDecisions({ hasPageAccess: false });
        return;
      }
      const freshSession = isFreshBrowserSession();
      const cached = freshSession ? null : readGateCache(user.id);
      if (cached) {
        // Co cache: ve ngay tu cache, khong doi server.
        applyDecisions(decisionsFromCache(cached, pageId, allowPermissions));
        // Revalidate ngam: sua cache + gate neu quyen doi.
        revalidate(user, { blocking: false });
      } else {
        // Miss / phien trinh duyet moi: tai tuoi (blocking) nhu cu.
        markBrowserSessionStarted();
        await revalidate(user, { blocking: true });
      }
    };

    gate().catch((err) => {
      // getSession loi (vd storage hong): fail-closed, khong dung cache khi khong biet user la ai.
      console.error('[FeatureGuard] Lỗi hệ thống:', err);
      applyDecisions({ hasPageAccess: false });
    });
    return () => { cancelled = true; };
  }, [featureId, subFeatureId]);

  if (loading) {
    return (
      <div className="w-full h-full min-h-[60vh] flex flex-col items-center justify-center">
        <Loader2 className="animate-spin text-indigo-500 mb-2" size={32} />
        <p className="text-slate-400 font-medium text-sm">Đang tải tính năng...</p>
      </div>
    );
  }

  //  CHAN TRUY CAP: user KHONG CO quyen trang nay (bi tat quyen le, hoac
  // vai tro khong co). Owner luon qua gate nen khong gap man nay; khong
  // hien debug info.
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
  return <>{children}</>;
}
