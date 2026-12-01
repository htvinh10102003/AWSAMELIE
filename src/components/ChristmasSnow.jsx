import { useMemo } from 'react';

// Bông tuyết rơi khắp màn hình: chấm tròn trắng, vị trí / kích thước /
// tốc độ ngẫu nhiên (tính 1 lần khi mount). pointer-events: none nên
// không che nút hay bảng; chỉ là hiệu ứng phủ trên giao diện Giáng sinh.
const FLAKE_COUNT = 48;

export default function ChristmasSnow() {
  const flakes = useMemo(
    () =>
      Array.from({ length: FLAKE_COUNT }, (_, i) => ({
        id: i,
        left: Math.random() * 100,
        size: 3 + Math.random() * 6,
        fall: 9 + Math.random() * 12,
        sway: 2 + Math.random() * 3,
        delay: -Math.random() * 20,
        opacity: 0.5 + Math.random() * 0.5,
      })),
    []
  );
  return (
    <div aria-hidden="true" className="fixed inset-0 z-[200] pointer-events-none overflow-hidden">
      {flakes.map((f) => (
        <span
          key={f.id}
          className="christmas-snowflake"
          style={{
            left: `${f.left}%`,
            width: f.size,
            height: f.size,
            opacity: f.opacity,
            animationDuration: `${f.fall}s, ${f.sway}s`,
            animationDelay: `${f.delay}s, 0s`,
          }}
        />
      ))}
    </div>
  );
}
