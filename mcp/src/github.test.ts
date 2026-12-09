import { describe, expect, it } from 'vitest';
import { createGithub, GithubNotAllowed, GithubNotFound } from './github';

const PR_JSON = {
  number: 12,
  title: 'Add the editor limit',
  state: 'closed',
  merged: true,
  merged_at: '2026-12-08T10:00:00Z',
  updated_at: '2026-12-08T10:00:05Z',
  html_url: 'https://github.com/owner/name/pull/12',
  body: 'long text that must not be copied',
};

function fake(answer: unknown) {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    return typeof answer === 'string' ? answer : JSON.stringify(answer);
  };
  return { calls, run };
}

describe('createGithub', () => {
  it('a repo outside the allowlist throws and run is never called', async () => {
    const f = fake(PR_JSON);
    const gh = createGithub({ repos: ['owner/name'], run: f.run });
    await expect(gh.pr('other/thing', 1)).rejects.toThrow(/not in the allowlist/);
    await expect(gh.recent('other/thing', '2026-12-01T00:00:00Z')).rejects.toThrow(/not in the allowlist/);
    await expect(gh.pr('other/thing', 1)).rejects.toBeInstanceOf(GithubNotAllowed); // the verifier reads this as out of scope
    expect(f.calls).toHaveLength(0);
  });

  it('repo names compare case-insensitively (GitHub does)', async () => {
    const f = fake(PR_JSON);
    const gh = createGithub({ repos: ['Owner/Name'], run: f.run });
    await gh.pr('owner/name', 12);
    expect(f.calls).toHaveLength(1);
  });

  it('pr() reads one PR with api GET only and maps the JSON', async () => {
    const f = fake(PR_JSON);
    const gh = createGithub({ repos: ['owner/name'], run: f.run });
    const pr = await gh.pr('owner/name', 12);
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].slice(0, 2)).toEqual(['api', 'repos/owner/name/pulls/12']);
    // read only: no method override, no body or field flags
    expect(f.calls[0].join(' ')).not.toMatch(/(^| )(-X|--method|-f|-F|--field|--raw-field|--input)( |$)/);
    expect(pr).toEqual({
      repo: 'owner/name',
      number: 12,
      title: 'Add the editor limit',
      state: 'closed',
      merged: true,
      merged_at: '2026-12-08T10:00:00Z',
      updated_at: '2026-12-08T10:00:05Z',
      url: 'https://github.com/owner/name/pull/12',
    });
  });

  it('an open PR maps to merged false', async () => {
    const f = fake({ ...PR_JSON, state: 'open', merged: false, merged_at: null });
    const pr = await createGithub({ repos: ['owner/name'], run: f.run }).pr('owner/name', 12);
    expect([pr.state, pr.merged, pr.merged_at]).toEqual(['open', false, null]);
  });

  it('recent() keeps only PRs updated since the given time, and reads merged from merged_at', async () => {
    const list = [
      { ...PR_JSON, number: 3, updated_at: '2026-12-09T07:00:00Z', merged: undefined, merged_at: null, state: 'open' },
      { ...PR_JSON, number: 2, updated_at: '2026-12-08T10:00:05Z', merged: undefined },
      { ...PR_JSON, number: 1, updated_at: '2026-11-01T00:00:00Z', merged: undefined },
    ];
    const f = fake(list);
    const gh = createGithub({ repos: ['owner/name'], run: f.run });
    const got = await gh.recent('owner/name', '2026-12-08T00:00:00Z');
    expect(f.calls[0][0]).toBe('api');
    expect(f.calls[0][1]).toMatch(/^repos\/owner\/name\/pulls\?/);
    expect(got.map((p) => [p.number, p.merged])).toEqual([
      [3, false],
      [2, true],
    ]);
  });

  it('recent() rejects a since value that is not a date', async () => {
    const f = fake([]);
    const gh = createGithub({ repos: ['owner/name'], run: f.run });
    await expect(gh.recent('owner/name', 'yesterday')).rejects.toThrow(/since/);
    expect(f.calls).toHaveLength(0);
  });

  it('shell metacharacters and path tricks in repo throw before anything runs', async () => {
    const f = fake(PR_JSON);
    const bad = ['owner/name; rm -rf /', 'owner/name && x', 'owner/$(id)', 'owner/name|cat', 'owner/na me', '../etc/passwd', 'owner/name/../x', '../x', 'x/..', './x', 'owner', 'owner/name\n', 'a/b/c', ''];
    const gh = createGithub({ repos: [...bad, 'owner/name'], run: f.run }); // even if someone put it in the list
    for (const repo of bad) {
      await expect(gh.pr(repo, 1), repo).rejects.toThrow();
      await expect(gh.recent(repo, '2026-12-01T00:00:00Z'), repo).rejects.toThrow();
    }
    expect(f.calls).toHaveLength(0);
  });

  it('a number that is not a positive integer throws before anything runs', async () => {
    const f = fake(PR_JSON);
    const gh = createGithub({ repos: ['owner/name'], run: f.run });
    for (const n of [1.5, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, '12' as unknown as number, '12; ls' as unknown as number]) {
      await expect(gh.pr('owner/name', n), String(n)).rejects.toThrow(/number/);
    }
    expect(f.calls).toHaveLength(0);
  });

  it('a 404 from gh becomes GithubNotFound, any other failure stays an error', async () => {
    const missing = createGithub({
      repos: ['owner/name'],
      run: async () => {
        throw Object.assign(new Error('Command failed: gh api repos/owner/name/pulls/99'), { stderr: 'gh: Not Found (HTTP 404)' });
      },
    });
    await expect(missing.pr('owner/name', 99)).rejects.toBeInstanceOf(GithubNotFound);
    const down = createGithub({
      repos: ['owner/name'],
      run: async () => {
        throw new Error('connect ETIMEDOUT');
      },
    });
    await expect(down.pr('owner/name', 99)).rejects.not.toBeInstanceOf(GithubNotFound);
  });

  it('an answer that is not the expected JSON throws', async () => {
    const gh = createGithub({ repos: ['owner/name'], run: async () => 'not json' });
    await expect(gh.pr('owner/name', 1)).rejects.toThrow();
    const odd = createGithub({ repos: ['owner/name'], run: async () => JSON.stringify({ message: 'hi' }) });
    await expect(odd.pr('owner/name', 1)).rejects.toThrow();
  });
});
