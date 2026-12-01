import { useEffect, useState } from 'react';
import { CHRISTMAS_DATE_LABEL, christmasTargetMs, getChristmasRemaining } from '../lib/christmasConfig';

const pad2 = (n) => String(n).padStart(2, '0');

// Widget đếm ngược Giáng sinh — ô nhỏ góc dưới phải, chỉ hiện khi theme
// Giáng sinh bật. Nút X ẩn tạm trong phiên (sessionStorage); qua 25/12
// thì hiện lời chúc (giống TetCountdown).
export default function ChristmasCountdown() {
  const targetMs = christmasTargetMs();
  const [remaining, setRemaining] = useState(() => getChristmasRemaining(Date.now(), targetMs));
  const [hidden, setHidden] = useState(() => {
    try { return sessionStorage.getItem('christmas_countdown_hidden') === '1'; } catch { return false; }
  });

  useEffect(() => {
    setRemaining(getChristmasRemaining(Date.now(), targetMs));
    const id = setInterval(() => setRemaining(getChristmasRemaining(Date.now(), targetMs)), 1000);
    return () => clearInterval(id);
  }, [targetMs]);

  if (hidden) return null;

  const hide = () => {
    try { sessionStorage.setItem('christmas_countdown_hidden', '1'); } catch {}
    setHidden(true);
  };

  const cells = remaining
    ? [
        { value: String(remaining.days), label: 'Ngày' },
        { value: pad2(remaining.hours), label: 'Giờ' },
        { value: pad2(remaining.minutes), label: 'Phút' },
        { value: pad2(remaining.seconds), label: 'Giây' },
      ]
    : null;

  return (
    <div className="christmas-countdown fixed z-[300] bottom-4 right-4 max-sm:bottom-24 max-sm:right-3 rounded-2xl shadow-2xl px-4 py-3 select-none">
      <button
        onClick={hide}
        aria-label="Ẩn đếm ngược"
        className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-[#0B3D2E] border border-[#F0C75E] text-[#FFF8EA] text-xs font-bold flex items-center justify-center shadow-md hover:bg-[#14532D]"
      >
        ✕
      </button>
      <div className="text-center text-[#FFF8EA] text-xs font-bold tracking-[0.18em] uppercase">
        ✦ Đếm ngược Giáng sinh ✦
      </div>
      {cells ? (
        <>
          <div className="flex items-stretch justify-center gap-1.5 mt-2">
            {cells.map((c) => (
              <div key={c.label} className="christmas-count-cell min-w-[52px] rounded-xl px-2 py-1.5 text-center">
                <div className="text-xl font-bold leading-none text-[#FFF8EA] tabular-nums">{c.value}</div>
                <div className="text-[10px] font-semibold text-[#F0C75E] mt-1">{c.label}</div>
              </div>
            ))}
          </div>
          <div className="text-center text-[11px] font-semibold text-[#F0C75E]/90 mt-2">
            Giáng sinh · {CHRISTMAS_DATE_LABEL}
          </div>
        </>
      ) : (
        <div className="text-center text-sm font-bold text-[#FFF8EA] mt-2 px-2">
          Merry Christmas!
        </div>
      )}
    </div>
  );
}
