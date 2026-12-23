import { describe, expect, it } from 'vitest';
import { GRACE_MIN, SOON_MIN, clock, daysLate, lateness, minutesOf, nextAction, reminderOf, scheduleOf, tashkentMinutes } from './focus';

const TODAY = '2026-12-23';
const task = (id: string, due_date: string | null, due_time: string | null, remind_minutes: number | null = null) => ({ id, due_date, due_time, remind_minutes });
const NOW = 14 * 60 + 5; // 14:05

describe('minutes and clock', () => {
  it('reads HH:MM and HH:MM:SS', () => {
    expect(minutesOf('09:30')).toBe(570);
    expect(minutesOf('14:30:00')).toBe(870);
    expect(clock('14:30:00')).toBe('14:30');
  });
  it('tashkentMinutes is UTC+5 and wraps at midnight', () => {
    expect(tashkentMinutes(new Date('2026-12-23T09:05:00Z'))).toBe(14 * 60 + 5);
    expect(tashkentMinutes(new Date('2026-12-23T19:30:00Z'))).toBe(30); // 00:30 next day
  });
});

describe('nextAction', () => {
  it('picks the earliest timed task of today within the soon window', () => {
    const r = [task('a', TODAY, '16:00'), task('b', TODAY, '14:30'), task('c', TODAY, null)];
    const p = nextAction(r, TODAY, NOW)!;
    expect(p.task.id).toBe('b');
    expect(p.kind).toBe('soon');
    expect(p.minutesUntil).toBe(25);
  });
  it('a task that began less than GRACE_MIN ago is still the hero, as "now"', () => {
    const p = nextAction([task('a', TODAY, '13:50'), task('c', TODAY, null)], TODAY, NOW)!;
    expect(p.task.id).toBe('a');
    expect(p.kind).toBe('now');
    expect(p.minutesUntil).toBe(-15);
  });
  it('after GRACE_MIN it is no longer the hero; the first untimed task is', () => {
    const p = nextAction([task('late', TODAY, '13:30'), task('u', TODAY, null)], TODAY, NOW)!;
    expect(p.task.id).toBe('u');
    expect(p.kind).toBe('top');
    expect(GRACE_MIN).toBe(30);
  });
  it('a timed task further than SOON_MIN away loses to an untimed ranked task', () => {
    const p = nextAction([task('t', TODAY, '19:00'), task('u', TODAY, null)], TODAY, NOW)!;
    expect(p.task.id).toBe('u');
    expect(SOON_MIN).toBe(120);
  });
  it('with only a far timed task, that one is shown as top with its distance', () => {
    const p = nextAction([task('t', TODAY, '19:00')], TODAY, NOW)!;
    expect(p.task.id).toBe('t');
    expect(p.kind).toBe('top');
    expect(p.minutesUntil).toBe(295);
  });
  it('an overdue task never takes the hero', () => {
    expect(nextAction([task('o', '2026-12-21', null)], TODAY, NOW)).toBeNull();
    expect(nextAction([task('o', '2026-12-21', null), task('u', null, null)], TODAY, NOW)!.task.id).toBe('u');
  });
  it('a task dated tomorrow with a time is not "soon" today', () => {
    const p = nextAction([task('x', '2026-12-24', '14:30')], TODAY, NOW)!;
    expect(p.task.id).toBe('x');
    expect(p.minutesUntil).toBeNull();
  });
  it('nothing open is all clear', () => {
    expect(nextAction([], TODAY, NOW)).toBeNull();
  });
});

describe('lateness', () => {
  it('a past date is overdue, a passed time today is late today only after the grace', () => {
    expect(lateness(task('a', '2026-12-22', '18:00'), TODAY, NOW)).toBe('overdue');
    expect(lateness(task('a', TODAY, '12:00'), TODAY, NOW)).toBe('late_today');
    expect(lateness(task('a', TODAY, '13:50'), TODAY, NOW)).toBeNull();
    expect(lateness(task('a', TODAY, null), TODAY, NOW)).toBeNull();
    expect(lateness(task('a', null, null), TODAY, NOW)).toBeNull();
    expect(lateness(task('a', '2026-12-24', '01:00'), TODAY, NOW)).toBeNull();
  });
  it('daysLate counts whole days', () => {
    expect(daysLate({ due_date: '2026-12-21' }, TODAY)).toBe(2);
    expect(daysLate({ due_date: '2026-12-22' }, TODAY)).toBe(1);
    expect(daysLate({ due_date: null }, TODAY)).toBe(0);
  });
});

describe('reminderOf', () => {
  it('is null without date, time or lead', () => {
    expect(reminderOf(task('a', TODAY, null, 10), TODAY, NOW)).toBeNull();
    expect(reminderOf(task('a', TODAY, '14:30', null), TODAY, NOW)).toBeNull();
    expect(reminderOf(task('a', null, '14:30', 10), TODAY, NOW)).toBeNull();
  });
  it('a lead that has not fired yet', () => {
    expect(reminderOf(task('a', TODAY, '16:00', 10), TODAY, NOW)).toEqual({ minutesBefore: 10, at: '15:50', daysAgo: 0, sent: false });
  });
  it('a lead that already fired today', () => {
    expect(reminderOf(task('a', TODAY, '14:30', 30), TODAY, NOW)).toEqual({ minutesBefore: 30, at: '14:00', daysAgo: 0, sent: true });
  });
  it('a one-day lead fires yesterday', () => {
    const r = reminderOf(task('a', TODAY, '19:30', 1440), TODAY, NOW)!;
    expect(r).toEqual({ minutesBefore: 1440, at: '19:30', daysAgo: 1, sent: true });
  });
  it('a lead that crosses midnight lands on the previous day', () => {
    const r = reminderOf(task('a', TODAY, '00:20', 30), TODAY, NOW)!;
    expect(r).toMatchObject({ at: '23:50', daysAgo: 1, sent: true });
  });
});

describe('scheduleOf', () => {
  it('timed today by time; everything else under anytime in the given order', () => {
    const list = [task('u1', TODAY, null), task('b', TODAY, '16:00'), task('a', TODAY, '09:30'), task('u2', null, null), task('x', '2026-12-24', '08:00')];
    const s = scheduleOf(list, TODAY);
    expect(s.timed.map((x) => x.id)).toEqual(['a', 'b']);
    expect(s.anytime.map((x) => x.id)).toEqual(['u1', 'u2', 'x']);
  });
});
