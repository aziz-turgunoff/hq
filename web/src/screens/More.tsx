// More (phone tab): the places that left the tab bar so Inbox could have its own tab. Owner only;
// everyone else keeps their Settings tab. Workouts and Ask Aziz SI are not here on purpose: they are
// reserved ideas with nothing behind them, and a button that does nothing is worse than no button.
import { t } from '../i18n';
import { navigate } from '../lib/router';
import { ListGroup, ListRow, PageShell } from '../ui';

export default function More() {
  return (
    <PageShell title={t('more.title')}>
      <ListGroup className="fc-more-list">
        <ListRow icon="people" title={t('more.people')} subtitle={t('more.peopleHint')} chevron onClick={() => navigate('people')} />
        <ListRow icon="settings" title={t('more.settings')} subtitle={t('more.settingsHint')} chevron onClick={() => navigate('settings')} />
      </ListGroup>
    </PageShell>
  );
}
