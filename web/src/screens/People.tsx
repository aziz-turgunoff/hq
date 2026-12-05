import { t } from '../i18n';
import { EmptyState, ListGroup, ListRow, PageShell, Skeleton } from '../ui';

/** Loading placeholder for the people list (Task 10). */
export function PeopleSkeleton() {
  return (
    <ListGroup>
      {[0, 1, 2].map((i) => (
        <ListRow
          key={i}
          leading={<Skeleton width={36} height={36} radius={18} />}
          title={<Skeleton width="45%" height={12} />}
          subtitle={<Skeleton width="30%" height={10} />}
        />
      ))}
    </ListGroup>
  );
}

export default function People() {
  return (
    <PageShell title={t('nav.people')}>
      <EmptyState icon="people" title={t('people.emptyTitle')} message={t('people.emptyText')} />
    </PageShell>
  );
}
