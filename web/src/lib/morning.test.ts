import { describe, expect, it } from 'vitest';
import type { Task } from '../../../shared/types';
import { buildMorningSummary, escapeHtml, type MorningBoard } from './morning';

let n = 0;
const task = (extra: Partial<Task> = {}): Omit<Task, 'notes'> => {
  const { notes: _drop, ...t } = {
    id: `t${++n}`,
    project_id: 'p1',
    title: `Task ${n}`,
    notes: null,
    area: 'other',
    status: 'todo',
    assignee_id: 'me',
    visibility: 'task',
    due_date: null,
    money_flag: false,
    waiting_flag: false,
    position: n,
    created_by: 'boss',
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
  } as Task;
  return t;
};

/** Every tag in the text is one of <b> <i> and they are balanced, in order. */
function tagsAreBalanced(html: string): boolean {
  const stack: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-z]+)>/g)) {
    if (!['b', 'i'].includes(m[2])) return false;
    if (m[1] === '') stack.push(m[2]);
    else if (stack.pop() !== m[2]) return false;
  }
  return stack.length === 0;
}
/** No raw < or > or a bare & outside the tags we write. */
function noStrayMarkup(html: string): boolean {
  const text = html.replace(/<\/?[bi]>/g, '');
  return !/[<>]/.test(text) && !/&(?!amp;|lt;|gt;)/.test(text);
}

// Thursday 24 Dec 2026, 09:00 in Tashkent (UTC+5)
const NOW = new Date('2026-12-24T04:00:00Z');

const board = (tasks: Omit<Task, 'notes'>[], me: Partial<MorningBoard['me']> = {}): MorningBoard => ({
  me: { id: 'me', name: 'Islam', language: 'ru', is_owner: false, ...me },
  tasks,
  projects: [
    { id: 'p1', name: 'Kadr', stage: 'building' },
    { id: 'p2', name: 'Paying one', stage: 'paying' },
  ],
  people: [{ id: 'f1', name: 'Friend One' }],
});

describe('buildMorningSummary', () => {
  it('lists_today_overdue_waiting_and_next_days_for_a_friend', () => {
    const s = buildMorningSummary(
      board(
        [
          task({ title: 'Call the client', due_date: '2026-12-24', due_time: '14:30:00' }),
          task({ title: 'Send the deck', due_date: '2026-12-21' }),
          task({ title: 'Design review', assignee_id: 'f1', created_by: 'me', due_date: '2026-12-26' }),
          task({ title: 'Plan sprint', due_date: '2026-12-25' }),
          task({ title: 'Someday', due_date: null }),
        ],
        { language: 'en' },
      ),
      NOW,
    );
    expect(s.text.startsWith('☀️ <b>Thursday, 24 Dec</b>\n')).toBe(true);
    expect(s.text).toContain('🎯 <b>Today</b>\n1. <b>Call the client</b> — <i>🟡 today 14:30</i> · Kadr');
    expect(s.text).toContain('📌 <b>Also due / overdue</b>\n• <b>Send the deck</b> — <i>🔴 overdue since 21 Dec</i> · Kadr');
    expect(s.text).toContain('⏳ <b>Waiting on</b>\n• Friend One: Design review');
    expect(s.text).toContain('📅 <b>Next days</b>\n• <i>Fri, 25 Dec</i>: Plan sprint');
    // An undated task is only counted (one small italic line), and the handed-out task is not "mine".
    expect(s.text).not.toContain('Someday');
    expect(s.text).toContain('\n<i>1 more open task has no date</i>');
    expect(s.text.match(/Design review/g)).toHaveLength(1);
    expect(s.text).toContain('<i>Turn this off: HQ → Settings → Morning summary.</i>');
    expect(s.count).toBe(4);
    expect(tagsAreBalanced(s.text)).toBe(true);
  });

  it('has_a_blank_line_between_sections_and_leaves_empty_sections_out', () => {
    const s = buildMorningSummary(board([task({ title: 'Only one', due_date: '2026-12-24' })], { language: 'en' }), NOW);
    expect(s.text).toContain('Kadr\n\n<i>Turn this off');
    expect(s.text).not.toMatch(/Also due|Waiting on|Next days|In progress/);
    expect(s.text).not.toMatch(/\n\n\n/);
  });

  it('shows_the_three_date_states', () => {
    const s = buildMorningSummary(
      board(
        [
          task({ title: 'A', due_date: '2026-12-24' }),
          task({ title: 'B', due_date: '2026-12-30', do_on: '2026-12-24' }),
          task({ title: 'C', due_date: null, do_on: '2026-12-24' }),
          task({ title: 'D', due_date: '2026-12-21' }),
        ],
        { language: 'en' },
      ),
      NOW,
    );
    expect(s.text).toContain('<i>🟡 today</i>');
    expect(s.text).toContain('<i>⚪ due 30 Dec</i>');
    expect(s.text).toContain('<i>⚪ no date</i>');
    expect(s.text).toContain('<i>🔴 overdue since 21 Dec</i>');
  });

  it('speaks_russian_for_a_russian_profile', () => {
    const s = buildMorningSummary(
      board([task({ title: 'Позвонить', due_date: '2026-12-24' }), task({ title: 'Счёт', due_date: '2026-12-21' })]),
      NOW,
    );
    expect(s.text).toMatch(/^☀️ <b>Четверг, 24 дек\.?<\/b>/);
    expect(s.text).toContain('🎯 <b>Сегодня</b>\n1. <b>Позвонить</b> — <i>🟡 сегодня</i> · Kadr');
    expect(s.text).toContain('📌 <b>Ещё на сегодня / просрочено</b>');
    expect(s.text).toMatch(/<i>🔴 просрочено с 21 дек\.?<\/i>/);
    expect(s.text).toContain('<i>Отключить: HQ → Настройки → Утренняя сводка.</i>');
  });

  it('uses_the_persons_own_plan_day', () => {
    // Planned for tomorrow: not today, it shows under the next days. Planned for today: today.
    const s = buildMorningSummary(
      board(
        [
          task({ title: 'Moved to tomorrow', due_date: '2026-12-24', do_on: '2026-12-25' }),
          task({ title: 'Pulled to today', due_date: '2026-12-30', do_on: '2026-12-24' }),
        ],
        { language: 'en' },
      ),
      NOW,
    );
    expect(s.text).toContain('🎯 <b>Today</b>\n1. <b>Pulled to today</b>');
    expect(s.text).toMatch(/📅 <b>Next days<\/b>\n• <i>Fri, 25 Dec<\/i>: Moved to tomorrow/);
  });

  it('says_all_clear_when_nothing_is_due', () => {
    const s = buildMorningSummary(board([task({ title: 'Later', due_date: '2027-02-01' })], { language: 'en' }), NOW);
    expect(s.text).toContain('✅ Nothing due today and nothing overdue.');
    expect(s.text).not.toContain('Later');
    expect(s.count).toBe(0);
  });

  it('lists_tasks_in_progress_and_counts_undated_ones', () => {
    const s = buildMorningSummary(
      board(
        [
          task({ title: 'Building the bot', status: 'doing' }),
          task({ title: 'Idea one' }),
          task({ title: 'Idea two' }),
          task({ title: 'Due later, doing', status: 'doing', due_date: '2027-03-01' }),
        ],
        { language: 'en' },
      ),
      NOW,
    );
    expect(s.text).toContain('✅ Nothing due today and nothing overdue.');
    expect(s.text).toContain('🔄 <b>In progress</b>\n• <b>Building the bot</b> · Kadr\n• <b>Due later, doing</b> · Kadr');
    expect(s.text).toContain('<i>2 more open tasks have no date</i>');
    expect(s.text).not.toContain('Idea one');
    expect(s.count).toBe(2);
  });

  it('groups_waiting_tasks_by_person', () => {
    const s = buildMorningSummary(
      board(
        [
          task({ title: 'One', assignee_id: 'f1', created_by: 'me' }),
          task({ title: 'Two', assignee_id: 'f1', created_by: 'me' }),
        ],
        { language: 'en' },
      ),
      NOW,
    );
    expect(s.text).toContain('⏳ <b>Waiting on</b>\n• Friend One: One, Two');
  });

  it('marks_a_test_send_and_caps_long_sections_at_seven_lines', () => {
    const many = Array.from({ length: 10 }, (_, i) => task({ title: `Item ${i}`, due_date: '2026-12-24' }));
    const s = buildMorningSummary(board(many, { language: 'en' }), NOW, { test: true });
    expect(s.text.startsWith('🧪 <i>Test message</i>\n')).toBe(true);
    expect(s.text.match(/^\d+\. <b>Item/gm)).toHaveLength(7);
    expect(s.text).toContain('<i>+3 more</i>');
  });

  it('ranks_the_owner_top_tasks_like_the_today_board', () => {
    const s = buildMorningSummary(
      board(
        [
          task({ title: 'Plain', due_date: '2026-12-24' }),
          task({ title: 'Money', project_id: 'p2', due_date: '2026-12-24' }),
        ],
        { language: 'en', is_owner: true },
      ),
      NOW,
    );
    expect(s.text).toContain('🎯 <b>Today</b>\n1. <b>Money</b> — <i>🟡 today</i> · Paying one\n2. <b>Plain</b>');
  });

  it('never_prints_task_notes_and_keeps_titles_short', () => {
    const long = 'x'.repeat(300);
    const t = { ...task({ title: long, due_date: '2026-12-24' }), notes: 'private note' } as Omit<Task, 'notes'>;
    const s = buildMorningSummary(board([t]), NOW);
    expect(s.text).not.toContain('private note');
    expect(s.text).toContain(`<b>${'x'.repeat(119)}…</b>`);
  });

  it('escapes_ampersands_and_angle_brackets_in_every_name', () => {
    const b = board(
      [
        task({ title: 'Fix <b>bold</b> & "quotes" > 1', project_id: 'p3', due_date: '2026-12-24' }),
        task({ title: 'Send <script>', project_id: 'p3', due_date: '2026-12-21' }),
        task({ title: 'Ask R&D <now>', assignee_id: 'f2', created_by: 'me' }),
        task({ title: 'Doing <i>x</i>', status: 'doing', project_id: 'p3' }),
        task({ title: 'Next <day> & more', due_date: '2026-12-25' }),
      ],
      { language: 'en' },
    );
    b.projects.push({ id: 'p3', name: 'R&D <Lab>', stage: 'building' });
    b.people.push({ id: 'f2', name: 'Tom & <Jerry>' });
    const s = buildMorningSummary(b, NOW);
    expect(noStrayMarkup(s.text)).toBe(true);
    expect(tagsAreBalanced(s.text)).toBe(true);
    expect(s.text).toContain('<b>Fix &lt;b&gt;bold&lt;/b&gt; &amp; "quotes" &gt; 1</b>');
    expect(s.text).toContain('R&amp;D &lt;Lab&gt;');
    expect(s.text).toContain('Tom &amp; &lt;Jerry&gt;: Ask R&amp;D &lt;now&gt;');
    expect(s.text).toContain('Next &lt;day&gt; &amp; more');
    expect(s.text).not.toContain('<script>');
    // The plain version has the names as they are, no entities and no tags.
    expect(s.plain).toContain('Fix <b>bold</b> & "quotes" > 1');
    expect(s.plain).not.toMatch(/&amp;|&lt;|&gt;/);
    expect(s.plain).toContain('☀️ Thursday, 24 Dec\n\n🎯 Today');
  });

  it('escapes_a_title_that_is_cut_without_splitting_an_entity', () => {
    // 119 chars then an ampersand at the cut: the cut happens before escaping, so no half entity.
    const t = task({ title: `${'x'.repeat(118)}&&&&`, due_date: '2026-12-24' });
    const s = buildMorningSummary(board([t], { language: 'en' }), NOW);
    expect(noStrayMarkup(s.text)).toBe(true);
    expect(s.text).toContain(`${'x'.repeat(118)}&amp;…</b>`);
  });

  it('plain_text_has_no_tags_and_the_same_lines', () => {
    const s = buildMorningSummary(board([task({ title: 'Call', due_date: '2026-12-24' })], { language: 'en' }), NOW);
    expect(s.plain).not.toMatch(/<\/?[bi]>/);
    expect(s.plain).toContain('☀️ Thursday, 24 Dec');
    expect(s.plain).toContain('🎯 Today\n1. Call — 🟡 today · Kadr');
  });

  it('stays_under_the_telegram_limit_with_tags_and_cuts_only_between_lines', () => {
    const long = (n: number) => `${String.fromCharCode(65 + (n % 26))}${'y'.repeat(115)}&<>`;
    const mk = (n: number, extra: Partial<Task>) => task({ title: long(n), ...extra });
    const tasks = [
      ...Array.from({ length: 12 }, (_, i) => mk(i, { due_date: '2026-12-24' })),
      ...Array.from({ length: 12 }, (_, i) => mk(i + 20, { due_date: '2026-12-20' })),
      ...Array.from({ length: 9 }, (_, i) => mk(i + 40, { assignee_id: i % 2 ? 'f1' : 'f2', created_by: 'me' })),
      ...Array.from({ length: 9 }, (_, i) => mk(i + 60, { status: 'doing' })),
      ...Array.from({ length: 9 }, (_, i) => mk(i + 80, { due_date: '2026-12-25' })),
    ];
    const b = board(tasks, { language: 'en' });
    b.people.push({ id: 'f2', name: 'Second Friend' });
    for (const text of [buildMorningSummary(b, NOW).text, buildMorningSummary(b, NOW).plain]) {
      expect(text.length).toBeLessThanOrEqual(4000);
      // Every line is whole: the footer survives and the cut left a "+N more" note, not half a line.
      expect(text.endsWith('Morning summary.</i>') || text.endsWith('Morning summary.')).toBe(true);
      expect(text).toMatch(/\+\d+ more/);
    }
    const html = buildMorningSummary(b, NOW).text;
    expect(tagsAreBalanced(html)).toBe(true);
    expect(noStrayMarkup(html)).toBe(true);
    for (const line of html.split('\n')) expect(tagsAreBalanced(line)).toBe(true);
  });
});

describe('escapeHtml', () => {
  it('escapes_only_ampersand_and_angle_brackets', () => {
    expect(escapeHtml(`a & b < c > d "e" 'f'`)).toBe(`a &amp; b &lt; c &gt; d "e" 'f'`);
    expect(escapeHtml('&lt;')).toBe('&amp;lt;');
  });
});
