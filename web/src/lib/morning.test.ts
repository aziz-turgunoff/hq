import { describe, expect, it } from 'vitest';
import type { Task } from '../../../shared/types';
import { buildMorningSummary, type MorningBoard } from './morning';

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
      board([
        task({ title: 'Call the client', due_date: '2026-12-24', due_time: '14:30:00' }),
        task({ title: 'Send the deck', due_date: '2026-12-21' }),
        task({ title: 'Design review', assignee_id: 'f1', created_by: 'me', due_date: '2026-12-26' }),
        task({ title: 'Plan sprint', due_date: '2026-12-25' }),
        task({ title: 'Someday', due_date: null }),
      ]),
      NOW,
    );
    expect(s.text).toContain('Доброе утро, Islam!');
    expect(s.text).toContain('Четверг, 24 декабря');
    expect(s.text).toContain('📌 Сегодня (1)\n• Call the client — Kadr · 14:30');
    expect(s.text).toContain('⚠️ Просрочено (1)\n• Send the deck — Kadr · опоздание 3 дн.');
    expect(s.text).toContain('⏳ Ждёте от других (1)\n• Design review — Kadr · Friend One');
    expect(s.text).toContain('🗓 Ближайшие дни');
    expect(s.text).toContain('• Plan sprint — Kadr');
    // An undated task is only counted, and the handed-out task is not "mine".
    expect(s.text).not.toContain('Someday');
    expect(s.text).toContain('📥 Ещё без срока: 1.');
    expect(s.text.match(/Design review/g)).toHaveLength(1);
    expect(s.text).toContain('Отключить: HQ → Настройки → Утренняя сводка.');
    expect(s.count).toBe(4);
  });

  it('uses_the_persons_own_plan_day', () => {
    // Planned for tomorrow: not today, it shows under the next days. Planned for today: today.
    const s = buildMorningSummary(
      board([
        task({ title: 'Moved to tomorrow', due_date: '2026-12-24', do_on: '2026-12-25' }),
        task({ title: 'Pulled to today', due_date: '2026-12-30', do_on: '2026-12-24' }),
      ]),
      NOW,
    );
    expect(s.text).toContain('📌 Сегодня (1)\n• Pulled to today — Kadr');
    expect(s.text).toMatch(/🗓 Ближайшие дни\nПт, 25 дек\.?\n• Moved to tomorrow — Kadr/);
  });

  it('says_all_clear_when_nothing_is_due', () => {
    const s = buildMorningSummary(board([task({ title: 'Later', due_date: '2027-02-01' })], { language: 'en' }), NOW);
    expect(s.text).toContain('Good morning, Islam!');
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
    expect(s.text).toContain('🔄 In progress (2)\n• Building the bot — Kadr\n• Due later, doing — Kadr');
    expect(s.text).toContain('📥 2 more open tasks have no date.');
    expect(s.text).not.toContain('Idea one');
    expect(s.count).toBe(2);
  });

  it('marks_a_test_send_and_caps_long_sections', () => {
    const many = Array.from({ length: 10 }, (_, i) => task({ title: `Item ${i}`, due_date: '2026-12-24' }));
    const s = buildMorningSummary(board(many, { language: 'en' }), NOW, { test: true });
    expect(s.text.startsWith('🧪 Test message\n')).toBe(true);
    expect(s.text).toContain('📌 Today (10)');
    expect(s.text.match(/^• Item/gm)).toHaveLength(7);
    expect(s.text).toContain('+3 more');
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
    expect(s.text).toContain('📌 Today (2)\n• Money — Paying one\n• Plain — Kadr');
  });

  it('never_prints_task_notes_and_keeps_titles_short', () => {
    const long = 'x'.repeat(300);
    const t = { ...task({ title: long, due_date: '2026-12-24' }), notes: 'private note' } as Omit<Task, 'notes'>;
    const s = buildMorningSummary(board([t]), NOW);
    expect(s.text).not.toContain('private note');
    expect(s.text).toContain(`${'x'.repeat(119)}…`);
  });
});
