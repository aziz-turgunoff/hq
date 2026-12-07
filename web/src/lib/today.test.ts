import { describe, expect, it } from 'vitest';
import type { Task } from '../../../shared/types';
import { friendOrder, isOverdue, monthStart, parseAmount, todayLists, waitingOnOthers, waitingWho } from './today';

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
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  done_at: null,
  do_on: null,
  repeat_rule: null,
  series_id: null,
  ...extra,
});

// Sunday 6 Dec 2026, 12:00 in Tashkent (UTC+5)
const NOW = new Date('2026-12-06T07:00:00Z');

describe('waitingOnOthers (R20)', () => {
  it('includes_tasks_i_created_assigned_to_someone_else_that_are_not_done', () => {
    const a = task({ assignee_id: 'friend' });
    expect(waitingOnOthers([a], 'me')).toEqual([a]);
  });

  it('includes_unassigned_tasks_only_when_waiting_flag_is_set', () => {
    const flagged = task({ waiting_flag: true });
    const plain = task();
    expect(waitingOnOthers([flagged, plain], 'me')).toEqual([flagged]);
  });

  it('excludes_my_own_tasks_done_tasks_and_tasks_created_by_others', () => {
    const mine = task({ assignee_id: 'me', waiting_flag: true });
    const done = task({ assignee_id: 'friend', status: 'done' });
    const theirs = task({ assignee_id: 'friend', created_by: 'islom' });
    const noAuthor = task({ assignee_id: 'friend', created_by: null });
    expect(waitingOnOthers([mine, done, theirs, noAuthor], 'me')).toEqual([]);
  });

  it('orders_oldest_created_first', () => {
    const newer = task({ assignee_id: 'f', created_at: '2026-12-05T00:00:00Z' });
    const older = task({ assignee_id: 'f', created_at: '2026-11-20T00:00:00Z' });
    expect(waitingOnOthers([newer, older], 'me')).toEqual([older, newer]);
  });

  it('does_not_mutate_its_input', () => {
    const a = task({ assignee_id: 'f', created_at: '2026-12-05T00:00:00Z' });
    const b = task({ assignee_id: 'f', created_at: '2026-11-20T00:00:00Z' });
    const input = [a, b];
    waitingOnOthers(input, 'me');
    expect(input).toEqual([a, b]);
  });
});

describe('waitingWho', () => {
  const names = new Map([['f', 'Sardor']]);
  it('uses_the_assignee_name', () => {
    expect(waitingWho(task({ assignee_id: 'f' }), names)).toBe('Sardor');
  });
  it('falls_back_to_the_waiting_on_line_in_notes_when_unassigned', () => {
    expect(waitingWho(task({ notes: 'x\nWaiting on: Baha\n\n[v1] Since 2026-12-01' }), names)).toBe('Baha');
  });
  it('falls_back_to_notes_when_the_assignee_name_is_unknown', () => {
    expect(waitingWho(task({ assignee_id: 'zzz', notes: 'Waiting on: Islombek' }), names)).toBe('Islombek');
  });
  it('is_null_when_nothing_names_anyone', () => {
    expect(waitingWho(task({ notes: 'just notes' }), names)).toBeNull();
  });
});

describe('isOverdue in Asia/Tashkent', () => {
  it('is_true_only_for_days_before_today', () => {
    expect(isOverdue('2026-12-05', NOW)).toBe(true);
    expect(isOverdue('2026-12-06', NOW)).toBe(false);
    expect(isOverdue(null, NOW)).toBe(false);
  });
  it('uses_the_tashkent_day_not_the_utc_day', () => {
    // 19:30 UTC on the 6th is 00:30 on the 7th in Tashkent
    const late = new Date('2026-12-06T19:30:00Z');
    expect(isOverdue('2026-12-06', late)).toBe(true);
  });
});

describe('friendOrder', () => {
  it('open_tasks_by_due_date_then_undated_by_age', () => {
    const noDueOld = task({ created_at: '2026-11-01T00:00:00Z' });
    const noDueNew = task({ created_at: '2026-12-01T00:00:00Z' });
    const late = task({ due_date: '2026-12-20' });
    const soon = task({ due_date: '2026-12-07' });
    const done = task({ due_date: '2026-12-01', status: 'done' });
    expect(friendOrder([noDueNew, late, done, noDueOld, soon])).toEqual([soon, late, noDueOld, noDueNew]);
  });
});

describe('todayLists', () => {
  const stages = new Map([
    ['p-paying', 'paying' as const],
    ['p-idea', 'idea' as const],
  ]);
  const stageOf = (id: string | null) => (id ? (stages.get(id) ?? null) : null);

  it('owner_ranks_own_open_tasks_with_money_first_and_includes_personal', () => {
    const plain = task({ assignee_id: 'me', project_id: 'p-idea', due_date: '2026-12-30' });
    const money = task({ assignee_id: 'me', project_id: 'p-idea', money_flag: true });
    const personal = task({ assignee_id: 'me', project_id: null, due_date: '2026-12-07' });
    const others = task({ assignee_id: 'friend' });
    const lists = todayLists({ tasks: [plain, others, personal, money], meId: 'me', isOwner: true, stageOf, now: NOW });
    expect(lists.mine.map((x) => x.id)).toEqual([money.id, personal.id, plain.id]);
  });

  it('owner_stage_rule_puts_paying_projects_first_but_not_personal_tasks', () => {
    const paying = task({ assignee_id: 'me', project_id: 'p-paying' });
    const personal = task({ assignee_id: 'me', project_id: null, due_date: '2026-12-30' });
    const lists = todayLists({ tasks: [personal, paying], meId: 'me', isOwner: true, stageOf, now: NOW });
    expect(lists.mine[0].id).toBe(paying.id);
  });

  it('owner_gets_the_waiting_list_and_friend_does_not', () => {
    const w = task({ assignee_id: 'friend' });
    const own = task({ assignee_id: 'me' });
    expect(todayLists({ tasks: [w, own], meId: 'me', isOwner: true, stageOf, now: NOW }).waiting).toEqual([w]);
    const f = todayLists({ tasks: [w, own], meId: 'friend', isOwner: false, stageOf, now: NOW });
    expect(f.waiting).toEqual([]);
    expect(f.mine).toEqual([w]);
  });

  it('friend_orders_by_due_date', () => {
    const late = task({ assignee_id: 'f', due_date: '2026-12-20' });
    const soon = task({ assignee_id: 'f', due_date: '2026-12-07' });
    const lists = todayLists({ tasks: [late, soon], meId: 'f', isOwner: false, stageOf, now: NOW });
    expect(lists.mine).toEqual([soon, late]);
  });

  it('keeps_the_original_task_objects', () => {
    const own = task({ assignee_id: 'me', notes: 'keep me' });
    const lists = todayLists({ tasks: [own], meId: 'me', isOwner: true, stageOf, now: NOW });
    expect(lists.mine[0]).toBe(own);
  });
});

describe('monthStart', () => {
  it('is_the_first_of_the_tashkent_month', () => {
    expect(monthStart(NOW)).toBe('2026-12-01');
  });
  it('rolls_over_with_the_tashkent_clock', () => {
    // 20:00 UTC on 30 Nov is already 1 Dec in Tashkent
    expect(monthStart(new Date('2026-11-30T20:00:00Z'))).toBe('2026-12-01');
    expect(monthStart(new Date('2026-11-30T18:00:00Z'))).toBe('2026-11-01');
  });
});

describe('parseAmount', () => {
  it('reads_plain_and_spaced_numbers', () => {
    expect(parseAmount('1500000')).toBe(1500000);
    expect(parseAmount('1 500 000')).toBe(1500000);
    expect(parseAmount('2,5')).toBe(2.5);
  });
  it('comma_with_three_digits_is_a_thousands_separator', () => {
    expect(parseAmount('1,200')).toBe(1200);
    expect(parseAmount('1,200,000')).toBe(1200000);
    expect(parseAmount('150,000')).toBe(150000);
    expect(parseAmount('1,200,000.50')).toBe(1200000.5);
  });
  it('comma_with_one_or_two_digits_at_the_end_is_a_decimal_point', () => {
    expect(parseAmount('2,5')).toBe(2.5);
    expect(parseAmount('99,30')).toBe(99.3);
    expect(parseAmount('1 200,50')).toBe(1200.5);
  });
  it('spaces_and_nbsp_group_thousands', () => {
    expect(parseAmount('1 200 000')).toBe(1200000);
    expect(parseAmount('1 200 000')).toBe(1200000);
    expect(parseAmount('1 200 000')).toBe(1200000); // ru-RU Intl output
  });
  it('ambiguous_commas_are_rejected_not_guessed', () => {
    for (const s of ['1,2345', '1,200,00', '1200,000', ',5', '1,', '1,200.505', '1.2.3']) {
      expect(Number.isNaN(parseAmount(s)), s).toBe(true);
    }
  });
  it('dot_with_three_digits_groups_thousands', () => {
    expect(parseAmount('150.000')).toBe(150000);
    expect(parseAmount('1.200.000')).toBe(1200000);
    expect(parseAmount('1.200,50')).toBe(1200.5);
  });
  it('dot_with_one_or_two_digits_at_the_end_is_a_decimal_point', () => {
    expect(parseAmount('2.5')).toBe(2.5);
    expect(parseAmount('99.30')).toBe(99.3);
  });
  it('ambiguous_dots_are_rejected_not_guessed', () => {
    for (const s of ['1200.000', '1.2345', '0.125', '1.200.5', '1.20.000']) {
      expect(Number.isNaN(parseAmount(s)), s).toBe(true);
    }
  });
  it('empty_is_null_and_junk_is_NaN', () => {
    expect(parseAmount('  ')).toBeNull();
    expect(Number.isNaN(parseAmount('abc'))).toBe(true);
    expect(Number.isNaN(parseAmount('-5'))).toBe(true);
  });
});
