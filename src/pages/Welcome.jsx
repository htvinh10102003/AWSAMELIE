import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Boxes,
  ClipboardCheck,
  LayoutDashboard,
  MessageSquareWarning,
  Printer,
  ScanLine,
  Smartphone,
  CircleUserRound,
  Timer,
  Undo2,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { canAccessRoute } from '../lib/permissions';
import { roleLabel, getUserRole } from '../lib/roles';
import UserAvatar from '../components/UserAvatar';

// Tám tab chính giống menu bên trái. Mỗi tab chỉ hiện khi tài khoản vào
// được ít nhất một trang con của tab đó; bấm tab sẽ mở trang con đầu tiên
// mà tài khoản có quyền, tránh đưa người dùng tới trang bị khóa.
const MAIN_TABS = [
  {
    label: 'Dashboard',
    icon: LayoutDashboard,
    routes: [
      { path: '/dashboard', permissions: ['page.dashboard.don_di_hang_ngay'] },
      { path: '/dashboard-returns', permissions: ['page.dashboard.dashboard_don_hoan'] },
      { path: '/dashboard-kpi', permissions: ['page.dashboard.dashboard_kpi'] },
      { path: '/status-transitions', permissions: ['page.dashboard.tra_cuu_luan_chuyen'] },
    ],
  },
  {
    label: 'Đơn in',
    icon: Printer,
    routes: [
      { path: '/order-report', permissions: ['page.print_orders.bao_cao_don', 'page.print_orders.bao_cao_dac_biet'] },
      { path: '/order-report-special', permissions: ['page.print_orders.bao_cao_dac_biet'] },
      { path: '/check-don', permissions: ['page.print_orders.check_don'] },
      { path: '/check-hang-giuc-ve', permissions: ['page.print_orders.check_hang_giuc_ve'] },
      { path: '/printed-today', permissions: ['page.print_orders.don_da_in'] },
      { path: '/filter-by-zone', permissions: ['page.print_orders.loc_don_day_ke'] },
      { path: '/awb-locations', permissions: ['page.print_orders.chen_vi_tri_awb'] },
      { path: '/print-spx-orders', permissions: ['page.print_orders.in_don_spx'] },
    ],
  },
  {
    label: 'Đóng gói',
    icon: Timer,
    routes: [
      { path: '/packing-orders', permissions: ['page.packing.dong_goi_don_hang'] },
      { path: '/packing-speed', permissions: ['page.packing.toc_do_dong_goi_chung'] },
      { path: '/packing-speed-by-staff', permissions: ['page.packing.toc_do_dong_goi_nhan_su'] },
    ],
  },
  {
    label: 'Báo cáo đơn hoàn',
    icon: Undo2,
    routes: [
      { path: '/returns-summary', permissions: ['page.return_orders.bao_cao_hoan_tong_hop'] },
      { path: '/process-returns', permissions: ['page.return_orders.ban_hang_hoan'] },
      { path: '/check-returns', permissions: ['page.return_orders.kiem_tra_don_hoan'] },
      { path: '/returns-refunds', permissions: ['page.return_orders.tra_hang_hoan_tien'] },
      { path: '/unreceived-returns', permissions: ['page.return_orders.bao_cao_hoan_chua_nhan'] },
    ],
  },
  {
    label: 'Báo cáo kiểm kê',
    icon: ClipboardCheck,
    routes: [
      { path: '/inventory-count-stats', permissions: ['page.inventory_check.thong_ke_kiem_ke'] },
      { path: '/inventory-count-list', permissions: ['page.inventory_check.danh_sach_kiem_ke'] },
    ],
  },
  {
    label: 'Đối soát đơn cuối ngày',
    icon: ScanLine,
    routes: [
      { path: '/stock-reconciliation', permissions: ['page.standalone_doi_soat'] },
    ],
  },
  {
    label: 'Báo cáo tồn kho',
    icon: Boxes,
    routes: [
      { path: '/inventory-report', permissions: ['page.inventory_report.bao_cao_ton_kho'] },
      { path: '/nhap-xuat-kho', permissions: ['page.inventory_report.nhap_xuat_kho'] },
      { path: '/product-locations', permissions: ['page.inventory_report.vi_tri_san_pham'] },
    ],
  },
  {
    label: 'Khiếu nại',
    icon: MessageSquareWarning,
    routes: [
      { path: '/complaints', permissions: ['page.complaints.tong_hop_khieu_nai'] },
      { path: '/complaint-videos', permissions: ['page.complaints.video_khieu_nai'] },
    ],
  },
];

export default function Welcome() {
  const [user, setUser] = useState(null);
  useEffect(() => { supabase.auth.getUser().then(({ data }) => setUser(data?.user || null)); }, []);

  const name = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'bạn';
  const role = user ? roleLabel(getUserRole(user)) : '';
  const tabs = MAIN_TABS.flatMap((tab) => {
    if (!user) return [];
    const route = tab.routes.find((item) => canAccessRoute(user, null, item.permissions));
    return route ? [{ ...tab, path: route.path }] : [];
  });
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <UserAvatar avatarUrl={user?.user_metadata?.avatar_url} name={name} email={user?.email} size={80} />
          <div className="min-w-0">
            <p className="text-base font-extrabold tracking-wide text-emerald-700">WMS by Vinh Studio</p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
              Xin chào, {name}!
            </h1>
            {user && (
              <div className="mt-4 flex flex-wrap items-center gap-2.5">
                <span className="inline-flex items-center rounded-full bg-emerald-600 px-3.5 py-1.5 text-sm font-extrabold uppercase tracking-wide text-white shadow-sm">
                  {role}
                </span>
                <span className="break-all rounded-full bg-slate-100 px-3.5 py-1.5 text-sm font-bold text-slate-800">
                  {user.email}
                </span>
              </div>
            )}
          </div>
        </div>

        <p className="mt-7 max-w-2xl leading-relaxed text-slate-600">
          Chúc bạn một ngày làm việc vui vẻ!
        </p>

        {isMobile && (
          <Link to="/mobile" className="mt-6 flex items-center justify-between rounded-2xl bg-slate-900 p-5 font-bold text-white hover:bg-slate-800">
            <span className="flex items-center gap-3"><Smartphone size={22} /> Mở giao diện điện thoại</span>
            <ArrowRight size={18} />
          </Link>
        )}

        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {tabs.map(({ label, path, icon: Icon }) => (
            <Link
              key={label}
              to={path}
              className="group flex min-h-28 flex-col justify-between rounded-2xl border border-slate-200 bg-slate-50 p-5 font-bold text-slate-800 transition hover:-translate-y-0.5 hover:border-emerald-300 hover:bg-emerald-50 hover:shadow-sm"
            >
              <span className="flex items-start justify-between gap-3">
                <Icon size={28} className="shrink-0 text-emerald-700" />
                <ArrowRight size={18} className="shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-emerald-700" />
              </span>
              <span className="mt-5 text-base leading-snug">{label}</span>
            </Link>
          ))}
          {user && (
            <Link
              to="/my-account"
              className="group flex min-h-28 flex-col justify-between rounded-2xl border border-emerald-200 bg-emerald-50 p-5 font-bold text-slate-800 transition hover:-translate-y-0.5 hover:border-emerald-300 hover:bg-emerald-100 hover:shadow-sm"
            >
              <span className="flex items-start justify-between gap-3">
                <CircleUserRound size={28} className="shrink-0 text-emerald-700" />
                <ArrowRight size={18} className="shrink-0 text-slate-400 transition group-hover:translate-x-0.5 group-hover:text-emerald-700" />
              </span>
              <span className="mt-5 text-base leading-snug">Tài khoản của tôi</span>
            </Link>
          )}
        </div>

        {user && tabs.length === 0 && (
          <p className="mt-6 rounded-2xl bg-amber-50 p-4 text-sm font-semibold text-amber-800">
            Tài khoản của bạn chưa được mở tab chính nào. Vui lòng liên hệ quản trị viên nếu cần cấp quyền.
          </p>
        )}
      </section>
    </div>
  );
}
