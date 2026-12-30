import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Boxes, PackageCheck, Printer, RotateCcw, Smartphone } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { hasPermission } from '../lib/permissions';
import { roleLabel, getUserRole } from '../lib/roles';
import UserAvatar from '../components/UserAvatar';

const SHORTCUTS = [
  { label: 'Đơn hàng', path: '/order-report-special', permission: 'page.print_orders.bao_cao_dac_biet', icon: Printer },
  { label: 'Đóng gói', path: '/packing-orders', permission: 'page.packing.dong_goi_don_hang', icon: PackageCheck },
  { label: 'Xử lý đơn hoàn', path: '/process-returns', permission: 'page.return_orders.ban_hang_hoan', icon: RotateCcw },
  { label: 'Vị trí sản phẩm', path: '/product-locations', permission: 'page.inventory_report.vi_tri_san_pham', icon: Boxes },
];

export default function Welcome() {
  const [user, setUser] = useState(null);
  useEffect(() => { supabase.auth.getUser().then(({ data }) => setUser(data?.user || null)); }, []);
  const name = user?.user_metadata?.full_name || user?.user_metadata?.name || user?.email?.split('@')[0] || 'bạn';
  const shortcuts = SHORTCUTS.filter((item) => user && hasPermission(user, item.permission));
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent);
  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-6 sm:py-12">
      <section className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <UserAvatar avatarUrl={user?.user_metadata?.avatar_url} name={name} email={user?.email} size={72} />
          <div>
            <p className="text-sm font-bold uppercase tracking-wider text-emerald-700">WMS Amelie / Lunara</p>
            <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Xin chào, {name}</h1>
            <p className="mt-2 text-sm font-medium text-slate-500">{user?.email || ''}{user ? ` · ${roleLabel(getUserRole(user))}` : ''}</p>
          </div>
        </div>
        <p className="mt-6 max-w-2xl leading-relaxed text-slate-600">Chúc bạn một ca làm việc thuận lợi. Chọn chức năng bạn được cấp quyền ở bên dưới hoặc mở menu để bắt đầu.</p>
        <div className="mt-8 grid gap-3 sm:grid-cols-2">
          {isMobile && (
            <Link to="/mobile" className="flex items-center justify-between rounded-2xl bg-slate-900 p-5 font-bold text-white hover:bg-slate-800">
              <span className="flex items-center gap-3"><Smartphone size={22} /> Mở giao diện điện thoại</span><ArrowRight size={18} />
            </Link>
          )}
          {shortcuts.map(({ label, path, icon: Icon }) => (
            <Link key={path} to={path} className="flex items-center justify-between rounded-2xl border border-slate-200 bg-slate-50 p-5 font-bold text-slate-800 transition hover:border-emerald-300 hover:bg-emerald-50">
              <span className="flex items-center gap-3"><Icon size={22} className="text-emerald-700" /> {label}</span><ArrowRight size={18} />
            </Link>
          ))}
        </div>
        {!isMobile && shortcuts.length === 0 && user && (
          <p className="mt-6 rounded-2xl bg-amber-50 p-4 text-sm font-semibold text-amber-800">Tài khoản của bạn chưa được mở chức năng nào. Vui lòng liên hệ quản trị viên nếu cần cấp quyền.</p>
        )}
      </section>
    </div>
  );
}
