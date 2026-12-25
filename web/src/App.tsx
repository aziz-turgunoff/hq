import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { t, useLang, type TKey } from './i18n';
import { useAuth } from './lib/auth';
import { navigate, projectOrigin, tabOf, useRoute, type Tab } from './lib/router';
import { configError } from './lib/supabase';
import { Avatar, HeaderExtraContext, Icon, IconButton, Logo, useToast, type IconName } from './ui';
import { SearchPalette } from './components/SearchPalette';
import { isSearchShortcut, shortcutLabel } from './lib/search';
import { closeGuardedSheet, searchShortcutAction } from './lib/sheetGuard';
import { ConfirmDialog } from './components/ConfirmDialog';
import Login from './screens/Login';
import Today from './screens/Today';
import Board from './screens/Board';
import Project from './screens/Project';
import Money from './screens/Money';
import People from './screens/People';
import Inbox from './screens/Inbox';
import More from './screens/More';
import { useInboxCounts } from './lib/focusHooks';
import { useMoneyHidden } from './lib/useMoneyHidden';
import './components/focus/focus.css';
import Settings from './screens/Settings';
import Consent, { ConsentNotAvailable } from './screens/Consent';
import { ConfigError, Launch, NotInvited, ProfileError } from './screens/States';

const Gallery = lazy(() => import('./screens/Gallery'));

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

function OfflinePill() {
  return (
    <div className="offline-pill" role="status">
      <Icon name="offline" size={14} weight={2.2} />
      {t('offline.banner')}
    </div>
  );
}

interface TabDef {
  id: Tab;
  label: TKey;
  icon: IconName;
  /** In the laptop sidebar only; on a phone it is reached from More. */
  sidebarOnly?: boolean;
  /** In the phone tab bar only (More). */
  phoneOnly?: boolean;
}

const SCREENS: Record<Tab, ComponentType> = { today: Today, board: Board, inbox: Inbox, money: Money, more: More, people: People, settings: Settings };

function Shell() {
  const { me, isOwner, isCofounder, meStatus, refreshMe } = useAuth();
  const route = useRoute();
  const toast = useToast();
  // The eye button (Money page) hides amounts everywhere: this redraws every screen when it is tapped.
  useMoneyHidden();
  const [searchOpen, setSearchOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  // Owner only: waiting questions + open proposals, for the badge on the Inbox tab.
  const inboxCounts = useInboxCounts(isOwner);
  const inboxBadge = inboxCounts ? inboxCounts.questions + inboxCounts.proposals : 0;

  // Ctrl+K / Cmd+K opens the search palette from anywhere, also while typing in a field.
  // Opening is idempotent: a second press while it is open changes nothing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSearchShortcut(e)) return;
      e.preventDefault();
      // An open task sheet closes first; with unsaved edits, ask before dropping them.
      const action = searchShortcutAction();
      if (action === 'confirm') {
        setDiscardOpen(true);
        return;
      }
      if (action === 'close-then-open') closeGuardedSheet();
      setSearchOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const openSearch = () => setSearchOpen(true);
  // Phone: every page header shows this before its own actions (hidden on laptops by CSS).
  const searchButton = <IconButton className="search-trigger" icon="search" label={t('search.open')} onClick={openSearch} />;

  // A failed profile refresh keeps the current profile and offers a retry (never "Not invited").
  useEffect(() => {
    if (meStatus !== 'error') return;
    toast.show({
      message: t('state.refreshFailed'),
      tone: 'error',
      icon: 'alert',
      duration: 8000,
      action: { label: t('common.retry'), onAction: () => void refreshMe() },
    });
  }, [meStatus, toast, refreshMe]);

  // Visibility as in Task 6: Money for owner/cofounder, People for the owner only.
  // Phone tab bar: owner = Today / Inbox / Projects / Money / More; everyone else = Today / Projects
  // (Money for a co-founder) / Settings. The Inbox (questions and auto-intake review) is the owner's alone.
  const tabs: TabDef[] = [
    { id: 'today', label: 'nav.today', icon: 'today' },
    ...(isOwner ? [{ id: 'inbox' as const, label: 'nav.inbox' as const, icon: 'inbox' as const }] : []),
    { id: 'board', label: 'nav.board', icon: 'board' },
    ...(isOwner || isCofounder ? [{ id: 'money' as const, label: 'nav.money' as const, icon: 'money' as const }] : []),
    ...(isOwner ? [{ id: 'people' as const, label: 'nav.people' as const, icon: 'people' as const, sidebarOnly: true }] : []),
    { id: 'settings', label: 'nav.settings', icon: 'settings', sidebarOnly: isOwner },
    ...(isOwner ? [{ id: 'more' as const, label: 'nav.more' as const, icon: 'more' as const, phoneOnly: true }] : []),
  ];
  const badgeOf = (id: Tab) => (id === 'inbox' && inboxBadge > 0 ? inboxBadge : 0);
  // On a phone the owner's People and Settings live under More, so the More tab stays lit for them.
  const tabLit = (id: Tab) => active === id || (id === 'more' && (active === 'people' || active === 'settings'));
  // A project page sits under Board, or under Today when it was opened from there.
  const routeTab = route.name === 'project' && projectOrigin() === 'today' ? 'today' : tabOf(route);
  const active: Tab | 'gallery' = routeTab === 'gallery' ? 'gallery' : tabs.some((x) => x.id === routeTab) ? routeTab : 'today';
  // A project page is pushed over the Board tab.
  const projectId = route.name === 'project' ? route.params[0] : null;
  const Screen = active === 'gallery' ? null : SCREENS[active];

  const go = (id: Tab) => {
    if (id === active && !projectId) window.scrollTo({ top: 0, behavior: 'smooth' }); // tap the current tab: back to top
    else navigate(id);
  };

  return (
    <HeaderExtraContext.Provider value={searchButton}>
      <div className="app">
        <aside className="sidebar" aria-label={t('app.name')}>
          <div className="sidebar-brand">
            <Logo size={28} />
            {t('app.name')}
          </div>
          <button type="button" className="side-search" onClick={openSearch}>
            <Icon name="search" size={16} />
            <span className="side-search-label">{t('search.open')}</span>
            <kbd className="search-kbd">{shortcutLabel()}</kbd>
          </button>
          <nav className="sidebar-nav">
            {tabs
              .filter((x) => x.id !== 'settings' && !x.phoneOnly)
              .map((x) => (
                <button
                  key={x.id}
                  type="button"
                  className="side-item"
                  aria-current={active === x.id ? 'page' : undefined}
                  onClick={() => go(x.id)}
                >
                  <Icon name={x.icon} size={20} />
                  <span className="fc-side-label">{t(x.label)}</span>
                  {badgeOf(x.id) > 0 && <span className="fc-badge fc-badge-inline" aria-label={t('focus.inboxLine', { n: badgeOf(x.id) })}>{badgeOf(x.id)}</span>}
                </button>
              ))}
          </nav>
          <div className="sidebar-spacer" />
          <nav className="sidebar-nav">
            <button
              type="button"
              className="side-item"
              aria-current={active === 'settings' ? 'page' : undefined}
              onClick={() => go('settings')}
            >
              <Icon name="settings" size={20} />
              {t('nav.settings')}
            </button>
          </nav>
          {me && (
            <button type="button" className="side-account" onClick={() => go('settings')}>
              <Avatar name={me.name} size={32} />
              <span className="side-account-text">
                <span className="side-account-name">{me.name}</span>
                <span className="side-account-handle">@{me.telegram_username}</span>
              </span>
            </button>
          )}
        </aside>

        <main className="main">
          {projectId ? (
            <Project key={projectId} id={projectId} />
          ) : Screen ? (
            <Screen />
          ) : (
            <Suspense fallback={null}>
              <Gallery />
            </Suspense>
          )}
        </main>

        <nav className="tabbar" aria-label={t('app.name')}>
          {tabs.filter((x) => !x.sidebarOnly).map((x) => (
            <button
              key={x.id}
              type="button"
              className="tab"
              aria-current={tabLit(x.id) ? 'page' : undefined}
              onClick={() => go(x.id)}
            >
              <span className="fc-tab-icon">
                <Icon name={x.icon} size={25} weight={tabLit(x.id) ? 2 : 1.7} />
                {badgeOf(x.id) > 0 && <span className="fc-badge" aria-label={t('focus.inboxLine', { n: badgeOf(x.id) })}>{badgeOf(x.id)}</span>}
              </span>
              <span className="tab-label">{t(x.label)}</span>
            </button>
          ))}
        </nav>
        <ConfirmDialog
          open={discardOpen}
          title={t('search.discardTitle')}
          message={t('search.discardText')}
          confirmLabel={t('search.discardConfirm')}
          onConfirm={() => {
            setDiscardOpen(false);
            closeGuardedSheet();
            setSearchOpen(true);
          }}
          onCancel={() => setDiscardOpen(false)}
        />
        <SearchPalette open={searchOpen} onClose={() => setSearchOpen(false)} isOwner={isOwner} />
      </div>
    </HeaderExtraContext.Provider>
  );
}

export default function App() {
  useLang(); // re-render on language change
  const { session, me, loading, meStatus } = useAuth();
  const online = useOnline();
  // The OAuth consent screen (hosted MCP connector) sits outside the tabs; the hash keeps it
  // through the Telegram login.
  const consent = useRoute().name === 'connect';

  if (configError) return <ConfigError />;
  if (loading) return <Launch />;
  let screen;
  if (!session) screen = <Login />;
  else if (!me) screen = meStatus === 'error' ? <ProfileError /> : consent ? <ConsentNotAvailable /> : <NotInvited />; // ready + no row
  else screen = consent ? <Consent /> : <Shell />;
  return (
    <>
      {!online && <OfflinePill />}
      {screen}
    </>
  );
}
