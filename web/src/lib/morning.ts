// The morning summary a person gets in Telegram (docs/morning-summary.md). Pure: no React, no network.
// Placement is the Today board's own (planBoard, lib/plan.ts), so the summary says what the person's
// Today screen says. Input is what hq_morning_board() returned for that person under their own RLS.
// Bundled into the Edge Function morning-summary (tools/build-morning.mjs); keep it free of browser APIs.
import { tashkentDay } from '../../../shared/rank';
import type { Language, Stage, Task, Uuid } from '../../../shared/types';
import { effectiveDay, planBoard } from './plan';
import { waitingOnOthers } from './today';

/** hq_morning_board() as JSON (migration 012). Tasks carry no notes. */
export interface MorningBoard {
  me: { id: Uuid; name: string; language: Language; is_owner: boolean };
  tasks: Omit<Task, 'notes'>[];
  projects: { id: Uuid; name: string; stage: Stage | null }[];
  people: { id: Uuid; name: string }[];
}

export interface MorningSummary {
  text: string;
  /** Open tasks the summary lists (0 = an "all clear" message). */
  count: number;
}

const MAX_PER_SECTION = 7;
const UPCOMING_DAYS = 3;
const MAX_TITLE = 120;
/** Telegram's limit for one message is 4096 characters. */
const MAX_TEXT = 4000;

const WORDS = {
  en: {
    hello: (name: string) => `Good morning, ${name}!`,
    test: 'Test message',
    today: 'Today',
    overdue: 'Overdue',
    waiting: 'Waiting on others',
    upcoming: 'Next days',
    doing: 'In progress',
    undated: (n: number) => (n === 1 ? '1 more open task has no date.' : `${n} more open tasks have no date.`),
    clear: 'Nothing due today and nothing overdue.',
    more: (n: number) => `+${n} more`,
    late: (n: number) => (n === 1 ? '1 day late' : `${n} days late`),
    off: 'Turn this off: HQ → Settings → Morning summary.',
  },
  ru: {
    hello: (name: string) => `Доброе утро, ${name}!`,
    test: 'Тестовое сообщение',
    today: 'Сегодня',
    overdue: 'Просрочено',
    waiting: 'Ждёте от других',
    upcoming: 'Ближайшие дни',
    doing: 'В работе',
    undated: (n: number) => `Ещё без срока: ${n}.`,
    clear: 'На сегодня ничего нет, просроченного тоже.',
    more: (n: number) => `ещё ${n}`,
    late: (n: number) => `опоздание ${n} дн.`,
    off: 'Отключить: HQ → Настройки → Утренняя сводка.',
  },
} as const;

const dayNum = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000);

function fmt(lang: Language, date: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-GB', { ...opts, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function title(t: Pick<Task, 'title'>): string {
  const s = t.title.replace(/\s+/g, ' ').trim();
  return s.length > MAX_TITLE ? `${s.slice(0, MAX_TITLE - 1)}…` : s;
}

/** Builds the summary text for `board` at `now` (Asia/Tashkent dates). */
export function buildMorningSummary(board: MorningBoard, now: Date, opts: { test?: boolean } = {}): MorningSummary {
  const lang: Language = board.me.language === 'en' ? 'en' : 'ru';
  const w = WORDS[lang];
  const today = tashkentDay(now);
  const meId = board.me.id;
  const tasks: Task[] = board.tasks.map((t) => ({ ...t, notes: null, do_on: t.do_on ?? null }));
  const projects = new Map(board.projects.map((p) => [p.id, p]));
  const names = new Map(board.people.map((p) => [p.id, p.name]));

  const plan = planBoard({
    tasks,
    meId,
    isOwner: board.me.is_owner,
    stageOf: (id) => (id ? (projects.get(id)?.stage ?? null) : null),
    now,
  });

  const dueToday = [...plan.today.top, ...plan.today.also];
  const isOverdue = (t: Task) => t.due_date !== null && t.due_date < today && (effectiveDay(t) ?? today) <= today;
  const overdue = dueToday.filter(isOverdue).sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1));
  const todayList = dueToday.filter((t) => !isOverdue(t));
  // The web board shows "waiting on others" to the owner only; the summary shows it to everyone who
  // handed tasks out (the rows are the person's own, from hq_morning_board).
  const waiting = waitingOnOthers(tasks, meId);
  const upcoming = plan.days.slice(0, UPCOMING_DAYS).map((d) => ({
    date: d.date,
    tasks: d.items.filter((i) => i.kind === 'mine').map((i) => i.task),
  }));

  // Beyond the dated lists: what is in progress, then how many open tasks have no date at all.
  const listed = new Set([...todayList, ...overdue, ...waiting, ...upcoming.flatMap((d) => d.tasks)].map((t) => t.id));
  const mineElsewhere = [...plan.none, ...plan.later, ...plan.days.slice(UPCOMING_DAYS).flatMap((d) => d.items)]
    .filter((i) => i.kind === 'mine' && !listed.has(i.task.id))
    .map((i) => i.task);
  const doing = mineElsewhere.filter((t) => t.status === 'doing');
  const undated = plan.none.filter((i) => i.kind === 'mine' && !listed.has(i.task.id) && i.task.status !== 'doing').length;

  const where = (t: Task) => (t.project_id ? projects.get(t.project_id)?.name : null);
  const line = (t: Task, extra: (string | null | undefined)[] = []) => {
    const bits = [where(t), ...extra].filter((x): x is string => !!x);
    return `• ${title(t)}${bits.length ? ` — ${bits.join(' · ')}` : ''}`;
  };
  const time = (t: Task) => (t.due_date === today && t.due_time ? t.due_time.slice(0, 5) : null);
  const list = (items: Task[], render: (t: Task) => string) => {
    const shown = items.slice(0, MAX_PER_SECTION).map(render);
    if (items.length > MAX_PER_SECTION) shown.push(`  ${w.more(items.length - MAX_PER_SECTION)}`);
    return shown;
  };

  const out: string[] = [];
  if (opts.test) out.push(`🧪 ${w.test}`);
  out.push(`☀️ ${w.hello(board.me.name)}`, cap(fmt(lang, today, { weekday: 'long', day: 'numeric', month: 'long' })));

  if (todayList.length) out.push('', `📌 ${w.today} (${todayList.length})`, ...list(todayList, (t) => line(t, [time(t)])));
  if (overdue.length) {
    out.push('', `⚠️ ${w.overdue} (${overdue.length})`, ...list(overdue, (t) => line(t, [w.late(dayNum(today) - dayNum(t.due_date!))])));
  }
  if (!todayList.length && !overdue.length) out.push('', `✅ ${w.clear}`);
  if (waiting.length) {
    out.push('', `⏳ ${w.waiting} (${waiting.length})`, ...list(waiting, (t) => line(t, [t.assignee_id ? names.get(t.assignee_id) : null])));
  }
  const next = upcoming.filter((d) => d.tasks.length);
  if (next.length) {
    out.push('', `🗓 ${w.upcoming}`);
    for (const d of next) {
      out.push(cap(fmt(lang, d.date, { weekday: 'short', day: 'numeric', month: 'short' })), ...list(d.tasks, (t) => line(t)));
    }
  }
  if (doing.length) out.push('', `🔄 ${w.doing} (${doing.length})`, ...list(doing, (t) => line(t)));
  if (undated) out.push('', `📥 ${w.undated(undated)}`);
  out.push('', w.off);

  let text = out.join('\n');
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT - 1)}…`;
  return { text, count: listed.size + doing.length };
}
