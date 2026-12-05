import { t } from '../i18n';
import { EmptyState, ListGroup, ListRow, PageShell, Skeleton } from '../ui';

/** Loading placeholder for the entries list (Task 10). */
export function MoneySkeleton() {
  return (
    <ListGroup>
      {[0, 1, 2, 3].map((i) => (
        <ListRow key={i} leading={<Skeleton width={29} height={29} radius={7} />} title={<Skeleton width="55%" height={12} />} trailing={<Skeleton width={64} height={12} />} />
      ))}
    </ListGroup>
  );
}

export default function Money() {
  return (
    <PageShell title={t('nav.money')}>
      <EmptyState icon="money" title={t('money.emptyTitle')} message={t('money.emptyText')} />
    </PageShell>
  );
}
