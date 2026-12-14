import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Home } from 'lucide-react';

// Trang 404 hồ cá koi: cá bơi theo con trỏ chuột / ngón tay.
// Vẽ bằng canvas thuần, không thêm thư viện.
export default function NotFound() {
  const navigate = useNavigate();
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let raf = 0;
    let w = 0;
    let h = 0;
    const pointer = { x: -9999, y: -9999, active: false };
    const COLORS = [
      ['#f97316', '#fff7ed'], ['#ef4444', '#ffffff'], ['#fbbf24', '#fffbeb'],
      ['#ffffff', '#f97316'], ['#fb923c', '#7c2d12'], ['#f8fafc', '#334155'],
    ];
    const fishes = Array.from({ length: 14 }, (_, i) => ({
      x: Math.random(), y: Math.random(),
      angle: Math.random() * Math.PI * 2,
      speed: 0.35 + Math.random() * 0.5,
      size: 14 + Math.random() * 16,
      phase: Math.random() * Math.PI * 2,
      colors: COLORS[i % COLORS.length],
      wander: Math.random() * Math.PI * 2,
    }));
    const ripples = [];

    const resize = () => {
      const rect = canvas.parentElement.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = rect.width; h = rect.height;
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);

    const onMove = (e) => {
      const rect = canvas.getBoundingClientRect();
      const t = e.touches ? e.touches[0] : e;
      pointer.x = t.clientX - rect.left;
      pointer.y = t.clientY - rect.top;
      pointer.active = true;
      if (Math.random() < 0.25) ripples.push({ x: pointer.x, y: pointer.y, r: 2, a: 0.35 });
    };
    const onLeave = () => { pointer.active = false; };
    const parent = canvas.parentElement;
    parent.addEventListener('pointermove', onMove);
    parent.addEventListener('touchmove', onMove, { passive: true });
    parent.addEventListener('pointerleave', onLeave);

    const drawFish = (f, t) => {
      const x = f.x * w;
      const y = f.y * h;
      const s = f.size;
      const wag = Math.sin(t / 160 + f.phase) * 0.45;
      // bóng đổ dưới cá
      ctx.save();
      ctx.translate(x + 7, y + 11);
      ctx.rotate(f.angle);
      ctx.fillStyle = 'rgba(2,20,30,0.35)';
      ctx.beginPath();
      ctx.ellipse(0, 0, s * 1.05, s * 0.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(f.angle);
      // vây hai bên mờ
      ctx.fillStyle = f.colors[0];
      ctx.globalAlpha = 0.4;
      [-1, 1].forEach((side) => {
        ctx.save();
        ctx.translate(s * 0.15, side * s * 0.3);
        ctx.rotate(side * (0.7 + wag * 0.5));
        ctx.beginPath();
        ctx.ellipse(s * 0.28, 0, s * 0.34, s * 0.13, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
      ctx.globalAlpha = 1;
      ctx.save();
      ctx.translate(-s * 0.9, 0);
      ctx.rotate(wag);
      ctx.fillStyle = f.colors[0];
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(-s * 0.85, -s * 0.42);
      ctx.lineTo(-s * 0.7, 0);
      ctx.lineTo(-s * 0.85, s * 0.42);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      ctx.globalAlpha = 0.95;
      const grad = ctx.createLinearGradient(-s, 0, s, 0);
      grad.addColorStop(0, f.colors[1]);
      grad.addColorStop(1, f.colors[0]);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.ellipse(0, 0, s, s * 0.38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = f.colors[0];
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.ellipse(s * 0.25, -s * 0.08, s * 0.34, s * 0.2, 0.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(-s * 0.35, s * 0.1, s * 0.26, s * 0.16, -0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0f172a';
      ctx.beginPath();
      ctx.arc(s * 0.72, -s * 0.14, Math.max(1.6, s * 0.07), 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(s * 0.72, s * 0.14, Math.max(1.6, s * 0.07), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const pads = Array.from({ length: 7 }, () => ({ x: Math.random(), y: Math.random(), r: 22 + Math.random() * 34, a: Math.random() * Math.PI * 2 }));
    const bubbles = Array.from({ length: 26 }, () => ({ x: Math.random(), y: Math.random(), r: 1 + Math.random() * 3, sp: 0.0004 + Math.random() * 0.0009 }));
    const tick = (t) => {
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.35, 60, w * 0.5, h * 0.55, Math.max(w, h) * 0.85);
      bg.addColorStop(0, '#155e75');
      bg.addColorStop(0.55, '#083344');
      bg.addColorStop(1, '#04202e');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      // tia sáng xuyên nước
      ctx.save();
      ctx.globalAlpha = 0.05 + Math.sin(t / 2400) * 0.015;
      ctx.fillStyle = '#bae6fd';
      for (let i = 0; i < 4; i++) {
        const lx = w * (0.15 + i * 0.24) + Math.sin(t / 3000 + i) * 18;
        ctx.beginPath();
        ctx.moveTo(lx, 0); ctx.lineTo(lx + 46, 0); ctx.lineTo(lx + 150, h); ctx.lineTo(lx + 40, h);
        ctx.closePath(); ctx.fill();
      }
      ctx.restore();
      // lá sen
      pads.forEach((pad) => {
        const px = pad.x * w + Math.sin(t / 2600 + pad.a) * 5;
        const py = pad.y * h + Math.cos(t / 3100 + pad.a) * 4;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(pad.a);
        ctx.fillStyle = 'rgba(21,101,52,0.55)';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, pad.r, 0.35, Math.PI * 2 - 0.35);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(74,222,128,0.25)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      });
      // bong bóng
      bubbles.forEach((b) => {
        b.y -= b.sp;
        if (b.y < -0.02) { b.y = 1.02; b.x = Math.random(); }
        ctx.strokeStyle = 'rgba(186,230,253,0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(b.x * w + Math.sin(t / 700 + b.r * 9) * 3, b.y * h, b.r, 0, Math.PI * 2);
        ctx.stroke();
      });
      for (let i = ripples.length - 1; i >= 0; i--) {
        const r = ripples[i];
        r.r += 0.9; r.a -= 0.006;
        if (r.a <= 0) { ripples.splice(i, 1); continue; }
        ctx.strokeStyle = `rgba(186,230,253,${r.a})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
        ctx.stroke();
      }
      fishes.forEach((f) => {
        const x = f.x * w;
        const y = f.y * h;
        let targetAngle = f.angle;
        if (pointer.active) {
          const dx = pointer.x - x;
          const dy = pointer.y - y;
          const dist = Math.hypot(dx, dy);
          if (dist > 46) targetAngle = Math.atan2(dy, dx);
          else targetAngle = Math.atan2(dy, dx) + Math.PI / 2;
        } else {
          f.wander += (Math.random() - 0.5) * 0.04;
          targetAngle = f.wander;
        }
        let diff = targetAngle - f.angle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        f.angle += diff * 0.045;
        const sp = f.speed * (pointer.active ? 1.7 : 1);
        f.x += (Math.cos(f.angle) * sp) / Math.max(w, 1);
        f.y += (Math.sin(f.angle) * sp) / Math.max(h, 1);
        if (f.x < -0.05) f.x = 1.05;
        if (f.x > 1.05) f.x = -0.05;
        if (f.y < -0.05) f.y = 1.05;
        if (f.y > 1.05) f.y = -0.05;
        drawFish(f, t);
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
      parent.removeEventListener('pointermove', onMove);
      parent.removeEventListener('touchmove', onMove);
      parent.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  return (
    <div className="relative overflow-hidden rounded-3xl min-h-[78vh] flex flex-col items-center justify-center text-center animate-in fade-in duration-500 bg-gradient-to-b from-sky-950 via-cyan-950 to-teal-950 touch-none select-none">
      <canvas ref={canvasRef} className="absolute inset-0" />
      <div className="relative z-10 px-6 pointer-events-none">
        <h1 className="text-7xl md:text-8xl font-extrabold text-white/90 tracking-tight drop-shadow-lg">404</h1>
        <h2 className="text-xl md:text-2xl font-bold text-cyan-100 mt-2">Trang này lạc xuống hồ cá rồi</h2>
        <p className="text-cyan-200/80 mt-3 mb-8 text-sm md:text-base font-medium max-w-md mx-auto leading-relaxed">
          Đường dẫn không tồn tại hoặc đã bị thay đổi. Di chuột hoặc chạm tay xuống nước, đàn cá sẽ bơi theo.
        </p>
        <button
          onClick={() => navigate('/')}
          className="pointer-events-auto px-6 py-3 bg-orange-500 hover:bg-orange-600 text-white text-sm font-bold rounded-full shadow-lg transition-all inline-flex items-center gap-2"
        >
          <Home size={18} /> Quay lại trang chủ
        </button>
      </div>
    </div>
  );
}
