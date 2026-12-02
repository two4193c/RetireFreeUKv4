import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Auto-reload once if a stale browser tab fails to fetch a newly deployed Vite chunk
window.addEventListener('vite:preloadError', (event) => {
  const key = 'retirefree_preload_reloaded_at';
  const lastReload = Number(sessionStorage.getItem(key) || '0');
  if (Date.now() - lastReload > 30_000) {
    event.preventDefault();
    sessionStorage.setItem(key, String(Date.now()));
    window.location.reload();
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
