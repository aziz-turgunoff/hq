// The project page's money (spec §5.1, Task 10 slot "task-10-money"): totals spent / earned / net
// in the app-wide currency, "who put in what" on shared projects, the entries, and quick add.
// Rendered only for the owner and the project's co-founders; friends have no money_entries
// policy at all, and this component is never mounted for them (no request is made).
import { useMemo, useRef, useState } from 'react';
import { tashkentDay } from '../../../shared/rank';
import type { MoneyEntry, Uuid } from '../../../shared/types';
import { t } from '../i18n';
import { useDisplayCurrency } from '../lib/currency';
import type { BoardProject } from '../lib/data';
import { isShared, summarize } from '../lib/money';
import { useMoneyEntries } from '../lib/useMoney';
import { Button, EmptyState, ListGroup, ListRow, Skeleton } from '../ui';
import { EntryRow, SummaryCard } from './MoneyParts';
import { MoneySheet } from './MoneySheet';

const FIRST = 5;

export function ProjectMoney({ project, meId, names }: { project: BoardProject; meId: Uuid; names: ReadonlyMap<string, string> }) {
  const [currency, setCurrency] = useDisplayCurrency();
  const money = useMoneyEntries({ projectId: project.id });
  const [sheet, setSheet] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  const [all, setAll] = useState(false);

  const entries = money.entries;
  const shared = isShared(project.members);
  const summary = useMemo(() => summarize(entries, currency, names), [entries, currency, names]);
  const categories = useMemo(() => [...new Set(entries.map((e) => e.category).filter((c): c is string => !!c))].sort(), [entries]);
  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  const found = sheet.id ? (byId.get(sheet.id) ?? null) : null;
  const lastEntry = useRef<MoneyEntry | null>(null);
  if (found) lastEntry.current = found;
  const sheetEntry = sheet.id ? (found ?? lastEntry.current) : null;
  const closeSheet = () => setSheet((s) => ({ ...s, open: false }));
  const add = () => setSheet({ open: true, id: null });

  const shown = all ? entries : entries.slice(0, FIRST);

  let body: JSX.Element;
  if (money.state === 'loading') {
    body = <Skeleton height={120} radius={12} />;
  } else if (money.state === 'error') {
    body = (
      <EmptyState
        compact
        icon="alert"
        title={t('money.loadFailedShort')}
        action={
          <Button variant="secondary" onClick={() => void money.load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (entries.length === 0) {
    body = (
      <EmptyState
        compact
        icon="money"
        title={t('money.projectEmpty')}
        action={
          <Button variant="secondary" icon="plus" onClick={add}>
            {t('money.add')}
          </Button>
        }
      />
    );
  } else {
    body = (
      <>
        <SummaryCard summary={summary} currency={currency} shared={shared} title={t('money.allTime')} onCurrency={setCurrency} />
        <ListGroup className="money-entries">
          {shown.map((e) => (
            <EntryRow
              key={e.id}
              entry={e}
              currency={currency}
              payerName={e.paid_by ? (names.get(e.paid_by) ?? null) : null}
              onOpen={() => setSheet({ open: true, id: e.id })}
            />
          ))}
          {entries.length > FIRST && (
            <ListRow
              center
              title={<span className="today-toggle">{all ? t('today.showLess') : t('money.showAll', { n: entries.length })}</span>}
              onClick={() => setAll((v) => !v)}
            />
          )}
        </ListGroup>
      </>
    );
  }

  return (
    <section className="project-money" data-slot="task-10-money" aria-label={t('projectPage.money')}>
      <h2 className="list-header project-tasks-head project-money-head">
        {t('projectPage.money')}
        {money.state === 'ready' && entries.length > 0 && (
          <button type="button" className="project-money-add" onClick={add}>
            {t('money.add')}
          </button>
        )}
      </h2>
      {body}
      <MoneySheet
        open={sheet.open}
        entry={sheetEntry}
        defaults={{ project_id: project.id, currency: 'UZS' }}
        projects={[project]}
        canPersonal={false}
        meId={meId}
        names={names}
        entries={entries}
        categories={categories}
        today={tashkentDay(new Date())}
        onClose={closeSheet}
        onSave={async (fields, existing) => {
          await money.save(fields, existing);
          closeSheet();
        }}
        onDelete={
          sheetEntry
            ? () => {
                const e = sheetEntry;
                closeSheet();
                money.remove(e);
              }
            : undefined
        }
      />
    </section>
  );
}
