import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../i18n';
import { SIGNED_OUT_KEY } from '../lib/auth';
import { haptic, inTelegram, telegramInitData } from '../lib/telegram';
import { signInWithTelegram, type TelegramLoginResult } from '../lib/tgLogin';
import { Button, Logo, Spinner } from '../ui';

const BOT = 'aziz_brain_bot';

declare global {
  interface Window {
    onTelegramAuth?: (user: Record<string, unknown>) => void;
  }
}

type Status = 'idle' | 'working' | Exclude<TelegramLoginResult, 'ok'>;

function signedOutThisSession(): boolean {
  try {
    return sessionStorage.getItem(SIGNED_OUT_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Browser: Telegram's Login Widget. Inside the Telegram Mini App (where the widget cannot work):
 * signs in automatically with the signed initData read from the launch URL (it does not need
 * telegram-web-app.js), shows a spinner, and an error state with Retry. The widget never renders
 * inside Telegram.
 */
export default function Login() {
  const tg = inTelegram();
  const initData = () => ({ init_data: telegramInitData() ?? '' });
  const box = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>(() => (tg && !signedOutThisSession() ? 'working' : 'idle'));

  const run = useCallback(async (body: Record<string, unknown>) => {
    setStatus('working');
    const result = await signInWithTelegram(body);
    if (result === 'ok') {
      haptic('success');
      return; // AuthProvider swaps this screen out
    }
    haptic('error');
    setStatus(result);
  }, []);

  // Mini App: sign in with initData straight away (unless the user just signed out).
  useEffect(() => {
    if (tg && status === 'working') void run(initData());
    // once, on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Browser: the official widget. HQ never messages anyone, so no write access is requested.
  useEffect(() => {
    if (tg) return;
    window.onTelegramAuth = (user) => void run(user);
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.setAttribute('data-telegram-login', BOT);
    script.setAttribute('data-size', 'large');
    script.setAttribute('data-radius', '10');
    script.setAttribute('data-userpic', 'false');
    script.setAttribute('data-onauth', 'onTelegramAuth(user)');
    box.current?.appendChild(script);
    return () => {
      delete window.onTelegramAuth;
      script.remove();
    };
  }, [tg, run]);

  return (
    <main className="fullscreen">
      <div className="fullscreen-inner">
        <div className="login-logo">
          <Logo size={88} />
        </div>
        <h1 className="login-title">{t('app.name')}</h1>
        <p className="login-subtitle">{t('login.subtitle')}</p>

        <div className="login-box" aria-live="polite">
          {status === 'working' && (
            <div className="login-status" role="status">
              <Spinner size={24} />
              <span>{tg ? t('login.signingInTelegram') : t('login.signingIn')}</span>
            </div>
          )}
          {status === 'notInvited' && (
            <div className="login-error" role="alert">
              <p>{t('login.notInvited')}</p>
            </div>
          )}
          {status === 'failed' && (
            <div className="login-error is-destructive" role="alert">
              <p>{t('login.failed')}</p>
            </div>
          )}
          {tg ? (
            status !== 'working' && (
              <Button
                icon={status === 'idle' ? 'telegram' : 'refresh'}
                size="lg"
                block
                onClick={() => void run(initData())}
              >
                {status === 'idle' ? t('login.continueTelegram') : t('common.retry')}
              </Button>
            )
          ) : (
            <div ref={box} className="login-widget" hidden={status === 'working'} />
          )}
        </div>

        <p className="login-foot">{t('login.invite')}</p>
      </div>
    </main>
  );
}
