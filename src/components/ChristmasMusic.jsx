import { useEffect, useRef, useState } from 'react';
import { CHRISTMAS_MUSIC_URL, CHRISTMAS_MUSIC_KEY, CHRISTMAS_MUSIC_EVENT } from '../lib/christmasConfig';

// Điều khiển nhạc Giáng sinh KHÔNG nút nổi: công tắc nằm trong Admin
// (mục Giao diện Giáng sinh, chỉ Owner). Component này chỉ giữ thẻ
// <audio> + phát/dừng theo lựa chọn đã lưu trong localStorage và theo
// sự kiện 'christmas-music-toggle' do Admin phát khi Owner gạt công tắc.
// Nhạc không lời "We Wish You a Merry Christmas" (Kevin MacLeod,
// CC BY 3.0), phát lặp. Mặc định TẮT vì trình duyệt chặn tự phát nhạc;
// bật từ Admin (một cử chỉ người dùng) thì play() được phép.
export default function ChristmasMusic() {
  const audioRef = useRef(null);
  const [on, setOn] = useState(() => {
    try { return localStorage.getItem(CHRISTMAS_MUSIC_KEY) === '1'; } catch { return false; }
  });

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = 0.5;
  }, []);

  useEffect(() => {
    const handler = (e) => setOn(!!e?.detail?.on);
    window.addEventListener(CHRISTMAS_MUSIC_EVENT, handler);
    return () => window.removeEventListener(CHRISTMAS_MUSIC_EVENT, handler);
  }, []);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!on) { audio.pause(); return; }
    // Bật từ Admin là cử chỉ người dùng nên play() được phép; lần mở
    // app sau (không có cử chỉ) trình duyệt có thể từ chối -> tắt êm.
    audio.play().catch(() => setOn(false));
  }, [on]);

  return <audio ref={audioRef} src={CHRISTMAS_MUSIC_URL} loop preload="none" />;
}
