import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
import './themes/tet-2027/tet.css'
import './themes/christmas-2026/christmas.css'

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
    if (!m.reloadOnceForChunkError()) window.location.reload();
  }).catch(() => window.location.reload());
});
