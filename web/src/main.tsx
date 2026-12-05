import './lib/install'; // first: captures beforeinstallprompt before any screen mounts
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './lib/auth';
import { captureTelegramLaunch, initTelegram } from './lib/telegram';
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

// Inside Telegram: read the signed initData from the launch URL now, so sign-in never waits on
// (or depends on) telegram-web-app.js, which then loads in the background for theme and haptics.
// Outside Telegram both calls do nothing.
captureTelegramLaunch();
render();
void initTelegram();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL });
  });
}
