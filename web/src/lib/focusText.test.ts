import { beforeAll, describe, expect, it } from 'vitest';
import { setLang } from '../i18n';
import { beforeText, reminderSentence, untilText } from './focusText';

beforeAll(() => setLang('en'));

describe('focus wording', () => {
  it('untilText', () => {
    expect(untilText(25)).toBe('in 25 min');
    expect(untilText(115)).toBe('in 1 h 55 min');
    expect(untilText(180)).toBe('in 3 h');
  });
  it('beforeText', () => {
    expect(beforeText(0)).toBe('at the time');
    expect(beforeText(10)).toBe('10 min before');
    expect(beforeText(60)).toBe('1 h before');
    expect(beforeText(120)).toBe('2 h before');
    expect(beforeText(1440)).toBe('1 day before');
    expect(beforeText(2880)).toBe('2 days before');
  });
  it('reminderSentence', () => {
    expect(reminderSentence({ minutesBefore: 30, at: '14:00', daysAgo: 0, sent: true })).toBe('Reminder 30 min before · sent 14:00');
    expect(reminderSentence({ minutesBefore: 10, at: '15:50', daysAgo: 0, sent: false })).toBe('Reminder 10 min before · at 15:50');
    expect(reminderSentence({ minutesBefore: 1440, at: '19:30', daysAgo: 1, sent: true })).toBe('Reminder 1 day before · sent yesterday 19:30');
  });
});
