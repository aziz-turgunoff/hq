// OAuth consent for the hosted MCP connector (#/connect/consent?authorization_id=…). App shows the
// Telegram login first when nobody is signed in, and ConsentNotAvailable for a signed-in account
// that is not in HQ. Here the person sees the AI app's name and where it returns, then Allow / Deny.
import { useCallback, useEffect, useState } from 'react';
import { t } from '../i18n';
import { useAuth } from '../lib/auth';
import { consentId, decideConsent, loadConsent, type ConsentState, type OAuthApi } from '../lib/connect';
import { navigate, useRoute } from '../lib/router';
import { supabase } from '../lib/supabase';
import { Button } from '../ui';
import { Launch, StateScreen } from './States';

const api = supabase.auth.oauth as unknown as OAuthApi;

function ConsentError({ onRetry }: { onRetry?: () => void }) {
  return (
    <StateScreen icon="alert" warning title={t('connect.errorTitle')} message={t('connect.errorText')}>
      {onRetry && (
        <Button size="lg" block icon="refresh" onClick={onRetry}>
          {t('common.retry')}
        </Button>
      )}
      <Button variant={onRetry ? 'plain' : 'secondary'} size="lg" block onClick={() => navigate('/today')}>
        {t('connect.backToHq')}
      </Button>
    </StateScreen>
  );
}

export default function Consent() {
  const id = consentId(useRoute().query);
  const [state, setState] = useState<ConsentState | 'loading'>('loading');
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    setState('loading');
    const s = await loadConsent(api, id);
    if (s.kind === 'redirect') window.location.assign(s.url); // approved before: straight back to the app
    else setState(s);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!id) return <ConsentError />;
  if (state === 'loading' || state.kind === 'redirect') return <Launch />;
  if (state.kind === 'error') return <ConsentError onRetry={() => void load()} />;

  const decide = async (approve: boolean) => {
    setBusy(approve ? 'approve' : 'deny');
    const url = await decideConsent(api, id, approve);
    if (url) window.location.assign(url);
    else {
      setBusy(null);
      setState({ kind: 'error' });
    }
  };

  return (
    <StateScreen
      title={t('connect.consentTitle', { client: state.client || t('connect.unknownApp') })}
      message={t('connect.consentText')}
      code={t('connect.redirectsTo', { origin: state.origin })}
    >
      <Button size="lg" block loading={busy === 'approve'} disabled={busy === 'deny'} onClick={() => void decide(true)}>
        {t('connect.approve')}
      </Button>
      <Button variant="secondary" size="lg" block loading={busy === 'deny'} disabled={busy === 'approve'} onClick={() => void decide(false)}>
        {t('connect.deny')}
      </Button>
    </StateScreen>
  );
}

/** Signed in, but not a person in HQ: no AI app may connect. Deny sends the app a clean refusal. */
export function ConsentNotAvailable() {
  const id = consentId(useRoute().query);
  const { signOut } = useAuth();
  const [busy, setBusy] = useState(false);
  return (
    <StateScreen icon="person" title={t('connect.notAvailableTitle')} message={t('connect.notAvailableText')}>
      {id && (
        <Button
          size="lg"
          block
          loading={busy}
          onClick={async () => {
            setBusy(true);
            const url = await decideConsent(api, id, false);
            if (url) window.location.assign(url);
            else setBusy(false);
          }}
        >
          {t('connect.deny')}
        </Button>
      )}
      <Button variant="plain" block onClick={() => void signOut()}>
        {t('settings.signOut')}
      </Button>
    </StateScreen>
  );
}
