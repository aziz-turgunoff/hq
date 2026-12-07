import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Task } from '../../../../shared/types';
import { getLang, setLang } from '../../i18n';
import type { Language } from '../../../../shared/types';
import { planBoard } from '../../lib/plan';
import { colKeys, colName, colSub, dayOf, dueChip, placeOf } from './columns';

// Mon 7 Dec 2026, 10:00 in Tashkent.
const NOW = new Date('2026-12-07T05:00:00Z');
const ME = 'me';

let n = 0;
function task(extra: Partial<Task>): Task {
  n += 1;
  return {
    id: `t${n}`,
    project_id: null,
    title: `Task ${n}`,
    notes: null,
    area: 'other',
    status: 'todo',
    assignee_id: ME,
    visibility: 'task',
    due_date: null,
    do_on: null,
    repeat_rule: null,
    series_id: null,
    money_flag: false,
    waiting_flag: false,
    position: n,
    created_by: ME,
    created_at: `2026-12-0${(n % 5) + 1}T00:00:00Z`,
    updated_at: '2026-12-06T00:00:00Z',
    done_at: null,
    ...extra,
  } as Task;
}

let saved: Language;
beforeEach(() => {
  saved = getLang();
  setLang('en');
});
afterEach(() => setLang(saved));

describe('board columns', () => {
  it('col_keys_today_six_days_later_none', () => {
    const board = planBoard({ tasks: [], meId: ME, isOwner: true, stageOf: () => null, now: NOW });
    expect(colKeys(board)).toEqual(['today', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', 'later', 'none']);
  });

  it('col_names_and_subs', () => {
    const today = '2026-12-07';
    expect(colKeys(planBoard({ tasks: [], meId: ME, isOwner: true, stageOf: () => null, now: NOW })).map((k) => colName(k, today))).toEqual([
      'Today', 'Tomorrow', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun', 'Later', 'No date',
    ]);
    expect(colSub('today', today)).toBe('Mon 7');
    expect(colSub('2026-12-08', today)).toBe('Tue 8');
    expect(colSub('2026-12-09', today)).toBe('9');
    expect(colSub('later', today)).toBe('');
  });

  it('ru_weekday_is_capitalised', () => {
    setLang('ru');
    expect(colName('2026-12-09', '2026-12-07')).toBe('Ср');
    expect(colName('2026-12-08', '2026-12-07')).toBe('Завтра');
  });

  it('day_of_a_drop', () => {
    expect(dayOf('today', '2026-12-07')).toBe('2026-12-07');
    expect(dayOf('none', '2026-12-07')).toBeNull();
    expect(dayOf('2026-12-10', '2026-12-07')).toBe('2026-12-10');
  });

  it('place_of_finds_section_day_later_none_and_null', () => {
    const money = [task({ money_flag: true }), task({ money_flag: true }), task({ money_flag: true })];
    const rollover = task({ do_on: '2026-12-04' });
    const thu = task({ due_date: '2026-12-10' });
    const far = task({ due_date: '2027-01-20' });
    const undated = task({});
    const other = task({ assignee_id: 'someone', created_by: 'someone' });
    const board = planBoard({ tasks: [...money, rollover, thu, far, undated, other], meId: ME, isOwner: true, stageOf: () => null, now: NOW });
    expect(placeOf(board, money[0].id)).toEqual({ col: 'today', section: 'top' });
    expect(placeOf(board, rollover.id)).toEqual({ col: 'today', section: 'also' });
    expect(placeOf(board, thu.id)).toEqual({ col: '2026-12-10', section: null });
    expect(placeOf(board, far.id)).toEqual({ col: 'later', section: null });
    expect(placeOf(board, undated.id)).toEqual({ col: 'none', section: null });
    expect(placeOf(board, other.id)).toBeNull();
  });

  it('due_chip_plain_overdue_today_and_moved', () => {
    expect(dueChip({ due_date: null, do_on: '2026-12-09' }, NOW)).toBeNull();
    expect(dueChip({ due_date: '2026-12-20', do_on: null }, NOW)).toEqual({ text: '20 Dec', overdue: false, moved: false });
    expect(dueChip({ due_date: '2026-12-07', do_on: null }, NOW)).toEqual({ text: 'due today', overdue: false, moved: false });
    expect(dueChip({ due_date: '2026-12-06', do_on: '2026-12-07' }, NOW)).toEqual({ text: 'Overdue · 6 Dec', overdue: true, moved: false });
    expect(dueChip({ due_date: '2026-12-11', do_on: '2026-12-09' }, NOW)).toEqual({ text: 'due Fri', overdue: false, moved: true });
    expect(dueChip({ due_date: '2026-12-08', do_on: '2026-12-10' }, NOW)).toEqual({ text: 'due Tue', overdue: false, moved: true });
    expect(dueChip({ due_date: '2026-12-24', do_on: '2026-12-09' }, NOW)).toEqual({ text: 'due 24 Dec', overdue: false, moved: true });
    expect(dueChip({ due_date: '2026-12-07', do_on: '2026-12-09' }, NOW)?.text).toBe('due today');
  });
});
