// Full-screen states outside the main shell: launch, not invited, profile error, broken build.
import { useState, type ReactNode } from 'react';
import { t } from '../i18n';
import { useAuth } from '../lib/auth';
import { Button, Icon, Logo, Spinner, useDelayed, type IconName } from '../ui';

/** Shown while the stored session and profile load: the app icon, like a native launch screen. */
export function Launch() {
  const slow = useDelayed(true, 700); // spinner only if it takes a while
  return (
    <main className="fullscreen launch" aria-busy="true">
      <div className="fullscreen-inner">
        <Logo size={72} />
        <div className="launch-spinner">{slow && <Spinner label={t('common.loading')} />}</div>
      </div>
    </main>
  );
}

export function StateScreen({
  icon,
  warning,
  title,
  message,
  children,
  code,
}: {
  icon?: IconName;
  warning?: boolean;
  title: string;
  message: string;
  children?: ReactNode;
  code?: string;
}) {
  return (
    <main className="fullscreen">
      <div className="fullscreen-inner">
        {icon ? (
          <span className={warning ? 'state-icon is-warning' : 'state-icon'}>
            <Icon name={icon} size={30} />
          </span>
        ) : (
          <div className="state-logo">
            <Logo size={64} />
          </div>
        )}
        <h1 className="state-title">{title}</h1>
        <p className="state-message">{message}</p>
        {children && <div className="state-actions">{children}</div>}
        {code && <p className="state-code">{code}</p>}
      </div>
    </main>
  );
}

/** Signed in, and the people lookup succeeded but found no row for this user. */
export function NotInvited() {
  const { signOut } = useAuth();
  return (
    <StateScreen icon="person" title={t('state.notInvitedTitle')} message={t('state.notInvitedText')}>
      <Button variant="secondary" size="lg" block onClick={() => void signOut()}>
        {t('settings.signOut')}
      </Button>
    </StateScreen>
  );
}

/** Signed in, but the people lookup failed (network, server). Never shown as "Not invited". */
export function ProfileError() {
  const { refreshMe, signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  return (
    <StateScreen icon="offline" warning title={t('state.profileErrorTitle')} message={t('state.profileErrorText')}>
      <Button
        size="lg"
        block
        icon="refresh"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          await refreshMe();
          setBusy(false);
        }}
      >
        {t('common.retry')}
      </Button>
      <Button variant="plain" block onClick={() => void signOut()}>
        {t('settings.signOut')}
      </Button>
    </StateScreen>
  );
}

/** The build has no Supabase key: a clear message instead of a blank page. */
export function ConfigError() {
  return <StateScreen icon="alert" warning title={t('state.configTitle')} message={t('state.configText')} code="VITE_SUPABASE_ANON_KEY" />;
}
