// HQ360 auto-intake, connector core: open a run (intakeStart), file one finding (propose), close the
// run (intakeFinish). Design: docs/2026-12-09-hq360-auto-intake-design.md (sections 1, 3 and 4).
// The model judges; this file enforces the rules that must hold every time: the shape of a finding
// and of its evidence, the target a card assumes, merging into an open card, the 30-day suppression
// of dismissed findings, evidence checked against its real source, the cap per run.
//
// Local connector only: the three functions refuse any viewer but the service-owner, and hosted.ts
// never imports this file (hq.ts takes only its types). It must stay portable: no Node-only modules.
// The writes are to intake_runs and intake_proposals only (007_intake.sql); a card never touches
// tasks or projects: that is the Accept step, run by the owner in the app.
import {
  CONFIDENCES,
  EVIDENCE_SOURCES,
  EXPIRE_DAYS,
  FIRST_LOOKBACK_DAYS,
  INTAKE_KINDS,
  MAX_NEW_PER_RUN,
  OVERLAP_HOURS,
  SUPPRESS_DAYS,
  fingerprintOf,
  intakeLine,
  maskSecrets,
  normaliseTitle,
  parseEvidenceRef,
  redactSnippet,
  validatePayload,
  type Confidence,
  type Evidence,
  type IntakeKind,
  type IntakeProposal,
  type IntakeRun,
} from '../../shared/intake';
import { HqError, NOT_AVAILABLE, fail, type HqContext } from './hq';

/** What the source says about one piece of evidence (verify.ts implements it; the context carries it). */
export type EvidenceCheck = 'verified' | 'unverified' | 'not_found' | 'excluded';
export type EvidenceVerifier = (e: Evidence) => Promise<EvidenceCheck>;

export interface ProposeInput {
  run_id: string;
  kind: IntakeKind;
  summary: string;
  reason: string;
  confidence: Confidence;
  project_guess?: boolean;
  payload: unknown;
  evidence: Evidence[];
}

export interface ProposeResult {
  result: 'created' | 'merged' | 'suppressed' | 'held_back' | 'rejected';
  id?: string;
  why?: string;
}

export interface IntakeStartResult {
  run_id: string;
  window_from: string;
  window_to: string;
  open_cards: IntakeProposal[];
  recently_decided: { kind: IntakeKind; summary: string; status: string; decided_at: string | null; dismiss_reason: string | null }[];
  dismissals_30d: { kind: IntakeKind; summary: string; dismiss_reason: string | null }[];
  held_back: string | null;
}

export interface IntakeFinishResult {
  line: string;
  created: Record<IntakeKind, number>;
  merged: number;
  suppressed: number;
  held_back: number;
}

// ---------------------------------------------------------------- constants

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The spec's "last 14 days" for cards decided and for tasks done in HQ (EXPIRE_DAYS is the same figure for open cards). */
const RECENT_DAYS = 14;
const TRIGGERS = ['schedule', 'catchup', 'manual'] as const;
const PAGE = 1000;
/** Rows of the context lists handed to the model (newest first); the lists are examples, not a ledger. */
const LIST_LIMIT = 200;
/** Runs looked at for the held-back text of the previous run. */
const RUN_LOOKBACK = 20;

const MAX_SUMMARY = 140;
const MAX_REASON = 1000;
const MAX_REF = 500;
const MAX_LINK = 1000;
/** A longer raw quote is refused; up to this length it is accepted, checked as quoted, then cut to MAX_SNIPPET. */
const MAX_RAW_SNIPPET = 4000;
const MAX_EVIDENCE_PER_CALL = 10;
const MAX_ERROR = 1000;
/** A run still 'running' after this long has crashed (a check takes minutes): it is closed as failed ('abandoned'). */
const ABANDON_HOURS = 12;
/** Held-back summaries written out in full on a run; further ones are only counted ("+N more"), so the text cannot grow without bound. */
const MAX_HELD_BACK_LINES = 40;
/** The payload fields that carry free text from the model: shown on the card and copied into HQ on Accept. */
const PAYLOAD_TEXT_KEYS = ['title', 'name', 'notes', 'description', 'next_step'] as const;

// Same test as shared/intake.ts applies to payload text: NUL cannot be stored in Postgres text or
// jsonb, and a lone surrogate breaks the JSON on its way there.
const BAD_CHARS = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const BAD_CHARS_ALL = new RegExp(BAD_CHARS.source, 'g');
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (ms: number) => new Date(ms).toISOString();
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** Free text from the model that must not break the write: NUL and broken Unicode become U+FFFD. */
const scrub = (s: string) => s.replace(BAD_CHARS_ALL, String.fromCharCode(0xfffd));

function requireOwner(ctx: HqContext): void {
  if (ctx.viewer.kind !== 'service-owner') throw new HqError(NOT_AVAILABLE, 'forbidden');
}

function requireRunId(id: unknown, what: string): string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw new HqError(`${what}: run_id must be a uuid`, 'bad_id');
  return id.toLowerCase();
}

// ---------------------------------------------------------------- one call at a time per run

// The cap, the held-back text and the run's tallies are read, decided and written back. Two calls
// for one run in flight at once (a model may file in parallel) would each see room under the cap or
// the same tally. Calls for one run therefore queue up here; other runs are not delayed.
const tails = new Map<string, Promise<unknown>>();

function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const run = (tails.get(key) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  tails.set(key, tail);
  void tail.then(() => {
    if (tails.get(key) === tail) tails.delete(key);
  });
  return run;
}

// ---------------------------------------------------------------- database helpers

type Select = ReturnType<ReturnType<HqContext['db']['from']>['select']>;

/** All rows of a filtered select, paged (PostgREST caps a response), in a stable order. */
async function allRows<T>(ctx: HqContext, table: string, cols: string, what: string, filter: (q: Select) => Select): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await filter(ctx.db.from(table).select(cols)).order('id').range(from, from + PAGE - 1);
    if (error) fail(error, what);
    const page = (data ?? []) as T[];
    out.push(...page);
    if (page.length < PAGE) return out;
  }
}

async function rowById<T>(ctx: HqContext, table: string, cols: string, id: string, what: string): Promise<T | null> {
  const { data, error } = await ctx.db.from(table).select(cols).eq('id', id).maybeSingle();
  if (error) fail(error, what);
  return (data as T | null) ?? null;
}

async function loadRun(ctx: HqContext, id: string, what: string): Promise<IntakeRun> {
  const run = await rowById<IntakeRun>(ctx, 'intake_runs', '*', id, `${what}: read run`);
  if (!run) throw new HqError(`${what}: no run with id ${id}`, 'not_found');
  return run;
}

// ---------------------------------------------------------------- reading a finding

class Bad extends Error {}
const bad = (why: string): never => {
  throw new Bad(why);
};

/** A text field: a string with no NUL or broken Unicode, not empty once trimmed, at most `max` characters. */
function textField(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string') return bad(`${what} must be text`);
  if (BAD_CHARS.test(v)) return bad(`${what} must not contain NUL or broken Unicode`);
  if (v.trim() === '') return bad(`${what} must not be empty`);
  if (v.length > max) return bad(`${what} must be at most ${max} characters`);
  return v;
}

const WHEN_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?([Zz]|[+-]\d{2}:?\d{2}))?$/;

/**
 * The instant of an evidence date: a real calendar day (YYYY-MM-DD, read as UTC) or a date-time that
 * names its zone (Z or an offset). A date-time without a zone is refused: its meaning would depend on
 * the clock of the machine that reads it. Null when it is not one of those.
 */
function whenMs(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = WHEN_RE.exec(s.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2000 || y > 2100) return null;
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (day.getUTCFullYear() !== y || day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d) return null;
  if (m[4] === undefined) return day.getTime();
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const sec = Number(m[6] ?? 0);
  if (h > 23 || mi > 59 || sec > 59) return null;
  let offset = 0;
  const z = m[8];
  if (z !== 'Z' && z !== 'z') {
    const oh = Number(z.slice(1, 3));
    const om = Number(z.slice(-2));
    if (oh > 23 || om > 59) return null;
    offset = (z[0] === '-' ? -1 : 1) * (oh * 60 + om);
  }
  const ms = m[7] ? Number(m[7].padEnd(3, '0').slice(0, 3)) : 0;
  return Date.UTC(y, mo - 1, d, h, mi, sec, ms) - offset * 60_000;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** The latest instant an evidence date can mean: the end of the day for a date-only value, else the instant itself. */
function whenLatestMs(s: string): number | null {
  const ms = whenMs(s);
  if (ms === null) return null;
  return DATE_ONLY_RE.test(s.trim()) ? ms + DAY - 1 : ms;
}

function isHttpUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * A link must not carry a secret, and a mangled link is worse than none, so one that does is refused
 * rather than masked: credentials in the URL, a known token shape or a password anywhere, or any
 * key-like run in the query or fragment. A long hash in the path (a commit link) is not a secret.
 */
function linkHasSecret(link: string): boolean {
  const u = new URL(link); // isHttpUrl has already accepted it
  if (u.username !== '' || u.password !== '') return true;
  let decoded = link;
  try {
    decoded = decodeURIComponent(link);
  } catch {
    // not valid percent-encoding: it is checked as written
  }
  return [link, decoded].some((text) => {
    const cut = text.search(/[?#]/);
    const path = cut === -1 ? text : text.slice(0, cut);
    const rest = cut === -1 ? '' : text.slice(cut);
    return maskSecrets(path, { generic: false }) !== path || maskSecrets(rest) !== rest;
  });
}

/** One piece of evidence, rebuilt from the fields we know: nothing else the model sent is carried along. */
function evidenceItem(v: unknown, i: number, nowMs: number): Evidence {
  const at = `evidence[${i}]`;
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return bad(`${at} must be an object`);
  const o = v as Record<string, unknown>;
  if (!(EVIDENCE_SOURCES as readonly unknown[]).includes(o.source)) return bad(`${at}.source must be one of ${EVIDENCE_SOURCES.join(', ')}`);
  const out: Evidence = {
    source: o.source as Evidence['source'],
    ref: textField(o.ref, `${at}.ref`, MAX_REF).trim(),
    at: textField(o.at, `${at}.at`, 40).trim(),
    snippet: textField(o.snippet, `${at}.snippet`, MAX_RAW_SNIPPET),
  };
  // The only refs a source can check: brain:<doc_id> and a GitHub PR. Anything else (a made-up tg: ref, a bare id)
  // would reach neither the Home Alliance scope check nor the quote check, so it is refused up front, whatever
  // the verifier is, and the source label does not matter.
  const ref = parseEvidenceRef(out.ref);
  if (ref === null || (ref.kind === 'brain' && ref.id === '')) {
    return bad(`${at}.ref must be brain:<doc_id> or owner/repo#N (a brain document id, or a GitHub pull request as owner/repo#12 or its github.com URL); got "${out.ref.slice(0, 80)}"`);
  }
  const when = whenMs(out.at);
  if (when === null) {
    return bad(`${at}.at must be a real date (YYYY-MM-DD) or a date-time with Z or an offset, for example 2026-12-08T16:40:00Z`);
  }
  // A day of allowance for a clock that runs ahead; further than that, the date is wrong.
  if (when > nowMs + DAY) return bad(`${at}.at is in the future (more than a day ahead of now): ${out.at}`);
  if (o.link !== undefined) {
    const link = textField(o.link, `${at}.link`, MAX_LINK).trim();
    if (!isHttpUrl(link)) return bad(`${at}.link must be an http or https URL`);
    if (linkHasSecret(link)) return bad(`${at}.link contains a secret; send the evidence without a link`);
    out.link = link;
  }
  if (o.claim !== undefined) {
    if (o.claim !== 'merged' && o.claim !== 'closed' && o.claim !== 'open') return bad(`${at}.claim must be merged, closed or open`);
    out.claim = o.claim;
  }
  return out;
}

interface Finding {
  kind: IntakeKind;
  summary: string;
  reason: string;
  confidence: Confidence;
  project_guess: boolean;
  payload: Record<string, unknown>;
  /** snippets as the model quoted them: the verifier sees these; the card keeps the redacted ones */
  evidence: Evidence[];
}

/** Everything that can be checked without the database. Returns the finding, or what is wrong with it. */
function readFinding(input: unknown, nowMs: number): { ok: true; finding: Finding } | { ok: false; why: string } {
  try {
    if (input === null || typeof input !== 'object') return bad('a finding must be an object');
    const i = input as Record<string, unknown>;
    const kind = i.kind as IntakeKind;
    const checked = validatePayload(kind, i.payload);
    if (!checked.ok) return bad(checked.error);
    // The payload text is shown on the card and copied into tasks and projects on Accept, so secrets are masked
    // here like a ref's (known token shapes only: an id or a commit hash in a note is left alone). A title that
    // masking changes is kept as masked, not rejected. It is checked again: [redacted] can be longer than the secret.
    const masked: Record<string, unknown> = { ...checked.payload };
    for (const key of PAYLOAD_TEXT_KEYS) if (typeof masked[key] === 'string') masked[key] = maskSecrets(masked[key] as string, { generic: false });
    const payload = validatePayload(kind, masked);
    if (!payload.ok) return bad(`${payload.error} (after secrets in the text were masked)`);
    // Free text that is stored and shown (and, for a summary, copied into the run's held-back text) is masked like a snippet.
    const summary = maskSecrets(textField(i.summary, 'summary', MAX_SUMMARY * 4).replace(/\s+/g, ' ').trim());
    if (summary.length > MAX_SUMMARY) return bad(`summary must be at most ${MAX_SUMMARY} characters`);
    const reason = maskSecrets(textField(i.reason, 'reason', MAX_REASON).trim());
    if (!(CONFIDENCES as readonly unknown[]).includes(i.confidence)) return bad(`confidence must be one of ${CONFIDENCES.join(', ')}`);
    if (i.project_guess !== undefined && typeof i.project_guess !== 'boolean') return bad('project_guess must be true or false');
    if (!Array.isArray(i.evidence) || i.evidence.length === 0) return bad('evidence is required: at least one item with a source and a date');
    if (i.evidence.length > MAX_EVIDENCE_PER_CALL) return bad(`evidence must have at most ${MAX_EVIDENCE_PER_CALL} items per call`);
    return {
      ok: true,
      finding: {
        kind,
        summary,
        reason,
        confidence: i.confidence as Confidence,
        project_guess: i.project_guess === true,
        payload: payload.payload,
        evidence: i.evidence.map((e, n) => evidenceItem(e, n, nowMs)),
      },
    };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, why: e.message };
    throw e;
  }
}

const rejected = (why: string): ProposeResult => ({ result: 'rejected', why });

// ---------------------------------------------------------------- the target a card assumes

type Target = { ok: true; baseline: string | null } | { ok: false; why: string };
const ok = (baseline: string | null = null): Target => ({ ok: true, baseline });
const no = (why: string): Target => ({ ok: false, why });

interface TaskLite {
  id: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}

/**
 * The target must exist and be in the state the card assumes (design section 3), and the same thing
 * must not already be in HQ. A mark_done or set_status card stores the task's updated_at, verbatim,
 * as its baseline: Accept compares it exactly (migration 007).
 */
async function checkTarget(ctx: HqContext, f: Finding, nowMs: number): Promise<Target> {
  const p = f.payload;
  switch (f.kind) {
    case 'mark_done':
    case 'set_status': {
      const task = await rowById<TaskLite>(ctx, 'tasks', 'id, title, status, created_at, updated_at', String(p.task_id).toLowerCase(), 'check task');
      if (!task) return no('task not found in HQ (it may have been deleted)');
      if (task.status === 'done') return no('task is already done');
      if (f.kind === 'set_status') {
        if (task.status === p.status) return no(`task already has the status "${task.status}"`);
        return ok(task.updated_at);
      }
      // "Looks done" needs proof of completion newer than the task: all of it older means it is about something earlier.
      const created = Date.parse(task.created_at);
      // A date-only value can be from any hour of its day, so it counts as that day's end.
      if (!Number.isNaN(created) && f.evidence.every((e) => (whenLatestMs(e.at) ?? 0) < created)) return no('evidence is older than the task');
      return ok(task.updated_at);
    }
    case 'new_task': {
      const projectId = typeof p.project_id === 'string' ? p.project_id.toLowerCase() : null;
      if (projectId && !(await rowById(ctx, 'projects', 'id', projectId, 'check project'))) return no('project not found in HQ');
      if (typeof p.assignee_id === 'string' && !(await rowById(ctx, 'people', 'id', p.assignee_id.toLowerCase(), 'check assignee'))) {
        return no('assignee is not a person in HQ');
      }
      const wanted = normaliseTitle(String(p.title));
      const inProject = (q: Select) => (projectId ? q.eq('project_id', projectId) : q.is('project_id', null));
      const open = await allRows<TaskLite>(ctx, 'tasks', 'id, title', 'check HQ tasks', (q) => inProject(q).neq('status', 'done'));
      const done = await allRows<TaskLite>(ctx, 'tasks', 'id, title', 'check HQ tasks', (q) =>
        inProject(q).eq('status', 'done').gte('done_at', iso(nowMs - RECENT_DAYS * DAY)),
      );
      if ([...open, ...done].some((t) => normaliseTitle(t.title) === wanted)) return no('this task is already in HQ (open, or done in the last 14 days)');
      return ok();
    }
    case 'new_project': {
      const wanted = normaliseTitle(String(p.name));
      const all = await allRows<{ id: string; name: string }>(ctx, 'projects', 'id, name', 'check HQ projects', (q) => q);
      if (all.some((x) => normaliseTitle(x.name) === wanted)) return no('a project with this name is already in HQ');
      return ok();
    }
  }
}

// ---------------------------------------------------------------- evidence

/** A verifier's answer, or "scope_unknown": the source that could say whether the item is out of scope could not be asked. */
type Verdict = EvidenceCheck | 'scope_unknown';

/**
 * Each item against its real source. Only an answer of verified earns the badge. With no verifier on
 * the context every item is unverified (the local connector always supplies one). A verifier that
 * throws leaves github and other evidence unverified, but fails closed for the brain: a Home Alliance
 * document must never produce a card, so an item whose scope cannot be checked is not filed.
 */
async function verifyAll(ctx: HqContext, items: Evidence[], reasons: string[] = []): Promise<Verdict[]> {
  return Promise.all(
    items.map(async (e): Promise<Verdict> => {
      if (!ctx.verify) return 'unverified';
      try {
        return await ctx.verify({ ...e });
      } catch (err) {
        if (e.source !== 'brain' && !e.ref.trim().toLowerCase().startsWith('brain:')) return 'unverified';
        // Only a reason an error carries on purpose (fixed text, no source data) is passed on; its own message never is.
        const safe = (err as { safeReason?: unknown } | null)?.safeReason;
        if (typeof safe === 'string' && safe) reasons.push(safe.slice(0, 200));
        return 'scope_unknown';
      }
    }),
  );
}

/**
 * The run's held-back text with one more summary: one summary per line, the first MAX_HELD_BACK_LINES in
 * full, then a last line "+N more" that only counts. Summaries have no line break (readFinding collapses them).
 */
function withHeldBack(text: string | null, summary: string): string {
  const lines = text ? text.split('\n') : [];
  let more = 0;
  const m = /^\+(\d+) more$/.exec(lines[lines.length - 1] ?? '');
  if (m) {
    more = Number(m[1]);
    lines.pop();
  }
  if (more === 0 && lines.length < MAX_HELD_BACK_LINES) lines.push(summary);
  else more += 1;
  if (more > 0) lines.push(`+${more} more`);
  return lines.join('\n');
}

/** The same proof twice: the same ref at the same instant. */
const evidenceKey = (e: Evidence) => `${e.ref}\u0000${whenMs(e.at) ?? e.at}`;

/** The items of `fresh` that are not in `have` yet, each proof once. */
function newEvidence(have: Evidence[], fresh: Evidence[]): Evidence[] {
  const seen = new Set(have.map(evidenceKey));
  const out: Evidence[] = [];
  for (const e of fresh) {
    const key = evidenceKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

// ---------------------------------------------------------------- the run's tallies

/** Adds one to a tally kept on the run row (merged, suppressed, held_back: no card carries them), with any extra columns. */
async function tally(ctx: HqContext, run: IntakeRun, key: 'merged' | 'suppressed' | 'held_back', extra: Record<string, unknown> = {}): Promise<void> {
  const counts: Record<string, number> = { ...(run.counts ?? {}) };
  counts[key] = num(counts[key]) + 1;
  const { error } = await ctx.db.from('intake_runs').update({ counts, ...extra }).eq('id', run.id).eq('status', 'running');
  if (error) fail(error, 'record intake run');
}

// ---------------------------------------------------------------- intakeStart

/** The held-back text the next run is owed: the most recent run's, unless a finished run took everything up. */
function carriedOver(runs: { status: string; held_back: string | null }[]): string | null {
  for (const r of runs) {
    if (r.held_back && r.held_back.trim() !== '') return r.held_back;
    // A finished run with nothing held back took the earlier leftovers up. A failed or unfinished one
    // proves nothing, so look further back: nothing it was handed may be lost.
    if (r.status === 'ok') return null;
  }
  return null;
}

/**
 * Opens a run and hands the model its window and its context. The window runs from the end of the
 * last successful run, minus a short overlap (the brain's ingestion lags), to now; the first run
 * looks back 7 days. A failed or unfinished run never moves it, so nothing is skipped. Open cards
 * older than 14 days expire first (marked expired, not applied), and a run still 'running' after 12
 * hours is closed as failed with the error 'abandoned' (a crashed run must not linger).
 * Before any of that it proves the brain the run will use hides Home Alliance (ctx.checkBrainExclusion, once per start): a brain
 * that does not, or a probe that fails or is not wired, means no run is opened and nothing at all is written.
 */
export async function intakeStart(ctx: HqContext, input: { trigger: 'schedule' | 'catchup' | 'manual' }): Promise<IntakeStartResult> {
  requireOwner(ctx);
  if (!(TRIGGERS as readonly unknown[]).includes(input?.trigger)) throw new HqError('intake start: trigger must be schedule, catchup or manual', 'bad_input');
  if (!ctx.checkBrainExclusion) {
    throw new HqError('intake start: no run was opened: the brain exclusion check is not configured on this connector, so it cannot be shown that the brain hides Home Alliance', 'unavailable');
  }
  try {
    await ctx.checkBrainExclusion();
  } catch (e) {
    if (e instanceof HqError) throw e;
    throw new HqError(`intake start: no run was opened: ${String((e as Error)?.message ?? 'the brain exclusion check failed').slice(0, 600)}`, 'unavailable');
  }
  const nowMs = ctx.now().getTime();

  const expired = await ctx.db
    .from('intake_proposals')
    .update({ status: 'expired' })
    .eq('status', 'open')
    .lt('first_seen', iso(nowMs - EXPIRE_DAYS * DAY));
  if (expired.error) fail(expired.error, 'expire old intake cards');

  // A run that crashed never finished: it must not linger as 'running'. Closed as failed before the window is
  // worked out (the window follows the last ok run, so this moves nothing).
  const abandoned = await ctx.db
    .from('intake_runs')
    .update({ status: 'failed', error: 'abandoned', finished_at: iso(nowMs) })
    .eq('status', 'running')
    .lt('started_at', iso(nowMs - ABANDON_HOURS * HOUR));
  if (abandoned.error) fail(abandoned.error, 'close abandoned intake runs');

  const lastOk = await ctx.db.from('intake_runs').select('window_to').eq('status', 'ok').order('window_to', { ascending: false }).limit(1);
  if (lastOk.error) fail(lastOk.error, 'read last intake run');
  const recent = await ctx.db.from('intake_runs').select('status, held_back').order('started_at', { ascending: false }).limit(RUN_LOOKBACK);
  if (recent.error) fail(recent.error, 'read intake runs');

  const endedMs = Date.parse(String(((lastOk.data ?? []) as { window_to: string }[])[0]?.window_to));
  const windowFrom = Number.isNaN(endedMs) ? nowMs - FIRST_LOOKBACK_DAYS * DAY : Math.min(endedMs - OVERLAP_HOURS * HOUR, nowMs);
  const held_back = carriedOver((recent.data ?? []) as { status: string; held_back: string | null }[]);

  const run_id = crypto.randomUUID();
  const { error } = await ctx.db.from('intake_runs').insert({
    id: run_id,
    trigger: input.trigger,
    started_at: iso(nowMs),
    window_from: iso(windowFrom),
    window_to: iso(nowMs),
    status: 'running',
    actor: ctx.actor ?? 'unknown',
  });
  if (error) fail(error, 'open intake run');

  const open = await ctx.db.from('intake_proposals').select('*').eq('status', 'open').order('first_seen', { ascending: true });
  if (open.error) fail(open.error, 'read open intake cards');
  const decided = await ctx.db
    .from('intake_proposals')
    .select('kind, summary, status, decided_at, dismiss_reason')
    .in('status', ['accepted', 'dismissed'])
    .gte('decided_at', iso(nowMs - RECENT_DAYS * DAY))
    .order('decided_at', { ascending: false })
    .limit(LIST_LIMIT);
  if (decided.error) fail(decided.error, 'read decided intake cards');
  const dismissed = await ctx.db
    .from('intake_proposals')
    .select('kind, summary, dismiss_reason')
    .eq('status', 'dismissed')
    .gte('decided_at', iso(nowMs - SUPPRESS_DAYS * DAY))
    .order('decided_at', { ascending: false })
    .limit(LIST_LIMIT);
  if (dismissed.error) fail(dismissed.error, 'read dismissed intake cards');

  return {
    run_id,
    window_from: iso(windowFrom),
    window_to: iso(nowMs),
    open_cards: (open.data ?? []) as IntakeProposal[],
    recently_decided: ((decided.data ?? []) as IntakeProposal[]).map((c) => ({
      kind: c.kind,
      summary: c.summary,
      status: c.status,
      decided_at: c.decided_at,
      dismiss_reason: c.dismiss_reason,
    })),
    dismissals_30d: ((dismissed.data ?? []) as IntakeProposal[]).map((c) => ({ kind: c.kind, summary: c.summary, dismiss_reason: c.dismiss_reason })),
    held_back,
  };
}

// ---------------------------------------------------------------- propose

/**
 * Files one finding, or says why not. The order: the shape of the finding (no database), then the
 * state of the target, then the evidence against its real source, then an open card with the same
 * fingerprint (merge) or a card dismissed in the last 30 days (suppressed), and only then a write: a
 * merge, a new card, or, when the run already made 10, a note in the run's held-back text. A finding
 * that is not valid, or whose evidence is out of scope or not there, is rejected whatever the
 * fingerprint or the cap say, and nothing (not even a tally) is written for it.
 */
export async function propose(ctx: HqContext, input: ProposeInput): Promise<ProposeResult> {
  requireOwner(ctx);
  const runId = requireRunId(input?.run_id, 'propose');
  const read = readFinding(input, ctx.now().getTime());
  if (!read.ok) return rejected(read.why);
  return serial(runId, () => fileFinding(ctx, runId, read.finding, null, true));
}

/** `checked`: the evidence as it will be stored, once it has been verified (a second pass reuses it instead of asking the sources again). */
async function fileFinding(ctx: HqContext, runId: string, f: Finding, checked: Evidence[] | null, retry: boolean): Promise<ProposeResult> {
  const run = await loadRun(ctx, runId, 'propose');
  if (run.status !== 'running') throw new HqError(`propose: run ${runId} is already ${run.status}; open a new run with hq_intake_start`, 'run_closed');
  const nowMs = ctx.now().getTime();

  const target = await checkTarget(ctx, f, nowMs);
  if (!target.ok) return rejected(target.why);

  // Every item is checked against its real source before the fingerprint is looked at, a tally is
  // kept or anything is written: a finding that is out of scope or fabricated is rejected, never
  // "suppressed" or "merged", whatever it matches.
  let stored = checked;
  if (!stored) {
    const reasons: string[] = [];
    const checks = await verifyAll(ctx, f.evidence, reasons);
    const refsWhere = (check: Verdict) => f.evidence.filter((_, i) => checks[i] === check).map((e) => e.ref);
    if (refsWhere('excluded').length > 0) {
      return rejected(`evidence is out of scope (Home Alliance, Slack, or a GitHub repository that is not on the allowlist), so no card is filed: ${refsWhere('excluded').join(', ')}`);
    }
    if (refsWhere('scope_unknown').length > 0) {
      // with a safe reason (the brain needs deploying) retrying cannot help, so the wording differs
      const why = [...new Set(reasons)].join('; ');
      return rejected(`could not verify scope of ${refsWhere('scope_unknown').join(', ')}: the brain could not be asked whether it is out of scope${why ? ` (${why})` : ''}, so no card is filed${why ? '' : '; try again later'}`);
    }
    if (refsWhere('not_found').length > 0) {
      return rejected(`evidence not found in its source (the quote or the item is not there): ${refsWhere('not_found').join(', ')}`);
    }
    // The verifier saw the ref and the snippet as quoted; the card keeps them masked (a ref is an identifier, so only known token shapes).
    stored = f.evidence.map((e, i) => ({
      ...e,
      ref: maskSecrets(e.ref, { generic: false }),
      snippet: redactSnippet(e.snippet),
      verified: checks[i] === 'verified' ? 'verified' : 'unverified',
    }));
  }

  const fingerprint = fingerprintOf(f.kind, f.payload as Parameters<typeof fingerprintOf>[1]);
  const open = await ctx.db.from('intake_proposals').select('*').eq('fingerprint', fingerprint).eq('status', 'open').limit(1);
  if (open.error) fail(open.error, 'look up intake card');
  const card = ((open.data ?? []) as IntakeProposal[])[0];

  if (!card) {
    const gone = await ctx.db
      .from('intake_proposals')
      .select('decided_at, dismiss_reason')
      .eq('fingerprint', fingerprint)
      .eq('status', 'dismissed')
      .gte('decided_at', iso(nowMs - SUPPRESS_DAYS * DAY))
      .order('decided_at', { ascending: false })
      .limit(1);
    if (gone.error) fail(gone.error, 'look up dismissed intake card');
    const dismissed = ((gone.data ?? []) as { decided_at: string; dismiss_reason: string | null }[])[0];
    if (dismissed) {
      await tally(ctx, run, 'suppressed');
      const reason = dismissed.dismiss_reason ? ` (${dismissed.dismiss_reason})` : '';
      return { result: 'suppressed', why: `dismissed on ${String(dismissed.decided_at).slice(0, 10)}${reason}; the same finding stays suppressed for ${SUPPRESS_DAYS} days` };
    }
  }

  const nowIso = iso(nowMs);

  if (card) {
    if (await mergeInto(ctx, card, stored, nowIso)) {
      await tally(ctx, run, 'merged');
      return { result: 'merged', id: card.id };
    }
    // The owner decided the card while we were merging: look again, once (it may now be suppressed).
    return retry ? fileFinding(ctx, runId, f, stored, false) : rejected('the matching card was decided while merging; propose the finding again');
  }

  const made = await ctx.db.from('intake_proposals').select('id').eq('run_id', runId);
  if (made.error) fail(made.error, 'count intake cards');
  if (((made.data ?? []) as unknown[]).length >= MAX_NEW_PER_RUN) {
    await tally(ctx, run, 'held_back', { held_back: withHeldBack(run.held_back, f.summary) });
    return { result: 'held_back', why: `this run already filed ${MAX_NEW_PER_RUN} new cards; the finding is recorded and offered again by the next run` };
  }

  const id = crypto.randomUUID();
  const { error } = await ctx.db.from('intake_proposals').insert({
    id,
    run_id: runId,
    kind: f.kind,
    status: 'open',
    fingerprint,
    summary: f.summary,
    reason: f.reason,
    confidence: f.confidence,
    project_guess: f.project_guess,
    payload: f.payload,
    baseline: target.baseline,
    evidence: newEvidence([], stored),
    first_seen: nowIso,
    last_seen: nowIso,
  });
  if (error) {
    // The unique index allows one open card per fingerprint: someone filed it between our look and our write.
    if (error.code === '23505' && retry) return fileFinding(ctx, runId, f, stored, false);
    fail(error, 'file intake card');
  }
  return { result: 'created', id };
}

/** Adds the new evidence to an open card (an identical ref at the same instant is not added twice). False when the card is no longer open. */
async function mergeInto(ctx: HqContext, card: IntakeProposal, fresh: Evidence[], nowIso: string): Promise<boolean> {
  const have = Array.isArray(card.evidence) ? card.evidence : [];
  const { data, error } = await ctx.db
    .from('intake_proposals')
    .update({ evidence: [...have, ...newEvidence(have, fresh)], last_seen: nowIso })
    .eq('id', card.id)
    .eq('status', 'open')
    .select('id');
  if (error) fail(error, 'merge into intake card');
  return Array.isArray(data) && data.length > 0;
}

// ---------------------------------------------------------------- intakeFinish

/** The answer of a finished run, from the counts saved on it. */
function finished(run: Pick<IntakeRun, 'counts'>): IntakeFinishResult {
  const c = run.counts ?? {};
  const created = Object.fromEntries(INTAKE_KINDS.map((k) => [k, num(c[k])])) as Record<IntakeKind, number>;
  return { line: intakeLine(created), created, merged: num(c.merged), suppressed: num(c.suppressed), held_back: num(c.held_back) };
}

/**
 * Closes the run. The new cards are counted from the run's own cards (run_id), so the count is what
 * the Inbox holds; merged, suppressed and held back leave no card and come from the tallies kept on
 * the run row. The line is the model's whole reply: a counted sentence, or exactly NO_REPORT. The
 * first finish wins: a second one returns the same answer and changes nothing.
 */
export async function intakeFinish(ctx: HqContext, input: { run_id: string; status: 'ok' | 'failed'; error?: string }): Promise<IntakeFinishResult> {
  requireOwner(ctx);
  const runId = requireRunId(input?.run_id, 'finish');
  if (input.status !== 'ok' && input.status !== 'failed') throw new HqError('finish: status must be ok or failed', 'bad_input');
  return serial(runId, async () => {
    const run = await loadRun(ctx, runId, 'finish');
    if (run.status !== 'running') return finished(run);

    const made = await ctx.db.from('intake_proposals').select('kind').eq('run_id', runId);
    if (made.error) fail(made.error, 'count intake cards');
    const counts: Record<string, number> = { ...(run.counts ?? {}) };
    for (const k of INTAKE_KINDS) counts[k] = 0;
    for (const row of (made.data ?? []) as { kind: IntakeKind }[]) if (INTAKE_KINDS.includes(row.kind)) counts[row.kind] += 1;
    for (const k of ['merged', 'suppressed', 'held_back']) counts[k] = num(counts[k]);

    // An error text can quote a request or a response: mask secrets before it is cut and stored.
    const message = input.status === 'failed' ? scrub(maskSecrets(scrub(String(input.error ?? ''))).slice(0, MAX_ERROR)).trim() || 'failed without a message' : null;
    const patch = { status: input.status, finished_at: iso(ctx.now().getTime()), counts, error: message };
    const { data, error } = await ctx.db.from('intake_runs').update(patch).eq('id', runId).eq('status', 'running').select('id');
    if (error) fail(error, 'close intake run');
    if (!Array.isArray(data) || data.length === 0) return finished(await loadRun(ctx, runId, 'finish'));
    return finished({ counts });
  });
}
