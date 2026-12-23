// HQ360 backup: the format, the read-only queries and the integrity checks. No network, no Docker and
// no process.env in here: the two ways of running a query (Management API, local container) are
// passed in as `run(sql) -> rows`, so this file is unit-tested without either (backup-lib.test.mjs).
//
// A backup is a folder:
//   manifest.json      format, created_at, source, time zone, migrations, and per table:
//                      rows, sha256, file, columns, primary_key. No row content.
//   <table>.jsonl      one row per line, exactly as Postgres prints it (to_jsonb(row)::text), ordered
//                      by primary key. The text is kept verbatim, never parsed, so numbers keep their
//                      scale and size (numeric(18,2) does not survive a JavaScript number).
// It holds the data of every table in the public schema, and nothing else: the schema is the
// migrations in git, and auth accounts (auth.users) are not part of it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const FORMAT = 'hq360-backup-1';
export const PAGE = 1000;
export const TZ = 'UTC';

const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/**
 * The export only ever reads. Every statement the export sends is checked here, so a bug elsewhere
 * cannot turn the live export into a write: one optional `set local time zone`, then one SELECT.
 */
export function assertReadOnly(sql) {
  const body = sql.replace(/^\s*set local time zone 'UTC';\s*/i, '');
  // Judge the statement without its string literals and quoted names, which may hold anything.
  const code = body.replace(/'(?:[^']|'')*'/g, "''").replace(/"(?:[^"]|"")*"/g, '""');
  if (!/^\s*(select|with)\b/i.test(code) || /;\s*\S/.test(code) || /\b(insert|update|delete|drop|alter|create|truncate|grant|revoke|copy|call|do|set)\b/i.test(code)) {
    throw new Error(`refusing to run a statement that is not a plain read: ${sql.slice(0, 80)}`);
  }
  return sql;
}

const inUtc = (select) => `set local time zone '${TZ}'; ${select}`;

export const tablesSql = () =>
  inUtc(
    `select table_name as t from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`,
  );

export const timeZoneSql = () => inUtc(`select current_setting('TimeZone') as tz`);

export const columnsSql = (table) =>
  inUtc(
    `select column_name as c from information_schema.columns where table_schema = 'public' and table_name = ${lit(table)} order by ordinal_position`,
  );

export const primaryKeySql = (table) =>
  inUtc(
    `select a.attname as c from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any (i.indkey) ` +
      `where i.indrelid = ${lit(`public.${ident(table)}`)}::regclass and i.indisprimary order by array_position(i.indkey::int2[], a.attnum)`,
  );

/**
 * One page of a table as verbatim jsonb text. Ordered by primary key (the row text when there is none).
 * `omit`: columns left out of the text. Only the restore check uses it: a backup made before a migration is
 * restored into the newer schema, whose added columns the old backup cannot have, so they are left out when
 * the restored rows are read back and compared (jsonb text does not depend on how a key came to be absent).
 */
export function pageSql(table, primaryKey, offset, limit = PAGE, omit = []) {
  const order = primaryKey.length ? primaryKey.map((c) => `t.${ident(c)}`).join(', ') : 'to_jsonb(t)::text';
  const row = omit.length ? `(to_jsonb(t) - array[${omit.map(lit).join(', ')}]::text[])` : 'to_jsonb(t)';
  return inUtc(`select ${row}::text as r from public.${ident(table)} t order by ${order} limit ${Number(limit)} offset ${Number(offset)}`);
}

/** Reads one table through `run`, page by page. Returns the JSONL text and the row count. */
export async function readTable(run, table, primaryKey, omit = []) {
  const lines = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await run(pageSql(table, primaryKey, offset, PAGE, omit));
    for (const row of rows) {
      if (typeof row.r !== 'string' || row.r.includes('\n')) throw new Error(`${table}: unexpected row shape from the database`);
      lines.push(row.r);
    }
    if (rows.length < PAGE) break;
  }
  return { text: lines.length ? `${lines.join('\n')}\n` : '', rows: lines.length };
}

/** The tables, their columns and their primary keys, as the database reports them. */
export async function describeSchema(run) {
  const tz = (await run(timeZoneSql()))[0]?.tz;
  if (tz !== TZ) {
    throw new Error(`the database did not honour "set local time zone": session time zone is ${JSON.stringify(tz)}, expected ${TZ}. Nothing was written.`);
  }
  const tables = (await run(tablesSql())).map((r) => r.t);
  if (!tables.length) throw new Error('the database reports no tables in the public schema. Nothing was written.');
  const out = {};
  for (const t of tables) {
    out[t] = {
      columns: (await run(columnsSql(t))).map((r) => r.c),
      primary_key: (await run(primaryKeySql(t))).map((r) => r.c),
    };
  }
  return out;
}

/**
 * Exports every public table through `run` into `outDir` (created, and must be new or empty of a
 * manifest). Returns the manifest. `source` says where the data came from ('live' or 'local-selftest').
 */
export async function exportAll(run, outDir, { source, projectRef = null, migrations = [], now = () => new Date() }) {
  if (existsSync(join(outDir, 'manifest.json'))) throw new Error(`${outDir} already holds a backup; use a new folder`);
  const schema = await describeSchema(run);
  mkdirSync(outDir, { recursive: true });
  const tables = {};
  for (const [name, def] of Object.entries(schema)) {
    const { text, rows } = await readTable(run, name, def.primary_key);
    const file = `${name}.jsonl`;
    writeFileSync(join(outDir, file), text, 'utf8');
    tables[name] = { rows, sha256: sha256(text), file, columns: def.columns, primary_key: def.primary_key };
  }
  const manifest = { format: FORMAT, created_at: now().toISOString(), source, project_ref: projectRef, time_zone: TZ, migrations, tables };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return manifest;
}

export function readManifest(dir) {
  let m;
  try {
    m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch (e) {
    throw new Error(`${dir} has no readable manifest.json (${e.message})`);
  }
  if (m.format !== FORMAT) throw new Error(`unknown backup format ${JSON.stringify(m.format)} (this tool reads ${FORMAT})`);
  if (!m.tables || typeof m.tables !== 'object') throw new Error('manifest has no tables');
  return m;
}

/** Re-hashes every file and compares it with the manifest. Returns the manifest, or throws on the first difference. */
export function verifyDir(dir) {
  const m = readManifest(dir);
  for (const [name, t] of Object.entries(m.tables)) {
    const path = join(dir, t.file);
    if (!existsSync(path)) throw new Error(`${name}: file ${t.file} is missing`);
    const text = readFileSync(path, 'utf8');
    if (sha256(text) !== t.sha256) throw new Error(`${name}: ${t.file} does not match its checksum in the manifest`);
    const rows = text === '' ? 0 : text.split('\n').length - 1;
    if (rows !== t.rows) throw new Error(`${name}: ${rows} rows in the file, ${t.rows} in the manifest`);
  }
  return m;
}

/**
 * Parent tables first, from [child, parent] foreign-key pairs (self references ignored), so a load
 * with constraints on never meets a missing parent. Throws on a cycle: the loader is not built for one.
 */
export function loadOrder(tableNames, fkPairs) {
  const deps = new Map(tableNames.map((t) => [t, new Set()]));
  for (const [child, parent] of fkPairs) if (child !== parent && deps.has(child) && deps.has(parent)) deps.get(child).add(parent);
  const order = [];
  const left = new Set(tableNames);
  while (left.size) {
    const ready = [...left].filter((t) => [...deps.get(t)].every((p) => !left.has(p))).sort();
    if (!ready.length) throw new Error(`foreign keys form a cycle among: ${[...left].join(', ')}`);
    for (const t of ready) {
      order.push(t);
      left.delete(t);
    }
  }
  return order;
}

/**
 * The SQL that loads one table: only the columns the backup has (a column added since gets its
 * default), values taken from the verbatim JSON text. The dollar-quote tag is chosen so it cannot
 * occur in the data.
 */
export function loadSql(table, columns, jsonl) {
  const cols = columns.map(ident).join(', ');
  const body = jsonl === '' ? '[]' : `[${jsonl.trimEnd().split('\n').join(',')}]`;
  return `insert into public.${ident(table)} (${cols})\nselect ${cols} from jsonb_populate_recordset(null::public.${ident(table)}, ${dollarQuote(body)}::jsonb);\n`;
}

/** A dollar-quoted literal whose tag cannot occur in `text`. */
export function dollarQuote(text) {
  let tag = 'hqdata';
  for (let i = 0; text.includes(`$${tag}$`); i++) tag = `hqdata${i}`;
  return `$${tag}$${text}$${tag}$`;
}

export { ident, lit };
