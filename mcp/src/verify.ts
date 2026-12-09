// Evidence verifiers for the intake: each piece of evidence a finding cites is checked against its real
// source. Pure logic over injected readers, so it imports no Node-only module (the hosted bundle may
// reach it through intake.ts); the local connector supplies the brain and GitHub readers.
import { isOutOfScope, snippetInSource, type Evidence } from '../../shared/intake';
import type { EvidenceCheck, EvidenceVerifier } from './intake';

/** gh answered 404: the repo or PR does not exist (or is not visible to the signed-in user). Lives here, not in github.ts, so this file never imports child_process. */
export class GithubNotFound extends Error {
  constructor(repo: string, number?: number) {
    super(`not found on GitHub: ${repo}${number === undefined ? '' : `#${number}`}`);
    this.name = 'GithubNotFound';
  }
}

export interface VerifyBrainDocument {
  text: string;
  meta: { client_ids?: string[]; source_uri?: string };
}

export interface VerifyDeps {
  /**
   * The brain document, or null when the brain says there is none. A brain failure must throw. `hint` is
   * the cited snippet: the brain wrapper uses it to cross-check the scope of the chunk that holds it.
   */
  brainGet: (id: string, hint?: string) => Promise<VerifyBrainDocument | null>;
  github: {
    pr(repo: string, number: number): Promise<{ state: 'open' | 'closed'; merged: boolean }>;
  };
}

const BRAIN_PREFIX = 'brain:';

/** A brain: ref in any letter case (the model writes Brain:doc_x too). */
const isBrainRef = (ref: string): boolean => ref.trim().toLowerCase().startsWith(BRAIN_PREFIX);

/** `brain:<doc_id>`, optionally with the `#chunk` search prints after the id. */
function brainId(ref: string): string {
  const id = isBrainRef(ref) ? ref.trim().slice(BRAIN_PREFIX.length) : ref;
  return id.split('#')[0]!.trim();
}

/** `owner/repo#12` or a PR URL; null when the ref is neither. */
function parsePrRef(ref: string): { repo: string; number: number } | null {
  const short = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ref.trim());
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(ref.trim());
  const m = short ?? url;
  if (!m) return null;
  const number = Number(m[2]);
  return Number.isSafeInteger(number) && number > 0 ? { repo: m[1]!, number } : null;
}

export function createVerifier(deps: VerifyDeps): EvidenceVerifier {
  async function brain(e: Evidence): Promise<EvidenceCheck> {
    const id = brainId(e.ref);
    if (!id) return 'not_found';
    const doc = await deps.brainGet(id, e.snippet); // a brain failure propagates: the caller fails closed
    if (!doc) return 'not_found';
    // Home Alliance material is excluded before anything else is looked at, the snippet included
    if (isOutOfScope(doc.meta)) return 'excluded';
    return snippetInSource(e.snippet, doc.text) ? 'verified' : 'not_found';
  }

  async function github(e: Evidence): Promise<EvidenceCheck> {
    const ref = parsePrRef(e.ref);
    if (!ref) return 'unverified';
    try {
      const pr = await deps.github.pr(ref.repo, ref.number);
      if (e.claim === 'merged') return pr.merged ? 'verified' : 'not_found';
      if (e.claim === 'closed') return pr.state === 'closed' ? 'verified' : 'not_found';
      if (e.claim === 'open') return pr.state === 'open' ? 'verified' : 'not_found';
      return 'verified'; // no claim: the PR exists
    } catch (err) {
      return err instanceof GithubNotFound ? 'not_found' : 'unverified';
    }
  }

  return async (e) => {
    if (e.source === 'brain' || isBrainRef(e.ref)) return brain(e);
    if (e.source === 'github') return github(e);
    return 'unverified'; // telegram, session, mail, meeting, note: no source this connector can read
  };
}
