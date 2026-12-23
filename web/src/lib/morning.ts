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
  /** Telegram HTML (parse_mode HTML): <b> and <i> only, every name escaped, cut only between lines. */
  text: string;
  /** The same message with no markup at all: what is sent if Telegram refuses the HTML. */
  plain: string;
  /** Open tasks the summary lists (0 = an "all clear" message). */
  count: number;
}

const MAX_PER_SECTION = 7;
const UPCOMING_DAYS = 3;
const TITLES_PER_DAY = 3;
const MAX_TITLE = 120;
/** Telegram's limit for one message is 4096 characters; the HTML tags count, so stay well under. */
const MAX_TEXT = 4000;

const WORDS = {
  en: {
    test: 'Test message',
    today: 'Today',
    also: 'Also due / overdue',
    doing: 'In progress',
    waiting: 'Waiting on',
    upcoming: 'Next days',
    dueToday: 'today',
    noDate: 'no date',
    dueOn: (d: string) => `due ${d}`,
    since: (d: string) => `overdue since ${d}`,
    undated: (n: number) => (n === 1 ? '1 more open task has no date' : `${n} more open tasks have no date`),
    clear: 'Nothing due today and nothing overdue.',
    more: (n: number) => `+${n} more`,
    off: 'Turn this off: HQ → Settings → Morning summary.',
  },
  ru: {
    test: 'Тестовое сообщение',
    today: 'Сегодня',
    also: 'Ещё на сегодня / просрочено',
    doing: 'В работе',
    waiting: 'Ждёте от',
    upcoming: 'Ближайшие дни',
    dueToday: 'сегодня',
    noDate: 'без срока',
    dueOn: (d: string) => `срок ${d}`,
    since: (d: string) => `просрочено с ${d}`,
    undated: (n: number) => `Ещё без срока: ${n}`,
    clear: 'На сегодня ничего нет, просроченного тоже.',
    more: (n: number) => `ещё ${n}`,
    off: 'Отключить: HQ → Настройки → Утренняя сводка.',
  },
} as const;

function fmt(lang: Language, date: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(lang === 'ru' ? 'ru-RU' : 'en-GB', { ...opts, timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Thursday, 24 Dec" / "Четверг, 24 дек." */
const longDay = (lang: Language, d: string) => `${cap(fmt(lang, d, { weekday: 'long' }))}, ${fmt(lang, d, { day: 'numeric', month: 'short' })}`;
const shortDay = (lang: Language, d: string) => `${cap(fmt(lang, d, { weekday: 'short' }))}, ${fmt(lang, d, { day: 'numeric', month: 'short' })}`;
const dayMonth = (lang: Language, d: string) => fmt(lang, d, { day: 'numeric', month: 'short' });

/** The one place a name goes into Telegram HTML: &, < and > become entities. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** One-line title, cut BEFORE escaping so an entity is never split. */
function title(t: Pick<Task, 'title'>): string {
  const s = t.title.replace(/\s+/g, ' ').trim();
  return s.length > MAX_TITLE ? `${s.slice(0, MAX_TITLE - 1)}…` : s;
}

type Mode = 'html' | 'plain';

interface Section {
  head: string;
  /** Whole lines, each with balanced tags: a section is only ever shortened by dropping whole lines. */
  items: string[];
  hidden: number;
}

/** Joins the sections into the message; while it is too long, whole lines are dropped from the end. */
function assemble(top: string[], sections: Section[], footer: string[], italic: (s: string) => string, more: (n: number) => string): string {
  const live = sections.map((s) => ({ ...s, items: [...s.items] }));
  const render = () =>
    [
      ...top,
      ...live
        .filter((s) => s.items.length)
        .flatMap((s) => ['', s.head, ...s.items, ...(s.hidden ? [italic(more(s.hidden))] : [])]),
      ...footer,
    ].join('\n');
  let text = render();
  while (text.length > MAX_TEXT) {
    const last = [...live].reverse().find((s) => s.items.length);
    if (!last) break;
    last.items.pop();
    last.hidden += 1;
    text = render();
  }
  return text;
}

/** Builds the summary for `board` at `now` (Asia/Tashkent dates), as Telegram HTML and as plain text. */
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
  // The owner's ranked top picks are "Today"; everyone else's Today is what is due or planned today.
  // The rest (more of today for the owner, the overdue ones for everyone) is "Also due / overdue".
  const focus = plan.today.top.length ? plan.today.top : dueToday.filter((t) => !isOverdue(t));
  const focusIds = new Set(focus.map((t) => t.id));
  const also = dueToday
    .filter((t) => !focusIds.has(t.id))
    .sort((a, b) => (isOverdue(a) === isOverdue(b) ? 0 : isOverdue(a) ? -1 : 1) || ((a.due_date ?? '9') < (b.due_date ?? '9') ? -1 : 1));
  // The web board shows "waiting on others" to the owner only; the summary shows it to everyone who
  // handed tasks out (the rows are the person's own, from hq_morning_board).
  const waiting = waitingOnOthers(tasks, meId);
  const upcoming = plan.days
    .slice(0, UPCOMING_DAYS)
    .map((d) => ({ date: d.date, tasks: d.items.filter((i) => i.kind === 'mine').map((i) => i.task) }))
    .filter((d) => d.tasks.length);

  // Beyond the dated lists: what is in progress, then how many open tasks have no date at all.
  const listed = new Set([...focus, ...also, ...waiting, ...upcoming.flatMap((d) => d.tasks)].map((t) => t.id));
  const mineElsewhere = [...plan.none, ...plan.later, ...plan.days.slice(UPCOMING_DAYS).flatMap((d) => d.items)]
    .filter((i) => i.kind === 'mine' && !listed.has(i.task.id))
    .map((i) => i.task);
  const doing = mineElsewhere.filter((t) => t.status === 'doing');
  const undated = plan.none.filter((i) => i.kind === 'mine' && !listed.has(i.task.id) && i.task.status !== 'doing').length;

  const build = (mode: Mode): string => {
    const html = mode === 'html';
    const e = (s: string) => (html ? escapeHtml(s) : s);
    const b = (s: string) => (html ? `<b>${escapeHtml(s)}</b>` : s);
    const i = (s: string) => (html ? `<i>${escapeHtml(s)}</i>` : s);
    const italicRaw = (s: string) => (html ? `<i>${s}</i>` : s);

    const state = (t: Task): string => {
      if (isOverdue(t)) return `🔴 ${w.since(dayMonth(lang, t.due_date!))}`;
      if (t.due_date === today) return `🟡 ${w.dueToday}${t.due_time ? ` ${t.due_time.slice(0, 5)}` : ''}`;
      if (t.due_date) return `⚪ ${w.dueOn(dayMonth(lang, t.due_date))}`;
      return `⚪ ${w.noDate}`;
    };
    const project = (t: Task) => {
      const name = t.project_id ? projects.get(t.project_id)?.name : null;
      return name ? ` · ${e(name)}` : '';
    };
    const capped = (items: string[]): { items: string[]; hidden: number } => ({
      items: items.slice(0, MAX_PER_SECTION),
      hidden: Math.max(0, items.length - MAX_PER_SECTION),
    });
    const section = (head: string, lines: string[]): Section => ({ head, ...capped(lines) });

    const sections: Section[] = [];
    if (focus.length) {
      sections.push(section(`🎯 ${b(w.today)}`, focus.map((t, n) => `${n + 1}. ${b(title(t))} — ${i(state(t))}${project(t)}`)));
    }
    if (also.length) {
      sections.push(section(`📌 ${b(w.also)}`, also.map((t) => `• ${b(title(t))} — ${i(state(t))}${project(t)}`)));
    }
    if (doing.length) sections.push(section(`🔄 ${b(w.doing)}`, doing.map((t) => `• ${b(title(t))}${project(t)}`)));
    if (waiting.length) {
      const byPerson = new Map<string, string[]>();
      for (const t of waiting) {
        const who = (t.assignee_id ? names.get(t.assignee_id) : null) ?? '';
        byPerson.set(who, [...(byPerson.get(who) ?? []), title(t)]);
      }
      sections.push(
        section(
          `⏳ ${b(w.waiting)}`,
          [...byPerson].map(([who, list]) => `• ${who ? `${e(who)}: ` : ''}${e(list.join(', '))}`),
        ),
      );
    }
    if (upcoming.length) {
      sections.push(
        section(
          `📅 ${b(w.upcoming)}`,
          upcoming.map((d) => {
            const shown = d.tasks.slice(0, TITLES_PER_DAY).map(title).join(', ');
            const rest = d.tasks.length > TITLES_PER_DAY ? ` ${w.more(d.tasks.length - TITLES_PER_DAY)}` : '';
            return `• ${i(shortDay(lang, d.date))}: ${e(shown + rest)}`;
          }),
        ),
      );
    }

    const top: string[] = [];
    if (opts.test) top.push(`🧪 ${i(w.test)}`, '');
    top.push(`☀️ ${b(longDay(lang, today))}`);
    const footer: string[] = [];
    if (!focus.length && !also.length) top.push('', `✅ ${e(w.clear)}`);
    if (undated) footer.push('', i(w.undated(undated)));
    footer.push('', i(w.off));
    return assemble(top, sections, footer, italicRaw, (n) => (html ? escapeHtml(w.more(n)) : w.more(n)));
  };

  return { text: build('html'), plain: build('plain'), count: listed.size + doing.length };
}
