// Pure board rules (no React, no network): filters, permissions, grouping by stage.
import { STAGES, type Stage, type Uuid } from '../../../shared/types';
import type { BoardProject } from './data';
import { byPosition } from './position';

export type BoardFilter = 'all' | 'shared' | 'mine';

/** The co-founder a project is shared with (a cofounder member who is not the owner), or null. */
export function sharedCofounder(p: BoardProject, ownerId: Uuid): Uuid | null {
  return p.members.find((m) => m.role === 'cofounder' && m.person_id !== ownerId)?.person_id ?? null;
}

/** "Shared with Islom" = has a non-owner cofounder; "Mine only" = everything else. */
export function matchesFilter(p: BoardProject, filter: BoardFilter, ownerId: Uuid): boolean {
  if (filter === 'all') return true;
  const isShared = sharedCofounder(p, ownerId) !== null;
  return filter === 'shared' ? isShared : !isShared;
}

/** The person most projects are shared with (names the "Shared with …" filter), or null. */
export function topCofounder(projects: BoardProject[], ownerId: Uuid): Uuid | null {
  const counts = new Map<Uuid, number>();
  for (const p of projects) {
    const c = sharedCofounder(p, ownerId);
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  let best: Uuid | null = null;
  let n = 0;
  for (const [id, k] of counts) if (k > n) [best, n] = [id, k];
  return best;
}

/** Mirrors the projects UPDATE/DELETE policy: the owner, or a cofounder of the project. */
export function canEditProject(p: BoardProject, me: { id: Uuid; is_owner: boolean } | null): boolean {
  if (!me) return false;
  return me.is_owner || p.members.some((m) => m.person_id === me.id && m.role === 'cofounder');
}

export type StageGroups = Record<Stage, BoardProject[]>;

/** Projects per stage, each column in board order. */
export function groupByStage(projects: BoardProject[]): StageGroups {
  const g = Object.fromEntries(STAGES.map((s) => [s, [] as BoardProject[]])) as StageGroups;
  for (const p of projects) (g[p.stage] ?? g.review).push(p);
  for (const s of STAGES) g[s].sort(byPosition);
  return g;
}

/** Stages shown as columns: all of them, except "To review" while it is empty. */
export function visibleStages(g: Record<Stage, readonly unknown[]>): Stage[] {
  return STAGES.filter((s) => s !== 'review' || g.review.length > 0);
}
