// Search palette core (Ctrl+K / Cmd+K): pure matching over data the viewer can already read.
import type { Task, Uuid } from '../../../shared/types';
import type { BoardProject } from './data';

export interface SearchHit {
  kind: 'project' | 'task' | 'person';
  id: Uuid;
  title: string;
  /** Project name for a task, "@username" for a person. */
  sub?: string;
  /** Tasks: the project the task sits in (null = the personal bucket). */
  projectId?: Uuid | null;
  /** Tasks: already finished (shown dimmed). */
  done?: boolean;
}

/** PersonBasic (id, name) or the owner's full Person; the @username is searched when present. */
export interface SearchPerson {
  id: Uuid;
  name: string;
  telegram_username?: string;
}

export interface SearchData {
  projects: BoardProject[];
  tasks: Task[];
  people: SearchPerson[];
  /** Person hits are for the owner only: a friend has no People screen to land on. */
  isOwner: boolean;
}

export const SEARCH_LIMIT = 24;

/**
 * Lowercase, NFKD with combining marks stripped, Uzbek apostrophe variants dropped
 * (' U+02BB U+02BC U+2019 U+2018 and the backtick), and ё folded to е. "Oʻgʻil", "O'g'il" and
 * "ogil" all meet.
 */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['ʻʼ’‘`]/g, '')
    .replace(/ё/g, 'е');
}

const KIND_ORDER = { project: 0, task: 1, person: 2 } as const;

/**
 * Every whitespace-separated token of the query must be a substring of the normalized fields.
 * Within a group, a title/name that starts with the whole query comes before one that only
 * contains it; ties keep the input order. Groups run project, task, person. An empty query gives [].
 */
export function searchAll(q: string, data: SearchData, limit: number = SEARCH_LIMIT): SearchHit[] {
  const nq = normalize(q).trim();
  if (!nq) return [];
  const tokens = nq.split(/\s+/);
  const names = new Map(data.projects.map((p) => [p.id, p.name]));
  const scored: { hit: SearchHit; rank: number; seq: number }[] = [];
  let seq = 0;
  const consider = (hit: SearchHit, title: string, extra: (string | null | undefined)[]) => {
    const nt = normalize(title);
    const hay = [nt, ...extra.map((x) => normalize(x ?? ''))].join('\n');
    if (!tokens.every((tok) => hay.includes(tok))) return;
    scored.push({
      hit,
      rank: KIND_ORDER[hit.kind] * 2 + (nt.startsWith(nq) ? 0 : 1),
      seq: seq++,
    });
  };
  for (const p of data.projects) consider({ kind: 'project', id: p.id, title: p.name }, p.name, [p.description, p.next_step]);
  for (const x of data.tasks) {
    const project = x.project_id ? (names.get(x.project_id) ?? null) : null;
    consider(
      {
        kind: 'task',
        id: x.id,
        title: x.title,
        sub: project ?? undefined,
        projectId: x.project_id,
        done: x.status === 'done',
      },
      x.title,
      [x.notes, project],
    );
  }
  if (data.isOwner) {
    for (const p of data.people) {
      const handle = p.telegram_username ? `@${p.telegram_username}` : undefined;
      consider({ kind: 'person', id: p.id, title: p.name, sub: handle }, p.name, [p.telegram_username]);
    }
  }
  scored.sort((a, b) => a.rank - b.rank || a.seq - b.seq);
  return scored.slice(0, Math.max(0, limit)).map((s) => s.hit);
}

/** True on Mac / iPhone / iPad, where the shortcut is Cmd K instead of Ctrl K. */
export function isApplePlatform(
  nav:
    | {
        platform?: string;
        userAgent?: string;
        userAgentData?: { platform?: string };
      }
    | undefined,
): boolean {
  if (!nav) return false;
  const p = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(p);
}

/** The key combo shown next to the search entry points. */
export function shortcutLabel(
  nav: Parameters<typeof isApplePlatform>[0] = typeof navigator !== 'undefined' ? navigator : undefined,
): string {
  return isApplePlatform(nav) ? '\u2318K' : 'Ctrl K';
}

/** The palette shortcut: Ctrl/Cmd + K (also on a Cyrillic layout, where e.key is not "k"). */
export function isSearchShortcut(e: { ctrlKey: boolean; metaKey: boolean; altKey?: boolean; key: string; code?: string }): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 'k' || e.code === 'KeyK');
}

export const RECENT_LIMIT = 6;

/**
 * Shown before anything is typed: the projects most recently changed, as one-tap rows. Paused
 * and done projects are left out; ties keep the board order (position).
 */
export function recentProjects(projects: BoardProject[], limit: number = RECENT_LIMIT): SearchHit[] {
  return projects
    .filter((p) => p.stage !== 'done' && p.stage !== 'paused')
    .map((p, seq) => ({ p, seq }))
    .sort((a, b) => (b.p.updated_at > a.p.updated_at ? 1 : b.p.updated_at < a.p.updated_at ? -1 : 0) || a.p.position - b.p.position || a.seq - b.seq)
    .slice(0, Math.max(0, limit))
    .map(({ p }) => ({ kind: 'project' as const, id: p.id, title: p.name }));
}
