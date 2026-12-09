// Pure rules of the HQ360 auto-intake (the Inbox): shared by the local connector (Node) and the web
// app (browser), so no imports beyond ./types and no Node-only APIs.
// The payload whitelist per kind mirrors hq_intake_accept in supabase/migrations/007_intake.sql;
// keep the two in sync. Bad values would otherwise surface as raw Postgres errors at Accept time.

import { AREAS, type Timestamp, type Uuid } from './types';

export const INTAKE_KINDS = ['new_task', 'mark_done', 'set_status', 'new_project'] as const;
export type IntakeKind = (typeof INTAKE_KINDS)[number];

export const INTAKE_STATUSES = ['open', 'accepted', 'dismissed', 'expired'] as const;
export type IntakeStatus = (typeof INTAKE_STATUSES)[number];

export const CONFIDENCES = ['high', 'medium'] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export const EVIDENCE_SOURCES = ['telegram', 'session', 'mail', 'meeting', 'note', 'brain', 'github'] as const;
export type EvidenceSource = (typeof EVIDENCE_SOURCES)[number];

export const DISMISS_REASONS = ['not_a_task', 'already_done', 'not_mine', 'later', 'home_alliance'] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

// From the spec, verbatim.
export const MAX_NEW_PER_RUN = 10;
export const MAX_SNIPPET = 240;
export const OVERLAP_HOURS = 2;
export const FIRST_LOOKBACK_DAYS = 7;
export const EXPIRE_DAYS = 14;
export const SUPPRESS_DAYS = 30;
export const STALE_RUN_HOURS = 36;

export interface Evidence {
  source: EvidenceSource;
  ref: string;
  at: string;
  snippet: string;
  link?: string;
  claim?: 'merged' | 'closed' | 'open';
  verified?: 'verified' | 'unverified';
}

/** Row of public.intake_proposals. */
export interface IntakeProposal {
  id: Uuid;
  run_id: Uuid | null;
  kind: IntakeKind;
  status: IntakeStatus;
  fingerprint: string;
  summary: string;
  reason: string;
  confidence: Confidence;
  project_guess: boolean;
  payload: Record<string, unknown>;
  baseline: Timestamp | null;
  evidence: Evidence[];
  first_seen: Timestamp;
  last_seen: Timestamp;
  decided_at: Timestamp | null;
  dismiss_reason: DismissReason | null;
  applied_table: string | null;
  applied_id: Uuid | null;
}

/** Row of public.intake_runs. */
export interface IntakeRun {
  id: Uuid;
  trigger: 'schedule' | 'catchup' | 'manual';
  started_at: Timestamp;
  finished_at: Timestamp | null;
  window_from: Timestamp;
  window_to: Timestamp;
  status: 'running' | 'ok' | 'failed';
  counts: Record<string, number>;
  held_back: string | null;
  error: string | null;
  actor: string;
}

// ---------------------------------------------------------------- normalising

// Apostrophe-like marks, written as \u escapes so no look-alike character sits in the source:
// ' (ASCII), U+2018 and U+2019 (curly quotes), U+02BB, U+02BC and U+02B9 (modifier letters used in
// Uzbek o' g'), backtick, U+00B4 (acute accent), U+2032 (prime). They are dropped, not turned into
// spaces, so o'zgarish, o<U+02BB>zgarish and o<U+2019>zgarish all become "ozgarish". NFKC turns
// U+00B4 into a space plus U+0301, so that pair is dropped too (this also drops Russian stress marks,
// which NFKC cannot compose).
const APOSTROPHES = /['\u2018\u2019\u02BB\u02BC\u02B9`\u00B4\u2032]| ?\u0301/g;
// Zero-width characters and the soft hyphen.
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;

/**
 * The one normaliser behind both titles (fingerprints) and snippet matching: Unicode-normalised
 * (NFKC turns NBSP and similar into plain spaces), lower-cased (Cyrillic included, ё folded to е),
 * apostrophe variants unified, punctuation removed, whitespace collapsed.
 */
export function normaliseTitle(s: string): string {
  return String(s)
    .normalize('NFKC')
    .replace(APOSTROPHES, '')
    .replace(INVISIBLE, '')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Ids and statuses compare case-insensitively (validatePayload accepts uppercase uuids), so the same
// task always gets the same fingerprint and cannot slip past the unique index or a dismissal.
const lower = (v: string | undefined): string => (v ?? '').toLowerCase();

export function fingerprintOf(
  kind: IntakeKind,
  p: { task_id?: string; status?: string; project_id?: string | null; title?: string; name?: string },
): string {
  switch (kind) {
    case 'mark_done':
      return `mark_done|task:${lower(p.task_id)}`;
    case 'set_status':
      return `set_status|task:${lower(p.task_id)}|${lower(p.status)}`;
    case 'new_task':
      return `new_task|project:${p.project_id ? lower(p.project_id) : 'personal'}|${normaliseTitle(p.title ?? '')}`;
    case 'new_project':
      return `new_project|${normaliseTitle(p.name ?? '')}`;
  }
}

// ---------------------------------------------------------------- payload

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

/** A real calendar date, YYYY-MM-DD (rejects 2026-02-30 and anything with a time part). */
function isDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1) return false;
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const MAX_TITLE = 200;
const MAX_TEXT = 1000;
const TARGET_STATUSES = ['todo', 'doing', 'blocked'] as const;

type FieldCheck = (v: unknown) => string | null; // null = fine, else what is wrong

// NUL cannot be stored in Postgres text or jsonb; a lone surrogate is not valid Unicode and breaks
// JSON encoding on the way to the database.
// LOOKBEHIND NOTE: this module is bundled into the web app (Today imports InboxChip, which imports it).
// An engine without regex lookbehind (iOS before 16.4) fails to PARSE a regex literal that has one, which
// would break the whole bundle for every user. So every pattern with a lookbehind is a source string
// compiled with `new RegExp` on first use (cached in a module-level `let`), never a literal and never at
// import: importing this file cannot throw. Do not turn them back into literals.
const BAD_CHARS_SOURCE = String.raw`\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]`;
let badCharsRe: RegExp | undefined;
const hasBadChars = (v: string): boolean => (badCharsRe ??= new RegExp(BAD_CHARS_SOURCE)).test(v);

/** `named` = a title or name: it must still have a letter or digit after normaliseTitle (it is the fingerprint). */
const text =
  (max: number, named: boolean, nullable: boolean): FieldCheck =>
  (v) => {
    if (v === null) return nullable ? null : 'must not be null';
    if (typeof v !== 'string') return 'must be a string';
    if (hasBadChars(v)) return 'must not contain NUL or broken Unicode';
    if (named && normaliseTitle(v) === '') return 'must contain a letter or a digit';
    if (v.length > max) return `must be at most ${max} characters`;
    return null;
  };
const uuid =
  (nullable: boolean): FieldCheck =>
  (v) => (v === null ? (nullable ? null : 'must not be null') : isUuid(v) ? null : 'must be a uuid');

const FIELDS: Record<IntakeKind, { keys: Record<string, FieldCheck>; required: string[] }> = {
  new_task: {
    keys: {
      title: text(MAX_TITLE, true, false),
      notes: text(MAX_TEXT, false, true),
      project_id: uuid(true),
      area: (v) => ((AREAS as readonly unknown[]).includes(v) ? null : `must be one of ${AREAS.join(', ')}`),
      due_date: (v) => (v === null || isDate(v) ? null : 'must be a real date YYYY-MM-DD or null'),
      assignee_id: uuid(true),
      waiting_flag: (v) => (typeof v === 'boolean' ? null : 'must be true or false'),
    },
    required: ['title'],
  },
  mark_done: { keys: { task_id: uuid(false) }, required: ['task_id'] },
  set_status: {
    keys: {
      task_id: uuid(false),
      status: (v) => ((TARGET_STATUSES as readonly unknown[]).includes(v) ? null : `must be one of ${TARGET_STATUSES.join(', ')}`),
    },
    required: ['task_id', 'status'],
  },
  new_project: {
    keys: {
      name: text(MAX_TITLE, true, false),
      description: text(MAX_TEXT, false, true),
      next_step: text(MAX_TEXT, false, true),
    },
    required: ['name'],
  },
};

/**
 * Whitelist and type-check a card payload before it is stored or shown. Extra keys are rejected, not
 * dropped. Keys and values are returned exactly as given: the Accept function reads the presence of
 * an assignee_id key (even null) as "assignee decided", so nothing is added or normalised here.
 */
export function validatePayload(
  kind: IntakeKind,
  payload: unknown,
): { ok: true; payload: Record<string, unknown> } | { ok: false; error: string } {
  // INTAKE_KINDS, not a lookup on FIELDS: 'constructor', 'toString' and '__proto__' are "found" there.
  if (!(INTAKE_KINDS as readonly unknown[]).includes(kind)) return { ok: false, error: `unknown kind "${String(kind)}"` };
  const spec = FIELDS[kind];
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, error: 'payload must be an object' };
  }
  const obj = payload as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!Object.prototype.hasOwnProperty.call(spec.keys, key)) return { ok: false, error: `key "${key}" is not allowed for ${kind}` };
  }
  for (const key of spec.required) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return { ok: false, error: `${kind}: "${key}" is required` };
  }
  for (const key of Object.keys(obj)) {
    const problem = spec.keys[key](obj[key]);
    if (problem) return { ok: false, error: `${kind}: "${key}" ${problem}` };
  }
  if (kind === 'new_task' && obj.waiting_flag === true && obj.assignee_id != null) {
    return { ok: false, error: 'new_task: a waiting task must be unassigned (waiting_flag with assignee_id)' };
  }
  return { ok: true, payload: { ...obj } };
}

// ---------------------------------------------------------------- snippets

const REDACTED = '[redacted]';
const BOUNDARY = String.raw`(?<![\p{L}\p{N}_])`;
const TOKEN_CHARS = 'A-Za-z0-9+/_-';

// Order matters: specific shapes first, the catch-all long tokens last. Both lists are built on first use
// (see the LOOKBEHIND NOTE above); the global regexes are safe to reuse because String.replace resets lastIndex.
let specificSecretPatterns: RegExp[] | undefined;
const specificSecrets = (): RegExp[] =>
  (specificSecretPatterns ??= [
    new RegExp(String.raw`${BOUNDARY}sb_secret_[A-Za-z0-9_-]+`, 'gu'),
    new RegExp(String.raw`${BOUNDARY}github_pat_[A-Za-z0-9_]{4,}`, 'gu'),
    new RegExp(String.raw`${BOUNDARY}gh[pousr]_[A-Za-z0-9]{4,}`, 'gu'),
    new RegExp(String.raw`${BOUNDARY}sk-[A-Za-z0-9_-]{6,}`, 'gu'),
    new RegExp(String.raw`${BOUNDARY}eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){0,2}`, 'gu'),
    new RegExp(String.raw`${BOUNDARY}Bearer\s+[A-Za-z0-9._~+/=-]{8,}`, 'giu'),
    // a password word followed by its value: "password: x", "parol x", "пароль: x", "password is x"
    new RegExp(
      String.raw`${BOUNDARY}(?:password|passwd|pwd|parol|пароль|парол)\p{L}*[\s:=\-\u2013\u2014]+(?:(?:is|это)\s+)?\S+`,
      'giu',
    ),
    // a 4-8 digit number after code / код / kod
    new RegExp(String.raw`${BOUNDARY}(?:code|код|kod)\p{L}*[\s:=#\-]*\d{4,8}(?!\d)`, 'giu'),
  ]);

// The catch-alls: any long run that looks like a key. They also match legitimate identifiers (a commit
// hash, a dashed uuid), so callers that mask an identifier can leave them out (maskSecrets, generic: false).
let genericSecretPatterns: RegExp[] | undefined;
const genericSecrets = (): RegExp[] =>
  (genericSecretPatterns ??= [
    // long hex (hashes, keys)
    new RegExp(String.raw`(?<![A-Za-z0-9])[0-9a-fA-F]{32,}(?![A-Za-z0-9])`, 'gu'),
    // long base64-like tokens: 32+ characters mixing letters and digits
    new RegExp(
      String.raw`(?<![${TOKEN_CHARS}])(?=[${TOKEN_CHARS}]*\d)(?=[${TOKEN_CHARS}]*[A-Za-z])[${TOKEN_CHARS}]{32,}={0,2}(?![${TOKEN_CHARS}])`,
      'gu',
    ),
  ]);

/**
 * Mask secrets with [redacted] and change nothing else. `generic: false` leaves out the catch-all
 * patterns for long hex and base64-like runs, for an identifier that is long by nature (a ref, a link path).
 */
export function maskSecrets(s: string, opts: { generic?: boolean } = {}): string {
  let out = String(s);
  for (const re of specificSecrets()) out = out.replace(re, REDACTED);
  if (opts.generic !== false) for (const re of genericSecrets()) out = out.replace(re, REDACTED);
  return out;
}

/** Collapse whitespace, mask secrets with [redacted], cut to MAX_SNIPPET characters (ending in …). */
export function redactSnippet(s: string): string {
  let out = maskSecrets(String(s).replace(/\s+/g, ' ').trim());
  if (out.length > MAX_SNIPPET) {
    let cut = out.slice(0, MAX_SNIPPET - 1);
    const last = cut.charCodeAt(cut.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1); // do not leave half a surrogate pair
    out = `${cut}…`;
  }
  return out;
}

/**
 * Is the snippet a quote of the source, ignoring case, whitespace, punctuation and apostrophe
 * variants, and a leading or trailing ellipsis? An empty snippet never matches. Call it on the
 * snippet as the model quoted it, before redactSnippet (which rewrites secrets).
 */
export function snippetInSource(snippet: string, source: string): boolean {
  const trimmed = String(snippet).trim().replace(/^(?:…|\.{3})+/, '').replace(/(?:…|\.{3})+$/, '');
  const needle = normaliseTitle(trimmed);
  if (needle === '') return false;
  return normaliseTitle(source).includes(needle);
}

// ---------------------------------------------------------------- scope and report

// Home Alliance (the owner's employer) material is never read into HQ. These lists are deliberately
// OVER-INCLUSIVE: a personal finding lost to an over-broad rule is harmless, a Home Alliance leak is not.
// Every comparison is case-insensitive; uri forms have backslashes turned into slashes first.

/** Client ids of the brain that mean Home Alliance. `cli_home_alliance` is the brain's real id (name "Home Alliance", aliases HA, Home Alliance Inc). */
export const HOME_ALLIANCE_CLIENT_IDS = ['cli_home_alliance'] as const;

/**
 * Pieces of a source uri that mean Home Alliance work: the hub folder, and the hub's task sessions (the
 * folder Desktop/claude/tasks and everything under it, the root folder included: a claude_code source_uri names it as `...C--Users-<name>-Desktop-claude-tasks[-<task>]/...jsonl`,
 * a plain path as `...\Desktop\claude\tasks\<task>`).
 */
export const HOME_ALLIANCE_URI_FRAGMENTS = ['ha-ppl-ecosystem', '-desktop-claude-tasks', 'desktop/claude/tasks', 'ha-licence-audit'] as const;

/** The brain's Slack is the Home Alliance work workspace: nothing from Slack is read. */
export const HOME_ALLIANCE_SOURCE_TYPES = ['slack_message', 'slack_file'] as const;

/** The uri as written and percent-decoded, lower-cased, with backslashes as slashes. */
function uriForms(uri: string): string[] {
  const forms = [uri];
  try {
    forms.push(decodeURIComponent(uri));
  } catch {
    // not valid percent-encoding: only the raw form is checked
  }
  return forms.map((u) => u.toLowerCase().replace(/\\/g, '/'));
}

/** Home Alliance material is never read into HQ. */
export function isOutOfScope(meta: { client_ids?: string[]; source_uri?: string; source_type?: string }): boolean {
  const clients = (meta.client_ids ?? []).map((c) => String(c).toLowerCase());
  if (HOME_ALLIANCE_CLIENT_IDS.some((id) => clients.includes(id))) return true;
  const type = (meta.source_type ?? '').toLowerCase();
  if ((HOME_ALLIANCE_SOURCE_TYPES as readonly string[]).includes(type)) return true;
  return uriForms(meta.source_uri ?? '').some((u) => HOME_ALLIANCE_URI_FRAGMENTS.some((f) => u.includes(f)));
}

// ---------------------------------------------------------------- evidence refs

/** What a ref points at: a brain document, or a GitHub pull request. */
export type EvidenceRef = { kind: 'brain'; id: string } | { kind: 'github'; repo: string; number: number };

const BRAIN_PREFIX = 'brain:';

/**
 * The ONLY accepted ref shapes: `brain:<doc_id>` (any letter case, an optional `#chunk` after the id) and a
 * GitHub PR (`owner/repo#12` or a github.com PR URL). The shape decides, whatever `source` says. Anything
 * else is null: no source can check it, and an unchecked ref is a way around the scope and quote checks.
 * A `brain:` ref with no id comes back with id '' (a brain ref that points at nothing).
 */
export function parseEvidenceRef(ref: string): EvidenceRef | null {
  const r = String(ref).trim();
  if (r.toLowerCase().startsWith(BRAIN_PREFIX)) return { kind: 'brain', id: r.slice(BRAIN_PREFIX.length).split('#')[0]!.trim() };
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(r) ?? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i.exec(r);
  if (!m) return null;
  const [owner, name] = m[1]!.split('/');
  if (/^\.+$/.test(owner!) || /^\.+$/.test(name!)) return null; // "." and ".." would walk the API path
  const number = Number(m[2]);
  return Number.isSafeInteger(number) && number > 0 ? { kind: 'github', repo: m[1]!, number } : null;
}

const LINE_PARTS: [IntakeKind, string, string][] = [
  ['new_task', 'task', 'tasks'],
  ['mark_done', 'looks done', 'looks done'],
  ['set_status', 'status change', 'status changes'],
  ['new_project', 'project', 'projects'],
];

/** The run's only output: a counted sentence, or exactly NO_REPORT when nothing new was filed. */
export function intakeLine(created: Record<IntakeKind, number>): string {
  const parts: string[] = [];
  let total = 0;
  for (const [kind, one, many] of LINE_PARTS) {
    const n = created[kind] ?? 0;
    if (n <= 0) continue;
    total += n;
    parts.push(`${n} ${n === 1 ? one : many}`);
  }
  return total === 0 ? 'NO_REPORT' : `HQ Inbox: ${total} new — ${parts.join(', ')}`;
}
