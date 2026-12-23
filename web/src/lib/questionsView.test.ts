import { describe, expect, it } from 'vitest';
import type { AgentQuestion, DailyPlan } from '../../../shared/questions';
import { agoOf, answerProblem, cardState, effectiveStatus, groupQuestions, hoursLeft, isUrgent, paragraphs, pickedOption, planView, showPlanCard } from './questionsView';

const NOW = new Date('2026-12-23T09:05:00Z');
const iso = (hoursFromNow: number) => new Date(NOW.getTime() + hoursFromNow * 3_600_000).toISOString();

function q(over: Partial<AgentQuestion> = {}): AgentQuestion {
  return {
    id: 'q1', agent: 'Aziz SI', kind: 'choice', question: 'Pay it?', context: null,
    options: [{ id: 'pay', label: 'Pay' }, { id: 'later', label: 'Later' }], recommended: 'pay', allow_text: false,
    status: 'waiting', asked_at: iso(-2), nudge_at: iso(22), nudged_at: null, expires_at: iso(46),
    answer_option: null, answer_text: null, answered_via: null, answered_at: null, agent_ack_at: null,
    telegram_chat_id: null, telegram_message_id: null, ...over,
  };
}

describe('question status', () => {
  it('a waiting question past its expiry shows as expired even before the sweep', () => {
    expect(effectiveStatus(q({ expires_at: iso(-1) }), NOW)).toBe('expired');
    expect(effectiveStatus(q(), NOW)).toBe('waiting');
    expect(effectiveStatus(q({ status: 'answered', expires_at: iso(-1) }), NOW)).toBe('answered');
  });
  it('hours left round up and stop at 0', () => {
    expect(hoursLeft(q({ expires_at: iso(5.2) }), NOW)).toBe(6);
    expect(hoursLeft(q({ expires_at: iso(-3) }), NOW)).toBe(0);
  });
  it('the last six hours are urgent, only while waiting', () => {
    expect(isUrgent(q({ expires_at: iso(5) }), NOW)).toBe(true);
    expect(isUrgent(q({ expires_at: iso(6.5) }), NOW)).toBe(false);
    expect(isUrgent(q({ expires_at: iso(2), status: 'answered' }), NOW)).toBe(false);
  });
  it('cancelled reads as withdrawn', () => {
    expect(cardState(q({ status: 'cancelled' }), NOW)).toBe('withdrawn');
  });
  it('pickedOption finds the chosen option', () => {
    expect(pickedOption(q({ answer_option: 'later' }))?.label).toBe('Later');
    expect(pickedOption(q())).toBeNull();
  });
});

describe('groupQuestions', () => {
  it('waiting soonest first; decided only from the last 24 h, newest first', () => {
    const list = [
      q({ id: 'w2', expires_at: iso(30) }),
      q({ id: 'w1', expires_at: iso(5) }),
      q({ id: 'a1', status: 'answered', answered_at: iso(-3), answer_option: 'pay', answered_via: 'hq' }),
      q({ id: 'a2', status: 'answered', answered_at: iso(-1), answer_option: 'pay', answered_via: 'telegram' }),
      q({ id: 'old', status: 'answered', answered_at: iso(-30), answer_option: 'pay', answered_via: 'hq' }),
      q({ id: 'exp', expires_at: iso(-2) }),
      q({ id: 'x', status: 'cancelled', asked_at: iso(-4) }),
    ];
    const g = groupQuestions(list, NOW);
    expect(g.waiting.map((x) => x.id)).toEqual(['w1', 'w2']);
    expect(g.decided.map((x) => x.id)).toEqual(['a2', 'exp', 'a1', 'x']);
  });
});

describe('answerProblem', () => {
  it('mirrors the database checks', () => {
    const a = q();
    expect(answerProblem(a, 'pay', '')).toBeNull();
    expect(answerProblem(a, null, '')).toBe('empty');
    expect(answerProblem(a, 'nope', '')).toBe('unknown_option');
    expect(answerProblem(a, null, 'free words')).toBe('text_not_allowed');
    const t = q({ allow_text: true });
    expect(answerProblem(t, null, 'free words')).toBeNull();
    expect(answerProblem(t, 'pay', ' also this ')).toBeNull();
  });
});

describe('planView', () => {
  const plan = (date: string, status: DailyPlan['status'], body: string | null = 'Hello'): DailyPlan => ({
    id: date, person_id: 'p', plan_date: date, status, body: status === 'ready' ? body : null,
    error_note: status === 'failed' ? 'timeout' : null, sources: [], written_by: 'aziz-si', written_at: `${date}T03:00:00Z`,
  });
  it('today ready, today failed, from yesterday, none', () => {
    expect(planView([plan('2026-12-23', 'ready')], '2026-12-23').state).toBe('ready');
    expect(planView([plan('2026-12-23', 'failed'), plan('2026-12-22', 'ready')], '2026-12-23').state).toBe('failed');
    expect(planView([plan('2026-12-22', 'ready')], '2026-12-23')).toMatchObject({ state: 'old' });
    expect(planView([plan('2026-12-22', 'failed')], '2026-12-23').state).toBe('none');
    expect(planView([], '2026-12-23').state).toBe('none');
  });
  it('ignores plans dated in the future', () => {
    expect(planView([plan('2026-12-24', 'ready')], '2026-12-23').state).toBe('none');
  });
});

describe('paragraphs', () => {
  it('splits on blank lines and drops empties', () => {
    expect(paragraphs('One.\n\nTwo.\n  \n\nThree.')).toEqual(['One.', 'Two.', 'Three.']);
    expect(paragraphs(null)).toEqual([]);
  });
});

describe('showPlanCard', () => {
  const plan = (date: string, status: DailyPlan['status']): DailyPlan => ({
    id: date, person_id: 'p', plan_date: date, status, body: status === 'ready' ? 'Hello' : null,
    error_note: status === 'failed' ? 'timeout' : null, sources: [], written_by: 'aziz-si', written_at: `${date}T03:00:00Z`,
  });
  it('stays hidden while loading and until a plan has ever been stored', () => {
    expect(showPlanCard({ status: 'loading' })).toBe(false);
    expect(showPlanCard({ status: 'ready', plans: [] })).toBe(false);
  });
  it('shows once any plan exists, whatever its date or status', () => {
    expect(showPlanCard({ status: 'ready', plans: [plan('2026-12-20', 'failed')] })).toBe(true);
    expect(showPlanCard({ status: 'ready', plans: [plan('2026-12-22', 'ready')] })).toBe(true);
  });
  it('shows a read error, which is a real problem', () => {
    expect(showPlanCard({ status: 'error' })).toBe(true);
  });
});

describe('agoOf', () => {
  it('uses the largest whole unit and never says 0 minutes', () => {
    const at = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
    expect(agoOf(at(0), NOW)).toEqual({ unit: 'minute', value: -1 });
    expect(agoOf(at(45), NOW)).toEqual({ unit: 'minute', value: -45 });
    expect(agoOf(at(125), NOW)).toEqual({ unit: 'hour', value: -2 });
    expect(agoOf(at(3000), NOW)).toEqual({ unit: 'day', value: -2 });
  });
});
