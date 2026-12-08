import { describe, expect, it } from 'vitest';
import type { Task } from '../../../shared/types';
import type { BoardProject } from './data';
import { isSearchShortcut, normalize, recentProjects, searchAll, shortcutLabel, type SearchData } from './search';

const project = (id: string, name: string, extra: Partial<BoardProject> = {}): BoardProject =>
  ({
    id,
    name,
    stage: 'building',
    description: null,
    next_step: null,
    position: 1,
    brain_entity_id: null,
    created_by: null,
    created_at: '',
    updated_at: '',
    members: [],
    ...extra,
  }) as BoardProject;
const task = (id: string, title: string, project_id: string | null, extra: Partial<Task> = {}): Task =>
  ({ id, project_id, title, notes: null, status: 'todo', ...extra }) as Task;

const data = (isOwner: boolean): SearchData => ({
  projects: [project('p1', 'PayGate'), project('p2', 'Dramo Hotel'), project('p3', 'Oʻgʻil CRM')],
  tasks: [
    task('t1', 'Fix the paygate webhook', 'p1'),
    task('t2', 'Paygate invoice', null, { status: 'done' }),
    task('t3', 'Call the notary', null),
    task('t4', 'Ёлка for the office', null),
  ],
  people: [
    { id: 'u1', name: 'Islom Karimov', telegram_username: 'islomk' },
    { id: 'u2', name: 'Baha Aliev' },
  ],
  isOwner,
});

describe('normalize', () => {
  it('folds Uzbek apostrophes', () => {
    expect(normalize('Oʻgʻil')).toBe('ogil');
    expect(normalize("O'g'il")).toBe('ogil');
    expect(normalize('O’g‘il`')).toBe('ogil');
    expect(normalize('Oʼgʼil')).toBe('ogil');
  });
  it('folds ё and diacritics', () => {
    expect(normalize('Ёлка')).toBe('елка');
    expect(normalize('Café')).toBe('cafe');
  });
});

describe('searchAll', () => {
  it('returns the project first, then tasks', () => {
    const hits = searchAll('paygate', data(true));
    expect(hits.map((h) => h.id)).toEqual(['p1', 't2', 't1']);
    expect(hits[0].kind).toBe('project');
  });
  it('empty or blank query returns []', () => {
    expect(searchAll('', data(true))).toEqual([]);
    expect(searchAll('   ', data(true))).toEqual([]);
  });
  it('matches every token in any order', () => {
    expect(searchAll('webhook fix', data(true)).map((h) => h.id)).toEqual(['t1']);
    expect(searchAll('webhook nothing', data(true))).toEqual([]);
  });
  it('apostrophe-insensitive both ways', () => {
    expect(searchAll("o'g'il", data(true)).map((h) => h.id)).toEqual(['p3']);
    expect(searchAll('ogil', data(true)).map((h) => h.id)).toEqual(['p3']);
    expect(searchAll('Oʻgʻil', data(true)).map((h) => h.id)).toEqual(['p3']);
  });
  it('matches ё with е', () => {
    expect(searchAll('елка', data(true)).map((h) => h.id)).toEqual(['t4']);
    expect(searchAll('Ёлка', data(true)).map((h) => h.id)).toEqual(['t4']);
  });
  it('prefix beats substring inside a group', () => {
    const hits = searchAll('paygate', data(true));
    // "Paygate invoice" starts with the query, "Fix the paygate webhook" only contains it
    expect(hits.filter((h) => h.kind === 'task').map((h) => h.id)).toEqual(['t2', 't1']);
  });
  it('owner gets person hits with @username; non-owner gets none', () => {
    const owner = searchAll('islom', data(true));
    expect(owner).toEqual([{ kind: 'person', id: 'u1', title: 'Islom Karimov', sub: '@islomk' }]);
    expect(searchAll('islomk', data(true)).map((h) => h.id)).toEqual(['u1']);
    expect(searchAll('islom', data(false))).toEqual([]);
    expect(searchAll('baha', data(false))).toEqual([]);
  });
  it('task hits carry the project name and done flag', () => {
    const t1 = searchAll('webhook', data(true))[0];
    expect(t1).toMatchObject({
      kind: 'task',
      sub: 'PayGate',
      projectId: 'p1',
      done: false,
    });
    expect(searchAll('invoice', data(true))[0]).toMatchObject({
      projectId: null,
      done: true,
    });
  });
  it('matches a project by its description or next step only', () => {
    const d = data(true);
    d.projects.push(project('p4', 'Clinic site', { description: 'Booking portal for dentists', next_step: 'Send the quote' }));
    expect(searchAll('dentists', d).map((h) => h.id)).toEqual(['p4']);
    expect(searchAll('quote', d).map((h) => h.id)).toEqual(['p4']);
  });
  it('respects the limit', () => {
    expect(searchAll('paygate', data(true), 2)).toHaveLength(2);
  });
});

describe('shortcut helpers', () => {
  it('shows Cmd K on Apple platforms and Ctrl K elsewhere', () => {
    expect(shortcutLabel({ platform: 'MacIntel' })).toBe('\u2318K');
    expect(shortcutLabel({ userAgentData: { platform: 'macOS' } })).toBe('\u2318K');
    expect(shortcutLabel({ platform: 'iPhone' })).toBe('\u2318K');
    expect(shortcutLabel({ platform: 'Win32' })).toBe('Ctrl K');
    expect(
      shortcutLabel({
        userAgentData: { platform: 'Windows' },
        platform: 'Win32',
      }),
    ).toBe('Ctrl K');
    expect(shortcutLabel({ platform: 'Linux x86_64' })).toBe('Ctrl K');
  });
  it('recognises Ctrl/Cmd K, also on a Cyrillic layout, and nothing else', () => {
    expect(isSearchShortcut({ ctrlKey: true, metaKey: false, key: 'k' })).toBe(true);
    expect(isSearchShortcut({ ctrlKey: true, metaKey: false, key: 'K' })).toBe(true);
    expect(isSearchShortcut({ ctrlKey: false, metaKey: true, key: 'k' })).toBe(true);
    expect(
      isSearchShortcut({
        ctrlKey: true,
        metaKey: false,
        key: 'л',
        code: 'KeyK',
      }),
    ).toBe(true);
    expect(isSearchShortcut({ ctrlKey: false, metaKey: false, key: 'k' })).toBe(false);
    expect(
      isSearchShortcut({
        ctrlKey: true,
        metaKey: false,
        key: 'j',
        code: 'KeyJ',
      }),
    ).toBe(false);
  });
});

describe('recentProjects', () => {
  it('lists the most recently changed active projects first, without paused or done ones', () => {
    const list = [
      project('a', 'Old', { updated_at: '2026-12-01T00:00:00Z', position: 1 }),
      project('b', 'New', { updated_at: '2026-12-08T00:00:00Z', position: 2 }),
      project('c', 'Paused', { updated_at: '2026-12-09T00:00:00Z', stage: 'paused' }),
      project('d', 'Done', { updated_at: '2026-12-09T00:00:00Z', stage: 'done' }),
      project('e', 'Mid', { updated_at: '2026-12-05T00:00:00Z', position: 3 }),
    ];
    expect(recentProjects(list).map((h) => h.id)).toEqual(['b', 'e', 'a']);
    expect(recentProjects(list)[0]).toEqual({ kind: 'project', id: 'b', title: 'New' });
  });

  it('keeps board order on equal timestamps and respects the limit', () => {
    const list = [project('x', 'X', { position: 2 }), project('y', 'Y', { position: 1 }), project('z', 'Z', { position: 3 })];
    expect(recentProjects(list, 2).map((h) => h.id)).toEqual(['y', 'x']);
    expect(recentProjects([], 6)).toEqual([]);
  });
});
