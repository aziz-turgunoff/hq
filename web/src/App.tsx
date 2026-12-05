import { useEffect, useState } from 'react';
import { useAuth } from './lib/auth';
import { t, useLang, type TKey } from './i18n';
import Login from './screens/Login';
import Settings from './screens/Settings';
import Placeholder from './screens/Placeholder';

type Tab = 'today' | 'board' | 'money' | 'people' | 'settings';

function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

export default function App() {
  useLang(); // re-render on language change
  const { session, me, isOwner, isCofounder, loading, signOut } = useAuth();
  const online = useOnline();
  const [tab, setTab] = useState<Tab>('today');
  const banner = !online && <div className="offline">{t('offline.banner')}</div>;

  if (loading) return <div className="center muted">{t('common.loading')}</div>;
  if (!session) {
    return (
      <>
        {banner}
        <Login />
      </>
    );
  }
  if (!me) {
    // Signed in but no people row: nothing is visible (RLS).
    return (
      <main className="login">
        <p className="error">{t('login.notInvited')}</p>
        <button className="btn ghost" onClick={() => void signOut()}>
          {t('settings.signOut')}
        </button>
      </main>
    );
  }

  const tabs: { id: Tab; label: TKey }[] = [
    { id: 'today', label: 'nav.today' },
    { id: 'board', label: 'nav.board' },
    ...(isOwner || isCofounder ? [{ id: 'money' as const, label: 'nav.money' as const }] : []),
    ...(isOwner ? [{ id: 'people' as const, label: 'nav.people' as const }] : []),
    { id: 'settings', label: 'nav.settings' },
  ];
  const active = tabs.some((x) => x.id === tab) ? tab : 'today';

  return (
    <div className="shell">
      {banner}
      <div className="content">
        {active === 'settings' ? <Settings /> : <Placeholder titleKey={`nav.${active}` as TKey} />}
      </div>
      <nav className="bottom-nav">
        {tabs.map((x) => (
          <button key={x.id} className={active === x.id ? 'on' : ''} onClick={() => setTab(x.id)}>
            {t(x.label)}
          </button>
        ))}
      </nav>
    </div>
  );
}
