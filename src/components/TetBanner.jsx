// Dải banner "Chúc Mừng Năm Mới" trên đầu khu vực làm việc, theo ảnh
// ChatGPT Vinh gửi: cuộn đỏ – chữ vàng kim. Chỉ trang trí, không che
// nút hay bảng; năm + can chi lấy từ cài đặt Tết trong Admin.
export default function TetBanner({ tetYearLabel, tetCanChi }) {
  return (
    <div className="tet-banner" role="presentation" aria-hidden="true">
      <div className="tet-banner-title">Chúc Mừng Năm Mới</div>
      <div className="tet-banner-sub">✦ Vạn Sự Như Ý · An Khang Thịnh Vượng · Tết {tetCanChi} {tetYearLabel} ✦</div>
    </div>
  );
}
