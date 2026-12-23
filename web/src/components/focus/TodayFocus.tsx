// Today as a focus screen (design decisions 1 to 4): the one next action, the morning plan, what is
// overdue, today's schedule, then what you wait on. The day board (drag to plan) is the other view of
// Today. Rules are in lib/focus.ts; nothing here decides what a task is, it only shows it.
import { useState } from 'react';
import type { Task } from '../../../../shared/types';
import { PLAN_HOUR } from '../../../../shared/questions';
import { t } from '../../i18n';
import { clock, daysLate, lateness, nextAction, reminderOf, scheduleOf, tashkentMinutes } from '../../lib/focus';
import { beforeText, reminderSentence, untilText } from '../../lib/focusText';
import { useInboxCounts, useMorningPlan } from '../../lib/focusHooks';
import { navigate } from '../../lib/router';
import { planView, paragraphs } from '../../lib/questionsView';
import { waitingWho } from '../../lib/today';
import { Button, Card, EmptyState, Icon, Skeleton, SkeletonText, Tag } from '../../ui';
import type { useBoard } from '../../screens/today/useBoard';
import { FocusIcon } from './FocusIcons';
import './focus.css';
import '../plan/plan.css';
import '../inbox/inbox.css';

type Board = ReturnType<typeof useBoard>;

const PLAN_TIME = `${String(PLAN_HOUR).padStart(2, '0')}:00`;

function DoneButton({ task, onDone }: { task: Task; onDone: () => void }) {
  return (
    <button type="button" className="fc-check" aria-label={t('focus.markDone', { title: task.title })} onClick={onDone}>
      <span className="fc-check-ring" />
    </button>
  );
}

function AgentTag({ task }: { task: Task }) {
  return task.source === 'agent' ? (
    <span className="plan-tag fc-tag-agent" title={t('focus.added')}>
      <FocusIcon name="sparkle" size={11} weight={2.2} /> Aziz SI
    </span>
  ) : null;
}

function InboxLine({ questions, proposals }: { questions: number; proposals: number }) {
  const total = questions + proposals;
  if (total === 0) return null;
  const q = questions === 1 ? t('focus.question1') : t('focus.questions', { n: questions });
  const p = proposals === 1 ? t('focus.proposal1') : t('focus.proposals', { n: proposals });
  return (
    <section className="plan-goal fc-inbox-line" aria-label={t('nav.inbox')}>
      <button type="button" className="plan-goal-line" onClick={() => navigate('inbox')}>
        <Icon name="inbox" size={18} />
        <span className="plan-goal-text">
          {t('focus.inboxLine', { n: total })}
          <span className="fc-line-sub"> · {t('focus.inboxLineSub', { q, p })}</span>
        </span>
        <Icon name="chevronRight" size={16} />
      </button>
    </section>
  );
}

function NextCard({ b, task, kind, minutesUntil, hasOverdue, today, nowMin }: { b: Board; task: Task | null; kind: 'soon' | 'now' | 'top'; minutesUntil: number | null; hasOverdue: boolean; today: string; nowMin: number }) {
  if (!task) {
    return (
      <Card className="fc-next">
        <EmptyState compact icon="check" title={t('focus.allClear')} message={hasOverdue ? t('focus.allClearOverdue') : t('focus.allClearEvening')} />
      </Card>
    );
  }
  const label =
    kind === 'top'
      ? t('focus.nextTop')
      : kind === 'now'
        ? t('focus.nextNow', { mins: Math.max(0, -(minutesUntil ?? 0)) })
        : t('focus.nextIn', { when: untilText(Math.max(1, minutesUntil ?? 0)) });
  const rem = reminderOf(task, today, nowMin);
  const project = b.projectName(task.project_id);
  const timed = task.due_date === today && task.due_time;
  return (
    <Card className={kind === 'now' ? 'fc-next is-now' : 'fc-next'}>
      <p className="fc-next-label">{label}</p>
      <h2 className="fc-next-title">{task.title}</h2>
      <div className="fc-next-meta">
        {timed && (
          <span className="fc-chip fc-chip-time tnum">
            <Icon name="clock" size={14} weight={2.2} /> {clock(task.due_time!)}
          </span>
        )}
        {project && <Tag>{project}</Tag>}
        <AgentTag task={task} />
      </div>
      {rem && (
        <p className="fc-next-rem">
          <FocusIcon name="bell" size={15} weight={2} />
          {reminderSentence(rem)}
        </p>
      )}
      <div className="fc-next-actions">
        <Button className="fc-next-done" icon="check" onClick={() => void b.completeTask(task)}>
          {t('focus.done')}
        </Button>
        <Button variant="secondary" onClick={() => b.openTask(task.id)}>
          {t('focus.open')}
        </Button>
      </div>
    </Card>
  );
}

function PlanBlock({ today }: { today: string }) {
  const { load, retry } = useMorningPlan(true);
  const [open, setOpen] = useState(false);
  const view = load.status === 'ready' ? planView(load.plans, today) : null;
  const old = view?.state === 'old';
  const by = old ? t('focus.planByYesterday', { time: PLAN_TIME }) : view?.state === 'ready' ? t('focus.planBy', { time: PLAN_TIME }) : 'Aziz SI';
  const head = (
    <header className="fc-plan-head">
      <span className="fc-glyph" aria-hidden="true">
        <FocusIcon name="sparkle" size={18} weight={1.9} />
      </span>
      <div className="fc-plan-titles">
        <h2 className="fc-plan-title">{t('focus.planTitle')}</h2>
        <p className="fc-plan-by">{by}</p>
      </div>
      {old && <Tag tone="warning">{t('focus.planFromYesterday')}</Tag>}
    </header>
  );
  if (load.status === 'loading') {
    return (
      <Card className="fc-plan" aria-busy="true">
        {head}
        <SkeletonText lines={4} />
      </Card>
    );
  }
  if (load.status === 'error') {
    return (
      <Card className="fc-plan">
        {head}
        <p className="fc-plan-error" role="alert">
          <Icon name="alert" size={16} weight={2} />
          <span>{t('focus.planLoadFailed')}</span>
        </p>
        <Button variant="secondary" icon="refresh" onClick={retry}>
          {t('focus.planRetry')}
        </Button>
      </Card>
    );
  }
  if (view!.state === 'none') {
    return (
      <Card className="fc-plan">
        {head}
        <EmptyState compact icon="clock" title={t('focus.planNone')} message={t('focus.planNoneHint', { time: PLAN_TIME })} />
      </Card>
    );
  }
  if (view!.state === 'failed') {
    return (
      <Card className="fc-plan">
        {head}
        <p className="fc-plan-error" role="alert">
          <Icon name="alert" size={16} weight={2} />
          <span>{t('focus.planFailed')}</span>
        </p>
      </Card>
    );
  }
  const ps = paragraphs(view!.plan!.body);
  return (
    <Card className="fc-plan">
      {head}
      <div className="fc-plan-text">
        <p>{ps[0]}</p>
        {open && ps.slice(1).map((p, i) => <p key={i}>{p}</p>)}
      </div>
      {ps.length > 1 && (
        <button type="button" className="fc-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? t('focus.planShowLess') : t('focus.planReadMore')}
          <Icon name="chevronDown" size={16} weight={2} />
        </button>
      )}
      <footer className="fc-plan-foot">
        <span className="fc-only">
          <FocusIcon name="lock" size={13} weight={2.1} /> {t('focus.planOnlyYou')}
        </span>
        <span className="fc-plan-src">{t('focus.planSources')}</span>
      </footer>
    </Card>
  );
}

function OverdueBlock({ b, items, today, nowMin }: { b: Board; items: Task[]; today: string; nowMin: number }) {
  const [open, setOpen] = useState(true);
  if (items.length === 0) return null;
  return (
    <Card className="fc-overdue" flush>
      <button type="button" className="fc-overdue-head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name="alert" size={18} weight={2} />
        <span className="fc-overdue-title">{t('focus.overdue', { n: items.length })}</span>
        <span className="fc-overdue-hint">{t('focus.overdueHint')}</span>
        <Icon name="chevronDown" size={16} weight={2} />
      </button>
      {open && (
        <ul className="fc-overdue-list">
          {items.map((x) => {
            const n = daysLate(x, today);
            const project = b.projectName(x.project_id);
            const rem = reminderOf(x, today, nowMin);
            return (
              <li key={x.id} className="fc-overdue-row">
                <DoneButton task={x} onDone={() => void b.completeTask(x)} />
                <button type="button" className="fc-row-main" onClick={() => b.openTask(x.id)}>
                  <span className="fc-row-title">{x.title}</span>
                  <span className="fc-row-sub">
                    <span className="fc-late">{n === 1 ? t('focus.dayLate') : t('focus.daysLate', { n })}</span>
                    {project && <span> · {project}</span>}
                    {rem && <span> · {beforeText(rem.minutesBefore)}</span>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function ScheduleBoard({ b, tasks, nextId, today, nowMin }: { b: Board; tasks: Task[]; nextId: string | null; today: string; nowMin: number }) {
  const { timed, anytime } = scheduleOf(tasks, today);
  const row = (x: Task) => {
    const late = lateness(x, today, nowMin) === 'late_today';
    const cls = ['fc-srow', late && 'is-missed', x.id === nextId && 'is-next'].filter(Boolean).join(' ');
    const rem = reminderOf(x, today, nowMin);
    const project = b.projectName(x.project_id);
    return (
      <li key={x.id} className={cls}>
        <span className="fc-time tnum">{x.due_date === today && x.due_time ? clock(x.due_time) : ''}</span>
        <div className="plan-card fc-scard">
          <DoneButton task={x} onDone={() => void b.completeTask(x)} />
          <button type="button" className="fc-scard-main" onClick={() => b.openTask(x.id)}>
            <span className="fc-scard-title">{x.title}</span>
            <span className="plan-meta">
              {project && <span className="plan-tag plan-tag-project">{project}</span>}
              {late && <span className="plan-due is-overdue">{t('focus.wasDue', { time: clock(x.due_time!) })}</span>}
              {rem && !rem.sent && (
                <span className="fc-bell" title={reminderSentence(rem)}>
                  <FocusIcon name="bell" size={12} weight={2.2} /> {beforeText(rem.minutesBefore)}
                </span>
              )}
              {b.isOwner && <AgentTag task={x} />}
            </span>
          </button>
        </div>
      </li>
    );
  };
  const open = tasks.length;
  return (
    <div className="plan-board fc-board" role="region" aria-label={t('focus.schedule')}>
      <section className="plan-col is-today">
        <header className="plan-col-head">
          <h2 className="plan-col-name">{t('nav.today')}</h2>
          <span className="plan-col-count tnum" aria-label={t('focus.openCount', { n: open })}>
            {open}
          </span>
        </header>
        <div className="plan-col-body">
          {timed.length > 0 && <ul className="fc-slist">{timed.map(row)}</ul>}
          {anytime.length > 0 && (
            <div className="plan-section">
              <h3 className="plan-section-label">{t('focus.anytime')}</h3>
              <ul className="fc-slist">{anytime.map(row)}</ul>
            </div>
          )}
        </div>
        {b.isOwner && (
          <button type="button" className="plan-add" onClick={() => b.openNew(today)}>
            <Icon name="plus" size={14} weight={2.2} />
            {t('plan.add')}
          </button>
        )}
      </section>
    </div>
  );
}

function WaitingBlock({ b, items }: { b: Board; items: Task[] }) {
  if (items.length === 0) return null;
  return (
    <Card className="fc-waiting" flush>
      <h2 className="fc-block-title">{t('today.waiting')}</h2>
      <ul className="fc-overdue-list">
        {items.map((x) => {
          const who = waitingWho(x, b.names);
          const project = b.projectName(x.project_id);
          return (
            <li key={x.id} className="fc-overdue-row">
              <span className="fc-waiting-dot" aria-hidden="true" />
              <button type="button" className="fc-row-main" onClick={() => b.openTask(x.id)}>
                <span className="fc-row-title">{x.title}</span>
                <span className="fc-row-sub">{[who, project].filter(Boolean).join(' · ')}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export function FocusSkeleton() {
  return (
    <div className="fc-today" aria-hidden="true">
      <div className="fc-col fc-col-main">
        <div className="fc-a-next">
          <Skeleton height={190} radius={14} />
        </div>
        <div className="fc-a-board">
          <Skeleton height={300} radius={14} />
        </div>
      </div>
      <div className="fc-col fc-col-side">
        <div className="fc-a-plan">
          <Skeleton height={170} radius={14} />
        </div>
      </div>
    </div>
  );
}

/** The focus view. `b` is the one useBoard of the Today screen, so the task sheet and writes are shared. */
export function TodayFocus({ b }: { b: Board }) {
  const counts = useInboxCounts(b.isOwner);
  const { board, data, today } = b;
  if (!board || !data || !today) return <FocusSkeleton />;

  const nowMin = tashkentMinutes(data.now);
  // "Mine, ranked": the top 3 and the rest of the Today column. Overdue ones are shown in their own block.
  const ranked = [...board.today.top, ...board.today.also];
  const overdue = ranked.filter((x) => x.due_date !== null && x.due_date < today);
  const planned = ranked.filter((x) => !(x.due_date !== null && x.due_date < today));
  const pick = nextAction(planned, today, nowMin);
  const waiting = board.today.waiting;

  return (
    <div className="fc-today">
      <div className="fc-col fc-col-main">
        <div className="fc-a-next">
          <NextCard b={b} task={pick?.task ?? null} kind={pick?.kind ?? 'top'} minutesUntil={pick?.minutesUntil ?? null} hasOverdue={overdue.length > 0} today={today} nowMin={nowMin} />
        </div>
        {overdue.length > 0 && (
          <div className="fc-a-overdue">
            <OverdueBlock b={b} items={overdue} today={today} nowMin={nowMin} />
          </div>
        )}
        {planned.length > 0 && (
          <div className="fc-a-board">
            <ScheduleBoard b={b} tasks={planned} nextId={pick?.task.id ?? null} today={today} nowMin={nowMin} />
          </div>
        )}
      </div>
      {b.isOwner && (
        <div className="fc-col fc-col-side">
          {counts && (
            <div className="fc-a-inbox">
              <InboxLine questions={counts.questions} proposals={counts.proposals} />
            </div>
          )}
          <div className="fc-a-plan">
            <PlanBlock today={today} />
          </div>
          <div className="fc-a-waiting">
            <WaitingBlock b={b} items={waiting} />
          </div>
        </div>
      )}
    </div>
  );
}
