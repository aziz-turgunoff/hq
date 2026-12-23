// Data layer of the question card and the morning plan card (migrations 010 and 011). Runs as the
// signed-in user under RLS: both tables are owner-only, so for anyone else every read is empty and
// answering is refused. No service key. Rules (expiry, grouping, plan state) are in questionsView.ts.
//
//   listQuestions()                       recent questions (any status), newest first
//   countWaitingQuestions(now)            how many still need an answer (head count)
//   answerQuestion(id, optionId, text)    one rpc hq_answer_question as 'hq'; a lost race comes back as
//                                         { ok: false, reason } with the winning row, never as an error
//   listRecentPlans(today)                the last few daily plans, newest first
import type { AgentQuestion, AnswerResult, DailyPlan } from '../../../shared/questions';
import { DataError } from './data';
import { supabase } from './supabase';

function fail(error: { message?: string; code?: string } | null, what: string, code?: string): never {
  throw new DataError(error?.message ? `${what}: ${error.message}` : what, error?.code ?? code);
}

/** Waiting questions and those settled recently: the newest 60 by asked_at (a bound, far above real use). */
export async function listQuestions(): Promise<AgentQuestion[]> {
  const { data, error } = await supabase.from('agent_questions').select('*').order('asked_at', { ascending: false }).limit(60);
  if (error) fail(error, 'list questions');
  return (data ?? []) as AgentQuestion[];
}

/** Questions with status waiting whose expiry has not passed: the Inbox badge and the Today line. */
export async function countWaitingQuestions(now: Date = new Date()): Promise<number> {
  const { count, error } = await supabase
    .from('agent_questions')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'waiting')
    .gt('expires_at', now.toISOString());
  if (error) fail(error, 'count questions');
  return count ?? 0;
}

const NAMED = ['already_answered', 'cancelled', 'expired'] as const;

/** Answers with a picked option, free text, or both (text only when the question allows it). */
export async function answerQuestion(id: string, optionId: string | null, text: string): Promise<AnswerResult> {
  const { data, error } = await supabase.rpc('hq_answer_question', {
    p_id: id,
    p_option: optionId,
    p_text: text.trim() === '' ? null : text.trim(),
    p_via: 'hq',
  });
  if (error) throw new DataError(`answer: ${error.message}`, error.code === '42501' ? 'forbidden' : (error.code ?? 'failed'));
  const out = data as { ok?: unknown; status?: unknown; reason?: unknown; row?: unknown } | null;
  if (!out || typeof out.ok !== 'boolean' || !out.row) throw new DataError('answer: no result', 'failed');
  if (out.ok) return { ok: true, status: 'answered', row: out.row as AgentQuestion };
  const reason = NAMED.find((n) => n === out.reason);
  if (!reason) throw new DataError('answer: unknown refusal', 'failed');
  return { ok: false, reason, row: out.row as AgentQuestion };
}

/** The plans of today and the days before it (the card shows today's, or yesterday's marked as old). */
export async function listRecentPlans(): Promise<DailyPlan[]> {
  const { data, error } = await supabase.from('daily_plans').select('*').order('plan_date', { ascending: false }).limit(4);
  if (error) fail(error, 'list plans');
  return (data ?? []) as DailyPlan[];
}
