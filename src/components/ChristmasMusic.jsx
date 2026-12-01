import { useEffect, useRef, useState } from 'react';
import { Music, VolumeX } from 'lucide-react';
import { CHRISTMAS_MUSIC_URL, CHRISTMAS_MUSIC_CREDIT } from '../lib/christmasConfig';

// Nút bật/tắt nhạc Giáng sinh (góc dưới trái), chỉ hiện khi theme Giáng
// sinh bật. Mặc định TẮT vì trình duyệt chặn tự phát nhạc — chỉ phát sau
// khi người dùng bấm nút. Nhạc không lời "We Wish You a Merry Christmas"
// (Kevin MacLeod, CC BY 3.0), phát lặp. Lựa chọn nhớ vào localStorage.
const MUSIC_KEY = 'christmas_music_on';

export default function ChristmasMusic() {
  const audioRef = useRef(null);
  const [on, setOn] = useState(() => {
    try { return localStorage.getItem(MUSIC_KEY) === '1'; } catch { return false; }
  });

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = 0.5;
  }, []);

  useEffect(() => {
    if (!on) return;
    // Bấm nút là cử chỉ người dùng nên play() được phép; lần mở app sau
    // (không có cử chỉ) trình duyệt có thể từ chối -> tắt lại êm.
    audioRef.current?.play().catch(() => setOn(false));
  }, [on]);

  const toggle = () => {
    const next = !on;
    try { localStorage.setItem(MUSIC_KEY, next ? '1' : '0'); } catch {}
    if (!next) audioRef.current?.pause();
    setOn(next);
  };

  return (
    <>
      <audio ref={audioRef} src={CHRISTMAS_MUSIC_URL} loop preload="none" />
      <button
        onClick={toggle}
        aria-label={on ? 'Tắt nhạc Giáng sinh' : 'Bật nhạc Giáng sinh'}
        title={CHRISTMAS_MUSIC_CREDIT}
        className={`fixed z-[300] bottom-4 left-4 w-11 h-11 rounded-full shadow-2xl flex items-center justify-center transition-colors ${
          on ? 'bg-[#C1272D] text-white border border-[#F0C75E]' : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50'
        }`}
      >
        {on ? <Music size={18} /> : <VolumeX size={18} />}
      </button>
    </>
  );
}
