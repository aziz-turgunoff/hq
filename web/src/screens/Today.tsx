import { getLang, t } from '../i18n';
import { Card, EmptyState, PageShell, Skeleton, SkeletonText } from '../ui';

/** "Saturday, 6 December" in Tashkent time, in the UI language. */
export function todayLabel(now = new Date()): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Tashkent',
  }).format(now);
}

/** Loading placeholder for the Today list (Task 9 shows it while tasks load). */
export function TodaySkeleton() {
  return (
    <div className="today-skeleton" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <Card key={i}>
          <Skeleton width={22} height={22} radius={11} />
          <span style={{ flex: 1 }}>
            <SkeletonText lines={2} />
          </span>
        </Card>
      ))}
    </div>
  );
}

export default function Today() {
  return (
    <PageShell title={t('nav.today')} eyebrow={todayLabel()}>
      <EmptyState icon="today" title={t('today.emptyTitle')} message={t('today.emptyText')} />
    </PageShell>
  );
}
