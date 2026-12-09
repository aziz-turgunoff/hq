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

const page = (o: { title?: string; uri?: string; belongs?: string; body: string; more?: number }) =>
  [
    `# ${o.title ?? 'Chat with Islombek'}`,
    `telegram_chat · ${o.uri ?? 'telegram://chat/55'} · created 2026-12-08T09:00:00.000Z · 3 chunks · 40 lines · en`,
    ...(o.belongs ? [`belongs to: ${o.belongs}`] : []),
    `summary: a summary line`,
  ].join('\n') + `\n\n---\n${o.body}` + (o.more ? `\n\n[truncated — 10 more lines; call again with from_line: ${o.more}]` : '');

const clientOf = (answers: (a: Record<string, unknown>) => string, calls: Record<string, unknown>[] = []): BrainClientLike => ({
  callTool: async (r) => {
    calls.push(r.arguments);
    return { content: [{ type: 'text', text: answers(r.arguments) }] };
  },
  close: async () => {},
});

describe('brain getDocument', () => {
  it('reads the body and the scope facts from the get_document answer', async () => {
    const calls: Record<string, unknown>[] = [];
    const brain = createBrainSearch(async () => clientOf(() => page({ belongs: 'cli_home_alliance / prj_x', body: 'hello world\n' }), calls));
    const d = await brain.getDocument('doc_1');
    expect(d).toEqual({ text: 'hello world\n', meta: { source_uri: 'telegram://chat/55', client_ids: ['cli_home_alliance', 'prj_x'] } });
    expect(calls[0]).toMatchObject({ doc_id: 'doc_1' });
  });

  it('keeps a source_uri that contains the separator, and has no client_ids when the doc belongs to nobody', async () => {
    const brain = createBrainSearch(async () => clientOf(() => page({ uri: 'a · b', body: 'x\n' })));
    expect(await brain.getDocument('doc_1')).toEqual({ text: 'x\n', meta: { source_uri: 'a · b' } });
  });

  it('follows the truncation note to the next page', async () => {
    const seen: number[] = [];
    const brain = createBrainSearch(async () =>
      clientOf((a) => {
        seen.push(a.from_line as number);
        return a.from_line === 1 ? page({ body: 'first part\n', more: 11 }) : page({ body: 'second part\n' });
      }),
    );
    const d = await brain.getDocument('doc_1');
    expect(d?.text).toBe('first part\nsecond part\n');
    expect(seen).toEqual([1, 11]);
  });

  it('"No document" is null; "has no text yet" is an empty document', async () => {
    expect(await createBrainSearch(async () => clientOf(() => 'No document doc_9.')).getDocument('doc_9')).toBeNull();
    expect(await createBrainSearch(async () => clientOf(() => 'Chat (pending) has no text yet.')).getDocument('doc_9')).toEqual({ text: '', meta: {} });
  });

  it('a tool error, or an answer of an unknown shape, throws instead of returning null', async () => {
    const failing: BrainClientLike = { callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'db down' }] }), close: async () => {} };
    await expect(createBrainSearch(async () => failing).getDocument('doc_1')).rejects.toThrow(/get_document failed/);
    await expect(createBrainSearch(async () => clientOf(() => 'something new')).getDocument('doc_1')).rejects.toThrow(/unrecognised/);
  });
});
