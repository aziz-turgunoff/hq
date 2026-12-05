import { describe, expect, it } from 'vitest';
import { rankToday, tashkentDay, type RankTask } from './rank';

const NOW = new Date('2026-12-06T08:00:00Z');
let n = 0;
function t(over: Partial<RankTask> = {}): RankTask {
  n += 1;
  return {
    id: `t${n}`,
    title: `task ${n}`,
    status: 'todo',
    due_date: null,
    money_flag: false,
    waiting_flag: false,
    updated_at: '2026-12-01T00:00:00Z',
    created_at: '2026-11-01T00:00:00Z',
    project_stage: 'building',
    ...over,
  };
}
const ids = (r: RankTask[]) => r.map((x) => x.id);

describe('rankToday', () => {
  it('rank_money_first', () => {
    const waiting = t({ id: 'w', waiting_flag: true, due_date: '2026-12-06' });
    const money = t({ id: 'm', money_flag: true });
    expect(ids(rankToday([waiting, money], NOW))).toEqual(['m', 'w']);
  });
  it('rank_paying_stage_counts_as_money', () => {
    const waiting = t({ id: 'w', waiting_flag: true });
    const paying = t({ id: 'p', project_stage: 'paying' });
    const scaling = t({ id: 's', project_stage: 'scaling' });
    expect(ids(rankToday([waiting, paying], NOW))).toEqual(['p', 'w']);
    expect(ids(rankToday([waiting, scaling], NOW))).toEqual(['s', 'w']);
  });
  it('rank_waiting_before_deadline', () => {
    const due = t({ id: 'd', due_date: '2026-12-06' });
    const waiting = t({ id: 'w', waiting_flag: true });
    expect(ids(rankToday([due, waiting], NOW))).toEqual(['w', 'd']);
  });
  it('rank_overdue_before_due_soon', () => {
    const soon = t({ id: 'soon', due_date: '2026-12-08' });
    const over = t({ id: 'over', due_date: '2026-12-01' });
    expect(ids(rankToday([soon, over], NOW))).toEqual(['over', 'soon']);
  });
  it('rank_stalled_last', () => {
    const fresh = t({ id: 'fresh', updated_at: '2026-12-05T00:00:00Z' });
    const stale = t({ id: 'stale', updated_at: '2026-11-10T00:00:00Z' });
    const due = t({ id: 'due', due_date: '2026-12-07' });
    expect(ids(rankToday([fresh, stale, due], NOW))).toEqual(['due', 'stale', 'fresh']);
  });
  it('rank_personal_task_no_stage', () => {
    const personalMoney = t({ id: 'pm', project_stage: null, money_flag: true });
    const personalPlain = t({ id: 'pp', project_stage: null });
    const paying = t({ id: 'paying', project_stage: 'paying' });
    const r = ids(rankToday([personalPlain, personalMoney, paying], NOW));
    expect(r[2]).toBe('pp');
    expect(r.slice(0, 2).sort()).toEqual(['paying', 'pm']);
  });
  it('rank_excludes_done', () => {
    const done = t({ id: 'done', status: 'done', money_flag: true });
    const open = t({ id: 'open' });
    expect(ids(rankToday([done, open], NOW))).toEqual(['open']);
  });
  it('rank_uses_tashkent_day', () => {
    const now = new Date('2026-12-06T20:30:00Z');
    expect(tashkentDay(now)).toBe('2026-12-07');
    const dueToday = t({ id: 'old', due_date: '2026-12-06', updated_at: '2026-12-05T00:00:00Z' });
    const dueSoon = t({ id: 'soon', due_date: '2026-12-10', updated_at: '2026-11-01T00:00:00Z' });
    const far = t({ id: 'far', due_date: '2026-12-11', updated_at: '2026-10-01T00:00:00Z' });
    // 12-06 is overdue (first), 12-10 is within 3 days (beats older-updated far task), 12-11 is not
    expect(ids(rankToday([far, dueSoon, dueToday], now))).toEqual(['old', 'soon', 'far']);
  });
  it('respects limit and tie-breaks', () => {
    const a = t({ id: 'a', money_flag: true, due_date: '2026-12-20', updated_at: '2026-12-01T00:00:00Z' });
    const b = t({ id: 'b', money_flag: true, due_date: '2026-12-10', updated_at: '2026-12-01T00:00:00Z' });
    const c = t({ id: 'c', money_flag: true, due_date: '2026-12-10', updated_at: '2026-12-01T00:00:00Z', created_at: '2026-10-01T00:00:00Z' });
    expect(ids(rankToday([a, b, c], NOW))).toEqual(['c', 'b', 'a']);
    expect(rankToday([a, b, c], NOW, 2)).toHaveLength(2);
  });
});
