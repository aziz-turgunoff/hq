// The Inbox (HQ360 auto-intake, design section 5): the owner's review surface for what the check
// found in chats, notes and GitHub. Nothing is applied until he accepts. Owner only (App.tsx offers
// the tab to the owner alone, and the tables are owner-only under RLS). Realtime stays off: it
// refreshes on mount and when the tab comes back into focus, like the task screens.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Task } from '../../../shared/types';
import { STALE_RUN_HOURS, type DismissReason, type IntakeProposal, type IntakeRun } from '../../../shared/intake';
import { IntakeCard } from '../components/inbox/IntakeCard';
import '../components/inbox/inbox.css';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ProjectSheet } from '../components/ProjectSheet';
import { TaskSheet } from '../components/TaskSheet';
import { t } from '../i18n';
import { useAuth } from '../lib/auth';
import { DataError, listAllTasks, listPeopleBasic, listProjects, type BoardProject, type PersonBasic } from '../lib/data';
import { GONE_CODES, acceptErrorKey, audienceText, mergedCard, payloadRows, projectOverrides, projectPrefill, taskOverrides, taskPrefill } from '../lib/inboxView';
import { acceptProposal, audienceOf, decisionStats, dismissProposal, lastRun, lastRunState, listOpenProposals } from '../lib/intake';
import { shortTime } from '../lib/taskLabels';
import { taskAccess, type TaskFormValues } from '../lib/tasks';
import { haptic } from '../lib/telegram';
import { Button, EmptyState, Icon, PageShell, Skeleton, useToast } from '../ui';

const STATS_DAYS = 30;

/** What the cards need to name projects and work out who will see them. null = that read failed. */
interface Context {
  projects: BoardProject[] | null;
  people: PersonBasic[] | null;
  tasks: Task[] | null;
}

type Outcome = { kind: 'ok' } | { kind: 'changed' } | { kind: 'gone' } | { kind: 'busy' } | { kind: 'error'; code?: string };

const settle = <T,>(p: Promise<T>): Promise<T | null> => p.then((v) => v, () => null);

export default function Inbox() {
  const { me } = useAuth();
  const toast = useToast();
  const [cards, setCards] = useState<IntakeProposal[] | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [ctx, setCtx] = useState<Context | null>(null);
  const [run, setRun] = useState<IntakeRun | null | undefined>(undefined); // undefined: could not be read
  const [stats, setStats] = useState<{ accepted: number; dismissed: number } | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const [confirming, setConfirming] = useState<IntakeProposal | null>(null);
  const [edit, setEdit] = useState<{ card: IntakeProposal; open: boolean } | null>(null);

  // ---- loading: an older response never replaces a newer one; a decision in flight drops loads ----
  const loadSeq = useRef(0);
  const lastLoad = useRef(0);
  const hasData = useRef(false);
  const load = useCallback(async (force = false) => {
    const at = Date.now();
    if (!force && at - lastLoad.current < 1500) return;
    lastLoad.current = at;
    const seq = ++loadSeq.current;
    try {
      const list = await listOpenProposals();
      const since = new Date(Date.now() - STATS_DAYS * 86_400_000).toISOString();
      const [projects, people, tasks, lastRunRow, decided] = await Promise.all([
        settle(listProjects()),
        settle(listPeopleBasic()),
        // Always: who sees a card's task depends on the project's board-visibility tasks (hq_can_see_board), not only on members.
        settle(listAllTasks()),
        lastRun().then((r) => r, () => undefined),
        settle(decisionStats(since)),
      ]);
      if (seq !== loadSeq.current) return;
      hasData.current = true;
      setCards(list);
      setCtx({ projects, people, tasks });
      setRun(lastRunRow);
      setStats(decided);
      setState('ready');
    } catch {
      if (seq === loadSeq.current && !hasData.current) setState('error');
    }
  }, []);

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

  // ---- who will see it, and the names to show ----
  const meId = me?.id ?? null;
  const memberships = useMemo(
    () => (ctx?.projects ?? []).flatMap((p) => p.members.map((m) => ({ project_id: p.id, person_id: m.person_id, role: m.role }))),
    [ctx],
  );
  const peopleRows = useMemo(() => (ctx?.people ?? []).map((p) => ({ ...p, is_owner: p.id === meId })), [ctx, meId]);
  const names = useMemo(() => new Map((ctx?.people ?? []).map((p) => [p.id, p.name])), [ctx]);
  const taskOf = (id: unknown) => (typeof id === 'string' ? (ctx?.tasks ?? []).find((x) => x.id.toLowerCase() === id.toLowerCase()) : undefined);

  /** Anything the screen could not load makes the audience unknown: never "Only you" by default. */
  function audienceFor(card: IntakeProposal) {
    // The tasks name the target of a mark-done / status card, and the board-visibility holders of any project (a new project needs neither).
    const needsTasks = card.kind !== 'new_project' && (card.kind !== 'new_task' || typeof card.payload?.project_id === 'string');
    if (!ctx || !ctx.projects || !ctx.people || (needsTasks && !ctx.tasks)) return { kind: 'unknown' as const };
    return audienceOf(card, ctx.projects, memberships, peopleRows, ctx.tasks ?? []);
  }
  function audienceLine(card: IntakeProposal) {
    const a = audienceFor(card);
    return { text: audienceText(a, card.kind, t), tone: a.kind === 'only_you' ? ('quiet' as const) : a.kind === 'unknown' ? ('unknown' as const) : ('people' as const) };
  }
  function projectLabel(card: IntakeProposal): string | null {
    const named = (id: string | null) => (id === null ? t('board.personal') : (ctx?.projects?.find((p) => p.id.toLowerCase() === id.toLowerCase())?.name ?? t('inbox.projectUnknown')));
    if (card.kind === 'new_task') return named(typeof card.payload?.project_id === 'string' ? card.payload.project_id : null);
    if (card.kind === 'new_project') return null;
    const task = taskOf(card.payload?.task_id);
    return task ? named(task.project_id) : null;
  }

  // ---- deciding ----
  const markBusy = (id: string, on: boolean) => {
    if (on) inFlight.current.add(id);
    else inFlight.current.delete(id);
    setBusy(new Set(inFlight.current));
  };
  const removeCard = (id: string) => setCards((cs) => (cs ? cs.filter((c) => c.id !== id) : cs));

  /** One Accept. 'changed' = the task changed since the card was made: the caller asks, then retries confirmed. */
  async function acceptCard(card: IntakeProposal, overrides: Record<string, unknown> = {}, confirmChanged = false): Promise<Outcome> {
    if (inFlight.current.has(card.id)) return { kind: 'busy' };
    markBusy(card.id, true);
    loadSeq.current += 1; // a load already in flight may still list this card
    try {
      await acceptProposal(card.id, overrides, confirmChanged);
      haptic('success');
      toast.show({ message: t('inbox.toast.accepted'), icon: 'check' });
      removeCard(card.id);
      void load(true);
      return { kind: 'ok' };
    } catch (err) {
      const code = err instanceof DataError ? err.code : undefined;
      if (code === 'changed_since') return { kind: 'changed' };
      haptic('error');
      toast.show({ message: t(acceptErrorKey(code)), tone: 'error', icon: 'alert' });
      if (code && GONE_CODES.includes(code)) {
        void load(true);
        return { kind: 'gone' };
      }
      return { kind: 'error', code };
    } finally {
      markBusy(card.id, false);
    }
  }

  async function onAccept(card: IntakeProposal) {
    const r = await acceptCard(card);
    if (r.kind === 'changed') setConfirming(card);
  }

  async function onDismiss(card: IntakeProposal, reason?: DismissReason) {
    if (inFlight.current.has(card.id)) return;
    markBusy(card.id, true);
    loadSeq.current += 1;
    try {
      await dismissProposal(card.id, reason);
      haptic('light');
      toast.show({ message: t('inbox.toast.dismissed'), icon: 'check' });
      removeCard(card.id);
      void load(true);
    } catch (err) {
      haptic('error');
      if (err instanceof DataError && err.code === 'not_found') {
        toast.show({ message: t('inbox.toast.alreadyDecided'), tone: 'error', icon: 'alert' });
        void load(true);
      } else {
        toast.show({ message: t('inbox.toast.dismissFailed'), tone: 'error', icon: 'alert' });
      }
    } finally {
      markBusy(card.id, false);
    }
  }

  /** The Edit sheet's save: one Accept with the sheet's values; it never creates the row itself. */
  async function saveEdit(card: IntakeProposal, overrides: Record<string, unknown>) {
    const r = await acceptCard(card, overrides);
    if (r.kind === 'ok' || r.kind === 'gone') {
      setEdit((e) => (e ? { ...e, open: false } : e));
      return;
    }
    throw new Error(r.kind); // the sheet keeps the form and shows its own error (the toast says why)
  }

  // ---- render ----
  const state36 = lastRunState(run ?? null, new Date());
  const runTime = run ? shortTime(run.finished_at ?? run.started_at) : '';
  const total = stats ? stats.accepted + stats.dismissed : 0;

  let body: JSX.Element;
  if (state === 'error') {
    body = (
      <EmptyState
        icon="alert"
        title={t('inbox.loadFailed')}
        action={
          <Button variant="secondary" onClick={() => void load(true)}>
            {t('common.retry')}
          </Button>
        }
      />
    );
  } else if (state === 'loading' || !cards) {
    body = (
      <div className="inbox-skeleton" aria-hidden="true">
        {[0, 1].map((i) => (
          <Skeleton key={i} height={190} radius={14} />
        ))}
      </div>
    );
  } else if (cards.length === 0) {
    body = <EmptyState icon="inbox" title={t('inbox.empty')} message={t('inbox.emptyHint')} />;
  } else {
    body = (
      <div className="inbox-list">
        {cards.map((card) => (
          <IntakeCard
            key={card.id}
            card={card}
            project={projectLabel(card)}
            targetTitle={card.kind === 'mark_done' || card.kind === 'set_status' ? (taskOf(card.payload?.task_id)?.title ?? null) : null}
            payload={payloadRows(card, names, t)}
            audience={audienceLine(card)}
            busy={busy.has(card.id)}
            onAccept={() => void onAccept(card)}
            onEdit={() => setEdit({ card, open: true })}
            onDismiss={(reason) => void onDismiss(card, reason)}
          />
        ))}
      </div>
    );
  }

  const stale = state === 'ready' && (state36 === 'stale' || state36 === 'failed');
  const editCard = edit?.card ?? null;
  return (
    <PageShell title={t('inbox.title')} subtitle={t('inbox.subtitle')}>
      {stale && (
        <p className="inbox-banner" role="status">
          <Icon name="alert" size={16} weight={2} />
          <span>{state36 === 'failed' ? t('inbox.failed') : t('inbox.stale', { hours: STALE_RUN_HOURS })}</span>
        </p>
      )}
      {body}
      {state === 'ready' && (
        <footer className="inbox-foot">
          <p>{run === undefined ? t('inbox.lastCheckUnknown') : run ? t('inbox.lastCheck', { time: runTime }) : t('inbox.lastCheckNone')}</p>
          {total > 0 && stats && <p>{t('inbox.stats', { accepted: stats.accepted, total })}</p>}
        </footer>
      )}

      <ConfirmDialog
        open={confirming !== null}
        title={t('inbox.changedSinceTitle')}
        message={t('inbox.changedSince')}
        confirmLabel={t('inbox.changedSinceConfirm')}
        onConfirm={() => {
          const card = confirming;
          setConfirming(null);
          if (card) void acceptCard(card, {}, true);
        }}
        onCancel={() => setConfirming(null)}
      />

      {me && editCard?.kind === 'new_task' && (
        <TaskSheet
          open={edit?.open ?? false}
          task={null}
          defaults={{ project_id: null, status: 'todo' }}
          access={taskAccess({ project_id: null, assignee_id: null }, { id: me.id, is_owner: true }, [])}
          members={[]}
          ownerId={me.id}
          meId={me.id}
          isOwner
          people={ctx?.people ?? []}
          names={names}
          projects={ctx?.projects ?? []}
          projectName={null}
          prefill={taskPrefill(editCard.payload, me.id)}
          intake
          heading={t('inbox.editTask')}
          saveLabel={t('inbox.accept')}
          // Who will see it, from the values as they are now (the merged card, not the stored payload).
          note={(d: TaskFormValues) => audienceText(audienceFor(mergedCard(editCard, taskOverrides(d))), editCard.kind, t)}
          onClose={() => setEdit((e) => (e ? { ...e, open: false } : e))}
          onSave={(draft) => saveEdit(editCard, taskOverrides(draft))}
        />
      )}
      {editCard?.kind === 'new_project' && (
        <ProjectSheet
          open={edit?.open ?? false}
          project={null}
          canEdit
          prefill={{ ...projectPrefill(editCard.payload) }}
          intake
          heading={t('inbox.editProject')}
          saveLabel={t('inbox.accept')}
          onClose={() => setEdit((e) => (e ? { ...e, open: false } : e))}
          onSave={(draft) => saveEdit(editCard, projectOverrides(draft))}
        />
      )}
    </PageShell>
  );
}
