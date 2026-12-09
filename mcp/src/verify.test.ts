import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Evidence } from '../../shared/intake';
import { BRAIN_NEEDS_UPGRADE_REASON, createBrainSearch, type BrainClientLike } from './brain';
import { createGithub, GithubNotFound } from './github';
import { createVerifier } from './verify';

const at = '2026-12-08T10:00:00Z';
const brainEv = (over: Partial<Evidence> = {}): Evidence => ({
  source: 'brain',
  ref: 'brain:doc_abc123',
  at,
  snippet: 'Please raise the editor file limit to 2 GB',
  ...over,
});
const ghEv = (over: Partial<Evidence> = {}): Evidence => ({
  source: 'github',
  ref: 'owner/name#12',
  at,
  snippet: 'merged the limit change',
  claim: 'merged',
  ...over,
});

type Doc = { text: string; meta: { client_ids?: string[]; source_uri?: string } } | null;
const doc = (over: Partial<NonNullable<Doc>> = {}): Doc => ({
  text: 'Islombek wrote:\n"Please  raise the editor file-limit to 2 GB" tomorrow.\nThanks',
  meta: { client_ids: ['cli_kadr'], source_uri: 'telegram://chat/55' },
  ...over,
});

const pr = (over: Record<string, unknown> = {}) => ({
  repo: 'owner/name',
  number: 12,
  title: 't',
  state: 'closed' as const,
  merged: true,
  merged_at: at,
  updated_at: at,
  url: 'https://github.com/owner/name/pull/12',
  ...over,
});

function make(opts: { brain?: (id: string) => Promise<Doc>; pr?: (repo: string, n: number) => Promise<ReturnType<typeof pr>> } = {}) {
  const brainCalls: string[] = [];
  const prCalls: [string, number][] = [];
  const verify = createVerifier({
    brainGet: async (id) => {
      brainCalls.push(id);
      return (opts.brain ?? (async () => doc()))(id);
    },
    github: {
      pr: async (repo: string, n: number) => {
        prCalls.push([repo, n]);
        return (opts.pr ?? (async () => pr()))(repo, n);
      },
      recent: async () => [],
    } as unknown as ReturnType<typeof createGithub>,
  });
  return { verify, brainCalls, prCalls };
}

describe('brain evidence', () => {
  it('the document contains the snippet (spacing, quotes, case differ) -> verified', async () => {
    const { verify, brainCalls } = make();
    expect(await verify(brainEv({ snippet: '“please raise the editor file limit to 2 gb”' }))).toBe('verified');
    expect(brainCalls).toEqual(['doc_abc123']); // the brain: prefix is stripped
  });

  it('the document is found but the snippet is not in it -> not_found', async () => {
    const { verify } = make();
    expect(await verify(brainEv({ snippet: 'Lower the limit to 1 MB' }))).toBe('not_found');
    expect(await verify(brainEv({ snippet: '' }))).toBe('not_found');
  });

  it('the document does not exist -> not_found', async () => {
    const { verify } = make({ brain: async () => null });
    expect(await verify(brainEv())).toBe('not_found');
  });

  it('a Home Alliance document is excluded, and that is checked before the snippet', async () => {
    const byClient = make({ brain: async () => doc({ meta: { client_ids: ['cli_home_alliance'] } }) });
    expect(await byClient.verify(brainEv())).toBe('excluded');
    expect(await byClient.verify(brainEv({ snippet: 'not in the document at all' }))).toBe('excluded');
    const byPath = make({ brain: async () => doc({ meta: { source_uri: 'C:/Users/a/Desktop/claude/ha-ppl-ecosystem/notes.md' } }) });
    expect(await byPath.verify(brainEv())).toBe('excluded');
    expect(await byPath.verify(brainEv({ snippet: 'not in the document at all' }))).toBe('excluded');
  });

  it('a brain: ref is brain evidence whatever the source label says', async () => {
    const ha = make({ brain: async () => doc({ meta: { client_ids: ['cli_home_alliance'] } }) });
    for (const source of ['note', 'meeting', 'mail', 'session', 'telegram'] as const) {
      expect(await ha.verify(brainEv({ source })), source).toBe('excluded');
    }
    const ok = make();
    expect(await ok.verify(brainEv({ source: 'note' }))).toBe('verified');
    expect(await ok.verify(brainEv({ source: 'note', snippet: 'something else' }))).toBe('not_found');
    // even a github label does not turn a brain: ref into a PR lookup
    const gh = make();
    expect(await gh.verify(brainEv({ source: 'github' }))).toBe('verified');
    expect(gh.prCalls).toHaveLength(0);
  });

  it('the brain: prefix is recognised in any letter case, and the snippet is passed on as the scope hint', async () => {
    const hints: (string | undefined)[] = [];
    const ha = createVerifier({
      brainGet: async (_id, hint) => (hints.push(hint), doc({ meta: { client_ids: ['cli_home_alliance'] } })),
      github: { pr: async () => pr(), recent: async () => [] } as unknown as ReturnType<typeof createGithub>,
    });
    for (const ref of ['Brain:doc_abc123', 'BRAIN:doc_abc123', ' brain:doc_abc123']) {
      expect(await ha(brainEv({ source: 'note', ref })), ref).toBe('excluded');
    }
    expect(hints.every((h) => h === brainEv().snippet)).toBe(true);
    const { verify, brainCalls } = make();
    expect(await verify(brainEv({ source: 'note', ref: 'Brain:doc_abc123' }))).toBe('verified');
    expect(brainCalls).toEqual(['doc_abc123']);
  });

  it('a chunk suffix on the ref is dropped (search prints doc_id#chunk)', async () => {
    const { verify, brainCalls } = make();
    await verify(brainEv({ ref: 'brain:doc_abc123#4' }));
    expect(brainCalls).toEqual(['doc_abc123']);
  });

  it('the brain call throws -> the verifier throws (fails closed; the caller turns it into rejected)', async () => {
    const { verify } = make({
      brain: async () => {
        throw new Error('brain unreachable');
      },
    });
    await expect(verify(brainEv())).rejects.toThrow('brain unreachable');
    await expect(verify(brainEv({ source: 'note' }))).rejects.toThrow('brain unreachable');
  });

  it('an empty brain id is not_found without asking the brain', async () => {
    const { verify, brainCalls } = make();
    expect(await verify(brainEv({ ref: 'brain:' }))).toBe('not_found');
    expect(brainCalls).toHaveLength(0);
  });
});

describe('github evidence', () => {
  it('claim merged and a merged PR -> verified; an open PR -> not_found', async () => {
    expect(await make().verify(ghEv())).toBe('verified');
    const open = make({ pr: async () => pr({ state: 'open', merged: false, merged_at: null }) });
    expect(await open.verify(ghEv())).toBe('not_found');
    const closedUnmerged = make({ pr: async () => pr({ merged: false, merged_at: null }) });
    expect(await closedUnmerged.verify(ghEv())).toBe('not_found');
  });

  it('claim closed and claim open follow the state', async () => {
    const closedPr = make({ pr: async () => pr({ merged: false, merged_at: null }) });
    expect(await closedPr.verify(ghEv({ claim: 'closed' }))).toBe('verified');
    expect(await make().verify(ghEv({ claim: 'closed' }))).toBe('verified'); // merged is closed too
    const openPr = make({ pr: async () => pr({ state: 'open', merged: false, merged_at: null }) });
    expect(await openPr.verify(ghEv({ claim: 'open' }))).toBe('verified');
    expect(await openPr.verify(ghEv({ claim: 'closed' }))).toBe('not_found');
    expect(await make().verify(ghEv({ claim: 'open' }))).toBe('not_found');
  });

  it('no claim -> verified when the PR exists', async () => {
    const { verify } = make({ pr: async () => pr({ state: 'open', merged: false, merged_at: null }) });
    const { claim: _drop, ...noClaim } = ghEv();
    expect(await verify(noClaim as Evidence)).toBe('verified');
  });

  it('a PR that does not exist -> not_found', async () => {
    const { verify } = make({
      pr: async () => {
        throw new GithubNotFound('owner/name', 12);
      },
    });
    expect(await verify(ghEv())).toBe('not_found');
  });

  it('a github error -> unverified (does not throw)', async () => {
    const { verify } = make({
      pr: async () => {
        throw new Error('gh: timeout');
      },
    });
    expect(await verify(ghEv())).toBe('unverified');
  });

  it('accepts owner/repo#12 and a PR URL, and passes repo and number on', async () => {
    const a = make();
    expect(await a.verify(ghEv({ ref: 'owner/name#12' }))).toBe('verified');
    expect(a.prCalls).toEqual([['owner/name', 12]]);
    const b = make();
    expect(await b.verify(ghEv({ ref: 'https://github.com/owner/name/pull/12' }))).toBe('verified');
    expect(await b.verify(ghEv({ ref: 'https://github.com/owner/name/pull/12/files?x=1#diff' }))).toBe('verified');
    expect(b.prCalls).toEqual([
      ['owner/name', 12],
      ['owner/name', 12],
    ]);
  });

  it('a github ref that cannot be read is not_found: it is not a PR ref at all', async () => {
    const odd = make();
    for (const ref of ['PR 12', 'owner/name', 'owner/name#', 'owner/name#0', 'https://example.com/owner/name/pull/12', '', '../x#1']) {
      expect(await odd.verify(ghEv({ ref })), ref).toBe('not_found');
    }
    expect(odd.prCalls).toHaveLength(0);
  });

  it('a repo outside the allowlist is excluded (out of scope), not unverified', async () => {
    // the real client refuses a repo it does not know; the verifier turns that into excluded
    const gh = createGithub({ repos: ['owner/name'], run: async () => '{}' });
    const verify = createVerifier({ brainGet: async () => null, github: gh });
    expect(await verify(ghEv({ ref: 'evil/repo#1' }))).toBe('excluded');
    expect(await verify(ghEv({ ref: 'https://github.com/home-alliance/portal/pull/7' }))).toBe('excluded');
    expect(await verify(ghEv({ source: 'note', ref: 'evil/repo#1' }))).toBe('excluded');
  });

  it('unverified stays for a gh transport or API failure only (not a 404, not the allowlist)', async () => {
    for (const message of ['gh: timeout', 'HTTP 500', 'rate limited']) {
      const { verify } = make({
        pr: async () => {
          throw new Error(message);
        },
      });
      expect(await verify(ghEv()), message).toBe('unverified');
    }
    const down = createGithub({
      repos: ['owner/name'],
      run: async () => {
        throw new Error('spawn gh ENOENT');
      },
    });
    expect(await createVerifier({ brainGet: async () => null, github: down })(ghEv())).toBe('unverified');
  });
});

describe('the ref shape decides, whatever the source label says', () => {
  it('a ref that is neither brain:<doc_id> nor a GitHub PR is not_found, for every source, and nothing is asked', async () => {
    const { verify, brainCalls, prCalls } = make();
    for (const source of ['telegram', 'session', 'mail', 'meeting', 'note', 'brain', 'github'] as const) {
      for (const ref of ['telegram:1', 'session:1', 'note:1', 'tg:chat/1', 'tg:-100123/55', 'doc_abc123', 'chat/55', 'https://t.me/c/1/100', '']) {
        expect(await verify({ source, ref, at, snippet: 'x' }), `${source} ${ref}`).toBe('not_found');
      }
    }
    expect(brainCalls).toHaveLength(0);
    expect(prCalls).toHaveLength(0);
  });

  it('a PR ref is a PR lookup under any source label, a brain: ref is a brain lookup under any label', async () => {
    const a = make();
    for (const source of ['telegram', 'session', 'mail', 'meeting', 'note', 'brain'] as const) {
      expect(await a.verify(ghEv({ source, ref: 'owner/name#12' })), source).toBe('verified');
    }
    expect(a.prCalls).toHaveLength(6);
    expect(a.brainCalls).toHaveLength(0);
    const b = make();
    for (const source of ['telegram', 'session', 'mail', 'meeting', 'note', 'github'] as const) {
      expect(await b.verify(brainEv({ source })), source).toBe('verified');
    }
    expect(b.brainCalls).toHaveLength(6);
    expect(b.prCalls).toHaveLength(0);
  });

  it('a Telegram-labelled item with a made-up ref and an invented quote can no longer be filed unchecked', async () => {
    const { verify } = make();
    expect(await verify({ source: 'telegram', ref: 'tg:chat/1', at, snippet: 'Azizbek said he will ship it Friday' })).toBe('not_found');
  });
});


// ---------------------------------------------------------------- brain.getDocument (the wrapper behind brainGet)
// Fixtures follow the real output shapes of the brain's MCP server (apps/mcp-server/src/server.ts):
// get_document text (lines 135-153), search structuredContent.results (hitJson), get_entity structuredContent (the profile).

const page = (o: { title?: string; type?: string; uri?: string; belongs?: string; summary?: string; body: string; more?: number }) =>
  [
    `# ${o.title ?? 'Chat with Islombek'}`,
    `${o.type ?? 'telegram_message'} · ${o.uri ?? 'telegram://chat/55'} · created 2026-12-08 · 3 chunks · 40 lines · en`,
    ...(o.belongs ? [`belongs to: ${o.belongs}`] : []),
    ...(o.summary ? [`summary: ${o.summary}`] : []),
  ].join('\n') + `\n\n---\n${o.body}` + (o.more ? `\n\n[truncated — 10 more lines; call again with from_line: ${o.more}]` : '');

const hit = (doc_id: string, over: Record<string, unknown> = {}) => ({
  doc_id,
  chunk_index: 0,
  score: 0.9,
  cite: 'Chat with Islombek, 2026-12-08',
  title: 'Chat with Islombek',
  section_path: [],
  source_type: 'telegram_message',
  source_uri: 'telegram://chat/55',
  created_at: 1_796_000_000,
  client_ids: [] as string[],
  project_ids: [] as string[],
  people_ids: [],
  tags: [],
  text: 'x',
  ...over,
});

const searchAnswer = (...hits: ReturnType<typeof hit>[]) => ({ content: [{ type: 'text', text: 'results' }], structuredContent: { results: hits, unresolved: [] } });
const entityAnswer = (id: string, client: string | null, parent: string | null = null) => ({
  content: [{ type: 'text', text: `project ${id}` }],
  structuredContent: { entity: { id, type: 'project', name: id, aliases: [], client: client ? { id: client, name: client } : null, parent: parent ? { id: parent, name: parent } : null }, projects: [], people: [], members: [], identities: [], document_count: 1, recent: [] },
});
const textAnswer = (t: string) => ({ content: [{ type: 'text', text: t }] });

/** What the brain with the doc_ids filter (apps/mcp-server/src/server.ts, tool search) answers: hits plus the filters it really applied. */
const docSearchAnswer = (a: Record<string, unknown>, hits: ReturnType<typeof hit>[] = [], applied: Record<string, unknown> = {}) => ({
  content: [{ type: 'text', text: hits.length ? '1. hit' : 'No results.' }],
  structuredContent: {
    results: hits,
    unresolved: [],
    applied_filters: { doc_ids: a.doc_ids, clients: ['cli_home_alliance'], projects: [], people: [], source_types: [], tags: [], ...applied },
  },
});

interface FakeBrain {
  doc?: (a: Record<string, unknown>) => string;
  /** the chunk-scope search (no `clients` argument) */
  search?: (a: Record<string, unknown>) => unknown;
  /** the Home-Alliance-filtered search (`clients` given): by default no hit at all, as the real brain answers for a clean document */
  haSearch?: (a: Record<string, unknown>) => unknown;
  /** the one-document Home Alliance search (`clients` and `doc_ids` given): by default the new brain's answer for a document with no Home Alliance chunk */
  docSearch?: (a: Record<string, unknown>) => unknown;
  entity?: (ref: string) => unknown;
}
/** A brain child that answers by tool name and records every call. */
function fakeBrain(f: FakeBrain = {}) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const brain = createBrainSearch(async () => ({
    callTool: async (r) => {
      calls.push(r);
      if (r.name === 'get_document') return textAnswer((f.doc ?? (() => page({ body: 'hello\n' })))(r.arguments));
      if (r.name === 'search' && r.arguments.doc_ids !== undefined) return (f.docSearch ?? ((a) => docSearchAnswer(a)))(r.arguments);
      if (r.name === 'search' && r.arguments.clients !== undefined) return (f.haSearch ?? (() => searchAnswer()))(r.arguments);
      if (r.name === 'search') return (f.search ?? (() => searchAnswer(hit('doc_1'))))(r.arguments);
      if (r.name === 'get_entity') return (f.entity ?? ((ref) => entityAnswer(ref, null)))(String(r.arguments.ref));
      throw new Error(`unexpected tool ${r.name}`);
    },
    close: async () => {},
  }));
  return { brain, calls, names: () => calls.map((c) => c.name) };
}

describe('brain getDocument: reading the document', () => {
  it('reads the body and the scope facts from the get_document answer', async () => {
    const { brain, calls } = fakeBrain({ doc: () => page({ belongs: 'cli_acme / prj_x', body: 'hello world\n' }), entity: (ref) => entityAnswer(ref, 'cli_acme') });
    const d = await brain.getDocument('doc_1');
    expect(d?.text).toBe('hello world\n');
    expect(d?.meta.source_uri).toBe('telegram://chat/55');
    expect([...(d?.meta.client_ids ?? [])].sort()).toEqual(['cli_acme', 'prj_x']);
    expect(calls[0]).toMatchObject({ name: 'get_document', arguments: { doc_id: 'doc_1' } });
  });

  it('is pinned to the real server.ts get_document format (a format change must break this test)', async () => {
    // exactly what server.ts builds: `${meta}${outline}\n\n---\n${body}${more}` with
    // meta = `# title\n${source_type} · ${source_uri} · created ${iso} · ${chunk_count} chunks · ${lines} lines · ${lang}` + `\nbelongs to: ${client_id} / ${project_id}` + `\nsummary: ${summary}`
    const real =
      '# Uno staff chat\n' +
      'telegram_message · telegram://chat/-100123 · created 2026-12-08 · 12 chunks · 400 lines · uz\n' +
      'belongs to: cli_uno / prj_uno_brain\n' +
      'summary: Staff talk about recipes.\n\n' +
      'Outline:\n- Recipes (line 1)\n  - Soups (line 20)\n\n' +
      '---\n' +
      'line one\nline two\n\n\n' +
      '[truncated — 398 more lines; call again with from_line: 3]';
    const seen: number[] = [];
    const { brain } = fakeBrain({
      doc: (a) => {
        seen.push(a.from_line as number);
        return a.from_line === 1 ? real : page({ body: 'line three\n' });
      },
      search: () => searchAnswer(hit('doc_1', { client_ids: ['cli_uno'], project_ids: ['prj_uno_brain'] })),
      entity: (ref) => entityAnswer(ref, 'cli_uno'),
    });
    const d = await brain.getDocument('doc_1');
    expect(seen).toEqual([1, 3]);
    expect(d?.text).toBe('line one\nline two\nline three\n');
    expect(d?.meta.source_uri).toBe('telegram://chat/-100123');
    expect([...(d?.meta.client_ids ?? [])].sort()).toEqual(['cli_uno', 'prj_uno_brain']);
  });

  it('finds the belongs-to line wherever it sits in the header, and unions every one', async () => {
    const odd =
      '# T\n' +
      'telegram_message · telegram://chat/1 · created 2026-12-08 · 1 chunks · 3 lines · en\n' +
      'summary: s\n' +
      'belongs to: cli_home_alliance\n' +
      'belongs to: cli_other / prj_p\n\n---\nbody\n';
    const { brain } = fakeBrain({ doc: () => odd, entity: (ref) => entityAnswer(ref, null) });
    const d = await brain.getDocument('doc_1');
    expect([...(d?.meta.client_ids ?? [])].sort()).toEqual(['cli_home_alliance', 'cli_other', 'prj_p']);
  });

  it('and when the source line is not on line 2', async () => {
    const odd = '# T\nsome new line\ntelegram_message · telegram://chat/1 · created 2026-12-08 · 1 chunks · 3 lines · en\nbelongs to: cli_home_alliance\n\n---\nbody\n';
    const { brain } = fakeBrain({ doc: () => odd });
    const d = await brain.getDocument('doc_1');
    expect(d?.meta.client_ids).toContain('cli_home_alliance');
    expect(d?.meta.source_uri).toBe('telegram://chat/1');
  });

  it('keeps a source_uri that contains the separator', async () => {
    const { brain } = fakeBrain({ doc: () => page({ uri: 'a · b', body: 'x\n' }) });
    expect((await brain.getDocument('doc_1'))?.meta.source_uri).toBe('a · b');
  });

  it('a header region that cannot be located, or has no source line, throws (never a clean pass)', async () => {
    const noSep = '# T\ntelegram_message · u · created 2026-12-08 · 1 chunks · 3 lines · en\nbelongs to: cli_home_alliance\nbody';
    await expect(fakeBrain({ doc: () => noSep }).brain.getDocument('doc_1')).rejects.toThrow(/header region/);
    const noSource = '# T\nbelongs to: cli_home_alliance\n\n---\nbody\n';
    await expect(fakeBrain({ doc: () => noSource }).brain.getDocument('doc_1')).rejects.toThrow(/source line/);
    await expect(fakeBrain({ doc: () => 'something new' }).brain.getDocument('doc_1')).rejects.toThrow(/unrecognised/);
  });

  it('"No document" is null; "has no text yet" is an empty document; neither asks anything else', async () => {
    const a = fakeBrain({ doc: () => 'No document doc_9.' });
    expect(await a.brain.getDocument('doc_9')).toBeNull();
    expect(a.names()).toEqual(['get_document']);
    const b = fakeBrain({ doc: () => 'Chat (pending) has no text yet.' });
    expect(await b.brain.getDocument('doc_9')).toEqual({ text: '', meta: {} });
  });

  it('a tool error throws instead of returning null', async () => {
    const failing = createBrainSearch(async () => ({ callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'db down' }] }), close: async () => {} }));
    await expect(failing.getDocument('doc_1')).rejects.toThrow(/get_document failed/);
  });
});

describe('brain getDocument: the scope cross-checks fail closed', () => {
  it('a chunk-level Home Alliance client the header does not carry is found by the search cross-check', async () => {
    const { brain } = fakeBrain({ doc: () => page({ body: 'Please raise the editor file limit\n' }), search: () => searchAnswer(hit('doc_1', { client_ids: ['cli_home_alliance'] })) });
    const verify = createVerifier({ brainGet: (id, hint) => brain.getDocument(id, hint), github: createGithub({ repos: [], run: async () => '{}' }) });
    expect(await verify(brainEv({ ref: 'brain:doc_1' }))).toBe('excluded');
  });

  it('searches for the cited snippet, else the title, and reads only this document\'s hits', async () => {
    const f = fakeBrain({ search: () => searchAnswer(hit('doc_other', { client_ids: ['cli_home_alliance'] }), hit('doc_1', { client_ids: ['cli_kadr'] })) });
    const d = await f.brain.getDocument('doc_1', ' the exact snippet ');
    expect(f.calls.find((c) => c.name === 'search')?.arguments).toMatchObject({ query: 'the exact snippet', limit: 30 });
    expect(d?.meta.client_ids).toContain('cli_kadr');
    expect(d?.meta.client_ids).not.toContain('cli_home_alliance');
    const g = fakeBrain({ doc: () => page({ title: 'My title', body: 'x\n' }) });
    await g.brain.getDocument('doc_1');
    expect(g.calls.find((c) => c.name === 'search')?.arguments).toMatchObject({ query: 'My title' });
  });

  it('a search cross-check that errors, answers an unknown shape, or finds no chunk of the document throws', async () => {
    const errors = createBrainSearch(async () => ({
      callTool: async (r) => (r.name === 'search' ? { isError: true, content: [{ type: 'text', text: 'qdrant down' }] } : textAnswer(page({ body: 'x\n' }))),
      close: async () => {},
    }));
    await expect(errors.getDocument('doc_1')).rejects.toThrow(/search failed/);
    await expect(fakeBrain({ search: () => textAnswer('1. hit') }).brain.getDocument('doc_1')).rejects.toThrow(/no structured answer/);
    await expect(fakeBrain({ search: () => ({ structuredContent: { results: 'nope' } }) }).brain.getDocument('doc_1')).rejects.toThrow(/unexpected shape/);
    await expect(fakeBrain({ search: () => searchAnswer(hit('doc_other')) }).brain.getDocument('doc_1')).rejects.toThrow(/cannot be cross-checked/);
    await expect(fakeBrain({ search: () => searchAnswer(hit('doc_1', { client_ids: 'cli_x' })) }).brain.getDocument('doc_1')).rejects.toThrow(/unexpected shape/);
  });

  it('a prj_ id in the header is resolved to its client through get_entity, even with no client on the document', async () => {
    const { brain, calls } = fakeBrain({ doc: () => page({ belongs: 'prj_ha_portal', body: 'x\n' }), entity: (ref) => entityAnswer(ref, 'cli_home_alliance') });
    const d = await brain.getDocument('doc_1');
    expect(d?.meta.client_ids).toContain('cli_home_alliance');
    expect(calls.find((c) => c.name === 'get_entity')?.arguments).toEqual({ ref: 'prj_ha_portal', recent: 0 });
  });

  it('a prj_ id that only the chunk carries is resolved too, and a parent project is followed up', async () => {
    const { brain } = fakeBrain({
      search: () => searchAnswer(hit('doc_1', { project_ids: ['prj_child'] })),
      entity: (ref) => (ref === 'prj_child' ? entityAnswer(ref, null, 'prj_parent') : entityAnswer(ref, 'cli_home_alliance')),
    });
    const d = await brain.getDocument('doc_1');
    expect(d?.meta.client_ids).toContain('cli_home_alliance');
  });

  it('a project that cannot be resolved throws (unknown is not clean)', async () => {
    const unknown = fakeBrain({ doc: () => page({ belongs: 'prj_gone', body: 'x\n' }), entity: () => textAnswer('No entity matches "prj_gone".') });
    await expect(unknown.brain.getDocument('doc_1')).rejects.toThrow(/get_entity/);
    const other = fakeBrain({ doc: () => page({ belongs: 'prj_a', body: 'x\n' }), entity: () => entityAnswer('prj_b', 'cli_x') });
    await expect(other.brain.getDocument('doc_1')).rejects.toThrow(/could not resolve prj_a/);
    const failing = createBrainSearch(async () => ({
      callTool: async (r) => (r.name === 'get_entity' ? { isError: true, content: [{ type: 'text', text: 'db down' }] } : r.name === 'search' ? searchAnswer(hit('doc_1')) : textAnswer(page({ belongs: 'prj_a', body: 'x\n' }))),
      close: async () => {},
    }));
    await expect(failing.getDocument('doc_1')).rejects.toThrow(/get_entity failed/);
  });

  it('a project with no client is resolved and adds nothing', async () => {
    const { brain } = fakeBrain({ doc: () => page({ belongs: 'cli_kadr / prj_k', body: 'x\n' }), entity: (ref) => entityAnswer(ref, null) });
    const d = await brain.getDocument('doc_1');
    expect([...(d?.meta.client_ids ?? [])].sort()).toEqual(['cli_kadr', 'prj_k']);
  });
});

describe('brain getDocument: Home Alliance material the header does not name', () => {
  const verifyWith = (brain: ReturnType<typeof createBrainSearch>) =>
    createVerifier({ brainGet: (id, hint) => brain.getDocument(id, hint), github: createGithub({ repos: [], run: async () => '{}' }) });
  const quoted = brainEv({ ref: 'brain:doc_1', snippet: 'Please raise the editor file limit' });

  it('carries the source type of the document into its meta', async () => {
    const { brain } = fakeBrain({ doc: () => page({ type: 'claude_code', body: 'x\n' }) });
    expect((await brain.getDocument('doc_1'))?.meta).toMatchObject({ source_type: 'claude_code', source_uri: 'telegram://chat/55' });
  });

  it('Slack messages and Slack files are excluded: the brain Slack is the Home Alliance workspace', async () => {
    for (const type of ['slack_message', 'slack_file']) {
      const { brain } = fakeBrain({ doc: () => page({ type, uri: 'slack://T1:C1/1700000000.000100', body: 'Please raise the editor file limit\n' }) });
      expect(await verifyWith(brain)(quoted), type).toBe('excluded');
    }
    const personal = fakeBrain({ doc: () => page({ type: 'telegram_message', body: 'Please raise the editor file limit\n' }) });
    expect(await verifyWith(personal.brain)(quoted)).toBe('verified');
  });

  it('a hub task session (a claude_code uri under Desktop/claude/tasks) is excluded', async () => {
    for (const uri of [
      'file:///C:/Users/azizbek/.claude/projects/C--Users-azizbek-Desktop-claude-tasks-hector-ghl-sync/6a1b.jsonl',
      'file:///C:/Users/azizbek/.claude/projects/C--Users-azizbek-Desktop-claude-tasks-leadbank-bi/6a1b.jsonl',
      'C:\\Users\\azizbek\\Desktop\\claude\\tasks\\amanda-notes\\notes.md',
    ]) {
      const { brain } = fakeBrain({ doc: () => page({ type: 'claude_code', uri, body: 'Please raise the editor file limit\n' }) });
      expect(await verifyWith(brain)(quoted), uri).toBe('excluded');
    }
    const mine = fakeBrain({ doc: () => page({ type: 'claude_code', uri: 'file:///C:/Users/azizbek/.claude/projects/C--Users-azizbek-Desktop-claude-2nd-brain/6a1b.jsonl', body: 'Please raise the editor file limit\n' }) });
    expect(await verifyWith(mine.brain)(quoted)).toBe('verified');
  });

  it('runs one more search filtered to Home Alliance, with the cited snippet (500 characters at most) and 30 results', async () => {
    const f = fakeBrain({ doc: () => page({ body: 'x\n' }) });
    await f.brain.getDocument('doc_1', ` ${'q'.repeat(600)} `);
    const calls = f.calls.filter((c) => c.name === 'search');
    expect(calls).toHaveLength(3);
    expect(calls[0]!.arguments.clients).toBeUndefined(); // the chunk-scope search comes first
    const ha = calls[1]!.arguments;
    expect(ha).toMatchObject({ limit: 30 });
    expect(ha.doc_ids).toBeUndefined();
    expect(ha.query).toBe('q'.repeat(500));
    expect(ha.clients).toEqual(expect.arrayContaining(['Home Alliance', 'cli_home_alliance']));
    expect(f.names()).toEqual(['get_document', 'search', 'search', 'search']); // the last one is the one-document check
  });

  it('uses the title when there is no snippet', async () => {
    const f = fakeBrain({ doc: () => page({ title: 'My title', body: 'x\n' }) });
    await f.brain.getDocument('doc_1');
    const searches = f.calls.filter((c) => c.name === 'search');
    expect(searches[1]!.arguments).toMatchObject({ query: 'My title' });
    expect(searches[2]!.arguments).toMatchObject({ query: 'My title' });
  });

  it('a document that comes back in the Home-Alliance-filtered search is excluded, however its header reads', async () => {
    const { brain } = fakeBrain({
      doc: () => page({ body: 'Please raise the editor file limit\n' }),
      haSearch: () => searchAnswer(hit('doc_other'), hit('doc_1', { client_ids: ['cli_home_alliance'] })),
    });
    const d = await brain.getDocument('doc_1', quoted.snippet);
    expect(d?.meta.client_ids).toContain('cli_home_alliance');
    expect(await verifyWith(brain)(quoted)).toBe('excluded');
  });

  it('...and then the one-document check is not run (nothing it could change)', async () => {
    const f = fakeBrain({ doc: () => page({ body: 'x\n' }), haSearch: () => searchAnswer(hit('doc_1', { client_ids: ['cli_home_alliance'] })) });
    await f.brain.getDocument('doc_1', 'x');
    expect(f.calls.filter((c) => c.name === 'search').map((c) => c.arguments.doc_ids)).toEqual([undefined, undefined]);
  });

  it('other documents in the filtered search do not exclude this one', async () => {
    const { brain } = fakeBrain({ doc: () => page({ body: 'Please raise the editor file limit\n' }), haSearch: () => searchAnswer(hit('doc_other'), hit('doc_third')) });
    expect(await verifyWith(brain)(quoted)).toBe('verified');
  });

  it('is not asked again when the document is already known to be Home Alliance', async () => {
    const f = fakeBrain({ doc: () => page({ belongs: 'cli_home_alliance', body: 'x\n' }) });
    const d = await f.brain.getDocument('doc_1');
    expect(d?.meta.client_ids).toContain('cli_home_alliance');
    expect(f.calls.filter((c) => c.name === 'search')).toHaveLength(1);
  });

  it('fails closed: an error, a text-only answer, an unknown shape or a client name that does not resolve all throw', async () => {
    const errors = createBrainSearch(async () => ({
      callTool: async (r) =>
        r.name === 'search' && r.arguments.clients !== undefined
          ? { isError: true, content: [{ type: 'text', text: 'qdrant down' }] }
          : r.name === 'search'
            ? searchAnswer(hit('doc_1'))
            : textAnswer(page({ body: 'x\n' })),
      close: async () => {},
    }));
    await expect(errors.getDocument('doc_1')).rejects.toThrow(/search failed/);
    // the real brain answers with text only when no client filter resolves
    await expect(fakeBrain({ haSearch: () => textAnswer('No entity matched "Home Alliance". Use list_entities to see what exists, or search without the filter.') }).brain.getDocument('doc_1')).rejects.toThrow(/no structured answer/);
    await expect(fakeBrain({ haSearch: () => ({ structuredContent: { results: 'nope', unresolved: [] } }) }).brain.getDocument('doc_1')).rejects.toThrow(/unexpected shape/);
    await expect(fakeBrain({ haSearch: () => ({ structuredContent: { results: [], unresolved: 'x' } }) }).brain.getDocument('doc_1')).rejects.toThrow(/unexpected shape/);
    // the id passes through the brain's filter unchecked, the name does not: unresolved means we cannot tell
    await expect(fakeBrain({ haSearch: () => ({ content: [{ type: 'text', text: 'r' }], structuredContent: { results: [], unresolved: ['Home Alliance'] } }) }).brain.getDocument('doc_1')).rejects.toThrow(/did not resolve/);
    // and through the verifier the throw reaches the caller (which turns it into a rejection)
    const broken = fakeBrain({ haSearch: () => textAnswer('No entity matched') });
    await expect(verifyWith(broken.brain)(quoted)).rejects.toThrow(/no structured answer/);
  });
});

describe('brain getDocument: any chunk of the document may carry the Home Alliance tag', () => {
  const verifyWith = (brain: ReturnType<typeof createBrainSearch>) =>
    createVerifier({ brainGet: (id, hint) => brain.getDocument(id, hint), github: createGithub({ repos: [], run: async () => '{}' }) });
  const quoted = brainEv({ ref: 'brain:doc_1', snippet: 'Please raise the editor file limit' });
  const cleanDoc = () => page({ body: 'Please raise the editor file limit\n' });
  /** an older brain: it answers a search with the unknown doc_ids argument dropped, and says nothing about applied filters */
  const oldBrainAnswer = () => ({ content: [{ type: 'text', text: 'No results.' }], structuredContent: { results: [], unresolved: [] } });

  it('asks the brain about THIS document only: Home Alliance client, doc_ids [id], one result, the cited words', async () => {
    const f = fakeBrain({ doc: cleanDoc });
    await f.brain.getDocument('doc_1', ` ${'q'.repeat(600)} `);
    const docCalls = f.calls.filter((c) => c.name === 'search' && c.arguments.doc_ids !== undefined);
    expect(docCalls).toHaveLength(1);
    const a = docCalls[0]!.arguments;
    expect(a.doc_ids).toEqual(['doc_1']);
    expect(a.limit).toBe(1);
    expect(a.query).toBe('q'.repeat(500));
    expect(a.clients).toEqual(expect.arrayContaining(['Home Alliance', 'cli_home_alliance']));
    expect(a.mode).toBe('dense'); // every chunk of the filtered set is a candidate; no keyword overlap needed
  });

  it('a Home Alliance chunk the snippet search never sees (it is not the cited chunk) excludes the document', async () => {
    const { brain } = fakeBrain({
      doc: cleanDoc,
      // the chunk-scope search and the top-30 Home Alliance search only reach the cited chunk, which is clean
      search: () => searchAnswer(hit('doc_1', { chunk_index: 2, client_ids: ['cli_kadr'] })),
      haSearch: () => searchAnswer(hit('doc_other', { client_ids: ['cli_home_alliance'] })),
      docSearch: (a) => docSearchAnswer(a, [hit('doc_1', { chunk_index: 17, client_ids: ['cli_home_alliance'] })]),
    });
    const d = await brain.getDocument('doc_1', quoted.snippet);
    expect(d?.meta.client_ids).toContain('cli_home_alliance');
    expect(await verifyWith(brain)(quoted)).toBe('excluded');
  });

  it('no Home Alliance chunk of the document: the document stays in scope (verified)', async () => {
    const { brain } = fakeBrain({ doc: cleanDoc });
    expect(await verifyWith(brain)(quoted)).toBe('verified');
  });

  it('is not run when the header already says Home Alliance', async () => {
    const f = fakeBrain({ doc: () => page({ belongs: 'cli_home_alliance', body: 'x\n' }) });
    await f.brain.getDocument('doc_1');
    expect(f.calls.some((c) => c.arguments.doc_ids !== undefined)).toBe(false);
  });

  it('fails closed on an error, a text-only answer, an unknown shape or a client name that does not resolve', async () => {
    const errors = createBrainSearch(async () => ({
      callTool: async (r) =>
        r.name === 'search' && r.arguments.doc_ids !== undefined
          ? { isError: true, content: [{ type: 'text', text: 'qdrant down' }] }
          : r.name === 'search'
            ? searchAnswer(...(r.arguments.clients === undefined ? [hit('doc_1')] : [])) // the chunk-scope search finds the document, the top-30 Home Alliance search nothing
            : textAnswer(cleanDoc()),
      close: async () => {},
    }));
    await expect(errors.getDocument('doc_1')).rejects.toThrow(/search failed/);
    await expect(fakeBrain({ docSearch: () => textAnswer('No results.') }).brain.getDocument('doc_1')).rejects.toThrow(/no structured answer/);
    await expect(fakeBrain({ docSearch: () => ({ structuredContent: { results: 'nope', unresolved: [] } }) }).brain.getDocument('doc_1')).rejects.toThrow(/unexpected shape/);
    await expect(fakeBrain({ docSearch: () => ({ structuredContent: { results: [], unresolved: 'x' } }) }).brain.getDocument('doc_1')).rejects.toThrow(/unexpected shape/);
    await expect(
      fakeBrain({ docSearch: (a) => ({ ...docSearchAnswer(a), structuredContent: { ...docSearchAnswer(a).structuredContent, unresolved: ['Home Alliance'] } }) }).brain.getDocument('doc_1'),
    ).rejects.toThrow(/did not resolve/);
    const broken = fakeBrain({ docSearch: () => textAnswer('No entity matched') });
    await expect(verifyWith(broken.brain)(quoted)).rejects.toThrow(/no structured answer/);
  });

  describe('an answer that does not prove the doc_ids filter was applied throws (a brain without the filter ignores it and searches everything)', () => {
    const OLD = /doc_ids filter/;

    it('an older brain: a well-formed answer with no applied_filters at all', async () => {
      const old = fakeBrain({ docSearch: oldBrainAnswer });
      const err = await old.brain.getDocument('doc_1').catch((e: Error) => e);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toMatch(OLD);
      // the reason that reaches the caller says what to do, and carries no data
      expect((err as Error & { safeReason?: string }).safeReason).toMatch(/deploy/i);
    });

    it('an older brain that returned hits of other documents (it searched everything)', async () => {
      const old = fakeBrain({ docSearch: () => ({ content: [{ type: 'text', text: 'r' }], structuredContent: { results: [hit('doc_other', { client_ids: ['cli_home_alliance'] })], unresolved: [] } }) });
      await expect(old.brain.getDocument('doc_1')).rejects.toThrow(OLD);
    });

    it('applied_filters without doc_ids, or with other ids, or with extra ids', async () => {
      for (const applied of [{ doc_ids: undefined }, { doc_ids: [] }, { doc_ids: ['doc_2'] }, { doc_ids: ['doc_1', 'doc_2'] }, { doc_ids: 'doc_1' }, { doc_ids: [1] }]) {
        const b = fakeBrain({ docSearch: (a) => docSearchAnswer(a, [], applied) });
        await expect(b.brain.getDocument('doc_1'), JSON.stringify(applied)).rejects.toThrow(OLD);
      }
      const notAnObject = fakeBrain({ docSearch: () => ({ content: [{ type: 'text', text: 'r' }], structuredContent: { results: [], unresolved: [], applied_filters: 'doc_1' } }) });
      await expect(notAnObject.brain.getDocument('doc_1')).rejects.toThrow(OLD);
    });

    it('the Home Alliance client is not among the applied clients (the filter was not what we asked for)', async () => {
      for (const clients of [[], ['cli_kadr'], undefined]) {
        const b = fakeBrain({ docSearch: (a) => docSearchAnswer(a, [], { clients }) });
        await expect(b.brain.getDocument('doc_1'), JSON.stringify(clients)).rejects.toThrow(/Home Alliance client/);
      }
    });

    it('a hit of another document means the filter was not honoured, even when applied_filters claims it: an inconsistent answer, not a reason to deploy', async () => {
      const b = fakeBrain({ docSearch: (a) => docSearchAnswer(a, [hit('doc_other', { client_ids: ['cli_home_alliance'] })]) });
      const err = (await b.brain.getDocument('doc_1').catch((e: Error) => e)) as Error & { safeReason?: string };
      expect(err).toBeInstanceOf(Error);
      expect(err.message).toMatch(/inconsistent/);
      expect(err.message).not.toMatch(/deploy/i);
      expect(err.safeReason).toBeUndefined();
    });

    it('any OTHER applied filter that is not empty throws (a result of a narrower search would pass as "no Home Alliance chunk")', async () => {
      const extra: Record<string, unknown>[] = [
        { projects: ['prj_x'] },
        { people: ['per_x'] },
        { source_types: ['file'] },
        { tags: ['zzz'] },
        { tags: [''] },
      ];
      for (const applied of extra) {
        const b = fakeBrain({ docSearch: (a) => docSearchAnswer(a, [], applied) });
        const err = (await b.brain.getDocument('doc_1').catch((e: Error) => e)) as Error & { safeReason?: string };
        expect(err, JSON.stringify(applied)).toBeInstanceOf(Error);
        expect(err.message, JSON.stringify(applied)).toMatch(/inconsistent/);
        expect(err.message).not.toMatch(/deploy/i);
        expect(err.safeReason).toBeUndefined();
      }
    });

    it('an other filter that is missing or not a list throws (the real brain always reports all of them)', async () => {
      for (const key of ['projects', 'people', 'source_types', 'tags']) {
        for (const bad of [undefined, 'none', null, {}]) {
          const b = fakeBrain({
            docSearch: (a) => {
              const r = docSearchAnswer(a);
              const applied: Record<string, unknown> = { ...r.structuredContent.applied_filters, [key]: bad };
              if (bad === undefined) delete applied[key];
              return { ...r, structuredContent: { ...r.structuredContent, applied_filters: applied } };
            },
          });
          await expect(b.brain.getDocument('doc_1'), `${key}=${String(bad)}`).rejects.toThrow(/inconsistent/);
        }
      }
    });

    it('the normal answer (every other filter an empty list) still passes', async () => {
      const b = fakeBrain({ doc: cleanDoc });
      await expect(b.brain.getDocument('doc_1', quoted.snippet)).resolves.not.toBeNull();
    });

    it('the rejection text is the one mcp/README.md quotes (one wording, in code and docs)', () => {
      const readme = readFileSync(fileURLToPath(new URL('../README.md', import.meta.url)), 'utf8');
      expect(readme.replace(/\s+/g, ' ')).toContain(`"${BRAIN_NEEDS_UPGRADE_REASON}"`);
    });

    it('through the verifier the throw reaches the caller, which rejects the finding (nothing is ever verified on an old brain)', async () => {
      const old = fakeBrain({ doc: cleanDoc, docSearch: oldBrainAnswer });
      await expect(verifyWith(old.brain)(quoted)).rejects.toThrow(OLD);
    });
  });
});

describe('brain getDocument: a verification child that carries a client exclusion proves nothing (fail closed)', () => {
  // The verification child must see Home Alliance chunks to reject them. It is started with safeEnv(), which never sets
  // BRAIN_EXCLUDE_CLIENTS; but a brain whose own .env sets it would hide exactly the chunks the checks look for, and
  // "no Home Alliance hit" would then pass a Home Alliance document. Its applied_filters say so, and the check refuses.
  const withExclusion = <T extends { structuredContent: Record<string, unknown> }>(r: T, ids: unknown = ['cli_home_alliance']): T => ({
    ...r,
    structuredContent: { ...r.structuredContent, applied_filters: { ...((r.structuredContent.applied_filters as object | undefined) ?? {}), exclude_clients: ids } },
  });

  it('the chunk-scope search', async () => {
    const b = fakeBrain({ search: () => withExclusion(searchAnswer(hit('doc_1'))) });
    await expect(b.brain.getDocument('doc_1')).rejects.toThrow(/client exclusion/);
  });

  it('the Home-Alliance-filtered search', async () => {
    const b = fakeBrain({ haSearch: () => withExclusion(searchAnswer()) });
    await expect(b.brain.getDocument('doc_1')).rejects.toThrow(/client exclusion/);
  });

  it('the one-document search', async () => {
    const b = fakeBrain({ docSearch: (a) => withExclusion(docSearchAnswer(a)) });
    await expect(b.brain.getDocument('doc_1')).rejects.toThrow(/client exclusion/);
  });

  it('any exclusion counts, not only Home Alliance', async () => {
    const b = fakeBrain({ docSearch: (a) => withExclusion(docSearchAnswer(a), ['cli_other']) });
    await expect(b.brain.getDocument('doc_1')).rejects.toThrow(/client exclusion/);
  });

  it('through the verifier the throw reaches the caller, which rejects the finding', async () => {
    const b = fakeBrain({ docSearch: (a) => withExclusion(docSearchAnswer(a)) });
    const verify = createVerifier({ brainGet: (id, hint) => b.brain.getDocument(id, hint), github: createGithub({ repos: [], run: async () => '{}' }) });
    await expect(verify(brainEv({ ref: 'brain:doc_1' }))).rejects.toThrow(/client exclusion/);
  });

  it('an empty list, or a brain without the exclusion at all, is the normal case and still passes', async () => {
    const empty = fakeBrain({ docSearch: (a) => withExclusion(docSearchAnswer(a), []), haSearch: () => withExclusion(searchAnswer(), []) });
    await expect(empty.brain.getDocument('doc_1')).resolves.not.toBeNull();
    await expect(fakeBrain().brain.getDocument('doc_1')).resolves.not.toBeNull();
  });
});
