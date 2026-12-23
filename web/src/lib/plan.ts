// Pure placement rules behind the Today "board of days" (v2). No React, no network.
// Ranking is shared/rank.ts; waiting/friend ordering is today.ts. This file only decides which
// list every open task lands in, exactly once.
import { rankToday, tashkentDay, timeSortKey, type RankTask } from '../../../shared/rank';
import type { DateString, Stage, Task, Uuid } from '../../../shared/types';
import { friendOrder, waitingOnOthers } from './today';

export type BoardKind = 'mine' | 'unassigned';
export interface BoardItem {
  task: Task;
  kind: BoardKind;
}
export interface PlanBoard {
  /** top, waiting and unassigned are empty for non-owners. */
  today: { top: Task[]; also: Task[]; waiting: Task[]; unassigned: Task[] };
  /** Tomorrow .. today+6 (Asia/Tashkent), always 6 entries. */
  days: { date: DateString; items: BoardItem[] }[];
  /** effectiveDay beyond today+6. */
  later: BoardItem[];
  /** No effective day. */
  none: BoardItem[];
}
export interface PlanInput {
  tasks: readonly Task[];
  meId: Uuid;
  isOwner: boolean;
  stageOf: (projectId: Uuid | null) => Stage | null;
  now: Date;
}

const DAY_COUNT = 6;
const TOP_COUNT = 3;

/** The day a task is planned for: do_on, else its due date. */
export function effectiveDay(t: Task): DateString | null {
  return t.do_on ?? t.due_date;
}

/** `day` (YYYY-MM-DD) plus `n` calendar days, as UTC date math (no local-time or DST effects). */
function addDays(day: DateString, n: number): DateString {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

const byCreated = (a: Task, b: Task) => Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : 1);

/** due_date ascending (nulls last), then due_time (timed first), then created_at ascending. */
function byDueThenCreated(a: BoardItem, b: BoardItem): number {
  const x = a.task.due_date;
  const y = b.task.due_date;
  if (x !== y) {
    if (!x) return 1;
    if (!y) return -1;
    return x < y ? -1 : 1;
  }
  const tx = timeSortKey(a.task.due_time);
  const ty = timeSortKey(b.task.due_time);
  if (tx !== ty) return tx < ty ? -1 : 1;
  return byCreated(a.task, b.task);
}

export function planBoard({ tasks, meId, isOwner, stageOf, now }: PlanInput): PlanBoard {
  const today = tashkentDay(now);
  const lastDay = addDays(today, DAY_COUNT);
  const days = Array.from({ length: DAY_COUNT }, (_, i) => ({ date: addDays(today, i + 1), items: [] as BoardItem[] }));
  const later: BoardItem[] = [];
  const none: BoardItem[] = [];

  const open = tasks.filter((t) => t.status !== 'done');
  const waiting = isOwner ? waitingOnOthers(tasks, meId) : [];
  const waitingIds = new Set(waiting.map((t) => t.id));

  const isMine = (t: Task) => t.assignee_id === meId || (isOwner && t.project_id === null && t.assignee_id === null);
  const mine = open.filter((t) => isMine(t) && !waitingIds.has(t.id));
  const unassigned = isOwner
    ? open.filter((t) => t.project_id !== null && t.assignee_id === null && !waitingIds.has(t.id))
    : [];

  let top: Task[] = [];
  let also: Task[] = [];
  let rest: Task[] = mine;
  if (isOwner) {
    // A task planned for a later day is not eligible for today's ranking. A task that is merely
    // due later (no do_on) is, so the ranking may still pick it for the top 3.
    const eligible = mine.filter((t) => !(t.do_on && t.do_on > today));
    const byId = new Map(eligible.map((t) => [t.id, t]));
    const ranked: RankTask[] = eligible.map((t) => ({ ...t, project_stage: stageOf(t.project_id) }));
    const order = rankToday(ranked, now, Infinity).map((r) => byId.get(r.id)!);
    top = order.slice(0, TOP_COUNT);
    also = order.slice(TOP_COUNT).filter((t) => {
      const d = effectiveDay(t);
      return d !== null && d <= today;
    });
    const placed = new Set([...top, ...also].map((t) => t.id));
    rest = mine.filter((t) => !placed.has(t.id));
  } else {
    const due = (t: Task) => {
      const d = effectiveDay(t);
      return d !== null && d <= today;
    };
    also = friendOrder(mine.filter(due));
    rest = mine.filter((t) => !due(t));
  }

  const place = (item: BoardItem) => {
    const d = effectiveDay(item.task);
    if (d === null) none.push(item);
    else if (d > lastDay) later.push(item);
    else days[days.findIndex((x) => x.date === d)].items.push(item);
  };
  rest.forEach((task) => place({ task, kind: 'mine' }));
  const todayUnassigned: BoardItem[] = [];
  unassigned.forEach((task) => {
    const d = effectiveDay(task);
    if (d !== null && d <= today) todayUnassigned.push({ task, kind: 'unassigned' });
    else place({ task, kind: 'unassigned' });
  });
  todayUnassigned.sort(byDueThenCreated);

  days.forEach((d) => d.items.sort(byDueThenCreated));
  later.sort(byDueThenCreated);
  none.sort(byDueThenCreated);
  return { today: { top, also, waiting, unassigned: todayUnassigned.map((i) => i.task) }, days, later, none };
}
