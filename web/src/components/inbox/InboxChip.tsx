// "Inbox · N" (waiting questions + open proposals, with the split next to it): a slim line above the month goal on Today (owner only). Hidden while N is 0 and the
// check is healthy, so an empty Inbox stays out of the way. When the last check failed or is
// overdue it shows anyway as a warning (a dead check files no cards, so N stays 0 exactly when the
// owner must hear about it; the Inbox tab badge shows the same N).
// If either value cannot be read the chip stays hidden: it never breaks Today. Same slim-line
// style as GoalLine (plan.css). Refreshes on mount and when the tab comes back into focus.
import { useEffect, useState } from 'react';
import { STALE_RUN_HOURS } from '../../../../shared/intake';
import { t } from '../../i18n';
import { lastRun, lastRunState } from '../../lib/intake';
import { useInboxCounts } from '../../lib/focusHooks';
import { navigate } from '../../lib/router';
import { Icon } from '../../ui';
import './inbox.css';

type Health = 'ok' | 'stale' | 'failed';

export function InboxChip() {
  const [health, setHealth] = useState<Health | null>(null);
  const counts = useInboxCounts(true);

  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      lastRun().then(
        (run) => {
          const state = lastRunState(run, new Date());
          // 'none' (never ran) is not a warning: nothing has been set up yet.
          if (alive && mine === seq) setHealth(state === 'stale' || state === 'failed' ? state : 'ok');
        },
        () => {
          if (alive && mine === seq) setHealth(null);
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

  if (!counts || !health) return null;
  const n = counts.questions + counts.proposals;
  if (n <= 0 && health === 'ok') return null;
  const warn = health !== 'ok';
  const text = n > 0 ? t('inbox.chip', { n }) : health === 'failed' ? t('inbox.chipFailed') : t('inbox.chipStale');
  const q = counts.questions === 1 ? t('focus.question1') : t('focus.questions', { n: counts.questions });
  const p = counts.proposals === 1 ? t('focus.proposal1') : t('focus.proposals', { n: counts.proposals });
  const sub = n > 0 ? t('focus.inboxLineSub', { q, p }) : null;
  const hint = health === 'failed' ? t('inbox.failed') : health === 'stale' ? t('inbox.stale', { hours: STALE_RUN_HOURS }) : undefined;
  return (
    <section className="plan-goal" aria-label={t('inbox.title')}>
      <button type="button" className={warn ? 'plan-goal-line inbox-chip-warn' : 'plan-goal-line'} title={hint} onClick={() => navigate('inbox')}>
        <Icon name={warn ? 'alert' : 'inbox'} size={18} />
        <span className="plan-goal-text">
          {text}
          {sub && <span className="fc-line-sub"> · {sub}</span>}
        </span>
        <Icon name="chevronRight" size={16} />
      </button>
    </section>
  );
}
