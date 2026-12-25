// Money (spec §5.1, Task 10): quick add in a sheet, the entries list with project and month
// filters, totals in so'm or dollars (one toggle drives every total), totals per project and per
// month, and on shared projects a "who put in what" line. Owner sees everything; a co-founder
// sees only the projects they co-found (RLS; friends never get this tab). Opening the screen
// fills dollar rates that were missing (backfillRates).
import { useEffect, useMemo, useRef, useState } from 'react';
import { tashkentDay } from '../../../shared/rank';
import type { MoneyEntry } from '../../../shared/types';
import { EntryRow, SummaryCard, personLine } from '../components/MoneyParts';
import { MoneyEyeButton } from '../components/MoneyEyeButton';
import { MoneySheet } from '../components/MoneySheet';
import { getLang, t } from '../i18n';
import { useAuth } from '../lib/auth';
import { useDisplayCurrency } from '../lib/currency';
import { listPeopleBasic, listProjects, type BoardProject, type PersonBasic } from '../lib/data';
import { byMonth, byProject, filterEntries, formatMoney, isShared, monthsOf, summarize, type ProjectScope } from '../lib/money';
import { isCofounderOf } from '../lib/tasks';
import { useMoneyEntries } from '../lib/useMoney';
import { useMoneyHidden } from '../lib/useMoneyHidden';
import { FinanceView } from '../components/FinanceView';
import { useFinance } from '../lib/useFinance';
import { Button, EmptyState, IconButton, ListGroup, ListRow, PageShell, SegmentedControl, Select, Skeleton } from '../ui';

/** Loading placeholder for the Money screen. */
export function MoneySkeleton() {
  return (
    <div className="money-skeleton" aria-hidden="true">
      <Skeleton height={148} radius={12} />
      <ListGroup>
        {[0, 1, 2, 3].map((i) => (
          <ListRow key={i} leading={<Skeleton width={30} height={30} radius={15} />} title={<Skeleton width="55%" height={12} />} trailing={<Skeleton width={64} height={12} />} />
        ))}
      </ListGroup>
    </div>
  );
}

/** "December 2026" for 'YYYY-MM', in the UI language. */
export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-15T12:00:00Z`));
}

function readView(): string | null {
  try {
    return localStorage.getItem('hq360.moneyView');
  } catch {
    return null;
  }
}

export default function Money() {
  const [hidden] = useMoneyHidden();
  const { me, isOwner } = useAuth();
  const [currency, setCurrency] = useDisplayCurrency();
  const money = useMoneyEntries({ backfill: true });
  const [projects, setProjects] = useState<BoardProject[]>([]);
  const [people, setPeople] = useState<PersonBasic[]>([]);
  const [scope, setScope] = useState<ProjectScope>('all');
  const [month, setMonth] = useState('all');
  const [sheet, setSheet] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });
  // The owner opens on "My money" (own cards); a co-founder only ever has the Projects view.
  const [view, setViewState] = useState<'mine' | 'projects'>(() => (readView() === 'projects' ? 'projects' : 'mine'));
  const setView = (v: 'mine' | 'projects') => {
    setViewState(v);
    try {
      localStorage.setItem('hq360.moneyView', v);
    } catch {
      /* private mode */
    }
  };
  const mine = isOwner && view === 'mine';
  const finance = useFinance(isOwner);

  useEffect(() => {
    listProjects()
      .then((ps) => setProjects([...ps].sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {}); // names and members only; entries still show
    listPeopleBasic()
      .then(setPeople)
      .catch(() => {});
  }, []);

  const today = tashkentDay(new Date());
  const lang = getLang();
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.name])), [people]);
  const projectById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  // Where money may go: the owner anywhere; a co-founder only on projects they co-found.
  const targets = useMemo(() => (isOwner ? projects : projects.filter((p) => !!me && isCofounderOf(p.members, me.id))), [projects, isOwner, me]);
  const projectName = (pid: string | null) => (pid === null ? t('board.personal') : (projectById.get(pid)?.name ?? '…'));

  const entries = money.entries;
  const filtered = useMemo(() => filterEntries(entries, { project: scope, month }), [entries, scope, month]);
  const summary = useMemo(() => summarize(filtered, currency, names), [filtered, currency, names]);
  const months = useMemo(() => monthsOf(entries), [entries]);
  const categories = useMemo(() => [...new Set(entries.map((e) => e.category).filter((c): c is string => !!c))].sort(), [entries]);
  const scopeProject = scope !== 'all' && scope !== 'personal' ? projectById.get(scope) : undefined;
  const entryProjectIds = useMemo(() => new Set(entries.map((e) => e.project_id).filter((x): x is string => !!x)), [entries]);

  const byId = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  // The sheet keeps its last entry during the exit animation (e.g. right after a delete).
  const found = sheet.id ? (byId.get(sheet.id) ?? null) : null;
  const lastEntry = useRef<MoneyEntry | null>(null);
  if (found) lastEntry.current = found;
  const sheetEntry: MoneyEntry | null = sheet.id ? (found ?? lastEntry.current) : null;
  const closeSheet = () => setSheet((s) => ({ ...s, open: false }));
  const add = () => setSheet({ open: true, id: null });
  const canAdd = isOwner || targets.length > 0;

  const title = [
    scope === 'all' ? t('money.allProjects') : projectName(scope === 'personal' ? null : scope),
    month === 'all' ? t('money.allTime') : monthLabel(month),
  ].join(' · ');

  let body: JSX.Element;
  if (mine) {
    body =
      finance.state === 'error' ? (
        <EmptyState
          icon="alert"
          title={t('fin.loadFailed')}
          action={
            <Button variant="secondary" onClick={() => void finance.reload()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : finance.state === 'loading' || !finance.data ? (
        <MoneySkeleton />
      ) : (
        <FinanceView data={finance.data} now={new Date()} onChanged={() => void finance.reload()} />
      );
  } else if (money.state === 'error') {
    body = (
      <EmptyState
        icon="alert"
        title={t('money.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void money.load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (money.state === 'loading') {
    body = <MoneySkeleton />;
  } else if (entries.length === 0) {
    body = (
      <EmptyState
        icon="money"
        title={t('money.emptyTitle')}
        message={t('money.emptyText')}
        action={
          canAdd ? (
            <Button icon="plus" onClick={add}>
              {t('money.add')}
            </Button>
          ) : undefined
        }
      />
    );
  } else {
    const projectGroups = scope === 'all' ? byProject(filtered, currency) : [];
    const monthGroups = month === 'all' && months.length > 1 ? byMonth(filtered, currency) : [];
    const amounts = (spent: number, earned: number) => (
      <span className="money-amount">
        <span className="money-amount-main tnum">{formatMoney(spent, currency, lang, { sign: spent > 0 ? '-' : undefined })}</span>
        {earned > 0 && <span className="money-amount-sub is-income tnum">{formatMoney(earned, currency, lang, { sign: '+' })}</span>}
      </span>
    );
    body = (
      <div className="money-page">
        <div className="money-filters">
          <Select label={t('money.filterProject')} value={scope} onChange={(e) => setScope(e.target.value)}>
            <option value="all">{t('money.allProjects')}</option>
            {isOwner && <option value="personal">{t('board.personal')}</option>}
            {projects
              .filter((p) => isOwner || entryProjectIds.has(p.id) || targets.includes(p))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </Select>
          <Select label={t('money.filterMonth')} value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="all">{t('money.allTime')}</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </Select>
        </div>
        {!isOwner && <p className="project-note money-note">{t('money.cofounderNote')}</p>}

        <div className="money-columns">
          <div className="money-side">
            <SummaryCard summary={summary} currency={currency} shared={!!scopeProject && isShared(scopeProject.members)} title={title} onCurrency={setCurrency} />

            {projectGroups.length > 0 && (
              <ListGroup header={t('money.byProject')} className="money-groups">
                {projectGroups.map((g) => {
                  const shared = g.projectId !== null && isShared(projectById.get(g.projectId)?.members);
                  const line = shared ? personLine(summarize(g.rows, currency, names).people, currency) : '';
                  return (
                    <ListRow
                      key={g.projectId ?? 'personal'}
                      title={projectName(g.projectId)}
                      subtitle={line || undefined}
                      trailing={amounts(g.spent, g.earned)}
                      chevron
                      onClick={() => setScope(g.projectId ?? 'personal')}
                    />
                  );
                })}
              </ListGroup>
            )}

            {monthGroups.length > 0 && (
              <ListGroup header={t('money.byMonth')} className="money-groups">
                {monthGroups.map((g) => (
                  <ListRow key={g.month} title={monthLabel(g.month)} trailing={amounts(g.spent, g.earned)} chevron onClick={() => setMonth(g.month)} />
                ))}
              </ListGroup>
            )}
          </div>

          <div className="money-main">
            {filtered.length === 0 ? (
              <EmptyState compact icon="money" title={t('money.noEntries')} />
            ) : (
              <ListGroup header={t('money.entries')} className="money-entries">
                {filtered.map((e) => (
                  <EntryRow
                    key={e.id}
                    entry={e}
                    currency={currency}
                    projectName={scope === 'all' ? projectName(e.project_id) : null}
                    payerName={e.paid_by ? (names.get(e.paid_by) ?? null) : null}
                    onOpen={() => setSheet({ open: true, id: e.id })}
                  />
                ))}
              </ListGroup>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <PageShell
      title={t('nav.money')}
      actions={
        <>
          <MoneyEyeButton />
          {!mine && canAdd && money.state === 'ready' ? <IconButton icon="plus" label={t('money.add')} variant="tinted" onClick={add} /> : undefined}
        </>
      }
      wide
    >
      {isOwner && (
        <div className="money-view-switch">
          <SegmentedControl<'mine' | 'projects'>
            label={t('fin.tabsLabel')}
            value={view}
            options={[
              { value: 'mine', label: t('fin.tabMine') },
              { value: 'projects', label: t('fin.tabProjects') },
            ]}
            onChange={setView}
          />
        </div>
      )}
      {hidden && (
        <p className="project-note money-note money-hidden-note" role="status">
          {t('money.hiddenNote')}
        </p>
      )}
      {body}
      {me && (
        <MoneySheet
          open={sheet.open}
          entry={sheetEntry}
          defaults={{
            project_id: scope === 'personal' ? null : scope !== 'all' ? scope : isOwner ? null : (targets[0]?.id ?? null),
            currency: 'UZS',
          }}
          projects={targets}
          canPersonal={isOwner}
          meId={me.id}
          names={names}
          entries={entries}
          categories={categories}
          today={today}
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
      )}
    </PageShell>
  );
}
