// Evidence verifiers for the intake: each piece of evidence a finding cites is checked against its real
// source. Pure logic over injected readers, so it imports no Node-only module (the hosted bundle may
// reach it through intake.ts); the local connector supplies the brain and GitHub readers.
//
// The ref decides, not the source label: the ONLY accepted shapes are `brain:<doc_id>` and a GitHub PR
// (`owner/repo#12` or a github.com PR URL), see parseEvidenceRef. Anything else is not_found: no source
// this connector can read could confirm it, so it could neither be scope-checked nor quote-checked.
import { isOutOfScope, parseEvidenceRef, snippetInSource, type Evidence } from '../../shared/intake';
import type { EvidenceCheck, EvidenceVerifier } from './intake';

/** gh answered 404: the repo or PR does not exist (or is not visible to the signed-in user). Lives here, not in github.ts, so this file never imports child_process. */
export class GithubNotFound extends Error {
  constructor(repo: string, number?: number) {
    super(`not found on GitHub: ${repo}${number === undefined ? '' : `#${number}`}`);
    this.name = 'GithubNotFound';
  }
}

/** The repo is not on the allowlist (intake/repos.json): it is out of scope, not unknown. */
export class GithubNotAllowed extends Error {
  constructor(repo: string) {
    super(`repo ${repo} is not in the allowlist`);
    this.name = 'GithubNotAllowed';
  }
}

export interface VerifyBrainDocument {
  text: string;
  meta: { client_ids?: string[]; source_uri?: string; source_type?: string };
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

export function createVerifier(deps: VerifyDeps): EvidenceVerifier {
  async function brain(e: Evidence, id: string): Promise<EvidenceCheck> {
    if (!id) return 'not_found';
    const doc = await deps.brainGet(id, e.snippet); // a brain failure propagates: the caller fails closed
    if (!doc) return 'not_found';
    // Home Alliance material is excluded before anything else is looked at, the snippet included
    if (isOutOfScope(doc.meta)) return 'excluded';
    return snippetInSource(e.snippet, doc.text) ? 'verified' : 'not_found';
  }

  async function github(e: Evidence, repo: string, number: number): Promise<EvidenceCheck> {
    try {
      const pr = await deps.github.pr(repo, number);
      if (e.claim === 'merged') return pr.merged ? 'verified' : 'not_found';
      if (e.claim === 'closed') return pr.state === 'closed' ? 'verified' : 'not_found';
      if (e.claim === 'open') return pr.state === 'open' ? 'verified' : 'not_found';
      return 'verified'; // no claim: the PR exists
    } catch (err) {
      if (err instanceof GithubNotFound) return 'not_found';
      if (err instanceof GithubNotAllowed) return 'excluded'; // a repo we do not read (Home Alliance's included)
      return 'unverified'; // gh could not be reached or answered something odd: the only unverified case
    }
  }

  return async (e) => {
    const ref = parseEvidenceRef(e.ref);
    if (ref?.kind === 'brain') return brain(e, ref.id);
    if (ref?.kind === 'github') return github(e, ref.repo, ref.number);
    return 'not_found';
  };
}
