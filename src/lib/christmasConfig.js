// Giao diện Giáng sinh 2026: đếm ngược tới 00:00 ngày 25/12/2026 (giờ VN).
// Tính bằng UTC để không phụ thuộc múi giờ máy (giống tetConfig).
export const CHRISTMAS_DATE_LABEL = '25/12/2026';

// Nhạc không lời "We Wish You a Merry Christmas" — Kevin MacLeod, CC BY 3.0,
// bản MP3 do Wikimedia Commons chuyển mã (đã kiểm tra: 200 OK, audio/mpeg).
export const CHRISTMAS_MUSIC_URL = 'https://upload.wikimedia.org/wikipedia/commons/transcoded/b/b7/We_Wish_you_a_Merry_Christmas_%28Kevin_MacLeod_%29_%28ISRC_USUAN1100369%29.oga/We_Wish_you_a_Merry_Christmas_%28Kevin_MacLeod_%29_%28ISRC_USUAN1100369%29.oga.mp3';
export const CHRISTMAS_MUSIC_CREDIT = 'We Wish You a Merry Christmas — Kevin MacLeod (CC BY 3.0)';

// Công tắc nhạc nằm trong Admin (mục Giao diện Giáng sinh), không còn nút
// nổi góc màn hình: Admin ghi localStorage + phát sự kiện này, component
// ChristmasMusic (chỉ giữ <audio>) nghe sự kiện để phát/dừng ngay.
export const CHRISTMAS_MUSIC_KEY = 'christmas_music_on';
export const CHRISTMAS_MUSIC_EVENT = 'christmas-music-toggle';

// 00:00 giờ VN ngày 25/12/2026 = 17:00 UTC ngày 24/12/2026.
export const christmasTargetMs = () => Date.UTC(2026, 11, 24, 17, 0, 0);

// Phần còn lại tới mốc Giáng sinh: null khi đã qua mốc.
export function getChristmasRemaining(nowMs, targetMs) {
  let diff = targetMs - nowMs;
  if (diff <= 0) return null;
  const days = Math.floor(diff / 86400000);
  diff -= days * 86400000;
  const hours = Math.floor(diff / 3600000);
  diff -= hours * 3600000;
  const minutes = Math.floor(diff / 60000);
  diff -= minutes * 60000;
  const seconds = Math.floor(diff / 1000);
  return { days, hours, minutes, seconds };
}
