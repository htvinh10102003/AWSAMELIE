import BanHangHoanPanel from '../components/BanHangHoanPanel';

// Trang desktop "Xu ly don hoan": ban ma tra/ma goc, tu chon
// bien ban theo kenh + kho + HVC don goc, ban barcode san pham va tick
// hoan tren Nhanh qua Edge nhanh-return-web. Logic dung chung voi mobile
// o BanHangHoanPanel.
export default function BanHangHoan() {
  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl p-4 md:p-6">
      <header className="relative mb-5 overflow-hidden rounded-3xl bg-slate-950 px-5 py-6 text-white shadow-xl sm:px-8 sm:py-8">
        <div className="absolute -right-10 -top-16 h-48 w-48 rounded-full bg-emerald-400/25 blur-2xl" aria-hidden="true" />
        <div className="absolute -bottom-20 left-1/3 h-44 w-44 rounded-full bg-sky-400/20 blur-2xl" aria-hidden="true" />
        <div className="relative">
          <p className="text-xs font-extrabold uppercase tracking-[0.24em] text-emerald-300">Kho vận · Nhận hàng hoàn</p>
          <h1 className="mt-2 text-4xl font-black tracking-tight sm:text-5xl">Xử lý đơn hoàn</h1>
          <p className="mt-3 max-w-3xl text-sm font-semibold leading-6 text-slate-200 sm:text-base">
            Bắn mã đơn trả hoặc mã gốc, hệ thống kiểm tra ngoại lệ trước, tự chọn biên bản
            Nhận HVC hoàn về theo kênh + kho + hãng vận chuyển của đơn gốc, rồi bắn barcode
            từng sản phẩm để tick hoàn trên Nhanh.
          </p>
        </div>
      </header>
      <BanHangHoanPanel />
    </div>
  );
}
