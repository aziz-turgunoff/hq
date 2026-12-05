import { useEffect, useRef, useState } from 'react';
import { supabase, SUPABASE_URL } from '../lib/supabase';
import { t } from '../i18n';

const BOT = 'aziz_brain_bot';

declare global {
  interface Window {
    onTelegramAuth?: (user: Record<string, unknown>) => void;
  }
}

type Status = 'idle' | 'working' | 'notInvited' | 'failed';

export default function Login() {
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>('idle');

  useEffect(() => {
    window.onTelegramAuth = async (user) => {
      setStatus('working');
      try {
        const res = await fetch(`${SUPABASE_URL}/functions/v1/tg-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(user),
        });
        if (res.status === 403) return setStatus('notInvited');
        if (!res.ok) return setStatus('failed');
        const { token_hash } = (await res.json()) as { token_hash?: string };
        if (!token_hash) return setStatus('failed');
        const { error } = await supabase.auth.verifyOtp({ token_hash, type: 'magiclink' });
        if (error) setStatus('failed');
        // On success AuthProvider's onAuthStateChange swaps this screen out.
      } catch {
        setStatus('failed');
      }
    };

    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.setAttribute('data-telegram-login', BOT);
    script.setAttribute('data-size', 'large');
    script.setAttribute('data-radius', '12');
    script.setAttribute('data-onauth', 'onTelegramAuth(user)');
    script.setAttribute('data-request-access', 'write');
    box.current?.appendChild(script);
    return () => {
      delete window.onTelegramAuth;
      script.remove();
    };
  }, []);

  return (
    <main className="login">
      <div className="logo">HQ</div>
      <h1>{t('login.title')}</h1>
      <p className="muted">{t('login.subtitle')}</p>
      <div ref={box} className="tg-box" hidden={status === 'working'} />
      {status === 'working' && <p className="muted">{t('login.signingIn')}</p>}
      {status === 'notInvited' && <p className="error" role="alert">{t('login.notInvited')}</p>}
      {status === 'failed' && <p className="error" role="alert">{t('login.failed')}</p>}
    </main>
  );
}
