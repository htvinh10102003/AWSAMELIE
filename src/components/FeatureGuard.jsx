import { useState, useLayoutEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Loader2, Lock, ShieldAlert, Bug, ShieldX } from 'lucide-react';
import {
  isOwnerUser,
  canAccessLockedPage,
  canAccessRoute,
  canAccessRouteFromPermissions,
  canAccessLockedPageFromLists,
} from '../lib/permissions';
import {
  readGateCache,
  writeGateCache,
  markStaleGateCache,
  isFreshBrowserSession,
  markBrowserSessionStarted,
} from '../lib/permCache';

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
//
// Cache-first (2026-12-08): gate quyet dinh tu cache quyen localStorage
// truoc (khong doi getUser() moi lan mo trang) roi revalidate ngam bang
// getUser() tuoi — neu quyen doi thi cap nhat cache + danh gia lai gate
// ngay (bi tat quyen -> bi day ra man "khong co quyen" luon, khong doi
// toi lan mo trang sau). Cache miss / phien trinh duyet moi (mo trinh
// duyet lai) / dang nhap lai -> tai tuoi (blocking) nhu cu. Revalidate
// loi mang -> giu quyet dinh tu cache, danh dau cache cu de lan sau tai
// lai; khong co cache ma server loi -> FAIL-CLOSED.

// Pure: tinh trang khoa (parent + sub) tu 1 config khoa da parse.
function lockStateFromConfig(config, subFeatureId) {
  if (!config || typeof config !== 'object') return { locked: false, subs: {} };
  const subs = config.subs && typeof config.subs === 'object' ? config.subs : {};
  let locked = config.isLocked === true || config.isLocked === 'true';
  if (!locked && subFeatureId && subs[subFeatureId]) {
    const sub = subs[subFeatureId];
    if (sub.isLocked === true || sub.isLocked === 'true') locked = true;
  }
  return { locked, subs };
}

// Pure: quyet dinh gate tu 1 cache entry (khong can user object).
function decisionsFromCache(entry, pageId, allowPermissions, featureId, subFeatureId) {
  const perms = entry?.permissions || [];
  const isOwner = entry?.isOwner === true;
  const { locked } = lockStateFromConfig(
    entry?.featureLocks ? entry.featureLocks[featureId] : null,
    subFeatureId,
  );
  return {
    isOwner,
    hasPageAccess: canAccessRouteFromPermissions(perms, isOwner, pageId, allowPermissions),
    hasGrantOverride: isOwner
      ? true
      : canAccessLockedPageFromLists(entry?.grants || [], entry?.revoked || [], pageId, isOwner),
    isLocked: locked,
  };
}

export default function FeatureGuard({ featureId, subFeatureId, allowPermissions, children }) {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [isLocked, setIsLocked] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [hasGrantOverride, setHasGrantOverride] = useState(false);
  const [hasPageAccess, setHasPageAccess] = useState(false);
  const [debugInfo, setDebugInfo] = useState('');

  // useLayoutEffect (khong phai useEffect) de quyet dinh tu cache truoc
  // khi trinh duyet ve — tranh nhap nhay spinner 1 frame moi lan mo trang.
  useLayoutEffect(() => {
    let cancelled = false;
    const pageId = subFeatureId ? `page.${featureId}.${subFeatureId}` : `page.${featureId}`;

    const applyDecisions = (d) => {
      if (cancelled) return;
      setIsOwner(d.isOwner);
      setHasGrantOverride(d.hasGrantOverride);
      setHasPageAccess(d.hasPageAccess);
      setIsLocked(d.isLocked);
      setLoading(false);
    };

    // Lay user + config khoa tuoi tu server, cap nhat cache + gate.
    // blocking=true: khong co cache (miss / phien moi) — loi thi
    // FAIL-CLOSED. blocking=false: revalidate ngam sau khi da ve tu
    // cache — loi thi giu quyet dinh tu cache + danh dau cache cu.
    const revalidate = async (user, { blocking }) => {
      try {
        const { data: { user: fresh } } = await supabase.auth.getUser();
        if (cancelled) return null;
        if (!fresh) {
          // Phien mat giua chung: Layout se da ve /login.
          if (blocking) {
            applyDecisions({ isOwner: false, hasPageAccess: false, hasGrantOverride: false, isLocked: false });
          }
          return null;
        }
        const configKey = `feature_lock_${featureId}`;
        const { data, error } = await supabase
          .from('system_configs')
          .select('value')
          .eq('key', configKey)
          .maybeSingle();
        if (cancelled) return null;

        let debugText = `Đang check Key: ${configKey} | Sub: ${subFeatureId}\n`;
        if (error) debugText += `Lỗi SQL: ${error.message}\n`;
        debugText += `Value DB: ${data ? data.value : 'null'}`;

        let locked = false;
        let configObj = null;
        if (error) {
          // Doc cau hinh loi (SQL loi) => FAIL-CLOSED: coi nhu dang khoa.
          debugText += `\nKhông đọc được cấu hình khóa -> mặc định KHÓA (fail-closed).`;
          locked = true;
        } else if (data && data.value) {
          try {
            configObj = JSON.parse(data.value);
            locked = lockStateFromConfig(configObj, subFeatureId).locked;
          } catch (parseError) {
            // Parse JSON loi => FAIL-CLOSED: coi nhu dang khoa.
            debugText += `\nLỗi Parse JSON: ${parseError.message} -> mặc định KHÓA (fail-closed).`;
            locked = true;
          }
        }

        // Cap nhat cache gate bang du lieu tuoi (giu lai ban do khoa cua
        // cac feature khac da co trong cache).
        const existing = readGateCache(fresh.id);
        writeGateCache(fresh.id, fresh, {
          featureLocks: { ...(existing?.featureLocks || {}), ...(configObj ? { [featureId]: configObj } : {}) },
        });

        const freshDecisions = {
          isOwner: isOwnerUser(fresh),
          hasPageAccess: canAccessRoute(fresh, pageId, allowPermissions),
          hasGrantOverride: canAccessLockedPage(fresh, pageId),
          isLocked: locked,
        };
        setDebugInfo(debugText);
        applyDecisions(freshDecisions);
        return freshDecisions;
      } catch (err) {
        console.error("[FeatureGuard] Lỗi hệ thống:", err);
        if (blocking) {
          // Khong co cache ma server loi => FAIL-CLOSED (man khoa bao tri).
          setDebugInfo(`Lỗi Try/Catch: ${err.message}`);
          applyDecisions({ isOwner: false, hasPageAccess: false, hasGrantOverride: false, isLocked: true });
        } else {
          // Revalidate ngam loi -> giu quyet dinh tu cache, danh dau
          // cache cu de lan mo trang sau tai tuoi lai (blocking).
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
        applyDecisions({ isOwner: false, hasPageAccess: false, hasGrantOverride: false, isLocked: false });
        return;
      }
      const freshSession = isFreshBrowserSession();
      const cached = freshSession ? null : readGateCache(user.id);
      if (cached) {
        // Co cache: ve ngay tu cache, khong doi server.
        setDebugInfo(
          `Gate từ cache (cachedAt: ${new Date(cached.cachedAt).toLocaleString('vi-VN')}) | Key: feature_lock_${featureId} | Sub: ${subFeatureId}`,
        );
        applyDecisions(decisionsFromCache(cached, pageId, allowPermissions, featureId, subFeatureId));
        // Revalidate ngam: sua cache + gate neu quyen doi.
        revalidate(user, { blocking: false });
      } else {
        // Miss / phien trinh duyet moi: tai tuoi (blocking) nhu cu.
        markBrowserSessionStarted();
        await revalidate(user, { blocking: true });
      }
    };

    gate().catch((err) => {
      // getSession loi (vd storage hong): fail-closed, khong dung cache
      // khi khong biet user la ai.
      console.error('[FeatureGuard] Lỗi hệ thống:', err);
      applyDecisions({ isOwner: false, hasPageAccess: false, hasGrantOverride: false, isLocked: true });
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
//
// Cache-first (2026-12-08): nhu FeatureGuard — lay ban do khoa tu cache
// truoc (khong doi server), revalidate ngam sau; miss / phien moi thi
// tai tuoi (blocking). Loi mang khi revalidate ngam -> giu cache cu +
// danh dau cache cu.
export function useFeatureLocks(featureId) {
  const [state, setState] = useState({ loading: true, isOwner: false, isLocked: true, subs: {} });

  useLayoutEffect(() => {
    let cancelled = false;

    const revalidate = async (user, { blocking }) => {
      try {
        const { data: { user: fresh } } = await supabase.auth.getUser();
        if (cancelled) return;
        if (!fresh) {
          if (blocking && !cancelled) setState((s) => ({ ...s, loading: false, isLocked: true }));
          return;
        }
        const isOwner = isOwnerUser(fresh);
        const { data, error } = await supabase
          .from('system_configs')
          .select('value')
          .eq('key', `feature_lock_${featureId}`)
          .maybeSingle();
        if (cancelled) return;
        let isLocked = false;
        let subs = {};
        let configObj = null;
        if (error) {
          // Doc loi -> fail-closed (tru Owner, van bypass qua isOwner).
          isLocked = true;
        } else if (data && data.value) {
          try {
            configObj = JSON.parse(data.value);
            const st = lockStateFromConfig(configObj, null);
            isLocked = st.locked;
            subs = st.subs;
          } catch (e) { isLocked = true; /* JSON loi -> coi nhu khoa */ }
        }
        const existing = readGateCache(fresh.id);
        writeGateCache(fresh.id, fresh, {
          featureLocks: { ...(existing?.featureLocks || {}), ...(configObj ? { [featureId]: configObj } : {}) },
        });
        if (!cancelled) setState({ loading: false, isOwner, isLocked, subs });
      } catch (err) {
        // Loi khong xac dinh -> fail-closed (giu isOwner cu (false) de an toan).
        if (blocking) {
          if (!cancelled) setState((s) => ({ ...s, loading: false, isLocked: true }));
        } else {
          markStaleGateCache(user?.id);
        }
      }
    };

    const run = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (cancelled) return;
      const user = session?.user || null;
      if (!user) {
        if (!cancelled) setState((s) => ({ ...s, loading: false, isLocked: true }));
        return;
      }
      const cached = isFreshBrowserSession() ? null : readGateCache(user.id);
      if (cached) {
        const cfg = cached.featureLocks ? cached.featureLocks[featureId] : null;
        const { locked, subs } = lockStateFromConfig(cfg, null);
        if (!cancelled) {
          setState({ loading: false, isOwner: cached.isOwner === true, isLocked: locked, subs });
        }
        revalidate(user, { blocking: false });
      } else {
        markBrowserSessionStarted();
        await revalidate(user, { blocking: true });
      }
    };

    run().catch(() => {
      // getSession loi: fail-closed, khong dung cache khi khong biet user la ai.
      if (!cancelled) setState((s) => ({ ...s, loading: false, isLocked: true }));
    });
    return () => { cancelled = true; };
  }, [featureId]);

  return state;
}

// Kiem tra 1 sub co bi khoa khong (chap nhan true hoac 'true', nhu FeatureGuard).
export function isSubLocked(subs, subFeatureId) {
  const sub = subs && subFeatureId ? subs[subFeatureId] : null;
  return sub ? (sub.isLocked === true || sub.isLocked === 'true') : false;
}
