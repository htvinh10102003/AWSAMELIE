import { useEffect, useLayoutEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { hasPermission, canAccessRouteFromPermissions } from '../lib/permissions';
import {
  readGateCache,
  writeGateCache,
  markStaleGateCache,
  isFreshBrowserSession,
  markBrowserSessionStarted,
} from '../lib/permCache';

// Cong bao ve cac trang admin (Admin, cap nhat, KPI, webhook, upload
// video, khoa tinh nang). Quyen can: page.admin.view — co trong goi
// admin / super_admin / manager, Owner co toan bo. Nhan vien (user) bi
// da ve trang chu. Cac trang co gate rieng chat hon (vd FeatureLockManager
// chi Owner, InventoryReceipt chi Owner) tu chan them ben trong.
//
// Gate quyen trang rieng (2026-12-08): neu route truyen them pageId thi
// phai co dung quyen trang do moi vao duoc (tinh theo
// effectivePermissions: goi vai tro + quyen le - quyen bi tat). Vi du tat
// 'page.kpi.quan_ly_kpi' cua 1 Manager thi mo /kpi-management bi da ve
// trang chu ngay ca khi van co page.admin.view.
//
// Cache-first (2026-12-08): quyet dinh cho phep / da ve tu cache quyen
// localStorage truoc (khong doi server moi lan mo trang), roi revalidate
// ngam bang getUser() tuoi — neu quyen doi thi cap nhat cache + danh gia
// lai gate ngay (bi tat quyen -> bi da ve trang chu luon). Cache miss /
// phien trinh duyet moi (mo trinh duyet lai) / dang nhap lai -> tai tuoi
// (blocking) nhu cu. Revalidate loi mang -> giu quyet dinh tu cache,
// danh dau cache cu de lan sau tai lai; khong co cache ma server loi ->
// FAIL-CLOSED (da ve trang chu).

// Quyet dinh cho phep tu 1 danh sach quyen hieu luc (cache).
function decideFromPermissions(permissionIds, isOwner, pageId) {
  if (!canAccessRouteFromPermissions(permissionIds, isOwner, 'page.admin.view')) return false;
  if (pageId && !canAccessRouteFromPermissions(permissionIds, isOwner, pageId)) return false;
  return true;
}

// Quyet dinh cho phep tu 1 user object tuoi (server).
function decideFromUser(user, pageId) {
  if (!user) return false;
  let ok = hasPermission(user, 'page.admin.view');
  if (ok && pageId) ok = hasPermission(user, pageId);
  return ok;
}

export default function ProtectedRoute({ children, pageId }) {
    const [session, setSession] = useState(null);
    const [loading, setLoading] = useState(true);
    const [allowed, setAllowed] = useState(false);

    // useLayoutEffect de quyet dinh tu cache truoc khi trinh duyet ve —
    // tranh nhap nhay man "Dang kiem tra quyen..." moi lan mo trang.
    useLayoutEffect(() => {
        let cancelled = false;

        const gate = async () => {
            // Session doc tu bo nho cuc bo (khong goi mang khi token con han).
            const { data: { session: s } } = await supabase.auth.getSession();
            if (cancelled) return;
            if (!s?.user) {
                // Het phien: de vong gui xe duoi da ve /login.
                setSession(null);
                setAllowed(false);
                setLoading(false);
                return;
            }
            setSession(s);
            const cached = isFreshBrowserSession() ? null : readGateCache(s.user.id);
            if (cached) {
                // Co cache: quyet dinh ngay, khong doi server.
                setAllowed(decideFromPermissions(cached.permissions || [], cached.isOwner === true, pageId));
                setLoading(false);
                // Revalidate ngam: sua cache + gate neu quyen doi.
                try {
                    const { data: { user: fresh } } = await supabase.auth.getUser();
                    if (cancelled) return;
                    if (fresh) {
                        writeGateCache(fresh.id, fresh, {});
                        if (!cancelled) setAllowed(decideFromUser(fresh, pageId));
                    }
                } catch (err) {
                    markStaleGateCache(s.user.id);
                }
            } else {
                // Miss / phien trinh duyet moi: tai tuoi (blocking) nhu cu.
                markBrowserSessionStarted();
                try {
                    const { data: { user: fresh } } = await supabase.auth.getUser();
                    if (cancelled) return;
                    if (fresh) {
                        writeGateCache(fresh.id, fresh, {});
                        setAllowed(decideFromUser(fresh, pageId));
                    } else {
                        setAllowed(false);
                    }
                } catch (err) {
                    // Khong co cache ma server loi -> FAIL-CLOSED.
                    setAllowed(false);
                } finally {
                    if (!cancelled) setLoading(false);
                }
            }
        };

        gate().catch(() => {
            // getSession loi: fail-closed, khong dung cache khi khong biet user la ai.
            if (!cancelled) { setSession(null); setAllowed(false); setLoading(false); }
        });
        return () => { cancelled = true; };
    }, [pageId]);

    useEffect(() => {
        // Lắng nghe trạng thái thay đổi (dang xuat / doi phien).
        const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
            setSession(session);
            setLoading(false);
        });

        return () => subscription.unsubscribe();
    }, []);

    if (loading) {
        return (
            <div className="h-screen flex items-center justify-center font-sans text-slate-500 font-semibold animate-pulse">
                Đang kiểm tra quyền truy cập...
            </div>
        );
    }

    // VÒNG GỬI XE 1: Chưa đăng nhập thì đá văng ra trang Login
    if (!session) {
        return <Navigate to="/login" replace />;
    }

    // VÒNG GỬI XE 2: Đã đăng nhập nhưng KHÔNG CÓ page.admin.view
    // (app_metadata — xem src/lib/permissions.js) -> Đá văng về trang chủ
    // báo cáo ngay lập tức. VONG 3 (pageId rieng) da gop vao `allowed`.
    if (!allowed) {
        console.warn(` Cảnh báo bảo mật: Tài khoản ${session.user?.email} cố gắng truy cập vùng admin trái phép!`);
        return <Navigate to="/" replace />;
    }

    // Đúng quyền thì cho đi tiếp vào ruột
    return children;
}
