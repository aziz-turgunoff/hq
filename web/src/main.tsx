import './lib/install'; // first: captures beforeinstallprompt before any screen mounts
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './lib/auth';
import { initTelegram } from './lib/telegram';
import { ToastProvider } from './ui';
import App from './App';
import './styles/index.css';

// Lets :active press states show on iOS Safari.
document.addEventListener('touchstart', () => {}, { passive: true });

function render() {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>
    </StrictMode>,
  );
}

// Inside Telegram the WebApp script must read its launch params from the URL hash before the
// router rewrites it; outside Telegram this resolves at once and loads nothing.
void initTelegram().finally(render);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL });
  });
}
