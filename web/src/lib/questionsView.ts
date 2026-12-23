// Pure rules of the question card and the morning plan card (design decisions 6, 7, 9). No React, no network.
import {
  URGENT_HOURS,
  type AgentQuestion,
  type DailyPlan,
  type QuestionOption,
} from '../../../shared/questions';

const HOUR = 3_600_000;

/** A waiting question whose expiry has passed shows as expired even if the sweep has not run. */
export function effectiveStatus(q: AgentQuestion, now: Date): AgentQuestion['status'] {
  return q.status === 'waiting' && Date.parse(q.expires_at) <= now.getTime() ? 'expired' : q.status;
}

/** Whole hours left before a waiting question expires (rounded up, never below 0). */
export function hoursLeft(q: AgentQuestion, now: Date): number {
  return Math.max(0, Math.ceil((Date.parse(q.expires_at) - now.getTime()) / HOUR));
}

/** The last URGENT_HOURS of a waiting question. */
export function isUrgent(q: AgentQuestion, now: Date): boolean {
  return effectiveStatus(q, now) === 'waiting' && hoursLeft(q, now) <= URGENT_HOURS;
}

export type CardState = 'waiting' | 'answered' | 'expired' | 'withdrawn';

export function cardState(q: AgentQuestion, now: Date): CardState {
  const s = effectiveStatus(q, now);
  return s === 'cancelled' ? 'withdrawn' : s;
}

/** The option the owner picked, if any. */
export function pickedOption(q: AgentQuestion): QuestionOption | null {
  return q.options.find((o) => o.id === q.answer_option) ?? null;
}

export interface QuestionGroups {
  /** Waiting, soonest expiry first. */
  waiting: AgentQuestion[];
  /** Answered, expired or withdrawn within the last `sinceHours`, newest first. */
  decided: AgentQuestion[];
}

/** Splits for the Inbox: what needs an answer, and what was settled in the last day. */
export function groupQuestions(list: readonly AgentQuestion[], now: Date, sinceHours = 24): QuestionGroups {
  const since = now.getTime() - sinceHours * HOUR;
  const waiting = list
    .filter((q) => effectiveStatus(q, now) === 'waiting')
    .sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at) || (a.id < b.id ? -1 : 1));
  const stamp = (q: AgentQuestion) => Date.parse(q.answered_at ?? (effectiveStatus(q, now) === 'expired' ? q.expires_at : q.asked_at));
  const decided = list
    .filter((q) => effectiveStatus(q, now) !== 'waiting' && stamp(q) >= since)
    .sort((a, b) => stamp(b) - stamp(a));
  return { waiting, decided };
}

/** Same checks as hq_answer_question, so a bad answer never needs a round trip. Returns an error code or null. */
export function answerProblem(q: AgentQuestion, optionId: string | null, text: string): 'empty' | 'unknown_option' | 'text_not_allowed' | null {
  const typed = text.trim();
  if (optionId === null && typed === '') return 'empty';
  if (optionId !== null && !q.options.some((o) => o.id === optionId)) return 'unknown_option';
  if (typed !== '' && !q.allow_text) return 'text_not_allowed';
  return null;
}

// ---------------------------------------------------------------- morning plan

export type PlanView = { state: 'ready' | 'failed' | 'old'; plan: DailyPlan } | { state: 'none'; plan: null };

/**
 * What the Today plan card shows. Today's row decides (ready or failed). With no row for today, the newest
 * earlier *ready* plan is shown as "from yesterday"; otherwise nothing yet.
 */
export function planView(plans: readonly DailyPlan[], today: string): PlanView {
  const mine = plans.filter((p) => p.plan_date <= today).sort((a, b) => (a.plan_date < b.plan_date ? 1 : -1));
  const todays = mine.find((p) => p.plan_date === today);
  if (todays) return { state: todays.status === 'ready' ? 'ready' : 'failed', plan: todays };
  const earlier = mine.find((p) => p.status === 'ready');
  return earlier ? { state: 'old', plan: earlier } : { state: 'none', plan: null };
}

/**
 * Whether the morning plan card is shown at all. Until the owner has at least one stored plan (any date,
 * any status) nothing says a plan is coming, so "no plan yet today" would be untrue: the card stays
 * hidden, while loading too. A read error is still shown, because that is a real problem.
 */
export function showPlanCard(load: { status: 'loading' } | { status: 'error' } | { status: 'ready'; plans: readonly DailyPlan[] }): boolean {
  if (load.status === 'loading') return false;
  if (load.status === 'error') return true;
  return load.plans.length > 0;
}

/** Paragraphs of a plan body (blank-line separated), trimmed, never empty. */
export function paragraphs(body: string | null): string[] {
  return (body ?? '')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------- time words

export interface Ago {
  unit: 'minute' | 'hour' | 'day';
  /** Negative: in the past, as Intl.RelativeTimeFormat wants it. */
  value: number;
}

/** How long ago, in the largest whole unit (under an hour = minutes, under a day = hours). */
export function agoOf(iso: string, now: Date): Ago {
  const mins = Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / 60_000));
  if (mins < 60) return { unit: 'minute', value: -Math.max(1, mins) };
  if (mins < 1440) return { unit: 'hour', value: -Math.floor(mins / 60) };
  return { unit: 'day', value: -Math.floor(mins / 1440) };
}
