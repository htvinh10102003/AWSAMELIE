import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeftRight, AlertTriangle, Loader2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import InventoryReceiptSection from '../components/InventoryReceiptSection';
import { hasPermission } from '../lib/permissions';

// Trang riêng Nhập / Xuất kho — tách từ mục con trong trang Tồn kho thực tế
// (theo yêu cầu của Vinh 2026-12-03). Batch 4: mo cho Quan ly bang quyen
// inventory.receipt.create (goi Quan ly co san tu Batch 1); admin/user
// van khong vao duoc. Edge nhanh-inventory cung doi quyen nay.
export default function InventoryReceipt() {
  const navigate = useNavigate();
  const [authState, setAuthState] = useState({ loading: true, allowed: false });

  // Kiem tra quyen 1 lan luc mo trang (app_metadata — xem
  // src/lib/permissions.js).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        const allowed = hasPermission(user, 'inventory.receipt.create');
        if (!cancelled) setAuthState({ loading: false, allowed });
      } catch (e) {
        if (!cancelled) setAuthState({ loading: false, allowed: false });
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (authState.loading) {
    return (
      <div className="h-[80vh] flex items-center justify-center"><Loader2 className="w-8 h-8 text-emerald-600 animate-spin" /></div>
    );
  }

  if (!authState.allowed) {
    return (
      <div className="h-[80vh] flex flex-col items-center justify-center animate-fade-in">
        <div className="w-20 h-20 bg-red-100 text-red-500 rounded-full flex items-center justify-center mb-6"><AlertTriangle size={40} /></div>
        <h2 className="text-3xl font-bold text-slate-800 mb-2">Truy cập bị từ chối</h2>
        <p className="text-slate-500 font-medium mb-6">Chỉ Tài khoản Chủ hoặc Quản lý mới được tạo phiếu Nhập / Xuất kho.</p>
        <button onClick={() => navigate('/')} className="px-6 py-3 bg-slate-800 text-white rounded-xl font-bold hover:bg-slate-900 transition-colors cursor-pointer">Quay lại trang chủ</button>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-10 animate-in fade-in duration-300">
      <div className="sticky top-0 z-30 flex flex-col md:flex-row justify-between items-start md:items-center p-6 bg-white border border-slate-200 rounded-2xl shadow-sm gap-4">
        <div>
          <h2 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <span className="p-2 bg-emerald-50 text-emerald-700 rounded-lg"><ArrowLeftRight size={20} /></span>
            NHẬP / XUẤT KHO
          </h2>
          <p className="text-sm text-slate-500 font-medium mt-1">Tạo phiếu nhập / xuất kho trên Nhanh.vn</p>
        </div>
      </div>

      <InventoryReceiptSection canCreate={authState.allowed} />
    </div>
  );
}
