import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fakeDb } from './fakeDb';
import { HOSTED_TOOL_NAMES, HqError, TOOLS, type HqContext } from './hq';
import { LOCAL_TOOLS, buildIntakeDeps, loadRepoAllowlist, type LocalContext } from './localTools';
import type { Evidence } from '../../shared/intake';

const tool = (name: string) => {
  const t = LOCAL_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};
const shape = (name: string) => z.object(tool(name).schema);

const RUN = '11111111-1111-4111-8111-111111111111';
const evidence = (over: Partial<Evidence> = {}): Evidence => ({ source: 'telegram', ref: 'brain:doc_0a1b2c', at: '2026-12-09T07:00:00.000Z', snippet: 'please send the invoice', ...over });
const proposal = (over: Record<string, unknown> = {}) => ({
  run_id: RUN,
  kind: 'new_task',
  summary: 'Send the invoice',
  reason: 'asked in chat',
  confidence: 'high',
  payload: { title: 'Send the invoice' },
  evidence: [evidence()],
  ...over,
});

const ctxOf = (over: Partial<LocalContext> = {}): LocalContext => ({
  db: fakeDb({}).db,
  viewer: { kind: 'service-owner' },
  now: () => new Date('2026-12-09T08:00:00.000Z'),
  rate: async () => null,
  verify: async () => 'verified',
  actor: 'aziz-si',
  checkBrainExclusion: async () => {},
  ...over,
});

describe('LOCAL_TOOLS registry', () => {
  it('is exactly the four local tools', () => {
    expect(LOCAL_TOOLS.map((t) => t.name).sort()).toEqual(['hq_github_prs', 'hq_intake_finish', 'hq_intake_start', 'hq_propose']);
  });

  it('is not part of TOOLS or the hosted list', () => {
    for (const t of LOCAL_TOOLS) {
      expect((HOSTED_TOOL_NAMES as readonly string[]).includes(t.name)).toBe(false);
      expect(TOOLS.some((x) => x.name === t.name)).toBe(false);
    }
  });

  it('is absent from the committed hosted bundle', () => {
    const bundle = readFileSync(fileURLToPath(new URL('../../supabase/functions/mcp/_gen/hosted.js', import.meta.url)), 'utf8');
    for (const s of ['hq_propose', 'hq_intake_start', 'hq_intake_finish', 'hq_github_prs', 'intake_proposals']) expect(bundle.includes(s)).toBe(false);
  });

  it('flags: github is read-only, nothing is destructive, the others write', () => {
    expect(tool('hq_github_prs').readOnly).toBe(true);
    for (const n of ['hq_intake_start', 'hq_propose', 'hq_intake_finish']) expect(tool(n).readOnly).toBe(false);
    for (const t of LOCAL_TOOLS) expect(t.destructive).toBeFalsy();
  });

  it('descriptions carry the contract the model must follow', () => {
    expect(tool('hq_intake_finish').description).toMatch(/exactly/i);
    expect(tool('hq_intake_finish').description).toContain('line');
    expect(tool('hq_intake_finish').description).toContain('NO_REPORT');
    expect(tool('hq_propose').description).toMatch(/rejected/);
    expect(tool('hq_propose').description).toMatch(/suppressed/);
    expect(tool('hq_propose').description).toMatch(/held_back/);
    expect(tool('hq_propose').description).toMatch(/10/);
  });
});

describe('schemas', () => {
  it('hq_propose accepts a well-formed finding', () => {
    expect(shape('hq_propose').safeParse(proposal()).success).toBe(true);
  });

  it('rejects a summary over 140 characters, accepts exactly 140', () => {
    expect(shape('hq_propose').safeParse(proposal({ summary: 'x'.repeat(141) })).success).toBe(false);
    expect(shape('hq_propose').safeParse(proposal({ summary: 'x'.repeat(140) })).success).toBe(true);
  });

  it('rejects empty evidence', () => {
    expect(shape('hq_propose').safeParse(proposal({ evidence: [] })).success).toBe(false);
  });

  it('rejects a bad run id, kind, confidence, evidence source and claim', () => {
    const s = shape('hq_propose');
    expect(s.safeParse(proposal({ run_id: 'nope' })).success).toBe(false);
    expect(s.safeParse(proposal({ kind: 'delete_everything' })).success).toBe(false);
    expect(s.safeParse(proposal({ confidence: 'low' })).success).toBe(false);
    expect(s.safeParse(proposal({ evidence: [evidence({ source: 'carrier-pigeon' as never })] })).success).toBe(false);
    expect(s.safeParse(proposal({ evidence: [evidence({ claim: 'maybe' as never })] })).success).toBe(false);
  });

  it('the evidence ref description names the two accepted forms and invites no other (no tg: form)', () => {
    const item = (tool('hq_propose').schema.evidence as z.ZodArray<z.ZodObject<z.ZodRawShape>>).element;
    const refText = item.shape.ref!.description ?? '';
    expect(refText).toContain('brain:<doc_id>');
    expect(refText).toMatch(/owner\/repo#\d+/);
    expect(refText).not.toMatch(/tg:|telegram:/i);
    expect(refText).toMatch(/rejected/i);
    expect(tool('hq_propose').description).toMatch(/brain:<doc_id>/);
  });

  it('hq_intake_start takes only the three triggers', () => {
    const s = shape('hq_intake_start');
    for (const trigger of ['schedule', 'catchup', 'manual']) expect(s.safeParse({ trigger }).success).toBe(true);
    expect(s.safeParse({ trigger: 'cron' }).success).toBe(false);
    expect(s.safeParse({}).success).toBe(false);
  });

  it('hq_intake_finish needs a uuid and ok or failed', () => {
    const s = shape('hq_intake_finish');
    expect(s.safeParse({ run_id: RUN, status: 'ok' }).success).toBe(true);
    expect(s.safeParse({ run_id: RUN, status: 'failed', error: 'boom' }).success).toBe(true);
    expect(s.safeParse({ run_id: RUN, status: 'done' }).success).toBe(false);
    expect(s.safeParse({ run_id: 'x', status: 'ok' }).success).toBe(false);
  });

  it('hq_github_prs: repo required, number a positive int, since a date', () => {
    const s = shape('hq_github_prs');
    expect(s.safeParse({ repo: 'a/b' }).success).toBe(true);
    expect(s.safeParse({ repo: 'a/b', number: 12 }).success).toBe(true);
    expect(s.safeParse({ repo: 'a/b', since: '2026-12-01T00:00:00Z' }).success).toBe(true);
    expect(s.safeParse({}).success).toBe(false);
    expect(s.safeParse({ repo: 'a/b', number: 0 }).success).toBe(false);
    expect(s.safeParse({ repo: 'a/b', number: 1.5 }).success).toBe(false);
    expect(s.safeParse({ repo: 'a/b', since: 'yesterday' }).success).toBe(false);
  });
});

describe('guards (refuse instead of running half-wired)', () => {
  const intakeTools = [
    ['hq_intake_start', { trigger: 'manual' }],
    ['hq_propose', proposal()],
    ['hq_intake_finish', { run_id: RUN, status: 'ok' }],
  ] as const;

  for (const [name, input] of intakeTools) {
    it(`${name} refuses without a verifier`, async () => {
      await expect(tool(name).run(ctxOf({ verify: undefined }), input)).rejects.toThrow(HqError);
      await expect(tool(name).run(ctxOf({ verify: undefined }), input)).rejects.toThrow(/verif/i);
    });

    it(`${name} refuses without an actor (intake_runs.actor must be real)`, async () => {
      await expect(tool(name).run(ctxOf({ actor: undefined }), input)).rejects.toThrow(/actor/i);
    });

    it(`${name} refuses a viewer that is not the service owner`, async () => {
      const ctx = ctxOf({ viewer: { kind: 'person', personId: RUN, isOwner: false } });
      await expect(tool(name).run(ctx, input)).rejects.toThrow(HqError);
    });
  }

  it('hq_github_prs refuses a viewer that is not the service owner, and without a github reader', async () => {
    await expect(tool('hq_github_prs').run(ctxOf({ viewer: { kind: 'person', personId: RUN, isOwner: false }, github: { pr: async () => ({}) as never, recent: async () => [] } }), { repo: 'a/b' })).rejects.toThrow(HqError);
    await expect(tool('hq_github_prs').run(ctxOf({ github: undefined }), { repo: 'a/b' })).rejects.toThrow(/github/i);
  });
});

describe('handlers delegate to the intake core', () => {
  const seeded = () => fakeDb({ intake_runs: [], intake_proposals: [], tasks: [], projects: [], people: [] });

  it('hq_intake_start opens a run recorded with the context actor', async () => {
    const db = seeded();
    const out = (await tool('hq_intake_start').run(ctxOf({ db: db.db, actor: 'aziz-si' }), { trigger: 'manual' })) as { run_id: string };
    expect(out.run_id).toMatch(/^[0-9a-f-]{36}$/);
    const run = db.tables.intake_runs![0]!;
    expect(run.actor).toBe('aziz-si');
    expect(run.trigger).toBe('manual');
  });

  it('hq_intake_start fails and opens no run when the brain does not honour the Home Alliance exclusion (the tool error is the reason)', async () => {
    const db = seeded();
    const ctx = ctxOf({
      db: db.db,
      checkBrainExclusion: async () => {
        throw new Error('the brain does not honour the Home Alliance exclusion; deploy the brain branch feat/search-doc-ids-filter');
      },
    });
    await expect(tool('hq_intake_start').run(ctx, { trigger: 'manual' })).rejects.toThrow(/does not honour the Home Alliance exclusion; deploy/);
    expect(db.tables.intake_runs).toHaveLength(0);
    expect(db.calls).toHaveLength(0);
  });

  it('hq_intake_start refuses a connector with no exclusion probe wired', async () => {
    const db = seeded();
    await expect(tool('hq_intake_start').run(ctxOf({ db: db.db, checkBrainExclusion: undefined }), { trigger: 'manual' })).rejects.toThrow(/exclusion/i);
    expect(db.tables.intake_runs).toHaveLength(0);
  });

  it('hq_propose and hq_intake_finish run through the same context (verifier is called)', async () => {
    const db = seeded();
    const calls: string[] = [];
    const ctx = ctxOf({
      db: db.db,
      verify: async (e) => {
        calls.push(e.ref);
        return 'verified';
      },
    });
    const started = (await tool('hq_intake_start').run(ctx, { trigger: 'manual' })) as { run_id: string };
    const res = (await tool('hq_propose').run(ctx, proposal({ run_id: started.run_id }))) as { result: string };
    expect(res.result).toBe('created');
    expect(calls).toEqual(['brain:doc_0a1b2c']);
    const fin = (await tool('hq_intake_finish').run(ctx, { run_id: started.run_id, status: 'ok' })) as { line: string };
    expect(typeof fin.line).toBe('string');
    expect(fin.line.length).toBeGreaterThan(0);
  });

  it('an unknown run surfaces as an HqError (a tool error), not a rejected result', async () => {
    const db = seeded();
    const ctx = ctxOf({ db: db.db });
    await expect(tool('hq_intake_finish').run(ctx, { run_id: RUN, status: 'ok' })).rejects.toThrow(HqError);
    await expect(tool('hq_propose').run(ctx, proposal())).rejects.toThrow(HqError);
  });

  it('hq_github_prs: one PR by number, or the recent ones since a date (default 7 days)', async () => {
    const seen: unknown[] = [];
    const github = {
      pr: async (repo: string, n: number) => (seen.push(['pr', repo, n]), { repo, number: n }) as never,
      recent: async (repo: string, since: string) => (seen.push(['recent', repo, since]), []) as never,
    };
    const ctx = ctxOf({ github });
    await tool('hq_github_prs').run(ctx, { repo: 'a/b', number: 5 });
    await tool('hq_github_prs').run(ctx, { repo: 'a/b', since: '2026-12-01T00:00:00Z' });
    await tool('hq_github_prs').run(ctx, { repo: 'a/b' });
    expect(seen).toEqual([
      ['pr', 'a/b', 5],
      ['recent', 'a/b', '2026-12-01T00:00:00Z'],
      ['recent', 'a/b', '2026-12-02T08:00:00.000Z'],
    ]);
  });
});

describe('wiring helpers used by index.ts', () => {
  const withDir = (fn: (dir: string) => void) => {
    const dir = mkdtempSync(join(tmpdir(), 'hq-repos-'));
    try {
      fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('loadRepoAllowlist reads { repos: [...] }', () =>
    withDir((dir) => {
      const p = join(dir, 'repos.json');
      writeFileSync(p, JSON.stringify({ repos: ['a/b', 'c/d'] }));
      expect(loadRepoAllowlist(p)).toEqual(['a/b', 'c/d']);
    }));

  it('a missing, unreadable or malformed file is an empty allowlist, not a crash', () =>
    withDir((dir) => {
      expect(loadRepoAllowlist(join(dir, 'nope.json'))).toEqual([]);
      expect(loadRepoAllowlist(dir)).toEqual([]); // a directory: unreadable as a file
      const bad = join(dir, 'bad.json');
      writeFileSync(bad, '{not json');
      expect(loadRepoAllowlist(bad)).toEqual([]);
      const odd = join(dir, 'odd.json');
      writeFileSync(odd, JSON.stringify({ repos: ['ok/one', 5, null, 'no-slash'] }));
      expect(loadRepoAllowlist(odd)).toEqual(['ok/one']);
      const none = join(dir, 'none.json');
      writeFileSync(none, JSON.stringify(['a/b']));
      expect(loadRepoAllowlist(none)).toEqual([]);
    }));

  it('buildIntakeDeps forwards the snippet hint to the brain and yields a verifier + github reader', async () => {
    const asked: [string, string | undefined][] = [];
    const deps = buildIntakeDeps({
      brain: {
        getDocument: async (id: string, hint?: string) => {
          asked.push([id, hint]);
          return { text: 'please send the invoice today', meta: { client_ids: [] } };
        },
      },
      repos: ['a/b'],
    });
    const verdict = await deps.verify(evidence({ source: 'brain', ref: 'brain:doc_1', snippet: 'send the invoice' }));
    expect(verdict).toBe('verified');
    expect(asked).toEqual([['doc_1', 'send the invoice']]);
    expect(typeof deps.github.pr).toBe('function');
    await expect(deps.github.pr('x/y', 1)).rejects.toThrow(/allowlist/); // not on the list: refused before any gh call
  });
});

describe('index.ts wiring (source check: index.ts is a script and cannot be imported)', () => {
  const index = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
  it('puts the actor, the verifier and the github reader on the context and registers the local tools', () => {
    expect(index).toMatch(/actor:\s*cfg\.actor/);
    expect(index).toMatch(/verify:\s*intake\.verify/);
    expect(index).toMatch(/github:\s*intake\.github/);
    expect(index).toMatch(/checkBrainExclusion:\s*\(\)\s*=>\s*probeBrainExclusion\(\)/); // the fail-closed probe of the brain the run will start
    expect(index).toMatch(/import \{[^}]*probeBrainExclusion[^}]*\} from '\.\/brain'/);
    expect(index).toMatch(/\[\.\.\.TOOLS,\s*\.\.\.LOCAL_TOOLS,\s*\.\.\.QUESTION_TOOLS,\s*\.\.\.FINANCE_TOOLS\]/);
    expect(index).toMatch(/getDocument\(id, hint\)/); // the hint is forwarded to the brain
  });

  it('hq.ts and hosted.ts never import the local-only modules', () => {
    for (const f of ['./hq.ts', './hosted.ts']) {
      const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
      expect(src).not.toMatch(/from '\.\/(localTools|github|verify)'/);
      expect(src).not.toMatch(/import (?!type)[^;]*from '\.\/intake'/);
    }
  });
});

// keeps `HqContext` referenced so a future signature drift in hq.ts shows up here
const _ctxTypeCheck: HqContext = ctxOf();
void _ctxTypeCheck;
