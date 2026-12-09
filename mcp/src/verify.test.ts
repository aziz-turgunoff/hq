import { describe, expect, it } from 'vitest';
import type { Evidence } from '../../shared/intake';
import { createBrainSearch, type BrainClientLike } from './brain';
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

  it('a github ref that cannot be read, or a repo outside the allowlist, is unverified', async () => {
    const odd = make();
    for (const ref of ['PR 12', 'owner/name', 'owner/name#', 'owner/name#0', 'https://example.com/owner/name/pull/12', '']) {
      expect(await odd.verify(ghEv({ ref })), ref).toBe('unverified');
    }
    expect(odd.prCalls).toHaveLength(0);
    // the real client refuses a repo it does not know; the verifier turns that into unverified
    const gh = createGithub({ repos: ['owner/name'], run: async () => '{}' });
    const verify = createVerifier({ brainGet: async () => null, github: gh });
    expect(await verify(ghEv({ ref: 'evil/repo#1' }))).toBe('unverified');
  });
});

describe('other evidence', () => {
  it('telegram, session, mail, meeting and note have no source to check: unverified', async () => {
    const { verify, brainCalls, prCalls } = make();
    for (const source of ['telegram', 'session', 'mail', 'meeting', 'note'] as const) {
      expect(await verify({ source, ref: `${source}:1`, at, snippet: 'x' }), source).toBe('unverified');
    }
    expect(brainCalls).toHaveLength(0);
    expect(prCalls).toHaveLength(0);
  });
});


// ---------------------------------------------------------------- brain.getDocument (the wrapper behind brainGet)
// Fixtures follow the real output shapes of the brain's MCP server (apps/mcp-server/src/server.ts):
// get_document text (lines 135-153), search structuredContent.results (hitJson), get_entity structuredContent (the profile).

const page = (o: { title?: string; uri?: string; belongs?: string; summary?: string; body: string; more?: number }) =>
  [
    `# ${o.title ?? 'Chat with Islombek'}`,
    `telegram_chat · ${o.uri ?? 'telegram://chat/55'} · created 2026-12-08 · 3 chunks · 40 lines · en`,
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
  source_type: 'telegram_chat',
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

interface FakeBrain {
  doc?: (a: Record<string, unknown>) => string;
  search?: (a: Record<string, unknown>) => unknown;
  entity?: (ref: string) => unknown;
}
/** A brain child that answers by tool name and records every call. */
function fakeBrain(f: FakeBrain = {}) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const brain = createBrainSearch(async () => ({
    callTool: async (r) => {
      calls.push(r);
      if (r.name === 'get_document') return textAnswer((f.doc ?? (() => page({ body: 'hello\n' })))(r.arguments));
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
      'telegram_chat · telegram://chat/-100123 · created 2026-12-08 · 12 chunks · 400 lines · uz\n' +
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
      'telegram_chat · telegram://chat/1 · created 2026-12-08 · 1 chunks · 3 lines · en\n' +
      'summary: s\n' +
      'belongs to: cli_home_alliance\n' +
      'belongs to: cli_other / prj_p\n\n---\nbody\n';
    const { brain } = fakeBrain({ doc: () => odd, entity: (ref) => entityAnswer(ref, null) });
    const d = await brain.getDocument('doc_1');
    expect([...(d?.meta.client_ids ?? [])].sort()).toEqual(['cli_home_alliance', 'cli_other', 'prj_p']);
  });

  it('and when the source line is not on line 2', async () => {
    const odd = '# T\nsome new line\ntelegram_chat · telegram://chat/1 · created 2026-12-08 · 1 chunks · 3 lines · en\nbelongs to: cli_home_alliance\n\n---\nbody\n';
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
    const noSep = '# T\ntelegram_chat · u · created 2026-12-08 · 1 chunks · 3 lines · en\nbelongs to: cli_home_alliance\nbody';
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
