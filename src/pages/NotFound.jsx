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
      size: 18 + Math.random() * 18,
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
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(canvas.parentElement);
    const resizeTimer = setTimeout(resize, 300);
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
      const s = f.size * 1.55;
      const swim = t / 190 + f.phase;
      // Xương sống uốn sóng: đầu ít lắc, đuôi lắc mạnh dần như cá thật
      const SEG = 14;
      const spine = [];
      for (let i = 0; i <= SEG; i++) {
        const u = i / SEG; // 0 đầu, 1 đuôi
        const along = s * (1 - u * 2.1);
        const sway = Math.sin(swim - u * 3.4) * s * 0.34 * u * u;
        spine.push({ along, sway, u });
      }
      const widthAt = (u) => s * 0.34 * Math.sin(Math.PI * Math.min(1, 0.12 + u * 0.95)) * (1 - u * 0.55) + s * 0.02;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(f.angle);
      // bóng mờ dưới nước
      ctx.save();
      ctx.translate(9, 14);
      ctx.fillStyle = 'rgba(2,22,34,0.32)';
      ctx.filter = 'blur(5px)';
      ctx.beginPath();
      spine.forEach((pt, i) => {
        const wd = widthAt(pt.u);
        if (i === 0) ctx.moveTo(pt.along, pt.sway - wd);
        else ctx.lineTo(pt.along, pt.sway - wd);
      });
      for (let i = SEG; i >= 0; i--) ctx.lineTo(spine[i].along, spine[i].sway + widthAt(spine[i].u));
      ctx.closePath(); ctx.fill();
      ctx.restore();
      // đuôi xòe mềm nhiều sợi
      const tail = spine[SEG];
      const tailSway = Math.sin(swim - 3.4) * 0.55;
      ctx.save();
      ctx.translate(tail.along, tail.sway);
      ctx.rotate(tailSway);
      for (let k = -3; k <= 3; k++) {
        ctx.strokeStyle = f.colors[0];
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = s * 0.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(-s * 0.55, k * s * 0.13 + Math.sin(swim + k) * s * 0.06, -s * 1.05, k * s * 0.24);
        ctx.stroke();
      }
      ctx.restore();
      // vây ngực trong mờ
      [-1, 1].forEach((side) => {
        ctx.save();
        const base = spine[3];
        ctx.translate(base.along, base.sway + side * widthAt(0.22) * 0.85);
        ctx.rotate(side * (0.85 + Math.sin(swim * 1.4) * 0.22));
        ctx.fillStyle = f.colors[0];
        ctx.globalAlpha = 0.38;
        ctx.beginPath();
        ctx.ellipse(s * 0.3, 0, s * 0.36, s * 0.12, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
      // thân: tô từng đoạn theo xương sống, chuyển màu đầu đậm đuôi nhạt
      for (let i = SEG - 1; i >= 0; i--) {
        const a = spine[i];
        const b = spine[i + 1];
        const wa = widthAt(a.u);
        const wb = widthAt(b.u);
        ctx.globalAlpha = 0.96;
        ctx.fillStyle = i % 3 === 0 ? f.colors[0] : f.colors[1];
        if (f.colors[1] === '#ffffff' || f.colors[1] === '#fff7ed' || f.colors[1] === '#fffbeb') {
          ctx.fillStyle = i % 4 === 0 ? f.colors[0] : '#fdf6ec';
        }
        ctx.beginPath();
        ctx.moveTo(a.along, a.sway - wa);
        ctx.lineTo(b.along, b.sway - wb);
        ctx.lineTo(b.along, b.sway + wb);
        ctx.lineTo(a.along, a.sway + wa);
        ctx.closePath();
        ctx.fill();
      }
      // vệt sáng dọc sống lưng
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = s * 0.05;
      ctx.lineCap = 'round';
      ctx.beginPath();
      spine.slice(0, 9).forEach((pt, i) => {
        if (i === 0) ctx.moveTo(pt.along, pt.sway - widthAt(pt.u) * 0.35);
        else ctx.lineTo(pt.along, pt.sway - widthAt(pt.u) * 0.35);
      });
      ctx.stroke();
      // mắt + râu cá chép
      const head = spine[0];
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#0b1220';
      [-1, 1].forEach((side) => {
        ctx.beginPath();
        ctx.arc(head.along - s * 0.12, head.sway + side * s * 0.16, Math.max(1.8, s * 0.055), 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(253,246,236,0.75)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(head.along + s * 0.02, head.sway + side * s * 0.08);
        ctx.quadraticCurveTo(head.along + s * 0.3, head.sway + side * s * 0.3, head.along + s * 0.42, head.sway + side * s * 0.2);
        ctx.stroke();
      });
      ctx.restore();
    };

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
      if (ro) ro.disconnect();
      clearTimeout(resizeTimer);
      window.removeEventListener('resize', resize);
      parent.removeEventListener('pointermove', onMove);
      parent.removeEventListener('touchmove', onMove);
      parent.removeEventListener('pointerleave', onLeave);
    };
  }, []);

  return (
    <div className="relative overflow-hidden rounded-3xl min-h-[78vh] flex flex-col items-center justify-center text-center animate-in fade-in duration-500 bg-gradient-to-b from-sky-950 via-cyan-950 to-teal-950 touch-none select-none">
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" style={{ zIndex: 1 }} />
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
