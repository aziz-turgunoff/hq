// Types and pure rules of the agent question card and the stored morning plan (migrations 010 and
// 011). Shared by the web app and, later, the connector. No imports beyond ./types, no Node-only APIs.
// The Telegram side is described in docs/telegram-questions-contract.md.

import type { Timestamp, Uuid } from './types';

export const QUESTION_KINDS = ['choice', 'confirm'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export const QUESTION_STATUSES = ['waiting', 'answered', 'expired', 'cancelled'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const ANSWER_VIAS = ['hq', 'telegram'] as const;
export type AnswerVia = (typeof ANSWER_VIAS)[number];

/** One nudge in Telegram after this long without an answer. */
export const NUDGE_HOURS = 24;
/** The question expires after this long; nothing changes in HQ data when it does. */
export const EXPIRE_HOURS = 48;
/** The last hours get the warning colour. */
export const URGENT_HOURS = 6;

export interface QuestionOption {
  id: string;
  label: string;
  detail?: string;
}

/** Row of public.agent_questions. */
export interface AgentQuestion {
  id: Uuid;
  agent: string;
  kind: QuestionKind;
  question: string;
  context: string | null;
  options: QuestionOption[];
  recommended: string | null;
  allow_text: boolean;
  status: QuestionStatus;
  asked_at: Timestamp;
  nudge_at: Timestamp;
  nudged_at: Timestamp | null;
  expires_at: Timestamp;
  answer_option: string | null;
  answer_text: string | null;
  answered_via: AnswerVia | null;
  answered_at: Timestamp | null;
  agent_ack_at: Timestamp | null;
  telegram_chat_id: number | null;
  telegram_message_id: number | null;
}

/** What hq_answer_question returns. `ok: false` is the "answered elsewhere" conflict, never an error. */
export type AnswerResult =
  | { ok: true; status: 'answered'; row: AgentQuestion }
  | { ok: false; reason: 'already_answered' | 'cancelled' | 'expired'; row: AgentQuestion };

export const PLAN_STATUSES = ['ready', 'failed'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

/** Row of public.daily_plans: the owner's private morning plan, written by Aziz SI at 08:00 Tashkent. */
export interface DailyPlan {
  id: Uuid;
  person_id: Uuid;
  /** The Tashkent date the plan is for. */
  plan_date: string;
  status: PlanStatus;
  body: string | null;
  error_note: string | null;
  sources: string[];
  written_by: string;
  written_at: Timestamp;
}

/** The hour (Tashkent) Aziz SI writes the plan. Only used for the "ready by" wording. */
export const PLAN_HOUR = 8;
