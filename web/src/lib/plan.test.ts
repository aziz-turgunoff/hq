import { describe, expect, it } from 'vitest';
import type { Stage, Task } from '../../../shared/types';
import { effectiveDay, planBoard, type PlanBoard } from './plan';
import { friendOrder, isOverdue } from './today';

let n = 0;
const task = (extra: Partial<Task> = {}): Task => ({
  id: `t${++n}`,
  project_id: 'p1',
  title: `Task ${n}`,
  notes: null,
  area: 'other',
  status: 'todo',
  assignee_id: null,
  visibility: 'task',
  due_date: null,
  money_flag: false,
  waiting_flag: false,
  position: n,
  created_by: 'me',
  created_at: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}Z`,
  updated_at: '2026-12-01T00:00:00Z',
  done_at: null,
  do_on: null,
  repeat_rule: null,
  series_id: null,
  due_time: null,
  remind_minutes: null,
  source: 'owner',
  ...extra,
});

// Monday 7 Dec 2026, 11:00 in Tashkent (UTC+5)
const NOW = new Date('2026-12-07T06:00:00Z');
const stageOf = (_: string | null): Stage | null => null;
const plan = (tasks: Task[], opts: { isOwner?: boolean; meId?: string; now?: Date } = {}): PlanBoard =>
  planBoard({ tasks, meId: opts.meId ?? 'me', isOwner: opts.isOwner ?? true, stageOf, now: opts.now ?? NOW });
const ids = (ts: { id: string }[]) => ts.map((t) => t.id);
const allIds = (b: PlanBoard): string[] => [
  ...ids(b.today.top),
  ...ids(b.today.also),
  ...ids(b.today.waiting),
  ...ids(b.today.unassigned),
  ...b.days.flatMap((d) => d.items.map((i) => i.task.id)),
  ...b.later.map((i) => i.task.id),
  ...b.none.map((i) => i.task.id),
];

describe('effectiveDay', () => {
  it('prefers_do_on_over_due_date', () => {
    expect(effectiveDay(task({ do_on: '2026-12-09', due_date: '2026-12-20' }))).toBe('2026-12-09');
    expect(effectiveDay(task({ due_date: '2026-12-20' }))).toBe('2026-12-20');
    expect(effectiveDay(task())).toBeNull();
  });
});

describe('planBoard', () => {
  it('plan_day_orders_timed_tasks_by_time_then_date_only_ones_as_before', () => {
    const late = task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-09', due_time: '15:00:00', created_at: '2026-11-01T00:00:00Z' });
    const early = task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-09', due_time: '09:00:00', created_at: '2026-11-03T00:00:00Z' });
    const dateOnlyOld = task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-09', created_at: '2026-11-02T00:00:00Z' });
    const dateOnlyNew = task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-09', created_at: '2026-11-04T00:00:00Z' });
    const day = plan([dateOnlyNew, late, dateOnlyOld, early]).days.find((d) => d.date === '2026-12-09')!;
    expect(day.items.map((i) => i.task.id)).toEqual([early.id, late.id, dateOnlyOld.id, dateOnlyNew.id]);
  });

  it('plan_days_are_six_calendar_days_after_today', () => {
    const b = plan([]);
    expect(b.days.map((d) => d.date)).toEqual([
      '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13',
    ]);
    const c = plan([], { now: new Date('2026-12-29T06:00:00Z') });
    expect(c.days.map((d) => d.date)).toEqual([
      '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04',
    ]);
  });

  it('plan_top3_excludes_future_do_on', () => {
    const money = task({ assignee_id: 'me', money_flag: true, do_on: '2026-12-09' });
    const a = task({ assignee_id: 'me' });
    const b = task({ assignee_id: 'me' });
    const c = task({ assignee_id: 'me' });
    const board = plan([money, a, b, c]);
    expect(ids(board.today.top)).not.toContain(money.id);
    expect(ids(board.today.top)).toHaveLength(3);
    expect(board.days[1].date).toBe('2026-12-09');
    expect(board.days[1].items.map((i) => i.task.id)).toEqual([money.id]);
    expect(board.days[1].items[0].kind).toBe('mine');
  });

  it('plan_future_due_without_do_on_stays_in_top_when_ranked', () => {
    const money = task({ assignee_id: 'me', money_flag: true, due_date: '2026-12-10' });
    const board = plan([money]);
    expect(ids(board.today.top)).toEqual([money.id]);
  });

  it('plan_rollover', () => {
    const m = [1, 2, 3].map(() => task({ assignee_id: 'me', money_flag: true }));
    const old = task({ assignee_id: 'me', do_on: '2026-12-05' });
    const board = plan([...m, old]);
    expect(ids(board.today.top)).toEqual(ids(m));
    expect(ids(board.today.also)).toEqual([old.id]);
  });

  it('plan_also_excludes_tasks_without_effective_day', () => {
    const tops = [1, 2, 3].map(() => task({ assignee_id: 'me', money_flag: true }));
    const undated = task({ assignee_id: 'me' });
    const board = plan([...tops, undated]);
    expect(board.today.also).toEqual([]);
    expect(board.none.map((i) => i.task.id)).toEqual([undated.id]);
  });

  it('plan_unassigned_owner_only', () => {
    const u1 = task({ due_date: '2026-12-10' });
    const u0 = task({ due_date: '2026-12-09' });
    const owner = plan([u1, u0]);
    expect(owner.today.top).toEqual([]);
    expect(owner.days[1].items).toEqual([{ task: u0, kind: 'unassigned' }]);
    expect(owner.days[2].items).toEqual([{ task: u1, kind: 'unassigned' }]);
    const friend = plan([u1, u0], { isOwner: false, meId: 'friend' });
    expect(allIds(friend)).toEqual([]);
  });

  it('plan_unassigned_due_today_in_today', () => {
    const overdue = task({ due_date: '2026-12-03' });
    const dueToday = task({ due_date: '2026-12-07' });
    const dueTomorrow = task({ due_date: '2026-12-08' });
    const board = plan([dueToday, dueTomorrow, overdue]);
    expect(ids(board.today.unassigned)).toEqual([overdue.id, dueToday.id]);
    expect(board.days[0].items).toEqual([{ task: dueTomorrow, kind: 'unassigned' }]);
    expect(ids(board.today.top)).toEqual([]);
    expect(plan([overdue], { isOwner: false, meId: 'friend' }).today.unassigned).toEqual([]);
  });

  it('plan_personal_null_assignee_is_mine', () => {
    const p = task({ project_id: null, assignee_id: null });
    const board = plan([p]);
    expect(ids(board.today.top)).toEqual([p.id]);
  });

  it('plan_tashkent_midnight', () => {
    const now = new Date('2026-12-06T19:30:00Z'); // 00:30 on 7 Dec in Tashkent
    const planned = task({ assignee_id: 'me', do_on: '2026-12-07' });
    const overdue = task({ assignee_id: 'me', due_date: '2026-12-06' });
    const board = plan([planned, overdue], { now });
    expect(isOverdue('2026-12-06', now)).toBe(true);
    expect([...ids(board.today.top), ...ids(board.today.also)].sort()).toEqual([planned.id, overdue.id].sort());
    expect(board.days[0].date).toBe('2026-12-08');
  });

  it('plan_later_and_none', () => {
    const later = task({ assignee_id: 'me', do_on: '2026-12-20' });
    const none = task({ assignee_id: 'me' });
    const lastDay = task({ assignee_id: 'me', do_on: '2026-12-13' });
    const tops = [1, 2, 3].map(() => task({ assignee_id: 'me', money_flag: true }));
    const board = plan([...tops, later, none, lastDay]);
    expect(board.later).toEqual([{ task: later, kind: 'mine' }]);
    expect(board.none).toEqual([{ task: none, kind: 'mine' }]);
    expect(board.days[5].items.map((i) => i.task.id)).toEqual([lastDay.id]);
  });

  it('plan_sorts_inside_a_day_by_due_then_created', () => {
    const noDue = task({ assignee_id: 'me', do_on: '2026-12-09' });
    const late = task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-12' });
    const early = task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-09' });
    const board = plan([noDue, late, early]);
    expect(board.days[1].items.map((i) => i.task.id)).toEqual([early.id, late.id, noDue.id]);
  });

  it('plan_ignores_done_and_foreign_tasks', () => {
    const done = task({ assignee_id: 'me', status: 'done', do_on: '2026-12-09' });
    const theirs = task({ assignee_id: 'friend', created_by: 'someone' });
    expect(allIds(plan([done, theirs]))).toEqual([]);
  });

  it('plan_waiting_for_owner', () => {
    const w = task({ assignee_id: 'friend', created_by: 'me', due_date: '2026-12-09' });
    const board = plan([w]);
    expect(ids(board.today.waiting)).toEqual([w.id]);
    expect(allIds(board)).toEqual([w.id]);
    const flagged = task({ waiting_flag: true, created_by: 'me' });
    const b2 = plan([flagged]);
    expect(ids(b2.today.waiting)).toEqual([flagged.id]);
    expect(b2.days.flatMap((d) => d.items)).toEqual([]);
    expect(b2.none).toEqual([]);
  });

  it('plan_exactly_once', () => {
    const tasks: Task[] = [
      task({ assignee_id: 'me', money_flag: true }),
      task({ assignee_id: 'me', due_date: '2026-12-06' }),
      task({ assignee_id: 'me', do_on: '2026-12-05' }),
      task({ assignee_id: 'me', do_on: '2026-12-08' }),
      task({ assignee_id: 'me', do_on: '2026-12-13' }),
      task({ assignee_id: 'me', do_on: '2026-12-14' }),
      task({ assignee_id: 'me' }),
      task({ assignee_id: 'me', due_date: '2026-12-30' }),
      task({ project_id: null, assignee_id: null }),
      task({ project_id: null, assignee_id: null, do_on: '2026-12-10' }),
      task({ project_id: null, assignee_id: null, do_on: '2026-12-07' }),
      task({ due_date: '2026-12-08' }),
      task({ due_date: '2026-12-07' }),
      task({ due_date: '2026-12-02' }),
      task({ due_date: '2026-12-25' }),
      task({}),
      task({ assignee_id: 'friend', created_by: 'me' }),
      task({ waiting_flag: true }),
      task({ assignee_id: 'me', status: 'done' }),
      task({ assignee_id: 'friend', created_by: 'x' }),
      task({ assignee_id: 'me', do_on: '2026-12-09', due_date: '2026-12-09', waiting_flag: true }),
      task({ assignee_id: 'me', money_flag: true, do_on: '2026-12-11' }),
    ];
    const expected = tasks.filter((t) => t.status !== 'done' && !(t.assignee_id === 'friend' && t.created_by === 'x'));
    const got = allIds(plan(tasks));
    expect(new Set(got).size).toBe(got.length);
    expect([...got].sort()).toEqual(ids(expected).sort());
  });

  it('plan_friend_view', () => {
    const a = task({ assignee_id: 'friend', created_by: 'me', due_date: '2026-12-09' });
    const b = task({ assignee_id: 'friend', created_by: 'me', due_date: '2026-12-05' });
    const c = task({ assignee_id: 'friend', created_by: 'me', do_on: '2026-12-06' });
    const d = task({ assignee_id: 'friend', created_by: 'me', do_on: '2026-12-20' });
    const unassigned = task({});
    const board = plan([a, b, c, d, unassigned], { isOwner: false, meId: 'friend' });
    expect(board.today.top).toEqual([]);
    expect(board.today.waiting).toEqual([]);
    expect(ids(board.today.also)).toEqual(ids(friendOrder([b, c])));
    expect(board.days[1].items.map((i) => i.task.id)).toEqual([a.id]);
    expect(board.later.map((i) => i.task.id)).toEqual([d.id]);
    expect(allIds(board)).not.toContain(unassigned.id);
  });
});
