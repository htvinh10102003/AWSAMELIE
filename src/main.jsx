import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import { rescueNhanhRootCallback } from './lib/nhanhOAuth'
import './themes/tet-2027/tet.css'
import './themes/christmas-2026/christmas.css'

rescueNhanhRootCallback()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
// Dang ky service worker o moi trang (khong chi /mobile) de Chrome
// du dieu kien cho "Cai dat ung dung" tu bat ky trang nao.
if ('serviceWorker' in navigator && !['localhost', '127.0.0.1'].includes(window.location.hostname)) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// File trang doi ten sau deploy: preload loi thi tu tai lai 1 lan.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  import('./components/ChunkErrorBoundary').then((m) => {
    if (m.reloadOnceForChunkError()) return;
    const root = document.getElementById('root');
    if (root) {
      root.innerHTML = '<div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;font-family:sans-serif;background:#fff"><p style="color:#1e293b;font-weight:700;font-size:18px;margin:0">Trang tải không thành công</p><p style="color:#64748b;font-size:14px;margin:0">Có thể web vừa cập nhật bản mới hoặc mạng đang chập chờn.</p><button onclick="window.location.reload()" style="padding:10px 20px;background:#0f172a;color:#fff;font-size:14px;font-weight:700;border:0;border-radius:12px;cursor:pointer">Tải lại trang</button></div>';
    }
  }).catch(() => {});
});
