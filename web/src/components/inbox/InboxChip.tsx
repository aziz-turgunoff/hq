// "Inbox · N": a slim line above the month goal on Today (owner only). Hidden while N is 0 and the
// check is healthy, so an empty Inbox stays out of the way. When the last check failed or is
// overdue it shows anyway as a warning (a dead check files no cards, so N stays 0 exactly when the
// owner must hear about it; on a phone the Inbox has no tab, this chip is the only way in).
// If either value cannot be read the chip stays hidden: it never breaks Today. Same slim-line
// style as GoalLine (plan.css). Refreshes on mount and when the tab comes back into focus.
import { useEffect, useState } from 'react';
import { STALE_RUN_HOURS } from '../../../../shared/intake';
import { t } from '../../i18n';
import { countOpenProposals, lastRun, lastRunState } from '../../lib/intake';
import { navigate } from '../../lib/router';
import { Icon } from '../../ui';
import './inbox.css';

type Health = 'ok' | 'stale' | 'failed';

export function InboxChip() {
  const [seen, setSeen] = useState<{ n: number; health: Health } | null>(null);

  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      Promise.all([countOpenProposals(), lastRun()]).then(
        ([n, run]) => {
          const state = lastRunState(run, new Date());
          // 'none' (never ran) is not a warning: nothing has been set up yet.
          if (alive && mine === seq) setSeen({ n, health: state === 'stale' || state === 'failed' ? state : 'ok' });
        },
        () => {
          if (alive && mine === seq) setSeen(null);
        },
      );
    };
    const onBack = () => {
      if (document.visibilityState === 'visible') load();
    };
    load();
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      alive = false;
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, []);

  if (!seen || (seen.n <= 0 && seen.health === 'ok')) return null;
  const warn = seen.health !== 'ok';
  const text =
    seen.n > 0 ? t('inbox.chip', { n: seen.n }) : seen.health === 'failed' ? t('inbox.chipFailed') : t('inbox.chipStale');
  const hint = seen.health === 'failed' ? t('inbox.failed') : seen.health === 'stale' ? t('inbox.stale', { hours: STALE_RUN_HOURS }) : undefined;
  return (
    <section className="plan-goal" aria-label={t('inbox.title')}>
      <button type="button" className={warn ? 'plan-goal-line inbox-chip-warn' : 'plan-goal-line'} title={hint} onClick={() => navigate('inbox')}>
        <Icon name={warn ? 'alert' : 'inbox'} size={18} />
        <span className="plan-goal-text">{text}</span>
        <Icon name="chevronRight" size={16} />
      </button>
    </section>
  );
}
