// The local connector's tools for agent questions and the morning plan (migrations 010 and 011; contract:
// docs/telegram-questions-contract.md). Local only, like localTools.ts: they are NOT in TOOLS or
// HOSTED_TOOL_NAMES, index.ts registers them after the shared tools, and hq.ts never imports this file,
// so the hosted bundle (supabase/functions/mcp/_gen/hosted.js) does not contain them and needs no redeploy.
//
// They act through the service role, which is what the database functions expect from the agent (the
// functions read the request's Postgres role). A person-viewer context (the hosted connector) is refused
// here as well, as a second lock. The connector only reads and writes rows; sending the Telegram message
// is the agent's own code, never this file.
import { z } from 'zod';
import { EXPIRE_HOURS, NUDGE_HOURS } from '../../shared/questions';
import { HqError, NOT_AVAILABLE, fail, type HqContext, type ToolDef } from './hq';

const UUID = z.string().uuid();

function requireAgent(ctx: HqContext): void {
  if (ctx.viewer.kind !== 'service-owner') throw new HqError(NOT_AVAILABLE, 'forbidden');
}

async function ownerId(ctx: HqContext): Promise<string> {
  const { data, error } = await ctx.db.from('people').select('id').eq('is_owner', true).limit(1);
  if (error) fail(error, 'resolve owner');
  const id = (data as { id: string }[] | null)?.[0]?.id;
  if (!id) fail(null, 'resolve owner: no person with is_owner', 'not_found');
  return id;
}

/** Display name of the asker when the caller gives none: from HQ_ACTOR. */
const AGENT_NAMES: Record<string, string> = { 'aziz-si': 'Aziz SI', claude: 'Claude' };

const option = z.object({
  id: z.string().min(1).max(40).describe('short stable id, unique within the question, no leading or trailing spaces'),
  label: z.string().min(1).max(80).describe('what the owner sees on the button and in "Answered: <label>"'),
  detail: z.string().max(300).optional().describe('one line under the label'),
});

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

// ---------------------------------------------------------------- tool bodies

export async function askQuestion(
  ctx: HqContext,
  input: { agent?: string; kind: 'choice' | 'confirm'; question: string; context?: string; options: { id: string; label: string; detail?: string }[]; recommended?: string; allow_text?: boolean; nudge_hours?: number; expire_hours?: number },
) {
  requireAgent(ctx);
  const agent = input.agent?.trim() || AGENT_NAMES[ctx.actor ?? ''] || ctx.actor || 'Agent';
  const nudge = input.nudge_hours ?? NUDGE_HOURS;
  const expire = input.expire_hours ?? EXPIRE_HOURS;
  if (nudge > expire) throw new HqError('ask question: nudge_hours must not be after expire_hours', 'bad_input');
  const base = ctx.now().getTime();
  const row: Record<string, unknown> = {
    agent,
    kind: input.kind,
    question: input.question,
    options: input.options,
    allow_text: input.allow_text ?? false,
    nudge_at: new Date(base + nudge * 3_600_000).toISOString(),
    expires_at: new Date(base + expire * 3_600_000).toISOString(),
  };
  if (input.context !== undefined) row.context = input.context;
  if (input.recommended !== undefined) row.recommended = input.recommended;
  const { data, error } = await ctx.db.from('agent_questions').insert(row).select('*').single();
  if (error) fail(error, 'ask question');
  return data;
}

export async function listQuestions(
  ctx: HqContext,
  input: { id?: string; status?: 'waiting' | 'answered' | 'expired' | 'cancelled'; unacknowledged_answers?: boolean; overdue_waiting?: boolean; limit?: number },
) {
  requireAgent(ctx);
  let q = ctx.db.from('agent_questions').select('*');
  if (input.id) q = q.eq('id', input.id);
  if (input.status) q = q.eq('status', input.status);
  if (input.unacknowledged_answers) q = q.eq('status', 'answered').is('agent_ack_at', null);
  if (input.overdue_waiting) q = q.eq('status', 'waiting').lte('expires_at', ctx.now().toISOString());
  const { data, error } = await q.order('asked_at', { ascending: false }).limit(input.limit ?? 50);
  if (error) fail(error, 'list questions');
  return data ?? [];
}

export async function answerQuestion(ctx: HqContext, input: { id: string; option?: string; text?: string }) {
  requireAgent(ctx);
  // 'telegram' is the only value the database accepts from the agent: the owner's own answers come from the app ('hq').
  const { data, error } = await ctx.db.rpc('hq_answer_question', { p_id: input.id, p_option: input.option ?? null, p_text: input.text ?? null, p_via: 'telegram' });
  if (error) fail(error, 'answer question');
  return data;
}

export async function ackQuestion(ctx: HqContext, input: { id: string }) {
  requireAgent(ctx);
  const { error } = await ctx.db.rpc('hq_question_ack', { p_id: input.id });
  if (error) fail(error, 'acknowledge question');
  return { ok: true, id: input.id };
}

export async function cancelQuestion(ctx: HqContext, input: { id: string }) {
  requireAgent(ctx);
  const { data, error } = await ctx.db.rpc('hq_question_cancel', { p_id: input.id });
  if (error) fail(error, 'cancel question');
  return data;
}

export async function expireQuestions(ctx: HqContext) {
  requireAgent(ctx);
  const { data, error } = await ctx.db.rpc('hq_expire_questions');
  if (error) fail(error, 'expire questions');
  return { expired: typeof data === 'number' ? data : Number(data ?? 0) };
}

export async function questionNudges(ctx: HqContext, input: { mark_sent?: string[] }) {
  requireAgent(ctx);
  for (const id of input.mark_sent ?? []) {
    const { error } = await ctx.db.rpc('hq_question_mark_nudged', { p_id: id });
    if (error) fail(error, 'mark question nudged');
  }
  const { data, error } = await ctx.db.rpc('hq_questions_due_nudge');
  if (error) fail(error, 'questions due a reminder');
  return data ?? [];
}

export async function setQuestionTelegram(ctx: HqContext, input: { id: string; chat_id: number; message_id: number }) {
  requireAgent(ctx);
  const { data, error } = await ctx.db.from('agent_questions').update({ telegram_chat_id: input.chat_id, telegram_message_id: input.message_id }).eq('id', input.id).select('id');
  if (error) fail(error, 'store Telegram ids');
  if (!data || data.length === 0) throw new HqError('store Telegram ids: question not found', 'not_found');
  return { ok: true, id: input.id };
}

export async function saveDailyPlan(
  ctx: HqContext,
  input: { date: string; status: 'ready' | 'failed'; body?: string; error?: string; sources?: string[]; person_id?: string; by?: string },
) {
  requireAgent(ctx);
  const person = input.person_id ?? (await ownerId(ctx));
  const { data, error } = await ctx.db.rpc('hq_save_daily_plan', {
    p_person: person,
    p_date: input.date,
    p_status: input.status,
    p_body: input.status === 'ready' ? (input.body ?? null) : null,
    p_error: input.status === 'failed' ? (input.error ?? null) : null,
    p_sources: input.sources ?? [],
    p_by: input.by ?? 'aziz-si',
  });
  if (error) fail(error, 'save daily plan');
  return data;
}

// ---------------------------------------------------------------- registry

export const QUESTION_TOOLS: ToolDef[] = [
  {
    name: 'hq_ask_question',
    description: `Ask Azizbek one question that appears as a card in the HQ Inbox (he answers there or in Telegram; the first answer wins). Returns the new row: keep its id. kind 'choice' = 2 to 6 options; 'confirm' = exactly 2 options. It reminds him once after ${NUDGE_HOURS} h and expires after ${EXPIRE_HOURS} h with no action taken. The question text cannot be changed later: to reword, hq_question_cancel it and ask again. This tool only stores the question; posting it in Telegram and then calling hq_question_set_telegram is your job. Never put secrets or Home Alliance work in it.`,
    schema: {
      agent: z.string().min(1).max(40).optional().describe('who is asking; default from the connector actor'),
      kind: z.enum(['choice', 'confirm']),
      question: z.string().min(1).max(400),
      context: z.string().max(600).optional().describe('one or two sentences of background'),
      options: z.array(option).min(2).max(6),
      recommended: z.string().min(1).max(40).optional().describe('the id of the option you recommend'),
      allow_text: z.boolean().optional().describe('true if he may also write a free-text answer'),
      nudge_hours: z.number().min(0).max(EXPIRE_HOURS).optional().describe(`hours until the one reminder (default ${NUDGE_HOURS})`),
      expire_hours: z.number().min(1).max(168).optional().describe(`hours until it expires (default ${EXPIRE_HOURS})`),
    },
    readOnly: false,
    run: async (ctx, input) => askQuestion(ctx, input),
  },
  {
    name: 'hq_list_questions',
    description:
      'Read questions (newest first, at most `limit`, default 50). Filters: id; status; unacknowledged_answers = answered but not yet acknowledged by you (answered_via hq are the ones whose Telegram message still needs closing: edit it, then hq_question_ack); overdue_waiting = still waiting but past expiry (close their Telegram messages, then hq_expire_questions).',
    schema: {
      id: UUID.optional(),
      status: z.enum(['waiting', 'answered', 'expired', 'cancelled']).optional(),
      unacknowledged_answers: z.boolean().optional(),
      overdue_waiting: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    },
    readOnly: true,
    run: async (ctx, input) => listQuestions(ctx, input),
  },
  {
    name: 'hq_answer_question',
    description:
      "Record Azizbek's answer that he gave in Telegram (the connector always sends via = telegram). Give option (an option id of that question) or text (only if the question allows it). Returns { ok: true, status: 'answered', row } or, when someone answered first or it was cancelled or expired, { ok: false, reason: already_answered | cancelled | expired, row } with nothing changed: then follow the contract (close the Telegram message from row). Wrong option, text not allowed, or nothing given raise an error. After ok: true, edit the Telegram message and call hq_question_ack.",
    schema: {
      id: UUID,
      option: z.string().min(1).max(40).optional(),
      text: z.string().min(1).max(1000).optional(),
    },
    readOnly: false,
    run: async (ctx, input) => answerQuestion(ctx, input),
  },
  {
    name: 'hq_question_ack',
    description: "Mark an answered question as read by you, so its HQ card shows that you have it. Call it after you handled an answer, whether it was given in Telegram or in HQ. Safe to repeat; it does nothing for a question that is not answered.",
    schema: { id: UUID },
    readOnly: false,
    run: async (ctx, input) => ackQuestion(ctx, input),
  },
  {
    name: 'hq_question_cancel',
    description: 'Withdraw a question that is still waiting (HQ shows it as withdrawn). Returns { ok: true, ... row } or { ok: false, reason, row } when it was already answered, cancelled or expired.',
    schema: { id: UUID },
    readOnly: false,
    destructive: true,
    run: async (ctx, input) => cancelQuestion(ctx, input),
  },
  {
    name: 'hq_expire_questions',
    description: 'Mark every waiting question past its expiry as expired and return { expired: <count> }. First list them with hq_list_questions overdue_waiting, so you can close their Telegram messages. Nothing else in HQ changes.',
    schema: {},
    readOnly: false,
    run: async (ctx) => expireQuestions(ctx),
  },
  {
    name: 'hq_questions_nudges',
    description:
      'The one reminder per question. With no input: returns the waiting questions that are due their reminder and not yet reminded. Send one short reminder for each, then call again with mark_sent = the ids you sent; that call records them (never remind twice) and returns what is still due.',
    schema: { mark_sent: z.array(UUID).max(50).optional() },
    readOnly: false,
    run: async (ctx, input) => questionNudges(ctx, input),
  },
  {
    name: 'hq_question_set_telegram',
    description: 'After posting a question in Telegram, store where it is (chat_id and message_id, both), so the message can be closed when he answers in HQ.',
    schema: { id: UUID, chat_id: z.number().int(), message_id: z.number().int() },
    readOnly: false,
    run: async (ctx, input) => setQuestionTelegram(ctx, input),
  },
  {
    name: 'hq_save_daily_plan',
    description:
      "Store the morning plan for a Tashkent date (08:00 job). status ready: body is plain text, paragraphs separated by a blank line, at most 4000 characters. status failed: error is a short reason (at most 300 characters, no secrets). One plan per person and date: a later ready replaces an earlier one, a failed never replaces a ready (you get the ready row back). Person defaults to the owner. Returns the row as it stands.",
    schema: {
      date: isoDay.describe('the Tashkent date the plan is for'),
      status: z.enum(['ready', 'failed']),
      body: z.string().min(1).max(4000).optional().describe('required when ready'),
      error: z.string().min(1).max(300).optional().describe('required when failed'),
      sources: z.array(z.string().min(1).max(60)).max(12).optional().describe('what the plan was built from, for example tasks, calendar'),
      person_id: UUID.optional().describe('default: the owner'),
      by: z.string().min(1).max(40).optional().describe("default 'aziz-si'"),
    },
    readOnly: false,
    run: async (ctx, input) => saveDailyPlan(ctx, input),
  },
];
