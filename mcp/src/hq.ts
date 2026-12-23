// HQ360 data tools for the MCP connector. Every tool is a plain function over an injected
// Supabase client, so tests run against a fake. Rules mirror the web app:
// - 0 rows touched is an error, never success (web/src/lib/data.ts);
// - Today, the Tashkent day and R20 "waiting on others" come from web/src/lib/today.ts and
//   tasks.ts, ranking from shared/rank.ts, money maths from shared/money.ts (not forked);
// - the service role bypasses RLS and the authorship trigger (003_authorship.sql), so created_by
//   is set explicitly to the owner (people.is_owner);
// - do_on is a private plan (006): it lives in task_plans, never on tasks. The connector reads and
//   writes only the owner's row (person_id = owner, always explicit: the service role has no
//   hq_me()), so every task it returns shows the owner's plan or null, never anyone else's.
// The connector only reads and edits data. It never sends a message of any kind.
//
// Two viewers (HqContext.viewer):
// - 'service-owner' (the local stdio connector): the service role, acting as the owner, exactly as
//   described above;
// - 'person' (the hosted connector): the caller's own token, so RLS decides. "Me" is the caller,
//   created_by is left to the authorship trigger, do_on is the caller's own task_plans row, and a
//   refusal (Postgres 42501, a 0-row write, a row that RLS hides) answers "not available to you".
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { tashkentDay } from '../../shared/rank';
import { byPerson, totals, type MoneyRow } from '../../shared/money';
import {
  AREAS,
  CURRENCIES,
  MONEY_KINDS,
  STAGES,
  TASK_SOURCES,
  TASK_STATUSES,
  VISIBILITIES,
  type Currency,
  type MoneyEntry,
  type Person,
  type Project,
  type Stage,
  type Task,
} from '../../shared/types';
import { waitingWho } from '../../web/src/lib/today';
import { canSetDoOn, dueState } from '../../web/src/lib/tasks';
import { effectiveDay, planBoard, type BoardItem } from '../../web/src/lib/plan';
import { formatRepeat, parseRepeat } from '../../web/src/lib/repeat';
import type { EvidenceVerifier } from './intake';

export const ACTORS = ['claude', 'aziz-si'] as const;
export type Actor = (typeof ACTORS)[number];

export class HqError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'HqError';
  }
}

export interface HqConfig {
  url: string;
  serviceKey: string;
  actor: Actor;
}

/** Reads the env; throws a clear error naming the variable (never its value). */
export function configFromEnv(env: Record<string, string | undefined> = process.env): HqConfig {
  const url = env.HQ_SUPABASE_URL?.trim();
  const serviceKey = env.HQ_SUPABASE_SERVICE_KEY?.trim();
  const actor = env.HQ_ACTOR?.trim();
  const missing = [!url && 'HQ_SUPABASE_URL', !serviceKey && 'HQ_SUPABASE_SERVICE_KEY', !actor && 'HQ_ACTOR'].filter(Boolean);
  if (missing.length) throw new Error(`hq-mcp: missing environment variable(s): ${missing.join(', ')}`);
  // A host that does not expand ${VAR} in its MCP config hands the text over as is; the connector would start and then answer every call with 'Invalid API key'.
  if (serviceKey && /^\$\{.*\}$/.test(serviceKey)) throw new Error('hq-mcp: HQ_SUPABASE_SERVICE_KEY is an unexpanded placeholder; set the variable in the environment of the process that starts the connector');
  if (!ACTORS.includes(actor as Actor)) throw new Error(`hq-mcp: HQ_ACTOR must be one of ${ACTORS.join(' | ')}`);
  return { url: url!.replace(/\/+$/, ''), serviceKey: serviceKey!, actor: actor as Actor };
}

/** Supabase client that sends `x-hq-actor` on every request (the activity log trusts it for service_role, R1). */
export function createHqClient(cfg: HqConfig, fetchImpl?: typeof fetch): SupabaseClient {
  return createClient(cfg.url, cfg.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { 'x-hq-actor': cfg.actor }, ...(fetchImpl ? { fetch: fetchImpl } : {}) },
  });
}

/** Who the tools act for: the owner through the service role (local), or a signed-in person (hosted). */
export type Viewer = { kind: 'service-owner' } | { kind: 'person'; personId: string; isOwner: boolean };

export interface HqContext {
  db: SupabaseClient;
  viewer: Viewer;
  now: () => Date;
  /** CBU UZS-per-USD for a past/today date, or null when it cannot be had (R3). */
  rate: (date: string) => Promise<number | null>;
  /** Second Brain search; absent in tests that do not need it. */
  brainSearch?: (query: string, limit: number) => Promise<string>;
  /**
   * Local connector only (intake.ts): checks one piece of evidence against its real source. Absent =
   * every item is filed "unverified". A type-only import, so the hosted bundle never sees intake.ts.
   */
  verify?: EvidenceVerifier;
  /** Local connector only: who runs it (HQ_ACTOR), recorded on intake runs. */
  actor?: Actor;
  /**
   * Local connector only: proves, before a run row is opened, that the brain the run will use hides the excluded client; rejects
   * otherwise. Absent = no run starts (fail closed). Implemented in brain.ts (probeBrainExclusion); this file only names the type.
   */
  checkBrainExclusion?: () => Promise<void>;
}

/**
 * R3: ask the usd-rate Edge Function (verify_jwt) with the service key as bearer. Any failure,
 * including the gateway refusing a non-JWT sb_secret key, gives null and the entry is saved with
 * usd_rate null; the web Money screen backfills it.
 */
export function makeRateFetcher(cfg: HqConfig, fetchImpl: typeof fetch = fetch): (date: string) => Promise<number | null> {
  return async (date) => {
    try {
      const res = await fetchImpl(`${cfg.url}/functions/v1/usd-rate?date=${date}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${cfg.serviceKey}`, apikey: cfg.serviceKey, 'x-hq-actor': cfg.actor },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) return null;
      const body = (await res.json()) as { rate_date?: unknown; rate?: unknown };
      const r = Number(body.rate);
      return body.rate_date === date && Number.isFinite(r) && r > 0 ? r : null;
    } catch {
      return null;
    }
  };
}

// ---------------------------------------------------------------- helpers

type PgError = { message: string; code?: string } | null;

export const NOT_AVAILABLE = 'not available to you';

export function fail(error: PgError, what: string, code?: string): never {
  // 42501: RLS or tasks_guard refused the caller. Never pass the raw database wording on.
  if (error?.code === '42501') throw new HqError(`${what}: ${NOT_AVAILABLE}`, 'forbidden');
  throw new HqError(error ? `${what}: ${error.message}` : what, error?.code ?? code);
}

const isPerson = (ctx: HqContext): ctx is HqContext & { viewer: Extract<Viewer, { kind: 'person' }> } => ctx.viewer.kind === 'person';

/** A row the caller cannot see (or that is not there; RLS makes them look the same) in person mode. */
function notAvailable(what: string): never {
  throw new HqError(`${what}: ${NOT_AVAILABLE}`, 'forbidden');
}

const UUID = z.string().uuid();

function requireId(id: unknown, what: string): string {
  if (typeof id !== 'string' || !UUID.safeParse(id).success) throw new HqError(`${what}: an explicit id (uuid) is required`, 'bad_id');
  return id;
}

function validDay(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 'HH:MM' (a seconds part is accepted and dropped by the database, which keeps whole minutes). */
function validTime(s: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(s);
}

const clean = (s: string | null | undefined) => (s === undefined ? undefined : s === null ? null : s.trim() || null);

async function ownerId(ctx: HqContext): Promise<string> {
  const { data, error } = await ctx.db.from('people').select('id').eq('is_owner', true).limit(1);
  if (error) fail(error, 'resolve owner');
  const id = (data as { id: string }[] | null)?.[0]?.id;
  if (!id) fail(null, 'resolve owner: no person with is_owner', 'not_found');
  return id;
}

/** "Me": the owner for the local connector, the caller for the hosted one. */
async function meId(ctx: HqContext): Promise<string> {
  return isPerson(ctx) ? ctx.viewer.personId : ownerId(ctx);
}

const viewerIsOwner = (ctx: HqContext) => !isPerson(ctx) || ctx.viewer.isOwner;

/**
 * Everyone in HQ. A person who is not the owner may read only their own people row (002), so they
 * get names from people_basic (id, name, language) instead.
 */
async function allPeople(ctx: HqContext): Promise<Person[]> {
  const table = viewerIsOwner(ctx) ? 'people' : 'people_basic';
  const { data, error } = await ctx.db.from(table).select('*').order('name');
  if (error) fail(error, 'list people');
  return (data ?? []) as Person[];
}

async function oneRow<T>(ctx: HqContext, table: string, id: string, what: string): Promise<T> {
  const { data, error } = await ctx.db.from(table).select('*').eq('id', id).maybeSingle();
  if (error) fail(error, what);
  if (!data) {
    if (isPerson(ctx)) notAvailable(what);
    fail(null, `${what}: saved but not readable`, 'not_found');
  }
  return data as T;
}

/** A task that is not there is a plain not-found (not "saved but not readable": nothing was saved). */
async function taskOrNotFound(ctx: HqContext, id: string, what: string): Promise<Task> {
  const { data, error } = await ctx.db.from('tasks').select('*').eq('id', id).maybeSingle();
  if (error) fail(error, what);
  if (!data) {
    if (isPerson(ctx)) notAvailable(what);
    fail(null, `${what}: no task with id ${id}`, 'not_found');
  }
  return data as Task;
}

/** A write that touched 0 rows is an error (same rule as the web data layer). For a person, RLS hid it. */
async function touched(ctx: HqContext, q: PromiseLike<{ data: unknown; error: PgError }>, what: string): Promise<void> {
  const { data, error } = await q;
  if (error) fail(error, what);
  if (!Array.isArray(data) || data.length === 0) {
    if (isPerson(ctx)) notAvailable(what);
    fail(null, `${what}: not found (0 rows)`, 'not_found');
  }
}

/** created_by for an insert: explicit owner for the service role; the authorship trigger sets it for a person. */
async function authorship(ctx: HqContext): Promise<{ created_by?: string }> {
  return isPerson(ctx) ? {} : { created_by: await ownerId(ctx) };
}

const PLAN_PAGE = 1000;

/** My own task_plans rows (person_id = me, explicit), paged: task id -> planned day. */
async function myPlans(ctx: HqContext): Promise<Map<string, string>> {
  const me = await meId(ctx);
  const plans = new Map<string, string>();
  for (let from = 0; ; from += PLAN_PAGE) {
    const { data, error } = await ctx.db
      .from('task_plans')
      .select('task_id, do_on')
      .eq('person_id', me)
      .order('task_id')
      .range(from, from + PLAN_PAGE - 1);
    if (error) fail(error, 'list plans');
    const page = (data ?? []) as { task_id: string; do_on: string }[];
    for (const r of page) plans.set(r.task_id, r.do_on);
    if (page.length < PLAN_PAGE) return plans;
  }
}

/** Tasks with do_on set from my plans (null when I have none); nobody else's plan is read. */
async function withMyPlans(ctx: HqContext, rows: Task[]): Promise<Task[]> {
  if (rows.length === 0) return rows;
  const plans = await myPlans(ctx);
  return rows.map((t) => ({ ...t, do_on: plans.get(t.id) ?? null }));
}

/** My plan for a task: a day upserts my row, null deletes only my row (none to delete is fine). */
async function writeMyPlan(ctx: HqContext, id: string, day: string | null): Promise<void> {
  const me = await meId(ctx);
  if (day === null) {
    const { error } = await ctx.db.from('task_plans').delete().eq('task_id', id).eq('person_id', me);
    if (error) fail(error, 'clear do_on');
    return;
  }
  const { error } = await ctx.db.from('task_plans').upsert({ task_id: id, person_id: me, do_on: day }, { onConflict: 'task_id,person_id' });
  if (error) fail(error, 'set do_on');
}

/** The plan write that follows a saved task write: a failure says the change is already saved. */
async function writeMyPlanAfterSave(ctx: HqContext, id: string, day: string | null): Promise<void> {
  try {
    await writeMyPlan(ctx, id, day);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    throw new HqError(`the change was saved; setting do_on failed: ${reason}`, e instanceof HqError ? e.code : undefined);
  }
}

// ---------------------------------------------------------------- reading

function brief(t: Task, names: Map<string, string>, projects: Map<string, string>) {
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    due_date: t.due_date,
    due_time: t.due_time ?? null,
    remind_minutes: t.remind_minutes ?? null,
    source: t.source ?? 'owner',
    project: t.project_id ? (projects.get(t.project_id) ?? null) : null,
    project_id: t.project_id,
    assignee: t.assignee_id ? (names.get(t.assignee_id) ?? null) : null,
    money_flag: t.money_flag,
    waiting_flag: t.waiting_flag,
    do_on: t.do_on ?? null,
    repeat_rule: t.repeat_rule ?? null,
  };
}

async function lookups(ctx: HqContext) {
  const [people, projRes] = await Promise.all([allPeople(ctx), ctx.db.from('projects').select('id, name, stage')]);
  if (projRes.error) fail(projRes.error, 'list projects');
  const projects = (projRes.data ?? []) as { id: string; name: string; stage: Stage | null }[];
  // A task-only friend cannot read the board, only the names of their own tasks' projects (002).
  if (!viewerIsOwner(ctx)) {
    const { data, error } = await ctx.db.rpc('hq_my_task_projects');
    if (error) fail(error, 'list projects');
    for (const p of (data ?? []) as { id: string; name: string }[]) {
      if (!projects.some((x) => x.id === p.id)) projects.push({ id: p.id, name: p.name, stage: null });
    }
  }
  return {
    names: new Map(people.map((p) => [p.id, p.name])),
    projectNames: new Map(projects.map((p) => [p.id, p.name])),
    stages: new Map(projects.map((p) => [p.id, p.stage] as const)),
  };
}

async function openTasks(ctx: HqContext): Promise<Task[]> {
  const { data, error } = await ctx.db.from('tasks').select('*').neq('status', 'done');
  if (error) fail(error, 'list tasks');
  return (data ?? []) as Task[];
}

/**
 * My Today board (the owner's for the local connector, the caller's for the hosted one), built by
 * the same planBoard the web app uses (owner view for the owner, friend view otherwise):
 * top (auto top 3) / also (rest due today or overdue) / waiting (R20) / unassigned (project tasks
 * nobody holds, each with its effective `day`) / the next 6 days / later / none. A task pushed to a
 * later day with do_on sits in `days`, not in top.
 */
export async function today(ctx: HqContext) {
  const now = ctx.now();
  const [me, raw, lk] = await Promise.all([meId(ctx), openTasks(ctx), lookups(ctx)]);
  // Only my own plans place a card; anyone else's never reach the board.
  const tasks = await withMyPlans(ctx, raw);
  const board = planBoard({ tasks, meId: me, isOwner: viewerIsOwner(ctx), stageOf: (pid) => (pid ? (lk.stages.get(pid) ?? null) : null), now });
  const b = (t: Task) => brief(t, lk.names, lk.projectNames);
  const withDay = (t: Task) => ({ ...b(t), day: effectiveDay(t) });
  const mineOf = (items: BoardItem[]) => items.filter((i) => i.kind === 'mine').map((i) => b(i.task));
  const unassignedOf = (items: BoardItem[]) => items.filter((i) => i.kind === 'unassigned').map((i) => withDay(i.task));
  const all = [...board.days.flatMap((d) => d.items), ...board.later, ...board.none];
  return {
    day: tashkentDay(now),
    top: board.today.top.map(b),
    also: board.today.also.map(b),
    waiting: board.today.waiting.map((t) => ({ ...b(t), waiting_on: waitingWho(t, lk.names) })),
    unassigned: [...board.today.unassigned.map(withDay), ...unassignedOf(all)],
    days: board.days.map((d) => ({ date: d.date, items: mineOf(d.items) })),
    later: mineOf(board.later),
    none: mineOf(board.none),
  };
}

/** Open tasks past their due date (Tashkent day), with assignee name. Data only, nothing is sent. */
export async function overdue(ctx: HqContext) {
  const now = ctx.now();
  const [tasks, lk] = await Promise.all([openTasks(ctx), lookups(ctx)]);
  const late = tasks
    .filter((t) => dueState(t.due_date, now) === 'overdue')
    .sort((a, b) => (a.due_date! < b.due_date! ? -1 : a.due_date! > b.due_date! ? 1 : 0));
  return {
    day: tashkentDay(now),
    overdue: (await withMyPlans(ctx, late)).map((t) => brief(t, lk.names, lk.projectNames)),
  };
}

export async function listProjects(ctx: HqContext, input: { stage?: Stage } = {}) {
  let q = ctx.db.from('projects').select('*, members:project_members(person_id, role)');
  if (input.stage) q = q.eq('stage', input.stage);
  const { data, error } = await q.order('position');
  if (error) fail(error, 'list projects');
  return data ?? [];
}

export async function getProject(ctx: HqContext, input: { id: string }) {
  const id = requireId(input.id, 'get project');
  const { data, error } = await ctx.db.from('projects').select('*, members:project_members(person_id, role)').eq('id', id).maybeSingle();
  if (error) fail(error, 'get project');
  if (!data) {
    if (isPerson(ctx)) notAvailable('get project');
    fail(null, 'get project: not found', 'not_found');
  }
  const { data: tasks, error: te } = await ctx.db.from('tasks').select('*').eq('project_id', id).order('position');
  if (te) fail(te, 'get project tasks');
  return { project: data, tasks: await withMyPlans(ctx, (tasks ?? []) as Task[]) };
}

export interface ProjectInput {
  id?: string;
  name?: string;
  stage?: Stage;
  description?: string | null;
  next_step?: string | null;
  position?: number;
}

export async function upsertProject(ctx: HqContext, input: ProjectInput) {
  const body: Record<string, unknown> = {};
  if (input.name !== undefined) {
    body.name = input.name.trim();
    if (!body.name) fail(null, 'project: name cannot be empty', 'bad_input');
  }
  if (input.stage !== undefined) body.stage = input.stage;
  if (input.description !== undefined) body.description = clean(input.description);
  if (input.next_step !== undefined) body.next_step = clean(input.next_step);
  if (input.position !== undefined) body.position = input.position;
  if (input.id !== undefined) {
    const id = requireId(input.id, 'update project');
    if (Object.keys(body).length === 0) fail(null, 'update project: nothing to change', 'empty');
    await touched(ctx, ctx.db.from('projects').update(body).eq('id', id).select('id'), 'update project');
    return oneRow<Project>(ctx, 'projects', id, 'read project');
  }
  if (!body.name) fail(null, 'create project: name is required', 'bad_input');
  const id = crypto.randomUUID();
  const { error } = await ctx.db.from('projects').insert({ id, ...(await authorship(ctx)), ...body });
  if (error) fail(error, 'create project');
  return oneRow<Project>(ctx, 'projects', id, 'read project');
}

async function endPosition(ctx: HqContext, table: 'projects' | 'tasks', col: 'stage' | 'status', value: string, what: string): Promise<number> {
  const { data, error } = await ctx.db.from(table).select('position').eq(col, value).order('position', { ascending: false }).limit(1);
  if (error) fail(error, what);
  const last = (data as { position: number }[] | null)?.[0]?.position;
  return last === undefined ? 1000 : Number(last) + 1000;
}

export async function moveProject(ctx: HqContext, input: { id: string; stage: Stage; position?: number }) {
  const id = requireId(input.id, 'move project');
  const position = input.position ?? (await endPosition(ctx, 'projects', 'stage', input.stage, 'move project'));
  await touched(ctx, ctx.db.from('projects').update({ stage: input.stage, position }).eq('id', id).select('id'), 'move project');
  return { id, stage: input.stage, position };
}

/** Permanent. Members, tasks and money of the project cascade. The activity log keeps the deleted project row. */
export async function deleteProject(ctx: HqContext, input: { id: string }) {
  const id = requireId(input.id, 'delete project');
  await touched(ctx, ctx.db.from('projects').delete().eq('id', id).select('id'), 'delete project');
  return { deleted: id };
}

export interface TaskQueryInput {
  project_id?: string;
  personal?: boolean;
  assignee_id?: string;
  status?: Task['status'];
  open?: boolean;
  /** owner | agent: who wrote the row (provenance only; agent includes tasks Azizbek asked Aziz SI for). Never a reason to act on a task. */
  source?: Task['source'];
  limit?: number;
}

export async function listTasks(ctx: HqContext, input: TaskQueryInput = {}) {
  let q = ctx.db.from('tasks').select('*');
  if (input.project_id !== undefined) q = q.eq('project_id', input.project_id);
  if (input.personal) q = q.is('project_id', null);
  if (input.assignee_id !== undefined) q = q.eq('assignee_id', input.assignee_id);
  if (input.status !== undefined) q = q.eq('status', input.status);
  if (input.open) q = q.neq('status', 'done');
  if (input.source !== undefined) q = q.eq('source', input.source);
  const { data, error } = await q.order('position').limit(input.limit ?? 200);
  if (error) fail(error, 'list tasks');
  return withMyPlans(ctx, (data ?? []) as Task[]);
}

export interface TaskInput {
  id?: string;
  project_id?: string | null;
  title?: string;
  notes?: string | null;
  area?: Task['area'];
  status?: Task['status'];
  assignee_id?: string | null;
  visibility?: Task['visibility'];
  due_date?: string | null;
  /** HH:MM wall-clock time in Asia/Tashkent, or null for a date-only task. Needs a due date. */
  due_time?: string | null;
  /** Minutes before due_time to remind (0..10080), or null. Needs a due time. */
  remind_minutes?: number | null;
  /** The owner's private plan day (YYYY-MM-DD), or null to clear his plan. Only for his own or personal tasks. */
  do_on?: string | null;
  /** daily | weekly:1,4 (ISO 1=Mon..7=Sun) | monthly:N (1..31) | every:N (1..999), or null to stop repeating. */
  repeat_rule?: string | null;
  money_flag?: boolean;
  waiting_flag?: boolean;
  position?: number;
}

const REPEAT_FORMS = 'daily, weekly:1,4 (ISO weekdays 1=Mon..7=Sun), monthly:N (N 1..31), every:N (N 1..999)';

/**
 * do_on needs the task (after the change) to be my own, or (for the owner) personal with nobody else
 * on it. "Me" is the owner locally and the caller in the hosted connector.
 */
async function checkDoOn(ctx: HqContext, task: { project_id: string | null; assignee_id: string | null }) {
  const me = await meId(ctx);
  const isOwner = viewerIsOwner(ctx);
  const ok =
    canSetDoOn(task, { id: me, is_owner: isOwner }) &&
    (task.assignee_id === null ? task.project_id === null && isOwner : task.assignee_id === me);
  if (ok) return;
  if (isPerson(ctx)) fail(null, 'task: do_on can only be set on a task assigned to you' + (isOwner ? ', or a personal task with no other assignee' : ''), 'bad_input');
  fail(null, 'task: do_on can only be set on a task assigned to the owner, or a personal task with no other assignee', 'bad_input');
}

export async function upsertTask(ctx: HqContext, input: TaskInput) {
  // series_id is DB-managed: never copied from the input.
  const { id: inId, ...rest } = input as TaskInput & { series_id?: unknown };
  delete rest.series_id;
  const body: Record<string, unknown> = { ...rest };
  if (rest.repeat_rule !== undefined) {
    if (rest.repeat_rule === null) body.repeat_rule = null;
    else {
      const r = parseRepeat(rest.repeat_rule);
      if (!r) fail(null, `task: repeat_rule must be one of ${REPEAT_FORMS}, or null to clear`, 'bad_input');
      body.repeat_rule = formatRepeat(r);
    }
  }
  // do_on is my plan (task_plans), never a tasks column: it is written after the task body.
  delete body.do_on;
  if (rest.do_on != null && !validDay(rest.do_on)) fail(null, 'task: do_on must be a real YYYY-MM-DD date, or null', 'bad_input');
  if (rest.title !== undefined) {
    body.title = rest.title.trim();
    if (!body.title) fail(null, 'task: title cannot be empty', 'bad_input');
  }
  if (rest.notes !== undefined) body.notes = clean(rest.notes);
  if (rest.due_date !== undefined) {
    if (rest.due_date && !validDay(rest.due_date)) fail(null, 'task: due_date must be a real YYYY-MM-DD date', 'bad_input');
    body.due_date = rest.due_date || null;
  }
  // source is the database's (009): never copied from the input, like series_id.
  delete body.source;
  if (rest.due_time !== undefined) {
    if (rest.due_time && !validTime(rest.due_time)) fail(null, 'task: due_time must be HH:MM (24 h, Asia/Tashkent), or null', 'bad_input');
    body.due_time = rest.due_time || null;
  }
  if (rest.remind_minutes !== undefined) {
    if (rest.remind_minutes !== null && !(Number.isInteger(rest.remind_minutes) && rest.remind_minutes >= 0 && rest.remind_minutes <= 10080)) {
      fail(null, 'task: remind_minutes must be a whole number of minutes from 0 to 10080, or null', 'bad_input');
    }
  }
  // The database drops a time that has no date and a lead that has no time; say so up front when the call itself shows it.
  if (body.due_time && inId === undefined && !body.due_date && !rest.repeat_rule) {
    fail(null, 'task: due_time needs a due_date', 'bad_input');
  }
  if (rest.due_time !== undefined && body.due_time && body.due_date === null) fail(null, 'task: due_time needs a due_date', 'bad_input');
  if (typeof rest.remind_minutes === 'number' && inId === undefined && !body.due_time) {
    fail(null, 'task: remind_minutes needs a due_time', 'bad_input');
  }
  if (typeof rest.remind_minutes === 'number' && rest.due_time === null) fail(null, 'task: remind_minutes needs a due_time', 'bad_input');
  // Personal tasks (no project) belong to the owner, as in the web app: an unassigned one never
  // reaches Today. An assignee given explicitly wins.
  if (rest.assignee_id === undefined && (inId === undefined ? !rest.project_id : rest.project_id === null)) {
    body.assignee_id = await meId(ctx);
  }
  // On an update the stored task decides whether a time or lead can be kept. The database would drop
  // them silently (a time with no date, a lead with no time), so say so before any write.
  if (inId !== undefined && ((body.due_time && body.due_date === undefined) || (typeof rest.remind_minutes === 'number' && rest.due_time === undefined))) {
    const cur = await oneRow<Task>(ctx, 'tasks', requireId(inId, 'update task'), 'read task');
    const date = body.due_date === undefined ? cur.due_date : (body.due_date as string | null);
    const time = rest.due_time === undefined ? cur.due_time : (body.due_time as string | null);
    const repeats = (body.repeat_rule === undefined ? cur.repeat_rule : (body.repeat_rule as string | null)) !== null;
    if (body.due_time && !date && !repeats) {
      fail(null, 'task: due_time needs a due_date, and this task has none, so the time would be dropped; send due_date together with due_time. Nothing was saved', 'bad_input');
    }
    if (typeof rest.remind_minutes === 'number' && !time) {
      fail(null, 'task: remind_minutes needs a due_time, and this task has none, so the reminder would be dropped; send due_time together with remind_minutes. Nothing was saved', 'bad_input');
    }
    if (typeof rest.remind_minutes === 'number' && !date && !repeats) {
      fail(null, 'task: remind_minutes needs a due_date and due_time, and the date is being cleared, so the reminder would be dropped. Nothing was saved', 'bad_input');
    }
  }
  // A plan-only update writes no tasks row, so read the task first: an unknown id is a not-found,
  // not a save that cannot be read back.
  const planOnly = inId !== undefined && rest.do_on !== undefined && Object.keys(body).length === 0;
  const existing = planOnly ? await taskOrNotFound(ctx, requireId(inId, 'update task'), 'update task') : null;
  if (typeof rest.do_on === 'string') {
    let project_id = (body.project_id as string | null | undefined) ?? null;
    let assignee_id = (body.assignee_id as string | null | undefined) ?? null;
    if (inId !== undefined && (body.project_id === undefined || body.assignee_id === undefined)) {
      const cur = existing ?? (await oneRow<Task>(ctx, 'tasks', requireId(inId, 'update task'), 'read task'));
      if (body.project_id === undefined) project_id = cur.project_id;
      if (body.assignee_id === undefined) assignee_id = cur.assignee_id;
    }
    await checkDoOn(ctx, { project_id, assignee_id });
  }
  if (inId !== undefined) {
    const id = requireId(inId, 'update task');
    const hasBody = Object.keys(body).length > 0;
    if (!hasBody && rest.do_on === undefined) fail(null, 'update task: nothing to change', 'empty');
    if (hasBody) await touched(ctx, ctx.db.from('tasks').update(body).eq('id', id).select('id'), 'update task');
    // The DB trigger deletes a task's plans when assignee_id or project_id changes, so the plan
    // always goes in after the task write (R-v2-11).
    if (rest.do_on !== undefined) await (hasBody ? writeMyPlanAfterSave : writeMyPlan)(ctx, id, rest.do_on);
    const [saved] = await withMyPlans(ctx, [existing ?? (await oneRow<Task>(ctx, 'tasks', id, 'read task'))]);
    return saved;
  }
  if (!body.title) fail(null, 'create task: title is required', 'bad_input');
  const id = crypto.randomUUID();
  const { error } = await ctx.db.from('tasks').insert({ id, ...(await authorship(ctx)), ...body });
  if (error) fail(error, 'create task');
  if (typeof rest.do_on === 'string') await writeMyPlanAfterSave(ctx, id, rest.do_on);
  const [created] = await withMyPlans(ctx, [await oneRow<Task>(ctx, 'tasks', id, 'read task')]);
  return created;
}

export async function moveTask(
  ctx: HqContext,
  input: { id: string; status: Task['status']; position?: number; project_id?: string | null; do_on?: string | null },
) {
  const id = requireId(input.id, 'move task');
  if (input.do_on !== undefined && input.do_on !== null && !validDay(input.do_on)) fail(null, 'task: do_on must be a real YYYY-MM-DD date, or null', 'bad_input');
  const position = input.position ?? (await endPosition(ctx, 'tasks', 'status', input.status, 'move task'));
  const body: Record<string, unknown> = { status: input.status, position };
  if (input.project_id !== undefined) body.project_id = input.project_id;
  // A task moved to personal goes to the owner: a friend assignee could no longer see it.
  if (input.project_id === null) body.assignee_id = await meId(ctx);
  if (typeof input.do_on === 'string') {
    const cur = await oneRow<Task>(ctx, 'tasks', id, 'read task');
    await checkDoOn(ctx, {
      project_id: input.project_id === undefined ? cur.project_id : input.project_id,
      assignee_id: input.project_id === null ? (body.assignee_id as string) : cur.assignee_id,
    });
  }
  await touched(ctx, ctx.db.from('tasks').update(body).eq('id', id).select('id'), 'move task');
  // The DB trigger deletes the plans when the project (hence assignee) changes: plan after (R-v2-11).
  if (input.do_on !== undefined) await writeMyPlanAfterSave(ctx, id, input.do_on);
  const [row] = await withMyPlans(ctx, [await oneRow<Task>(ctx, 'tasks', id, 'read task')]);
  return { id, status: input.status, position, do_on: row.do_on ?? null };
}

/** Permanent. Comments cascade. The activity log keeps the deleted task row. */
export async function deleteTask(ctx: HqContext, input: { id: string }) {
  const id = requireId(input.id, 'delete task');
  await touched(ctx, ctx.db.from('tasks').delete().eq('id', id).select('id'), 'delete task');
  return { deleted: id };
}

export interface MoneyInput {
  kind: MoneyEntry['kind'];
  amount: number;
  currency: Currency;
  entry_date?: string;
  project_id?: string | null;
  category?: string | null;
  paid_by?: string | null;
  note?: string | null;
  /** A stable outside id for retries (migration 014): the same id again returns the first entry. */
  external_id?: string | null;
}

/**
 * Money is the owner's, and a cofounder's for the projects they cofound (002). Anyone else, and a
 * cofounder asking for personal money or another project, gets "not available to you" rather than
 * the empty answer RLS would give. `project_id` undefined means "every project I may see".
 */
async function checkMoney(ctx: HqContext, what: string, project_id: string | null | undefined, personal = false): Promise<void> {
  if (!isPerson(ctx) || ctx.viewer.isOwner) return;
  const { data, error } = await ctx.db.from('project_members').select('project_id').eq('person_id', ctx.viewer.personId).eq('role', 'cofounder');
  if (error) fail(error, what);
  const mine = new Set(((data ?? []) as { project_id: string }[]).map((r) => r.project_id));
  if (mine.size === 0 || personal || project_id === null || (project_id !== undefined && !mine.has(project_id))) notAvailable(what);
}

export async function addMoney(ctx: HqContext, input: MoneyInput) {
  const day = tashkentDay(ctx.now());
  const entry_date = input.entry_date ?? day;
  if (!validDay(entry_date)) fail(null, 'add money: entry_date must be a real YYYY-MM-DD date', 'bad_input');
  if (!(input.amount > 0)) fail(null, 'add money: amount must be greater than 0', 'bad_input');
  const amount = Math.round(input.amount * 100) / 100;
  const external_id = clean(input.external_id) ?? null;
  if (external_id !== null && external_id.length > 200) fail(null, 'add money: external_id is at most 200 characters', 'bad_input');
  await checkMoney(ctx, 'add money', input.project_id ?? null);
  // An entry with an outside id is looked up first (per creator: the owner's agent, or the caller hosted),
  // so a retry costs no rate fetch and adds nothing.
  const creator = external_id === null ? null : ((await authorship(ctx)).created_by ?? (await meId(ctx)));
  const existing = async () => {
    const { data, error } = await ctx.db.from('money_entries').select('*').eq('created_by', creator!).eq('external_id', external_id!).maybeSingle();
    if (error) fail(error, 'add money');
    return (data as MoneyEntry | null) ?? null;
  };
  if (external_id !== null) {
    const first = await existing();
    if (first) return { ...first, already_existed: true };
  }
  // R3: a future date has no rate; any failure leaves usd_rate null for the web app to backfill.
  const usd_rate = entry_date > day ? null : await ctx.rate(entry_date);
  // Spec 5.1: paid by defaults to the person entering it (the owner locally, the caller hosted). Explicit null stays null.
  const paid_by = input.paid_by === undefined ? await meId(ctx) : input.paid_by;
  const id = crypto.randomUUID();
  const { error } = await ctx.db.from('money_entries').insert({
    id,
    ...(await authorship(ctx)),
    kind: input.kind,
    amount,
    currency: input.currency,
    entry_date,
    project_id: input.project_id ?? null,
    category: clean(input.category) ?? null,
    paid_by,
    note: clean(input.note) ?? null,
    usd_rate,
    ...(external_id === null ? {} : { external_id }),
  });
  if (error) {
    // Two calls at once with the same outside id: the unique index lets one in; the other gets the first entry.
    if (external_id !== null && error.code === '23505') {
      const first = await existing();
      if (first) return { ...first, already_existed: true };
    }
    fail(error, 'add money');
  }
  const row = await oneRow<MoneyEntry>(ctx, 'money_entries', id, 'read money');
  return external_id === null ? row : { ...row, already_existed: false };
}

/** Permanent. The activity log keeps the deleted row. */
export async function deleteMoney(ctx: HqContext, input: { id: string }) {
  const id = requireId(input.id, 'delete money');
  await touched(ctx, ctx.db.from('money_entries').delete().eq('id', id).select('id'), 'delete money');
  return { deleted: id };
}

export async function moneySummary(ctx: HqContext, input: { currency?: Currency; month?: string; project_id?: string; personal?: boolean } = {}) {
  const currency = input.currency ?? 'UZS';
  await checkMoney(ctx, 'money summary', input.project_id, !!input.personal);
  // Card entries (migration 015: account_id set) are Azizbek's own cards, never project or personal-project money.
  let q = ctx.db.from('money_entries').select('kind, amount, currency, usd_rate, paid_by, project_id, entry_date').is('account_id', null);
  if (input.project_id !== undefined) q = q.eq('project_id', input.project_id);
  if (input.personal) q = q.is('project_id', null);
  if (input.month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)) fail(null, 'money summary: month must be YYYY-MM', 'bad_input');
    const [y, m] = input.month.split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    q = q.gte('entry_date', `${input.month}-01`).lt('entry_date', next);
  }
  const { data, error } = await q.limit(10000);
  if (error) fail(error, 'money summary');
  const rows = (data ?? []) as MoneyRow[];
  const names = new Map((await allPeople(ctx)).map((p) => [p.id, p.name]));
  return {
    currency,
    month: input.month ?? null,
    entries: rows.length,
    ...totals(rows, currency),
    by_person: Object.entries(byPerson(rows, currency)).map(([pid, v]) => ({ person_id: pid, name: names.get(pid) ?? null, ...v })),
  };
}

/** The owner reads the full people record; everyone else reads people_basic (id, name, language) and gets only that. */
export async function listPeople(ctx: HqContext) {
  const people = await allPeople(ctx);
  if (!viewerIsOwner(ctx)) return people.map((p) => ({ id: p.id, name: p.name, language: p.language }));
  return people.map((p) => ({
    id: p.id,
    name: p.name,
    telegram_username: p.telegram_username,
    language: p.language,
    is_owner: p.is_owner,
    active: p.active,
  }));
}

/**
 * A comment on a task, authored by me (the owner locally, the caller hosted). RLS lets a friend
 * comment only on their own tasks, the owner and cofounders on any task of their projects.
 */
export async function addComment(ctx: HqContext, input: { task_id: string; body: string }) {
  const task_id = requireId(input.task_id, 'add comment');
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body) fail(null, 'add comment: body cannot be empty', 'bad_input');
  const id = crypto.randomUUID();
  const { error } = await ctx.db.from('task_comments').insert({ id, task_id, author_id: await meId(ctx), body });
  if (error) fail(error, 'add comment');
  return oneRow<Record<string, unknown>>(ctx, 'task_comments', id, 'read comment');
}

export async function brainSearch(ctx: HqContext, input: { query: string; limit?: number }) {
  if (!ctx.brainSearch) fail(null, 'brain search is not configured', 'unavailable');
  return ctx.brainSearch(input.query, input.limit ?? 8);
}

// ---------------------------------------------------------------- tool table

export interface ToolDef {
  name: string;
  description: string;
  schema: z.ZodRawShape;
  readOnly: boolean;
  destructive?: boolean;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  run: (ctx: HqContext, input: any) => Promise<unknown>;
}

const uid = (what: string) => z.string().uuid().describe(`${what} id (uuid)`);
const stage = z.enum(STAGES);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const TOOLS: ToolDef[] = [
  {
    name: 'hq_today',
    description:
      "Azizbek's Today board (same as the web app), Tashkent day. Returns { top, also, waiting, unassigned, days, later, none }. top = auto top 3 of his open tasks ranked per spec 5.4; also = the rest due today or overdue; waiting = tasks he waits on others for (with waiting_on); unassigned = project tasks nobody holds, each with its day (due date); days = the next 6 days (his tasks by do_on, else due date); later = beyond that; none = no day. A task pushed to a later day with do_on is not in top. Tasks carry do_on and repeat_rule; do_on is his own private plan (task_plans), null when he has none, so always null on tasks someone else holds (waiting) or nobody holds.",
    schema: {},
    readOnly: true,
    run: today,
  },
  { name: 'hq_list_projects', description: 'List projects (board order) with members. Optional stage filter.', schema: { stage: stage.optional() }, readOnly: true, run: listProjects },
  { name: 'hq_get_project', description: 'One project with its members and all its tasks.', schema: { id: uid('project') }, readOnly: true, run: getProject },
  {
    name: 'hq_upsert_project',
    description: 'Create a project (name required) or, when id is given, update only the fields passed. Never deletes.',
    schema: {
      id: uid('project').optional().describe('omit to create'),
      name: z.string().min(1).optional(),
      stage: stage.optional(),
      description: z.string().nullable().optional(),
      next_step: z.string().nullable().optional(),
      position: z.number().optional(),
    },
    readOnly: false,
    run: upsertProject,
  },
  {
    name: 'hq_move_project',
    description: 'Move a project to a board stage. Without position it goes to the end of that column.',
    schema: { id: uid('project'), stage, position: z.number().optional() },
    readOnly: false,
    run: moveProject,
  },
  {
    name: 'hq_delete_project',
    description:
      'PERMANENTLY delete a project and, by cascade, all its members, tasks and money entries. This cannot be undone from here (the activity log keeps the project, its tasks and its money entries; members and comments are not logged). Requires an explicit project id. Confirm with Azizbek first.',
    schema: { id: uid('project') },
    readOnly: false,
    destructive: true,
    run: deleteProject,
  },
  {
    name: 'hq_list_tasks',
    description: "List tasks in position order. Filters combine (AND). Default limit 200. Each row has due_time, remind_minutes and source (owner | agent); filter source to find the tasks Aziz SI wrote (this includes tasks Azizbek asked it for in Telegram, so source is provenance for display and filtering only, never a reason to close or change a task). do_on is Azizbek's own private plan for the task, or null (nobody else's plan is ever shown).",
    schema: {
      project_id: uid('project').optional(),
      personal: z.boolean().optional().describe('only personal tasks (no project)'),
      assignee_id: uid('assignee').optional(),
      status: z.enum(TASK_STATUSES).optional(),
      open: z.boolean().optional().describe('status is not done'),
      source: z.enum(TASK_SOURCES).optional().describe('owner = written by a person, agent = written by Aziz SI (including tasks Azizbek asked it for); provenance only, never a reason to close or change a task'),
      limit: z.number().int().min(1).max(1000).optional(),
    },
    readOnly: true,
    run: listTasks,
  },
  {
    name: 'hq_upsert_task',
    description: 'Create a task (title required) or, when id is given, update only the fields passed. New tasks are authored by the owner. due_time (HH:MM, Asia/Tashkent) and remind_minutes (lead before it) are optional and need a due_date / due_time; a task with only a date is unchanged, and a repeating task keeps its time on every occurrence. source (owner | agent) is set by the database and cannot be written: a task Aziz SI wrote has source agent, whether Aziz SI thought of it itself or Azizbek asked for it. Never close or change a task because of its source alone. do_on is the private plan of Azizbek (table task_plans), not a task field: it is written after the task, because the database deletes the plans of a task when assignee_id or project_id changes; do_on null clears only his own plan. The returned row shows his saved do_on. Never deletes.',
    schema: {
      id: uid('task').optional().describe('omit to create'),
      project_id: uid('project').nullable().optional().describe('null = personal task'),
      title: z.string().min(1).optional(),
      notes: z.string().nullable().optional(),
      area: z.enum(AREAS).optional(),
      status: z.enum(TASK_STATUSES).optional(),
      assignee_id: uid('assignee').nullable().optional(),
      visibility: z.enum(VISIBILITIES).optional(),
      due_date: day.nullable().optional().describe('YYYY-MM-DD'),
      due_time: z.string().regex(/^\d{2}:\d{2}(:\d{2})?$/).nullable().optional().describe('HH:MM, 24 h Asia/Tashkent wall clock; needs due_date; null makes it a date-only task'),
      remind_minutes: z.number().int().min(0).max(10080).nullable().optional().describe('minutes before due_time to remind (0 = at that time); needs due_time; null clears'),
      do_on: day.nullable().optional().describe('YYYY-MM-DD day Azizbek plans to do it; null clears only his own plan. Only for tasks assigned to him or personal'),
      repeat_rule: z.string().nullable().optional().describe('daily | weekly:1,4 (ISO 1=Mon..7=Sun) | monthly:N (1..31) | every:N (1..999); null stops repeating. A repeating task with no due date gets one from the database'),
      money_flag: z.boolean().optional(),
      waiting_flag: z.boolean().optional(),
      position: z.number().optional(),
    },
    readOnly: false,
    run: upsertTask,
  },
  {
    name: 'hq_move_task',
    description:
      'Move a task to a status column (and optionally another project, and set or clear its do_on day). Without position it goes to the end of that column. do_on is the private plan of Azizbek (table task_plans): it is written after the move, because the database deletes the plans of a task when the project or assignee changes; null clears only his own plan. The result returns his do_on after the writes, or null.',
    schema: { id: uid('task'), status: z.enum(TASK_STATUSES), position: z.number().optional(), project_id: uid('project').nullable().optional(), do_on: day.nullable().optional().describe('YYYY-MM-DD or null') },
    readOnly: false,
    run: moveTask,
  },
  {
    name: 'hq_delete_task',
    description:
      'PERMANENTLY delete a task and its comments. This cannot be undone from here (the activity log keeps the task; comments are not logged). Requires an explicit task id. Confirm with Azizbek first.',
    schema: { id: uid('task') },
    readOnly: false,
    destructive: true,
    run: deleteTask,
  },
  {
    name: 'hq_overdue',
    description:
      'Open tasks past their due date (Tashkent day), oldest first, with assignee name and project. Returns data only: this connector never sends a Telegram or any other message. Use it to draft a nudge for Azizbek to send himself.',
    schema: {},
    readOnly: true,
    run: overdue,
  },
  {
    name: 'hq_add_money',
    description:
      "Add a money entry. entry_date defaults to today (Tashkent). The USD rate for the date is fetched when possible; if not, the entry is saved with no rate and the web app's Money screen fills it in later.",
    schema: {
      kind: z.enum(MONEY_KINDS),
      amount: z.number().positive(),
      currency: z.enum(CURRENCIES),
      entry_date: day.optional().describe('YYYY-MM-DD, default today'),
      project_id: uid('project').nullable().optional().describe('null = personal money'),
      category: z.string().nullable().optional(),
      paid_by: uid('person').nullable().optional().describe('who paid / received; default: Azizbek. Pass null for nobody'),
      note: z.string().nullable().optional(),
      external_id: z.string().min(1).max(200).nullable().optional().describe('stable outside id for safe retries (for example a hash of card, time, amount, shop, balance): the same id again returns the first entry with already_existed: true and adds nothing. Unique per creator.'),
    },
    readOnly: false,
    run: addMoney,
  },
  {
    name: 'hq_delete_money',
    description:
      'PERMANENTLY delete one money entry. This cannot be undone from here (the activity log keeps the deleted row). Requires an explicit entry id. Confirm with Azizbek first.',
    schema: { id: uid('money entry') },
    readOnly: false,
    destructive: true,
    run: deleteMoney,
  },
  {
    name: 'hq_money_summary',
    description: 'Totals (spent, earned, net) in one currency plus per-person totals. Entries needing a USD rate they do not have are counted in "skipped".',
    schema: {
      currency: z.enum(CURRENCIES).optional().describe('default UZS'),
      month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).optional().describe('YYYY-MM'),
      project_id: uid('project').optional(),
      personal: z.boolean().optional(),
    },
    readOnly: true,
    run: moneySummary,
  },
  {
    name: 'hq_add_comment',
    description: 'Add a comment to a task (for example "blocked on the brief"). The author is the person this connector acts for. Comments cannot be edited or deleted from here.',
    schema: { task_id: uid('task'), body: z.string().min(1).describe('the comment text') },
    readOnly: false,
    run: addComment,
  },
  { name: 'hq_list_people', description: 'Everyone in HQ with their ids (use as assignee_id / paid_by).', schema: {}, readOnly: true, run: (ctx) => listPeople(ctx) },
  {
    name: 'hq_brain_search',
    description: "Search Azizbek's Second Brain (files, meetings, chats). Read-only; calls the local Second Brain search tool.",
    schema: { query: z.string().min(1), limit: z.number().int().min(1).max(30).optional().describe('default 8') },
    readOnly: true,
    run: brainSearch,
  },
];

/**
 * The tools of the hosted connector (Edge Function `mcp`), each running as the caller under RLS.
 * Never brain search (Azizbek's private data, his PC only) and never a permanent delete.
 */
export const HOSTED_TOOL_NAMES = [
  'hq_today',
  'hq_list_projects',
  'hq_get_project',
  'hq_list_tasks',
  'hq_list_people',
  'hq_overdue',
  'hq_money_summary',
  'hq_upsert_task',
  'hq_move_task',
  'hq_add_comment',
  'hq_upsert_project',
  'hq_move_project',
  'hq_add_money',
] as const;

const hostedDoOn = day.nullable().optional().describe('YYYY-MM-DD day you plan to do it (your own private plan); null clears it. Only for tasks assigned to you');

/**
 * Hosted wording where the local text speaks of Azizbek: in the hosted connector "me" is the
 * caller. Schema entries replace only the named fields; the rules and validation are the same.
 */
export const HOSTED_WORDING: Record<string, { description?: string; schema?: z.ZodRawShape }> = {
  hq_today: {
    description:
      'Your Today board in HQ (same as the HQ app), Tashkent day. Returns { top, also, waiting, unassigned, days, later, none }: also = your open tasks due today or overdue (the owner also gets an auto top 3 in top, plus waiting and unassigned); days = the next 6 days (your tasks by do_on, else due date); later = beyond that; none = no day. do_on is your own private plan for a task, or null.',
  },
  hq_list_tasks: {
    description: "List the tasks you can see in HQ, in position order. Filters combine (AND). Default limit 200. do_on is your own private plan for the task, or null (nobody else's plan is ever shown).",
  },
  hq_upsert_task: {
    description:
      'Create a task (title required) or, when id is given, update only the fields passed. You can change only what the HQ app lets you change; anything else answers "not available to you". do_on is your own private plan (not a task field), written after the task; null clears it. Never deletes.',
    schema: { do_on: hostedDoOn },
  },
  hq_move_task: {
    description:
      'Move a task to a status column (and optionally another project, and set or clear your do_on day). Without position it goes to the end of that column. Returns { id, status, position, do_on } with your do_on after the writes, or null.',
    schema: { do_on: hostedDoOn },
  },
  hq_overdue: {
    description: 'Open tasks you can see that are past their due date (Tashkent day), oldest first, with assignee name and project. Data only: this connector never sends a message.',
  },
  hq_add_money: {
    description:
      'Add a money entry (owner, or a cofounder for their own project). entry_date defaults to today (Tashkent). The USD rate for the date is fetched when possible; if not, the HQ app fills it in later.',
    schema: { paid_by: uid('person').nullable().optional().describe('who paid / received; default: you. Pass null for nobody') },
  },
  hq_money_summary: {
    description: 'Money totals (spent, earned, net) in one currency plus per-person totals, for the money you can see in HQ (owner, or a cofounder for their own projects).',
  },
};
