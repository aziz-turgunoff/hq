#!/usr/bin/env node
// Seed HQ360 with Azizbek's starting projects and tasks (v1 data.json + seed-brain.json).
// Both data files are local only and never committed.
// Usage: node tools/seed.mjs [--dry-run]
//   --dry-run  prints counts only (no names) and writes nothing.
// Idempotent: projects are skipped when the name already exists, tasks when the same title
// already exists in the same project. Uses tools/sql.mjs (Management API, SUPABASE_ACCESS_TOKEN).
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA = 'C:/Users/azizbek/Desktop/claude/hq/data.json';
const BRAIN = 'C:/Users/azizbek/Desktop/claude/hq/seed-brain.json';
const SEP = '\u001f';

// ---------------------------------------------------------------- pure mapping

export function lit(v) {
  if (v === null || v === undefined || v === '') return 'null';
  return `'${String(v).replaceAll(String.fromCharCode(0), '').replaceAll("'", "''")}'`;
}

const clean = (v) => (typeof v === 'string' ? v.trim() : '');

export function mapProjects(data, brain) {
  const out = [];
  for (const p of data.projects ?? []) {
    const meta = [`Group: ${clean(p.group)}`, `Status: ${clean(p.status)}`];
    if (clean(p.with)) meta.push(`With: ${clean(p.with)}`);
    if (clean(p.last)) meta.push(`Last: ${clean(p.last)}`);
    const description = [clean(p.what), `[v1] ${meta.join(' | ')}`].filter(Boolean).join('\n\n');
    out.push({ name: clean(p.name), description, next_step: clean(p.next) || null });
  }
  for (const p of brain.projects ?? []) {
    const description = [clean(p.what), clean(p.brain) ? `[brain] ${clean(p.brain)}` : ''].filter(Boolean).join('\n\n');
    out.push({ name: clean(p.name), description, next_step: null });
  }
  return out;
}

// "CRM prospect" in a task matches the project "CRM prospect (Sardor)" when no exact name exists.
export function resolveProject(name, projectNames) {
  const n = clean(name);
  if (!n) return null;
  if (projectNames.includes(n)) return n;
  const hits = projectNames.filter((p) => p.startsWith(`${n} (`));
  return hits.length === 1 ? hits[0] : null;
}

export function mapTasks(data, projectNames) {
  const tasks = [];
  for (const t of data.waiting_on_you ?? []) {
    const notes = [clean(t.detail), `[v1] Waiting on you since ${clean(t.since)} (id ${clean(t.id)})`].filter(Boolean).join('\n\n');
    tasks.push({ title: clean(t.title), notes, project: resolveProject(t.project, projectNames), assignToOwner: true, waiting: false, projectGiven: clean(t.project) });
  }
  for (const t of data.waiting_on_others ?? []) {
    const notes = `Waiting on: ${clean(t.who)}\n\n[v1] Since ${clean(t.since)} (id ${clean(t.id)})`;
    tasks.push({ title: clean(t.what), notes, project: resolveProject(t.project, projectNames), assignToOwner: false, waiting: true, projectGiven: clean(t.project) });
  }
  return tasks;
}

export function buildSql(projects, tasks) {
  const stmts = ['begin;', 'create temp table _owner on commit drop as select id from public.people where is_owner limit 1;'];
  if (projects.length) {
    const rows = projects.map((p, i) => `(${lit(p.name)}, ${lit(p.description)}, ${lit(p.next_step)}, ${i + 1})`).join(',\n');
    stmts.push(`insert into public.projects (name, stage, description, next_step, position, created_by)
select v.name, 'review', v.description, v.next_step, v.pos, (select id from _owner)
from (values\n${rows}) as v(name, description, next_step, pos)
where not exists (select 1 from public.projects x where x.name = v.name);`);
  }
  if (tasks.length) {
    const rows = tasks
      .map((t, i) => `(${lit(t.title)}, ${lit(t.notes)}, ${lit(t.project)}, ${t.assignToOwner}, ${t.waiting}, ${i + 1})`)
      .join(',\n');
    stmts.push(`insert into public.tasks (project_id, title, notes, status, assignee_id, waiting_flag, position, created_by)
select pr.id, v.title, v.notes, 'todo', case when v.to_owner then (select id from _owner) end, v.waiting, v.pos, (select id from _owner)
from (values\n${rows}) as v(title, notes, pname, to_owner, waiting, pos)
left join public.projects pr on pr.name = v.pname
where not exists (select 1 from public.tasks x where x.title = v.title and x.project_id is not distinct from pr.id);`);
  }
  stmts.push('commit;');
  return stmts.join('\n');
}

// ---------------------------------------------------------------- runner

function runSql(query) {
  const dir = mkdtempSync(join(tmpdir(), 'hq-seed-'));
  const file = join(dir, 'q.sql');
  try {
    writeFileSync(file, query, 'utf8');
    const out = execFileSync(process.execPath, [join(HERE, 'sql.mjs'), '--file', file], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const dry = process.argv.includes('--dry-run');
  const data = JSON.parse(readFileSync(DATA, 'utf8'));
  const brain = JSON.parse(readFileSync(BRAIN, 'utf8'));

  const owners = runSql('select id from public.people where is_owner');
  if (owners.length !== 1) {
    console.error(`Expected exactly 1 owner row, found ${owners.length}. Nothing written.`);
    process.exit(1);
  }

  const projects = mapProjects(data, brain);
  const tasks = mapTasks(data, projects.map((p) => p.name));

  const unresolved = tasks.filter((t) => t.projectGiven && !t.project);
  if (unresolved.length) {
    console.error(`${unresolved.length} task(s) name a project that does not exist. Nothing written.`);
    process.exit(1);
  }

  const existingProjects = new Set(runSql('select name from public.projects').map((r) => r.name));
  const existingTasks = new Set(
    runSql('select t.title, p.name as pname from public.tasks t left join public.projects p on p.id = t.project_id').map(
      (r) => `${r.pname ?? ''}${SEP}${r.title}`,
    ),
  );
  const projToInsert = projects.filter((p) => !existingProjects.has(p.name));
  const taskToInsert = tasks.filter((t) => !existingTasks.has(`${t.project ?? ''}${SEP}${t.title}`));

  console.log(
    `projects: ${projToInsert.length} to insert, ${projects.length - projToInsert.length} to skip\n` +
      `tasks: ${taskToInsert.length} to insert, ${tasks.length - taskToInsert.length} to skip`,
  );
  if (dry) {
    console.log('dry run: nothing written');
    return;
  }
  if (!projToInsert.length && !taskToInsert.length) {
    console.log('nothing to do');
    return;
  }
  runSql(buildSql(projects, tasks));
  console.log('seed written');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
