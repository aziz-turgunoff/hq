// People (owner only, spec §5.1, Task 10): everyone in HQ with their Telegram username and open
// tasks count; add a person by name and @username, choose their language, allow creating
// projects, and remove or give back access (active; there is no delete). RLS lets only the owner
// read and write people; the tab is shown to the owner only.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Person } from '../../../shared/types';
import { PersonSheet } from '../components/PersonSheet';
import { t } from '../i18n';
import { useAuth } from '../lib/auth';
import { listPeople, listProjects, openTaskCounts, setPersonActive, upsertPerson } from '../lib/data';
import type { PersonFields } from '../lib/people';
import { haptic } from '../lib/telegram';
import { Avatar, Button, EmptyState, IconButton, ListGroup, ListRow, PageShell, Skeleton, useToast } from '../ui';

/** Loading placeholder for the people list. */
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

type LoadState = 'loading' | 'ready' | 'error';

export default function People() {
  const { me } = useAuth();
  const toast = useToast();
  const [people, setPeople] = useState<Person[]>([]);
  const [counts, setCounts] = useState<Map<string, number>>(new Map());
  const [projectNames, setProjectNames] = useState<Map<string, string>>(new Map());
  const [state, setState] = useState<LoadState>('loading');
  const [sheet, setSheet] = useState<{ open: boolean; id: string | null }>({ open: false, id: null });

  // Same loading rules as Today: writes in flight hold loads; older responses are dropped.
  const pending = useRef(0);
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);

  const load = useCallback(async (force = false) => {
    if (pending.current > 0) return;
    const at = Date.now();
    if (!force && at - lastLoad.current < 1500) return;
    lastLoad.current = at;
    const seq = ++loadSeq.current;
    try {
      const [ps, cs, projects] = await Promise.all([listPeople(), openTaskCounts().catch(() => new Map<string, number>()), listProjects().catch(() => [])]);
      if (seq !== loadSeq.current) return;
      hasData.current = true;
      setPeople(ps);
      setCounts(cs);
      setProjectNames(new Map(projects.map((p) => [p.id, p.name])));
      setState('ready');
    } catch {
      if (seq === loadSeq.current && !hasData.current) setState('error');
    }
  }, []);

  const mutate = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      pending.current += 1;
      loadSeq.current += 1;
      try {
        return await fn();
      } finally {
        pending.current -= 1;
        if (pending.current === 0) void load(true);
      }
    },
    [load],
  );

  useEffect(() => {
    void load(true);
    const onBack = () => {
      if (document.visibilityState === 'visible') void load();
    };
    window.addEventListener('focus', onBack);
    document.addEventListener('visibilitychange', onBack);
    return () => {
      window.removeEventListener('focus', onBack);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, [load]);

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const found = sheet.id ? (byId.get(sheet.id) ?? null) : null;
  const lastPerson = useRef<Person | null>(null);
  if (found) lastPerson.current = found;
  const sheetPerson = sheet.id ? (found ?? lastPerson.current) : null;
  const closeSheet = () => setSheet((s) => ({ ...s, open: false }));

  const active = people.filter((p) => p.active);
  const inactive = people.filter((p) => !p.active);
  const projectName = (id: string | null) => (id === null ? t('board.personal') : (projectNames.get(id) ?? t('project.title')));

  async function save(fields: PersonFields, existing: Person | null) {
    const saved = await mutate(() => upsertPerson(fields, existing));
    setPeople((ps) => [...ps.filter((p) => p.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)));
    haptic('success');
    closeSheet();
  }

  function changeActive(person: Person, value: boolean) {
    const apply = (v: boolean) => setPeople((ps) => ps.map((p) => (p.id === person.id ? { ...p, active: v } : p)));
    apply(value);
    void mutate(() => setPersonActive(person.id, value))
      .then(() => {
        haptic('success');
        toast.show({
          message: value ? t('people.restored', { name: person.name }) : t('people.removed', { name: person.name }),
          icon: value ? 'check' : 'person',
          duration: 5000,
          action: {
            label: t('common.undo'),
            onAction: () => {
              apply(!value);
              void mutate(() => setPersonActive(person.id, !value)).catch(() => {
                apply(value);
                toast.show({ message: t('people.activeFailed'), tone: 'error', icon: 'alert' });
              });
            },
          },
        });
      })
      .catch(() => {
        apply(!value);
        haptic('error');
        toast.show({ message: t('people.activeFailed'), tone: 'error', icon: 'alert' });
      });
  }

  const row = (p: Person) => {
    const n = counts.get(p.id) ?? 0;
    const sub = [`@${p.telegram_username}`, p.id === me?.id ? t('people.you') : !p.auth_user_id ? t('people.notSignedIn') : null].filter(Boolean).join(' · ');
    return (
      <ListRow
        key={p.id}
        leading={<Avatar name={p.name} size={36} />}
        title={p.name}
        subtitle={sub}
        detail={p.active ? (n > 0 ? t('people.openTasks', { n }) : undefined) : t('people.noAccess')}
        chevron
        onClick={() => setSheet({ open: true, id: p.id })}
      />
    );
  };

  let body: JSX.Element;
  if (state === 'loading') body = <PeopleSkeleton />;
  else if (state === 'error')
    body = (
      <EmptyState
        icon="alert"
        title={t('people.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  else if (people.length <= 1 && inactive.length === 0 && active.every((p) => p.id === me?.id))
    body = (
      <>
        {active.length > 0 && <ListGroup>{active.map(row)}</ListGroup>}
        <EmptyState
          compact
          icon="people"
          title={t('people.emptyTitle')}
          message={t('people.emptyText')}
          action={
            <Button icon="plus" onClick={() => setSheet({ open: true, id: null })}>
              {t('people.add')}
            </Button>
          }
        />
      </>
    );
  else
    body = (
      <div className="people-page">
        <ListGroup>{active.map(row)}</ListGroup>
        {inactive.length > 0 && <ListGroup header={t('people.withoutAccess')}>{inactive.map(row)}</ListGroup>}
      </div>
    );

  return (
    <PageShell
      title={t('nav.people')}
      actions={state === 'ready' ? <IconButton icon="plus" label={t('people.add')} variant="tinted" onClick={() => setSheet({ open: true, id: null })} /> : undefined}
    >
      {body}
      {me && (
        <PersonSheet
          open={sheet.open}
          person={sheetPerson}
          meId={me.id}
          projectName={projectName}
          onClose={closeSheet}
          onSave={save}
          onActive={changeActive}
        />
      )}
    </PageShell>
  );
}
