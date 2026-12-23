import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PAGE,
  assertReadOnly,
  columnsSql,
  dollarQuote,
  exportAll,
  loadOrder,
  loadSql,
  pageSql,
  primaryKeySql,
  readTable,
  sha256,
  tablesSql,
  timeZoneSql,
  verifyDir,
} from './backup-lib.mjs';

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'hq-backup-test-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A database with a few tables, answering the same questions the real ones do. */
function fakeRun(data = {}, { tz = 'UTC' } = {}) {
  const tables = { people: { columns: ['id', 'name'], pk: ['id'] }, tasks: { columns: ['id', 'title'], pk: ['id'] }, ...data };
  const calls = [];
  const run = async (sql) => {
    calls.push(sql);
    assertReadOnly(sql);
    if (sql.includes('current_setting')) return [{ tz }];
    if (sql.includes('information_schema.tables')) return Object.keys(tables).map((t) => ({ t }));
    const col = sql.match(/information_schema\.columns.*table_name = '([^']+)'/);
    if (col) return tables[col[1]].columns.map((c) => ({ c }));
    const pk = sql.match(/indrelid = 'public\."([^"]+)"'::regclass/);
    if (pk) return tables[pk[1]].pk.map((c) => ({ c }));
    const page = sql.match(/from public\."([^"]+)" t order by .* limit (\d+) offset (\d+)/);
    if (page) {
      const rows = tables[page[1]].rows ?? [];
      return rows.slice(Number(page[3]), Number(page[3]) + Number(page[2])).map((r) => ({ r }));
    }
    throw new Error(`unexpected query: ${sql}`);
  };
  return { run, calls };
}

describe('assertReadOnly', () => {
  it('accepts every query the export builds', () => {
    for (const q of [tablesSql(), timeZoneSql(), columnsSql('tasks'), primaryKeySql('tasks'), pageSql('tasks', ['id'], 0), pageSql('activity_log', [], 2000)]) {
      expect(() => assertReadOnly(q)).not.toThrow();
    }
  });
  it('refuses anything that could write or change state', () => {
    for (const q of [
      'delete from public.tasks',
      "select 1; delete from public.tasks",
      'update public.tasks set title = 1',
      "set local time zone 'UTC'; drop table public.tasks",
      'select 1 from public.tasks; select 2',
      "with x as (delete from public.tasks returning 1) select * from x",
      'insert into public.tasks values (1)',
      "set role postgres",
      'truncate public.tasks',
    ]) {
      expect(() => assertReadOnly(q), q).toThrow(/not a plain read/);
    }
  });
  it('is not fooled by keywords inside names or strings', () => {
    expect(() => assertReadOnly(pageSql('delete_log', ['update'], 0))).not.toThrow();
    expect(() => assertReadOnly(columnsSql("a'; drop table x; --"))).not.toThrow();
  });
});

describe('pageSql', () => {
  it('orders by the primary key, or by the row text without one, and quotes names', () => {
    expect(pageSql('project_members', ['project_id', 'person_id'], 0)).toContain('order by t."project_id", t."person_id"');
    expect(pageSql('t"x', [], 0)).toContain('public."t""x" t order by to_jsonb(t)::text');
  });
});

describe('pageSql omit', () => {
  it('leaves out columns a later migration added, and stays read-only', () => {
    const q = pageSql('tasks', ['id'], 0, 1000, ['due_time', 'source']);
    expect(q).toContain(`(to_jsonb(t) - array['due_time', 'source']::text[])::text as r`);
    expect(() => assertReadOnly(q)).not.toThrow();
    expect(pageSql('tasks', ['id'], 0)).toContain('select to_jsonb(t)::text as r');
  });
});

describe('readTable', () => {
  it('reads every page and keeps the text verbatim', async () => {
    const rows = Array.from({ length: PAGE + 3 }, (_, i) => `{"id": "${i}", "amount": 9007199254740993.01}`);
    const { run } = fakeRun({ big: { columns: ['id'], pk: ['id'], rows } });
    const { text, rows: n } = await readTable(run, 'big', ['id']);
    expect(n).toBe(PAGE + 3);
    expect(text.split('\n')[5]).toBe(rows[5]);
    expect(text).toContain('9007199254740993.01');
  });
  it('an empty table is an empty file', async () => {
    const { run } = fakeRun({ empty: { columns: ['id'], pk: ['id'], rows: [] } });
    expect(await readTable(run, 'empty', ['id'])).toEqual({ text: '', rows: 0 });
  });
  it('refuses a row that is not one line of text', async () => {
    const { run } = fakeRun({ bad: { columns: ['id'], pk: ['id'], rows: ['{"a":\n1}'] } });
    await expect(readTable(run, 'bad', ['id'])).rejects.toThrow(/unexpected row shape/);
  });
});

describe('exportAll and verifyDir', () => {
  const data = {
    people: { columns: ['id', 'name'], pk: ['id'], rows: ['{"id": "1", "name": "A"}', '{"id": "2", "name": "B"}'] },
    tasks: { columns: ['id', 'title'], pk: ['id'], rows: [] },
  };
  const opts = { source: 'test', migrations: ['001_schema.sql'], now: () => new Date('2026-12-23T00:00:00Z') };

  it('writes one file per table and a manifest with counts and checksums but no row content', async () => {
    const out = join(dir, 'b');
    const m = await exportAll(fakeRun(data).run, out, opts);
    expect(m.tables.people).toMatchObject({ rows: 2, file: 'people.jsonl', columns: ['id', 'name'], primary_key: ['id'] });
    expect(m.tables.tasks).toMatchObject({ rows: 0, sha256: sha256('') });
    expect(m).toMatchObject({ format: 'hq360-backup-1', source: 'test', time_zone: 'UTC', created_at: '2026-12-23T00:00:00.000Z' });
    expect(readFileSync(join(out, 'manifest.json'), 'utf8')).not.toContain('"name": "A"');
    expect(readFileSync(join(out, 'people.jsonl'), 'utf8')).toBe('{"id": "1", "name": "A"}\n{"id": "2", "name": "B"}\n');
    expect(verifyDir(out).tables.people.rows).toBe(2);
  });

  it('only ever sends reads', async () => {
    const { run, calls } = fakeRun(data);
    await exportAll(run, join(dir, 'b'), opts);
    expect(calls.length).toBeGreaterThan(4);
    for (const q of calls) expect(q).toMatch(/^(set local time zone 'UTC'; )?select /i);
  });

  it('stops before writing anything when the time zone is not honoured', async () => {
    const out = join(dir, 'b');
    await expect(exportAll(fakeRun(data, { tz: 'Asia/Tashkent' }).run, out, opts)).rejects.toThrow(/did not honour/);
    expect(() => readFileSync(join(out, 'manifest.json'))).toThrow();
  });

  it('refuses a folder that already holds a backup', async () => {
    const out = join(dir, 'b');
    await exportAll(fakeRun(data).run, out, opts);
    await expect(exportAll(fakeRun(data).run, out, opts)).rejects.toThrow(/already holds a backup/);
  });

  it('verify catches a changed, missing or truncated file', async () => {
    const out = join(dir, 'b');
    await exportAll(fakeRun(data).run, out, opts);
    const file = join(out, 'people.jsonl');
    const good = readFileSync(file, 'utf8');
    writeFileSync(file, good.replace('"A"', '"Z"'));
    expect(() => verifyDir(out)).toThrow(/people: .*checksum/);
    writeFileSync(file, good.split('\n')[0] + '\n');
    expect(() => verifyDir(out)).toThrow(/checksum/);
    rmSync(file);
    expect(() => verifyDir(out)).toThrow(/people.*missing/);
    writeFileSync(file, good);
    expect(verifyDir(out).tables.people.rows).toBe(2);
  });

  it('verify refuses a folder that is not a backup', () => {
    expect(() => verifyDir(dir)).toThrow(/no readable manifest/);
    writeFileSync(join(dir, 'manifest.json'), '{"format": "other"}');
    expect(() => verifyDir(dir)).toThrow(/unknown backup format/);
  });
});

describe('loadOrder', () => {
  it('puts parents before children and ignores self references and tables outside the backup', () => {
    const order = loadOrder(['tasks', 'people', 'projects', 'task_comments'], [
      ['tasks', 'projects'],
      ['tasks', 'people'],
      ['projects', 'people'],
      ['task_comments', 'tasks'],
      ['people', 'people'],
      ['people', 'auth.users'],
    ]);
    expect(order.indexOf('people')).toBeLessThan(order.indexOf('projects'));
    expect(order.indexOf('projects')).toBeLessThan(order.indexOf('tasks'));
    expect(order.indexOf('tasks')).toBeLessThan(order.indexOf('task_comments'));
    expect(order).toHaveLength(4);
  });
  it('fails loudly on a cycle', () => {
    expect(() => loadOrder(['a', 'b'], [['a', 'b'], ['b', 'a']])).toThrow(/cycle/);
  });
});

describe('loadSql', () => {
  it('loads only the columns in the backup, from verbatim JSON', () => {
    const sql = loadSql('tasks', ['id', 'title'], '{"id": "1", "title": "x"}\n{"id": "2", "title": "y"}\n');
    expect(sql).toContain('insert into public."tasks" ("id", "title")');
    expect(sql).toContain('jsonb_populate_recordset(null::public."tasks"');
    expect(sql).toContain('[{"id": "1", "title": "x"},{"id": "2", "title": "y"}]');
  });
  it('an empty table loads an empty array', () => {
    expect(loadSql('goals', ['month'], '')).toContain('$hqdata$[]$hqdata$');
  });
  it('picks a dollar-quote tag that is not in the data', () => {
    const jsonl = '{"note": "a $hqdata$ b $hqdata0$ c"}\n';
    const sql = loadSql('tasks', ['note'], jsonl);
    expect(sql).toContain('$hqdata1$[{"note": "a $hqdata$ b $hqdata0$ c"}]$hqdata1$');
    expect(dollarQuote('plain')).toBe('$hqdata$plain$hqdata$');
  });
});
