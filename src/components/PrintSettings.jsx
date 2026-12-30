import { Printer } from 'lucide-react';

// Bill tu che WMS da bo. Mau bill lay theo cau hinh doanh nghiep tren
// Nhanh.vn va tao bang API order/printlabel; WMS chi chon kho A5/K80
// hoac A6 + overlay vi tri ke.
export default function PrintSettings() {
  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-5 space-y-2">
      <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
        <Printer size={16} /> Bill Nhanh.vn
      </h3>
      <p className="text-sm text-slate-600">
        WMS không còn dùng mẫu bill tự chế. Bill A4/A5, K80 và bill có vị trí đều lấy mẫu doanh nghiệp đã cài trên Nhanh.vn qua API printlabel.
      </p>
      <p className="text-sm text-slate-600">
        Muốn đổi nội dung/bố cục bill, sửa mẫu in trong Nhanh.vn. Bill có vị trí dùng khổ A6, WMS chèn vị trí kệ lên đúng trang của từng đơn sau khi lấy PDF từ Nhanh. Chỉnh X/Y, chiều rộng, cỡ chữ và xem trước ở mục Khung sản phẩm + vị trí kệ phía trên.
      </p>
    </div>
  );
}
