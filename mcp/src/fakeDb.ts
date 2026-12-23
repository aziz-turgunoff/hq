import type { SupabaseClient } from '@supabase/supabase-js';

// Shared fake Supabase client for the connector tests (moved out of tools.test.ts). Filters:
// eq, neq, is, gte, lt, in; then order, limit, range, maybeSingle.

export type Row = Record<string, unknown>;
export interface Call {
  table: string;
  op: 'select' | 'insert' | 'update' | 'upsert' | 'delete';
  values?: unknown;
  /** the eq() filters of the call, by column */
  eq: Record<string, unknown>;
  /** upsert options, e.g. { onConflict } */
  options?: { onConflict?: string };
}

/** `deny` simulates an RLS / tasks_guard refusal (Postgres 42501) for a table and write op. */
export type Deny = (table: string, op: Call['op'], values: unknown) => boolean;

/** Unique indexes to enforce on insert: table -> columns; a row with a NULL in any of them never collides (as in Postgres). */
export type Uniques = Record<string, string[]>;

export function fakeDb(tables: Record<string, Row[]>, deny?: Deny, uniques: Uniques = {}) {
  const calls: Call[] = [];
  const db = {
    /** set-returning RPCs read the table `rpc:<name>` */
    rpc(name: string) {
      calls.push({ table: `rpc:${name}`, op: 'select', eq: {} });
      return Promise.resolve({ data: tables[`rpc:${name}`] ?? [], error: null });
    },
    from(table: string) {
      const filters: ((r: Row) => boolean)[] = [];
      let op: Call['op'] = 'select';
      let values: unknown;
      let options: Call['options'];
      const eqs: Record<string, unknown> = {};
      let order: { col: string; asc: boolean } | null = null;
      let max = Infinity;
      let from = 0;
      let single = false;
      const rows = () => (tables[table] ??= []);
      const run = () => {
        calls.push({ table, op, values, eq: { ...eqs }, options });
        if (op !== 'select' && deny?.(table, op, values)) {
          return { data: null, error: { message: 'new row violates row-level security policy for table "x"', code: '42501' } };
        }
        const hit = rows().filter((r) => filters.every((f) => f(r)));
        if (op === 'insert') {
          const cols = uniques[table];
          if (cols) {
            for (const v of Array.isArray(values) ? (values as Row[]) : [values as Row]) {
              if (cols.some((c) => v[c] == null)) continue;
              if (rows().some((r) => cols.every((c) => r[c] === v[c]))) {
                return { data: null, error: { message: `duplicate key value violates unique constraint on ${cols.join(',')}`, code: '23505' } };
              }
            }
          }
          rows().push(...(Array.isArray(values) ? (values as Row[]) : [values as Row]));
          return { data: null, error: null };
        }
        if (op === 'upsert') {
          // like PostgREST: the row matching the onConflict columns is replaced, else inserted
          const keys = (options?.onConflict ?? 'id').split(',');
          for (const v of Array.isArray(values) ? (values as Row[]) : [values as Row]) {
            const cur = rows().find((r) => keys.every((k) => r[k] === v[k]));
            if (cur) Object.assign(cur, v);
            else rows().push({ ...v });
          }
          return { data: null, error: null };
        }
        if (op === 'update') {
          // simulates hq_plans_clear (006): every plan of a task goes when its assignee/project actually change
          const v = values as Row;
          hit.forEach((r) => {
            const moved = ('assignee_id' in v && v.assignee_id !== r.assignee_id) || ('project_id' in v && v.project_id !== r.project_id);
            Object.assign(r, v);
            if (moved) tables.task_plans = (tables.task_plans ?? []).filter((p) => p.task_id !== r.id);
          });
          return { data: hit.map((r) => ({ id: r.id })), error: null };
        }
        if (op === 'delete') {
          tables[table] = rows().filter((r) => !hit.includes(r));
          return { data: hit.map((r) => ({ id: r.id })), error: null };
        }
        const key = (r: Row) => (typeof r[order!.col] === 'string' && Number.isNaN(Number(r[order!.col])) ? String(r[order!.col]) : Number(r[order!.col]));
        const cmp = (a: Row, b: Row) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * (order!.asc ? 1 : -1);
        const sorted = order ? [...hit].sort(cmp) : hit;
        const out = sorted.slice(from, from + max);
        return { data: single ? (out[0] ?? null) : out, error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        insert: (v: unknown) => ((op = 'insert'), (values = v), b),
        update: (v: unknown) => ((op = 'update'), (values = v), b),
        upsert: (v: unknown, o?: Call['options']) => ((op = 'upsert'), (values = v), (options = o), b),
        delete: () => ((op = 'delete'), b),
        eq: (c: string, v: unknown) => ((eqs[c] = v), filters.push((r) => r[c] === v), b),
        neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), b),
        is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), b),
        // a NULL never satisfies a comparison, as in Postgres (the intake tests filter on nullable timestamps)
        gte: (c: string, v: string) => (filters.push((r) => r[c] != null && String(r[c]) >= v), b),
        lt: (c: string, v: string) => (filters.push((r) => r[c] != null && String(r[c]) < v), b),
        in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), b),
        order: (col: string, o?: { ascending?: boolean }) => ((order = { col, asc: o?.ascending ?? true }), b),
        limit: (n: number) => ((max = n), b),
        range: (a: number, z: number) => ((from = a), (max = z - a + 1), b),
        maybeSingle: () => ((single = true), b),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve().then(run).then(res, rej),
      };
      return b;
    },
  };
  return { db: db as unknown as SupabaseClient, calls, tables };
}
