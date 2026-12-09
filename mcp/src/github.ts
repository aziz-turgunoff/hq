// Read-only GitHub access for the intake's evidence checks, through the local `gh` CLI (already signed in
// on this PC). LOCAL ONLY: this file uses child_process, so it must never be imported by hq.ts or
// anything the hosted bundle (hosted.ts) pulls in. Reads only: `gh api` with the default GET method,
// no body or field flags, no write command anywhere. Only repos on the allowlist are ever asked about.
import { execFile } from 'node:child_process';
import { safeEnv } from './brain';
import { GithubNotAllowed, GithubNotFound } from './verify';

export interface GithubPr {
  repo: string;
  number: number;
  title: string;
  state: 'open' | 'closed';
  merged: boolean;
  merged_at: string | null;
  updated_at: string;
  url: string;
}

export { GithubNotAllowed, GithubNotFound };

const REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const TIMEOUT_MS = 15_000;
const PAGE_SIZE = 50;

const defaultRun = (args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    // GH_TOKEN / GITHUB_TOKEN pass through when set, so gh can use them; no other secret does.
    const env = { ...safeEnv(), ...pick(process.env, ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'HOME']) };
    execFile('gh', args, { timeout: TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stderr: String(stderr ?? '') }));
      resolve(String(stdout));
    });
  });

function pick(src: Record<string, string | undefined>, keys: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k]!;
  return out;
}

function isNotFound(e: unknown): boolean {
  const x = e as { message?: unknown; stderr?: unknown };
  return /HTTP 404|Not Found/i.test(`${String(x?.stderr ?? '')} ${String(x?.message ?? '')}`);
}

function mapPr(repo: string, raw: unknown): GithubPr {
  const o = raw as Record<string, unknown> | null;
  if (!o || typeof o !== 'object' || typeof o.number !== 'number' || typeof o.title !== 'string' || (o.state !== 'open' && o.state !== 'closed') || typeof o.updated_at !== 'string') {
    throw new Error('unexpected answer from gh');
  }
  const merged_at = typeof o.merged_at === 'string' ? o.merged_at : null;
  return {
    repo,
    number: o.number,
    title: o.title,
    state: o.state,
    // the single-PR endpoint has `merged`; the list endpoint only has merged_at, which says the same
    merged: typeof o.merged === 'boolean' ? o.merged : merged_at !== null,
    merged_at,
    updated_at: o.updated_at,
    url: typeof o.html_url === 'string' ? o.html_url : '',
  };
}

export function createGithub(opts: { repos: string[]; run?: (args: string[]) => Promise<string> }) {
  const run = opts.run ?? defaultRun;
  const allowed = new Set(opts.repos.map((r) => r.toLowerCase()));

  function checkRepo(repo: string): void {
    const [owner, name] = String(repo).split('/');
    // "." and ".." match the character class but would walk the API path
    if (typeof repo !== 'string' || !REPO_RE.test(repo) || /^\.+$/.test(owner ?? '') || /^\.+$/.test(name ?? '')) throw new Error(`invalid repo "${String(repo).slice(0, 80)}"`);
    if (!allowed.has(repo.toLowerCase())) throw new GithubNotAllowed(repo);
  }

  async function get(repo: string, path: string, number?: number): Promise<unknown> {
    let out: string;
    try {
      out = await run(['api', path, '-H', 'Accept: application/vnd.github+json']);
    } catch (e) {
      if (isNotFound(e)) throw new GithubNotFound(repo, number);
      throw e;
    }
    return JSON.parse(out);
  }

  return {
    async pr(repo: string, number: number): Promise<GithubPr> {
      checkRepo(repo);
      if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) throw new Error('PR number must be a positive integer');
      return mapPr(repo, await get(repo, `repos/${repo}/pulls/${number}`, number));
    },

    /** PRs of the repo updated at or after sinceIso (newest first, at most one page of 50). */
    async recent(repo: string, sinceIso: string): Promise<GithubPr[]> {
      checkRepo(repo);
      const since = Date.parse(sinceIso);
      if (!Number.isFinite(since)) throw new Error('since must be an ISO date');
      const list = await get(repo, `repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE_SIZE}`);
      if (!Array.isArray(list)) throw new Error('unexpected answer from gh');
      return list.map((x) => mapPr(repo, x)).filter((p) => Date.parse(p.updated_at) >= since);
    },
  };
}
