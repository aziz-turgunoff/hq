import { useEffect, useState } from 'react';
import { useAuth } from '../lib/auth';
import { supabase } from '../lib/supabase';
import { t, useLang } from '../i18n';
import type { Language } from '../../../shared/types';

interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
}

export default function Settings() {
  const { me, signOut, refreshMe } = useAuth();
  const { lang, setLang } = useLang();
  const [installEvent, setInstallEvent] = useState<InstallPrompt | null>(null);
  const [installed, setInstalled] = useState(window.matchMedia('(display-mode: standalone)').matches);

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallEvent(e as InstallPrompt);
    };
    const onInstalled = () => setInstalled(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  async function pick(l: Language) {
    setLang(l);
    if (me) {
      await supabase.from('people').update({ language: l }).eq('id', me.id);
      await refreshMe();
    }
  }

  return (
    <section className="screen">
      <h2>{t('nav.settings')}</h2>
      <div className="card">
        <div className="label">{t('settings.language')}</div>
        <div className="seg">
          {(['ru', 'en'] as const).map((l) => (
            <button key={l} className={lang === l ? 'on' : ''} onClick={() => void pick(l)}>
              {t(`lang.${l}`)}
            </button>
          ))}
        </div>
      </div>
      {installed ? (
        <p className="muted">{t('settings.installed')}</p>
      ) : (
        installEvent && (
          <button className="btn" onClick={() => void installEvent.prompt()}>
            {t('settings.install')}
          </button>
        )
      )}
      <button className="btn ghost" onClick={() => void signOut()}>
        {t('settings.signOut')}
      </button>
    </section>
  );
}
