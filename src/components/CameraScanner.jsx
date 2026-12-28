import { useEffect, useRef, useState } from 'react';
import { X, Flashlight, FlashlightOff, CameraOff } from 'lucide-react';
import { readBarcodesFromImageData, setZXingModuleOverrides } from 'zxing-wasm/reader';
import zxingReaderWasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';

// Quét mã vạch bằng camera, MỖI LẦN MỞ CHỈ NHẬN 1 MÃ (Vinh chốt
// 13/12): đọc được mã là dừng quét + tắt camera ngay, muốn quét tiếp
// thì bấm nút quét lại. Tránh kêu tít tít liên tục trong lúc chờ đóng.
// Hai đường giải mã như Mobile.jsx:
// BarcodeDetector native (Android Chrome) và zxing-wasm dự phòng cho
// iPhone (Safari không có BarcodeDetector).

export default function CameraScanner({ open, onClose, onCode, title = 'Quét mã vạch', hint = '', feedback = null, continuous = false, paused = false }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);
  const aliveRef = useRef(false);
  const doneRef = useRef(false);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const lastEmitRef = useRef({ code: '', at: 0 });
  const [error, setError] = useState('');
  const [lastCode, setLastCode] = useState('');
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);

  function emit(code) {
    if (!code || pausedRef.current) return;
    if (continuous) {
      const now = performance.now();
      // Cung mot ma nam yen truoc camera chi tinh mot lan; dua ma ra
      // roi quet lai sau 1,2 giay moi tinh chiec tiep theo cung SKU.
      if (lastEmitRef.current.code === code && now - lastEmitRef.current.at < 1200) return;
      lastEmitRef.current = { code, at: now };
      setLastCode(code);
      if (navigator.vibrate) navigator.vibrate(60);
      onCodeRef.current?.(code);
      return;
    }
    if (doneRef.current) return;
    doneRef.current = true;
    aliveRef.current = false;
    stopStream();
    setLastCode(code);
    if (navigator.vibrate) navigator.vibrate(60);
    onCodeRef.current?.(code);
    onCloseRef.current?.();
  }

  function stopStream() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (streamRef.current) { streamRef.current.getTracks().forEach((tr) => tr.stop()); streamRef.current = null; }
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  async function toggleTorch() {
    const track = streamRef.current?.getVideoTracks?.()[0];
    if (!track) return;
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn }] });
      setTorchOn(!torchOn);
    } catch (e) { /* máy không hỗ trợ đèn — bỏ qua */ }
  }

  useEffect(() => {
    if (!open) return undefined;
    aliveRef.current = true;
    setError('');
    setLastCode('');
    setTorchOn(false);
    setTorchSupported(false);
    doneRef.current = false;
    lastEmitRef.current = { code: '', at: 0 };

    const attachStream = async (stream) => {
      streamRef.current = stream;
      const track = stream.getVideoTracks?.()[0];
      try { if (track?.getCapabilities?.().torch) setTorchSupported(true); } catch (e) { /* bỏ qua */ }
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
    };

    if (!window.BarcodeDetector) {
      // iPhone Safari: zxing-wasm giải mã toàn khung hình.
      (async () => {
        try {
          if (!navigator.mediaDevices?.getUserMedia) throw new Error('Thiết bị không có camera hoặc trình duyệt chặn camera.');
          setZXingModuleOverrides({ locateFile: () => zxingReaderWasmUrl });
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
          if (!aliveRef.current) { stream.getTracks().forEach((tr) => tr.stop()); return; }
          await attachStream(stream);
          const canvas = document.createElement('canvas');
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('Không khởi tạo được bộ giải mã.');
          let decoding = false;
          const loop = async () => {
            if (!aliveRef.current) return;
            const video = videoRef.current;
            if (video && video.readyState >= 2 && !decoding) {
              decoding = true;
              try {
                const vw = video.videoWidth, vh = video.videoHeight;
                if (vw && vh) {
                  if (canvas.width !== vw || canvas.height !== vh) { canvas.width = vw; canvas.height = vh; }
                  ctx.drawImage(video, 0, 0, vw, vh);
                  const imageData = ctx.getImageData(0, 0, vw, vh);
                  const results = await readBarcodesFromImageData(imageData, {
                    tryHarder: true,
                    formats: ['QRCode', 'Code128', 'Code39', 'Code93', 'EAN13', 'EAN8', 'UPCA'],
                    maxNumberOfSymbols: 1,
                  });
                  if (results?.length && aliveRef.current) emit(results[0].text);
                }
              } catch (e) { /* khung hình lỗi — bỏ qua, quét tiếp */ }
              decoding = false;
            }
            if (aliveRef.current) rafRef.current = requestAnimationFrame(loop);
          };
          rafRef.current = requestAnimationFrame(loop);
        } catch (err) {
          if (aliveRef.current) setError(err.message || 'Không mở được camera.');
        }
      })();
    } else {
      // Android Chrome: BarcodeDetector native.
      (async () => {
        try {
          if (!navigator.mediaDevices?.getUserMedia) throw new Error('Thiết bị không có camera hoặc trình duyệt chặn camera.');
          let formats = ['qr_code', 'code_128', 'code_39', 'ean_13', 'ean_8', 'upc_a', 'code_93'];
          try {
            const supported = await window.BarcodeDetector.getSupportedFormats();
            if (supported?.length) formats = formats.filter((f) => supported.includes(f));
          } catch (e) { /* giữ danh sách mặc định */ }
          const detector = new window.BarcodeDetector({ formats });
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
          if (!aliveRef.current) { stream.getTracks().forEach((tr) => tr.stop()); return; }
          await attachStream(stream);
          const loop = async () => {
            if (!aliveRef.current) return;
            if (videoRef.current && videoRef.current.readyState >= 2) {
              try {
                const codes = await detector.detect(videoRef.current);
                if (codes?.length && aliveRef.current) emit(codes[0].rawValue);
              } catch (e) { /* bỏ qua khung lỗi */ }
            }
            if (aliveRef.current) rafRef.current = requestAnimationFrame(loop);
          };
          rafRef.current = requestAnimationFrame(loop);
        } catch (err) {
          if (aliveRef.current) setError(err.message || 'Không mở được camera.');
        }
      })();
    }

    return () => { aliveRef.current = false; stopStream(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] bg-black flex flex-col">
      <div className="flex items-center justify-between px-4 py-3 bg-black/80 text-white">
        <div className="min-w-0">
          <p className="font-bold truncate">{title}</p>
          {hint && <p className="text-xs text-slate-300 truncate">{hint}</p>}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {torchSupported && (
            <button type="button" onClick={toggleTorch} className="p-2.5 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer" aria-label="Đèn flash">
              {torchOn ? <FlashlightOff size={20} /> : <Flashlight size={20} />}
            </button>
          )}
          <button type="button" onClick={onClose} className="p-2.5 rounded-full bg-white/15 hover:bg-white/25 cursor-pointer" aria-label="Đóng camera">
            <X size={20} />
          </button>
        </div>
      </div>
      <div className="relative flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover" />
        {/* Khung ngắm */}
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <div className="w-[86%] max-w-md h-44 border-2 border-emerald-400 rounded-2xl shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
        </div>
        {error && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/70 text-white px-6 text-center">
            <CameraOff size={40} className="text-red-400" />
            <p className="font-bold">{error}</p>
            <p className="text-sm text-slate-300">Kiểm tra quyền camera của trình duyệt, hoặc đóng camera rồi nhập/quét bằng máy quét mã vạch.</p>
            <button type="button" onClick={onClose} className="px-5 py-2.5 bg-white text-slate-900 font-bold rounded-xl cursor-pointer">Đóng</button>
          </div>
        )}
      </div>
      {feedback && (
        <div className={`px-4 py-3 text-center font-bold text-base leading-snug ${
          feedback.kind === 'success' ? 'bg-emerald-600 text-white'
          : feedback.kind === 'error' ? 'bg-red-600 text-white'
          : feedback.kind === 'warning' ? 'bg-amber-500 text-white'
          : 'bg-sky-600 text-white'
        }`}>
          {feedback.text}
        </div>
      )}
      <div className="px-4 py-3 bg-black/80 text-center min-h-[52px]">
        {paused ? <p className="text-amber-300 font-bold">Đang xử lý, giữ yên mã...</p> : lastCode
          ? <p className="text-emerald-300 font-mono font-bold truncate">Đã quét: {lastCode}{continuous ? ' · Đưa mã tiếp theo vào khung' : ''}</p>
          : <p className="text-slate-300 text-sm">Đưa mã vạch vào khung xanh</p>}
      </div>
    </div>
  );
}
