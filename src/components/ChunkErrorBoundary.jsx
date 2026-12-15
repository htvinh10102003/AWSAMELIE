import { Component } from 'react';

// Luoi do trang trang: the mo lau gap ban deploy moi thi file trang
// (chunk) doi ten, import dong loi -> tu tai lai 1 lan lay ban moi.
// Chi tai lai toi da 1 lan trong 5 phut de tranh vong lap; van loi
// thi hien thong bao + nut tai lai thay vi man hinh trang.
const RELOAD_KEY = 'wms_chunk_reload_at';

export function isChunkError(err) {
  const msg = String(err?.message || err || '');
  return /dynamically imported module|Importing a module script failed|Failed to fetch|ChunkLoadError|Loading chunk/i.test(msg);
}

export function reloadOnceForChunkError() {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 5 * 60 * 1000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch { /* sessionStorage loi thi van tai lai */ }
  window.location.reload();
  return true;
}

export default class ChunkErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) {
    if (isChunkError(error)) reloadOnceForChunkError();
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 px-6 text-center font-sans bg-white">
        <p className="text-slate-800 font-bold text-lg">Trang tải không thành công</p>
        <p className="text-slate-500 text-sm max-w-sm">Có thể web vừa cập nhật bản mới. Bấm tải lại để lấy bản mới nhất.</p>
        <button onClick={() => window.location.reload()} className="px-5 py-2.5 bg-slate-900 text-white text-sm font-bold rounded-xl hover:bg-slate-700">
          Tải lại trang
        </button>
      </div>
    );
  }
}
