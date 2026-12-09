// "Inbox · N": a slim line above the month goal on Today (owner only). Hidden while N is 0 or the
// count cannot be read, so an empty Inbox stays out of the way. Same slim-line style as GoalLine
// (plan.css). Refreshes on mount and when the tab comes back into focus.
import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { countOpenProposals } from '../../lib/intake';
import { navigate } from '../../lib/router';
import { Icon } from '../../ui';

export function InboxChip() {
  const [n, setN] = useState(0);

  useEffect(() => {
    let alive = true;
    let seq = 0;
    const load = () => {
      const mine = ++seq;
      countOpenProposals().then(
        (count) => {
          if (alive && mine === seq) setN(count);
        },
        () => {}, // a count that cannot be read hides the chip, it never breaks Today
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

  if (n <= 0) return null;
  return (
    <section className="plan-goal" aria-label={t('inbox.title')}>
      <button type="button" className="plan-goal-line" onClick={() => navigate('inbox')}>
        <Icon name="inbox" size={18} />
        <span className="plan-goal-text">{t('inbox.chip', { n })}</span>
        <Icon name="chevronRight" size={16} />
      </button>
    </section>
  );
}
