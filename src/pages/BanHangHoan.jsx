import BanHangHoanPanel from '../components/BanHangHoanPanel';

// Trang desktop "Ban hang hoan" (slice B): ban ma tra/ma goc, tu chon
// bien ban theo kenh + kho + HVC don goc, ban barcode san pham va tick
// hoan tren Nhanh qua Edge nhanh-return-web. Logic dung chung voi mobile
// o BanHangHoanPanel.
export default function BanHangHoan() {
  return (
    <div className="p-4 md:p-6 max-w-5xl mx-auto">
      <h1 className="text-2xl font-extrabold text-slate-900">Bắn hàng hoàn</h1>
      <p className="text-sm text-slate-500 mt-1 mb-4">
        Bắn mã đơn trả hoặc mã gốc, hệ thống tự chọn biên bản Nhận HVC hoàn về
        theo kênh + kho + hãng vận chuyển của đơn gốc, bắn barcode từng sản
        phẩm rồi tick hoàn trên Nhanh.
      </p>
      <BanHangHoanPanel />
    </div>
  );
}
