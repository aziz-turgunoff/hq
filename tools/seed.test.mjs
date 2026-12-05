import { describe, expect, it } from 'vitest';
import { lit, mapProjects, mapTasks, resolveProject, buildSql } from './seed.mjs';

describe('seed mapping', () => {
  it('escapes_quotes_and_nulls', () => {
    expect(lit("it's")).toBe("'it''s'");
    expect(lit('')).toBe('null');
    expect(lit(null)).toBe('null');
  });

  it('keeps_v1_group_status_with_in_the_description', () => {
    const [p] = mapProjects(
      { projects: [{ name: 'A', group: 'Clients', status: 'waiting', with: 'Bob', what: 'Does x', next: 'Call', last: '2026-01-01' }] },
      { projects: [] },
    );
    expect(p.name).toBe('A');
    expect(p.next_step).toBe('Call');
    expect(p.description).toContain('Does x');
    expect(p.description).toContain('Group: Clients | Status: waiting | With: Bob | Last: 2026-01-01');
  });

  it('appends_brain_projects_with_no_next_step', () => {
    const out = mapProjects({ projects: [] }, { projects: [{ name: 'B', what: 'w', brain: 'search: B' }] });
    expect(out).toEqual([{ name: 'B', description: 'w\n\n[brain] search: B', next_step: null }]);
  });

  it('resolves_project_by_exact_name_or_unique_parenthesised_suffix', () => {
    const names = ['X', 'CRM prospect (Sardor)'];
    expect(resolveProject('X', names)).toBe('X');
    expect(resolveProject('CRM prospect', names)).toBe('CRM prospect (Sardor)');
    expect(resolveProject('Nope', names)).toBeNull();
  });

  it('maps_owner_and_others_tasks', () => {
    const t = mapTasks(
      {
        waiting_on_you: [{ id: 'a', project: 'X', title: 'T1', detail: 'D', since: '2026-12-01' }],
        waiting_on_others: [{ id: 'b', who: 'Sardor', project: 'X', what: 'T2', since: '2026-12-02' }],
      },
      ['X'],
    );
    expect(t[0]).toMatchObject({ title: 'T1', project: 'X', assignToOwner: true, waiting: false });
    expect(t[0].notes).toContain('D');
    expect(t[1]).toMatchObject({ title: 'T2', project: 'X', assignToOwner: false, waiting: true });
    expect(t[1].notes).toContain('Waiting on: Sardor');
  });

  it('builds_idempotent_sql', () => {
    const sql = buildSql([{ name: "O'Neil", description: 'd', next_step: null }], [{ title: 't', notes: 'n', project: "O'Neil", assignToOwner: true, waiting: false }]);
    expect(sql).toContain("'O''Neil'");
    expect(sql.match(/where not exists/g)).toHaveLength(2);
  });
});
