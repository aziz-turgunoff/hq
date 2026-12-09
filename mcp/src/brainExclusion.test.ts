import { describe, expect, it } from 'vitest';
import { BRAIN_EXCLUSION_NOT_HONOURED_REASON, INTAKE_BRAIN_ENV, intakeBrainEnv, probeBrainExclusion, safeEnv, type BrainClientLike, type BrainConnect } from './brain';
import { HOME_ALLIANCE_CLIENT_IDS } from '../../shared/intake';

// The fail-closed start of an intake run: before a run is opened the connector starts the brain the way the run's brain
// server will start (BRAIN_EXCLUDE_CLIENTS set) and asks it one tiny search. The answer shapes below follow the real
// server (apps/mcp-server/src/server.ts, tool search): structuredContent.applied_filters.exclude_clients.

const HA = 'cli_home_alliance';
const answer = (applied: Record<string, unknown> | undefined, results: unknown[] = []) => ({
  content: [{ type: 'text', text: results.length ? '1. hit' : 'No results.' }],
  structuredContent: { results, unresolved: [], ...(applied ? { applied_filters: applied } : {}) },
});
const applied = (exclude_clients: unknown) => ({ doc_ids: [], clients: [], projects: [], people: [], source_types: [], tags: [], exclude_clients });

function fakeConnect(reply: (req: { name: string; arguments: Record<string, unknown> }) => unknown | Promise<unknown>) {
  const log = { connects: 0, calls: [] as { name: string; arguments: Record<string, unknown> }[], closed: 0 };
  const connect: BrainConnect = async () => {
    log.connects++;
    const client: BrainClientLike = {
      callTool: async (r) => {
        log.calls.push(r);
        return reply(r);
      },
      close: async () => void log.closed++,
    };
    return client;
  };
  return { connect, log };
}

describe('probeBrainExclusion', () => {
  it('passes when the brain reports the Home Alliance client among the clients it excludes', async () => {
    const f = fakeConnect(() => answer(applied([HA])));
    await expect(probeBrainExclusion(f.connect)).resolves.toBeUndefined();
    expect(f.log.connects).toBe(1);
    expect(f.log.closed).toBe(1); // the probe child never outlives the probe
  });

  it('passes when other clients are excluded as well', async () => {
    await expect(probeBrainExclusion(fakeConnect(() => answer(applied(['cli_other', HA]))).connect)).resolves.toBeUndefined();
  });

  it('asks one tiny search that needs no embedding: limit 1, keyword mode, and no filter of its own', async () => {
    const f = fakeConnect(() => answer(applied([HA])));
    await probeBrainExclusion(f.connect);
    expect(f.log.calls).toHaveLength(1);
    expect(f.log.calls[0]!.name).toBe('search');
    expect(f.log.calls[0]!.arguments).toMatchObject({ limit: 1, mode: 'keyword' });
    expect(typeof f.log.calls[0]!.arguments.query).toBe('string');
    for (const k of ['clients', 'exclude_clients', 'doc_ids', 'projects', 'people', 'tags', 'source_types']) expect(f.log.calls[0]!.arguments).not.toHaveProperty(k);
  });

  it.each([
    ['an older brain that reports no applied_filters at all', undefined],
    ['the brain of the doc_ids commit, which reports no exclude_clients', { doc_ids: [], clients: [], projects: [], people: [], source_types: [], tags: [] }],
    ['an empty exclude_clients', applied([])],
    ['another client only', applied(['cli_other'])],
    ['the id in another case', applied(['CLI_HOME_ALLIANCE'])],
    ['the name instead of the id', applied(['Home Alliance'])],
    ['an id that merely contains the Home Alliance id', applied(['cli_home_alliance_2'])],
    ['a string instead of a list', applied(HA)],
    ['a list with a non-string in it', applied([42, null])],
  ])('fails closed on %s, with the deploy message, and still closes the child', async (_what, appliedFilters) => {
    const f = fakeConnect(() => answer(appliedFilters as Record<string, unknown> | undefined));
    await expect(probeBrainExclusion(f.connect)).rejects.toThrow(/does not honour the Home Alliance exclusion; deploy/);
    expect(f.log.closed).toBe(1);
  });

  it('fails closed when a hit comes back carrying the Home Alliance client even though the report says it was excluded', async () => {
    const f = fakeConnect(() => answer(applied([HA]), [{ doc_id: 'doc_1', client_ids: [HA] }]));
    await expect(probeBrainExclusion(f.connect)).rejects.toThrow(/Home Alliance/);
    expect(f.log.closed).toBe(1);
  });

  it('fails closed when the brain answers text only (a refusal such as an unresolvable exclusion), and shows what it said', async () => {
    const f = fakeConnect(() => ({ content: [{ type: 'text', text: 'The client exclusion cannot be applied: no client matches "Ghost Co" (set by BRAIN_EXCLUDE_CLIENTS). Nothing was read.' }] }));
    await expect(probeBrainExclusion(f.connect)).rejects.toThrow(/does not honour the Home Alliance exclusion.*cannot be applied/s);
    expect(f.log.closed).toBe(1);
  });

  it('fails closed when the search tool reports an error', async () => {
    const f = fakeConnect(() => ({ isError: true, content: [{ type: 'text', text: 'qdrant down' }] }));
    await expect(probeBrainExclusion(f.connect)).rejects.toThrow(/could not check.*Home Alliance exclusion.*qdrant down/s);
    expect(f.log.closed).toBe(1);
  });

  it('fails closed when the call throws', async () => {
    const f = fakeConnect(() => {
      throw new Error('EPIPE');
    });
    await expect(probeBrainExclusion(f.connect)).rejects.toThrow(/could not check.*EPIPE/s);
    expect(f.log.closed).toBe(1);
  });

  it('fails closed when the brain cannot be started', async () => {
    await expect(
      probeBrainExclusion(async () => {
        throw new Error('spawn ENOENT');
      }),
    ).rejects.toThrow(/could not check.*spawn ENOENT/s);
  });

  it('fails closed when the brain does not answer in time (the connect or the call hangs)', async () => {
    await expect(probeBrainExclusion(() => new Promise<BrainClientLike>(() => {}), 25)).rejects.toThrow(/could not check.*did not answer/s);
    const f = fakeConnect(() => new Promise(() => {}));
    await expect(probeBrainExclusion(f.connect, 25)).rejects.toThrow(/could not check.*did not answer/s);
    expect(f.log.closed).toBe(1);
  });

  it('the reason names what to deploy and what to restart', () => {
    expect(BRAIN_EXCLUSION_NOT_HONOURED_REASON).toMatch(/does not honour the Home Alliance exclusion; deploy/);
    expect(BRAIN_EXCLUSION_NOT_HONOURED_REASON).toContain('feat/search-doc-ids-filter');
    expect(BRAIN_EXCLUSION_NOT_HONOURED_REASON).toMatch(/restart/i);
  });
});

describe('the environment of the probe child and of the verification child', () => {
  it('the probe child starts the way the run\'s brain does: BRAIN_EXCLUDE_CLIENTS is the Home Alliance id, whatever the parent had', () => {
    expect(INTAKE_BRAIN_ENV).toEqual({ BRAIN_EXCLUDE_CLIENTS: HOME_ALLIANCE_CLIENT_IDS.join(',') });
    const env = intakeBrainEnv({ PATH: 'p', SystemRoot: 'C:\\Windows', BRAIN_EXCLUDE_CLIENTS: 'cli_something_else', HQ_SUPABASE_SERVICE_KEY: 'secret', HQ_ACTOR: 'claude' });
    expect(env.BRAIN_EXCLUDE_CLIENTS).toBe(HA);
    expect(env.PATH).toBe('p');
  });

  it('never forwards an HQ secret to the probe child', () => {
    const env = intakeBrainEnv({ PATH: 'p', HQ_SUPABASE_SERVICE_KEY: 'secret', GH_TOKEN: 'x', OPENAI_API_KEY: 'y' });
    expect(Object.keys(env).filter((k) => /HQ_|TOKEN|KEY|SECRET/i.test(k))).toEqual([]);
  });

  it('the verification child (safeEnv) never gets an exclusion, even when the parent has one: its Home Alliance checks must see that client', () => {
    expect(safeEnv({ PATH: 'p', BRAIN_EXCLUDE_CLIENTS: HA })).not.toHaveProperty('BRAIN_EXCLUDE_CLIENTS');
  });
});
