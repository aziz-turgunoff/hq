// The local-only intake tools (hq_intake_start, hq_propose, hq_intake_finish, hq_github_prs). They are
// NOT in TOOLS or HOSTED_TOOL_NAMES: index.ts registers them after the shared tools, and the hosted
// connector never sees them. This file (with index.ts) is the only importer of intake.ts, verify.ts and
// github.ts; hq.ts must never import them or the hosted bundle would drag them in.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { CONFIDENCES, EVIDENCE_SOURCES, INTAKE_KINDS, MAX_NEW_PER_RUN, type Evidence } from '../../shared/intake';
import { createGithub } from './github';
import { HqError, NOT_AVAILABLE, type HqContext, type ToolDef } from './hq';
import { intakeFinish, intakeStart, propose, type EvidenceVerifier } from './intake';
import { createVerifier, type VerifyBrainDocument } from './verify';

/** The GitHub reader the local connector adds to the context (read-only `gh api`, allowlisted repos). */
export type GithubReader = ReturnType<typeof createGithub>;

export interface LocalContext extends HqContext {
  github?: GithubReader;
}

const SINCE_DAYS = 7;

/** The intake tools write on behalf of an actor and verify evidence: refuse rather than run half-wired. */
function requireIntake(ctx: HqContext, what: string): void {
  if (ctx.viewer.kind !== 'service-owner') throw new HqError(NOT_AVAILABLE, 'forbidden');
  if (!ctx.verify) throw new HqError(`${what}: evidence verification is not configured on this connector, so nothing is filed`, 'unavailable');
  if (!ctx.actor) throw new HqError(`${what}: this connector has no actor (HQ_ACTOR), so a run cannot be recorded`, 'unavailable');
}

const isoDate = z
  .string()
  .refine((s) => Number.isFinite(Date.parse(s)), { message: 'must be an ISO date' });

const evidenceItem = z.object({
  source: z.enum(EVIDENCE_SOURCES).describe('what the material is (telegram, session, mail, meeting, note, brain, github); the ref decides how it is checked'),
  ref: z
    .string()
    .min(1)
    .describe('exactly one of: brain:<doc_id> (the doc_id from the brain search, timeline or get_document, for anything read from the brain, whatever the source label) or owner/repo#12 / a github.com PR URL (a pull request). Any other form is rejected.'),
  at: z.string().min(1).describe('when it was said or happened (ISO)'),
  snippet: z.string().min(1).describe('the exact words from the source (the server checks them against it where it can)'),
  link: z.string().optional(),
  claim: z.enum(['merged', 'closed', 'open']).optional().describe('GitHub only: what the PR state must be for this finding'),
});

export const LOCAL_TOOLS: ToolDef[] = [
  {
    name: 'hq_intake_start',
    description:
      'Open an intake run. Returns { run_id, window_from, window_to, open_cards, recently_decided, dismissals_30d, held_back }: the time window to scan, the cards already waiting (do not re-propose them), what Azizbek decided recently and what he dismissed (learn from it). Call once at the start of every intake; pass the run_id to hq_propose and hq_intake_finish. trigger: schedule (the timer), catchup (a missed run), manual (he asked).',
    schema: { trigger: z.enum(['schedule', 'catchup', 'manual']).describe('what started this run') },
    readOnly: false,
    run: async (ctx, input) => {
      requireIntake(ctx, 'intake start');
      return intakeStart(ctx, input);
    },
  },
  {
    name: 'hq_propose',
    description: `File one finding as a card in Azizbek's inbox (he accepts or dismisses it in the app; nothing changes in tasks or projects until he does). Give one finding per call with at least one piece of evidence. The server decides: it validates the shape, dedupes against open and recently dismissed cards, caps new cards at ${MAX_NEW_PER_RUN} per run, and verifies each piece of evidence against its real source. Getting back rejected, suppressed or held_back is normal, not an error: read "why", do not retry the same finding, move on. Every piece of evidence needs a ref that is brain:<doc_id> or owner/repo#N; any other ref is rejected. Never put secrets in the snippet.`,
    schema: {
      run_id: z.string().uuid().describe('run id from hq_intake_start'),
      kind: z.enum(INTAKE_KINDS).describe('new_task | mark_done | set_status | new_project'),
      summary: z.string().min(1).max(140).describe('one line, at most 140 characters'),
      reason: z.string().min(1).describe('why this is a finding, in a sentence or two'),
      confidence: z.enum(CONFIDENCES).describe('high | medium (do not file low confidence)'),
      project_guess: z.boolean().optional().describe('true when the project is your guess, not stated in the source'),
      payload: z.record(z.unknown()).describe('what the card does when accepted; its fields depend on kind'),
      evidence: z.array(evidenceItem).min(1).describe('at least one piece of evidence'),
    },
    readOnly: false,
    run: async (ctx, input) => {
      requireIntake(ctx, 'propose');
      return propose(ctx, { ...input, evidence: input.evidence as Evidence[] });
    },
  },
  {
    name: 'hq_intake_finish',
    description:
      'Close the run. Returns { line, created, merged, suppressed, held_back }. Your reply to the user must be exactly the returned `line` and nothing else (no preface, no summary, no extra words). If `line` is NO_REPORT, send nothing at all. Call once per run: status ok when you scanned everything you meant to, failed (with a short error, no secrets) when you could not.',
    schema: {
      run_id: z.string().uuid().describe('run id from hq_intake_start'),
      status: z.enum(['ok', 'failed']),
      error: z.string().optional().describe('short reason when status is failed'),
    },
    readOnly: false,
    run: async (ctx, input) => {
      requireIntake(ctx, 'intake finish');
      return intakeFinish(ctx, input);
    },
  },
  {
    name: 'hq_github_prs',
    description:
      'Read-only GitHub pull requests of an allowlisted repo, through the local gh CLI. With number: that one PR (state, merged, title). Without: the PRs updated since `since` (ISO date, default the last 7 days), newest first, at most 50. Use as evidence for mark_done findings (cite owner/repo#N with claim merged). Repos outside the allowlist are refused.',
    schema: {
      repo: z.string().min(1).describe('owner/name'),
      number: z.number().int().min(1).optional().describe('one PR; omit to list recent ones'),
      since: isoDate.optional().describe('ISO date; default 7 days ago'),
    },
    readOnly: true,
    run: async (ctx: HqContext, input: { repo: string; number?: number; since?: string }) => {
      if (ctx.viewer.kind !== 'service-owner') throw new HqError(NOT_AVAILABLE, 'forbidden');
      const github = (ctx as LocalContext).github;
      if (!github) throw new HqError('GitHub access is not configured on this connector', 'unavailable');
      if (input.number !== undefined) return github.pr(input.repo, input.number);
      const since = input.since ?? new Date(ctx.now().getTime() - SINCE_DAYS * 86_400_000).toISOString();
      return github.recent(input.repo, since);
    },
  },
];

// ---------------------------------------------------------------- wiring helpers (index.ts)

/** `intake/repos.json` is `{ "repos": ["owner/name", ...] }`. Missing, unreadable or malformed means no repos, not a crash. */
export function loadRepoAllowlist(path: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    const repos = (parsed as { repos?: unknown } | null)?.repos;
    if (!Array.isArray(repos)) return [];
    return repos.filter((r): r is string => typeof r === 'string' && /^[^/\s]+\/[^/\s]+$/.test(r));
  } catch {
    return [];
  }
}

/** The verifier and the GitHub reader for the context. `hint` (the cited snippet) is forwarded to the brain so scope is cross-checked on the right chunk. */
export function buildIntakeDeps(opts: {
  brain: { getDocument: (id: string, hint?: string) => Promise<VerifyBrainDocument | null> };
  repos: string[];
  github?: GithubReader;
}): { verify: EvidenceVerifier; github: GithubReader } {
  const github = opts.github ?? createGithub({ repos: opts.repos });
  const verify = createVerifier({ brainGet: (id, hint) => opts.brain.getDocument(id, hint), github });
  return { verify, github };
}
