// Row types and enums mirrored from supabase/migrations/001_schema.sql.
// Keep in sync with the SQL check constraints. Timestamps and dates are ISO strings as
// returned by PostgREST; numeric and bigint columns arrive as numbers.

export type Uuid = string;
/** timestamptz, ISO 8601 */
export type Timestamp = string;
/** date, YYYY-MM-DD */
export type DateString = string;

export const LANGUAGES = ['ru', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

export const STAGES = ['review', 'idea', 'building', 'pilot', 'paying', 'scaling', 'paused', 'done'] as const;
export type Stage = (typeof STAGES)[number];

export const MEMBER_ROLES = ['cofounder', 'member'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const AREAS = ['tech', 'marketing', 'sales', 'design', 'ops', 'other'] as const;
export type Area = (typeof AREAS)[number];

export const TASK_STATUSES = ['todo', 'doing', 'blocked', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_SOURCES = ['owner', 'agent'] as const;
/** Who wrote a task row: a person (any connector acting for them) or Aziz SI. Set by the database (009). Provenance only. */
export type TaskSource = (typeof TASK_SOURCES)[number];

export const VISIBILITIES = ['board', 'task'] as const;
export type Visibility = (typeof VISIBILITIES)[number];

export const MONEY_KINDS = ['spend', 'income'] as const;
export type MoneyKind = (typeof MONEY_KINDS)[number];

export const CURRENCIES = ['UZS', 'USD'] as const;
export type Currency = (typeof CURRENCIES)[number];

export const ACTIVITY_ACTIONS = ['insert', 'update', 'delete'] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export interface Person {
  id: Uuid;
  auth_user_id: Uuid | null;
  name: string;
  /** lowercase, without "@" */
  telegram_username: string;
  telegram_user_id: number | null;
  language: Language;
  is_owner: boolean;
  can_create_projects: boolean;
  active: boolean;
  /** the daily Telegram summary of their own board is on (012); missing before 012 is applied */
  morning_summary?: boolean;
  created_at: Timestamp;
}

export interface Project {
  id: Uuid;
  name: string;
  stage: Stage;
  description: string | null;
  next_step: string | null;
  position: number;
  brain_entity_id: string | null;
  created_by: Uuid | null;
  created_at: Timestamp;
  updated_at: Timestamp;
}

export interface ProjectMember {
  project_id: Uuid;
  person_id: Uuid;
  role: MemberRole;
}

export interface Task {
  id: Uuid;
  /** null = personal task (owner only) */
  project_id: Uuid | null;
  title: string;
  notes: string | null;
  area: Area;
  status: TaskStatus;
  assignee_id: Uuid | null;
  visibility: Visibility;
  due_date: DateString | null;
  /** wall-clock time of day in Asia/Tashkent, 'HH:MM:SS' (whole minutes); only with due_date, null = date only (009) */
  due_time: string | null;
  /** minutes before due_time to remind, 0 = at that time; only with due_time (009) */
  remind_minutes: number | null;
  /** owner | agent, set by the database, never by the client (009). 'agent' = Aziz SI wrote the row, whether on its own idea or because Azizbek asked in Telegram: provenance for display and filtering only, never a reason to close or change a task. */
  source: TaskSource;
  money_flag: boolean;
  waiting_flag: boolean;
  position: number;
  created_by: Uuid | null;
  created_at: Timestamp;
  updated_at: Timestamp;
  /** set by trigger when status becomes 'done', cleared when it leaves 'done' */
  done_at: Timestamp | null;
  /** the viewer's own plan (task_plans), merged in by the data layer; not a tasks column */
  do_on: DateString | null;
  /** daily | weekly:1,4 | monthly:31 | every:14 (see web/src/lib/repeat.ts) */
  repeat_rule: string | null;
  /** shared by the occurrences of one repeating task */
  series_id: Uuid | null;
}

export interface TaskComment {
  id: Uuid;
  task_id: Uuid;
  author_id: Uuid | null;
  body: string;
  created_at: Timestamp;
}

export interface MoneyEntry {
  id: Uuid;
  /** null = personal money (owner only) */
  project_id: Uuid | null;
  kind: MoneyKind;
  /** > 0, numeric(18,2) */
  amount: number;
  currency: Currency;
  category: string | null;
  entry_date: DateString;
  /** CBU UZS per USD for entry_date; null until fetched */
  usd_rate: number | null;
  /** for income: received by */
  paid_by: Uuid | null;
  note: string | null;
  /** Stable outside id (an agent's retry key), unique per creator; null for hand-made entries (migration 014) */
  external_id?: string | null;
  /** Personal card money (migration 015): the account the entry belongs to; then project_id is null. */
  account_id?: Uuid | null;
  /** The shop or person on a card entry; a category is remembered per shop */
  payee?: string | null;
  /** The bank's time (or the moment it was typed); newer than created_at ordering for card entries */
  occurred_at?: Timestamp | null;
  /** Set on a transfer's fee entry */
  transfer_id?: Uuid | null;
  /**
   * Migration 016: only when the entry's currency differs from its account's (a so'm payment taken from a dollar
   * account): the amount in the ACCOUNT's currency and how it is known. `amount`/`currency` stay the bank's own figure.
   */
  account_amount?: number | null;
  /** bank_delta = from the change of the bank balance; rate_estimate = converted at the CBU rate (an estimate) */
  account_basis?: AccountBasis | null;
  /** relative difference between the two ways of knowing it (recorded to tune the tolerance) */
  account_gap?: number | null;
  created_by: Uuid | null;
  created_at: Timestamp;
}

export type AccountKind = 'card' | 'cash' | 'savings';

export type AccountBasis = 'bank_delta' | 'rate_estimate';

/** One line of hq_money_to_sort(): the bank balance of an account changed by more than its recorded movements explain. */
export interface MoneySortLine {
  account_id: Uuid;
  currency: Currency;
  from_as_of: Timestamp;
  to_as_of: Timestamp;
  expected: number;
  actual: number;
  /** actual - expected: > 0 money came in unexplained, < 0 money went out unexplained */
  diff: number;
}

/** A card, cash pot or savings pot (migration 015). One card with two currencies = two accounts. */
export interface MoneyAccount {
  id: Uuid;
  name: string;
  /** fixed lower-case id ("kapitalbank"); the display name is bank_name */
  bank: string | null;
  bank_name?: string | null;
  kind: AccountKind;
  currency: Currency;
  last4: string | null;
  /** 'auto' = an agent reads the bank and sets balances; 'hand' = kept by hand; 'none' = only the end of a transfer */
  tracking: 'auto' | 'hand' | 'none';
  archived_at: Timestamp | null;
  created_at: Timestamp;
}

/** A balance snapshot: true at as_of. source 'bank' = the bank's own figure, 'hand' = typed. */
export interface MoneyBalance {
  id: Uuid;
  account_id: Uuid;
  amount: number;
  as_of: Timestamp;
  source: 'bank' | 'hand';
  /** false (migration 016): movements of mixed direction shared this bank minute, so the figure may miss one of them */
  settled?: boolean;
}

/** A move between two own accounts: neither spending nor income. */
export interface MoneyTransfer {
  id: Uuid;
  /** a side is empty while only one bank mail has been seen */
  from_account_id: Uuid | null;
  to_account_id: Uuid | null;
  /** the amount that moved; a fee is a separate entry */
  from_amount: number | null;
  to_amount: number | null;
  occurred_at: Timestamp;
  entry_date: DateString;
  note: string | null;
  external_id?: string | null;
}

export interface Goal {
  /** first day of the month, YYYY-MM-01 */
  month: DateString;
  text: string;
  amount: number | null;
  currency: Currency | null;
}

export interface UsdRate {
  rate_date: DateString;
  rate: number;
  fetched_at: Timestamp;
}

export interface ActivityLogEntry {
  id: number;
  /** people.id, an agent name from x-hq-actor (service role only), or 'system' */
  actor: string;
  table_name: string | null;
  row_id: Uuid | null;
  action: ActivityAction;
  /** delete: full row; update: changed columns only; insert: null */
  before: Record<string, unknown> | null;
  /** insert: full row; update: changed columns only; delete: null */
  after: Record<string, unknown> | null;
  at: Timestamp;
}
