import { describe, expect, it } from 'vitest';
import type { Task } from '../../../shared/types';
import {
  FRIEND_FIELDS,
  REMIND_CHOICES,
  canCreateTask,
  canSetDoOn,
  canRemoveMember,
  doOnField,
  dueState,
  endPosition,
  formOf,
  formatDueTime,
  groupByStatus,
  memberRoleChoices,
  notePreview,
  placeTask,
  restrictPatch,
  showVisibility,
  taskAccess,
  taskChanges,
  waitingOn,
  type TaskFormValues,
} from './tasks';

const OWNER = { id: 'owner', is_owner: true };
const ISLOM = { id: 'islom', is_owner: false };
const FRIEND = { id: 'friend', is_owner: false };
const STRANGER = { id: 'stranger', is_owner: false };
const members = [
  { person_id: 'islom', role: 'cofounder' as const },
  { person_id: 'member1', role: 'member' as const },
];

const task = (over: Partial<Task> = {}): Task => ({
  id: 't1',
  project_id: 'p1',
  title: 'Title',
  notes: null,
  area: 'other',
  status: 'todo',
  assignee_id: 'friend',
  visibility: 'task',
  due_date: null,
  money_flag: false,
  waiting_flag: false,
  position: 1000,
  created_by: 'owner',
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
  done_at: null,
  do_on: null,
  repeat_rule: null,
  series_id: null,
  due_time: null,
  remind_minutes: null,
  source: 'owner',
  ...over,
});

describe('taskAccess mirrors RLS and tasks_guard', () => {
  it('owner_edits_every_field_deletes_and_comments', () => {
    const a = taskAccess(task(), OWNER, members);
    expect(a.editAll).toBe(true);
    expect(a.fields.has('title')).toBe(true);
    expect(a.fields.has('project_id')).toBe(true);
    expect(a.canDelete).toBe(true);
    expect(a.canComment).toBe(true);
  });

  it('cofounder_of_the_project_edits_everything', () => {
    const a = taskAccess(task(), ISLOM, members);
    expect(a.editAll).toBe(true);
    expect(a.canDelete).toBe(true);
    expect(a.canComment).toBe(true);
  });

  it('friend_assignee_edits_only_status_notes_position_and_cannot_delete', () => {
    const a = taskAccess(task(), FRIEND, []);
    expect(a.editAll).toBe(false);
    expect([...a.fields].sort()).toEqual(['do_on', 'notes', 'position', 'status']);
    expect(a.fields.has('title')).toBe(false);
    expect(a.canDelete).toBe(false);
    expect(a.canComment).toBe(true);
  });

  it('friend_fields_match_tasks_guard_free_columns', () => {
    expect([...FRIEND_FIELDS].sort()).toEqual(['do_on', 'notes', 'position', 'status']);
  });

  it('plain_member_who_is_not_assignee_only_reads', () => {
    const a = taskAccess(task(), { id: 'member1', is_owner: false }, members);
    expect(a.fields.size).toBe(0);
    expect(a.canDelete).toBe(false);
    expect(a.canComment).toBe(false);
  });

  it('a_plain_member_cannot_act_as_cofounder', () => {
    const a = taskAccess(task({ assignee_id: null }), STRANGER, [{ person_id: 'stranger', role: 'member' }]);
    expect(a.editAll).toBe(false);
  });

  it('personal_task_is_owner_only', () => {
    const p = task({ project_id: null, assignee_id: 'owner' });
    expect(taskAccess(p, OWNER, []).editAll).toBe(true);
    expect(taskAccess(p, ISLOM, members).fields.size).toBe(0);
  });

  it('nobody_signed_in_gets_nothing', () => {
    expect(taskAccess(task(), null, members).fields.size).toBe(0);
  });

  it('create_rights_owner_anywhere_cofounder_in_project_no_personal_for_others', () => {
    expect(canCreateTask('p1', OWNER, [])).toBe(true);
    expect(canCreateTask(null, OWNER, [])).toBe(true);
    expect(canCreateTask('p1', ISLOM, members)).toBe(true);
    expect(canCreateTask(null, ISLOM, members)).toBe(false);
    expect(canCreateTask('p1', FRIEND, members)).toBe(false);
  });
});

describe('restrictPatch', () => {
  it('drops_fields_a_friend_may_not_write', () => {
    const a = taskAccess(task(), FRIEND, []);
    expect(restrictPatch({ title: 'x', status: 'doing', notes: 'n', area: 'tech' }, a)).toEqual({ status: 'doing', notes: 'n' });
  });
  it('keeps_everything_for_the_owner', () => {
    const a = taskAccess(task(), OWNER, []);
    expect(restrictPatch({ title: 'x', project_id: 'p2' }, a)).toEqual({ title: 'x', project_id: 'p2' });
  });
});

describe('do_on access', () => {
  it('restrict_patch_do_on_own_only', () => {
    const patch = { do_on: '2026-12-10', status: 'doing' as const };
    // a friend's own task keeps do_on
    expect(restrictPatch(patch, taskAccess(task(), FRIEND, []))).toEqual(patch);
    // another person's task: nothing at all
    expect(restrictPatch(patch, taskAccess(task({ assignee_id: 'someone' }), FRIEND, []))).toEqual({});
    // the owner with a friend's task drops do_on, keeps the rest
    expect(restrictPatch(patch, taskAccess(task(), OWNER, []))).toEqual({ status: 'doing' });
  });
  it('owner_may_plan_his_personal_and_own_tasks', () => {
    expect(taskAccess(task({ project_id: null, assignee_id: 'owner' }), OWNER, []).fields.has('do_on')).toBe(true);
    expect(taskAccess(task({ project_id: null, assignee_id: null }), OWNER, []).fields.has('do_on')).toBe(true);
    expect(taskAccess(task({ assignee_id: 'owner' }), OWNER, []).fields.has('do_on')).toBe(true);
    expect(taskAccess(task({ assignee_id: null }), OWNER, []).fields.has('do_on')).toBe(false);
  });
  it('cofounder_plans_only_a_task_assigned_to_him', () => {
    expect(taskAccess(task({ assignee_id: 'islom' }), ISLOM, members).fields.has('do_on')).toBe(true);
    expect(taskAccess(task({ assignee_id: 'friend' }), ISLOM, members).fields.has('do_on')).toBe(false);
  });
  it('nobody_signed_in_cannot_plan', () => {
    expect(canSetDoOn(task(), null)).toBe(false);
  });
  it('do_on_field_only_for_who_may_plan_and_never_read_only', () => {
    const f = (t: Task, viewer: typeof OWNER, mem = [] as typeof members, draft: Partial<Task> = {}) =>
      doOnField({ isNew: false, access: taskAccess(t, viewer, mem), saved: t, draft: { project_id: t.project_id, assignee_id: t.assignee_id, ...draft }, viewer });
    // the holder plans; the owner plans his own and personal tasks
    expect(f(task(), FRIEND)).toBe('edit');
    expect(f(task({ assignee_id: 'owner' }), OWNER)).toBe('edit');
    expect(f(task({ project_id: null, assignee_id: 'owner' }), OWNER)).toBe('edit');
    // the owner's task seen by a project friend, a cofounder, or a stranger: no field, no value
    expect(f(task({ assignee_id: 'owner', do_on: '2026-12-09' }), FRIEND)).toBe('hidden');
    expect(f(task({ assignee_id: 'owner', do_on: '2026-12-09' }), ISLOM, members)).toBe('hidden');
    expect(f(task({ assignee_id: 'owner' }), STRANGER)).toBe('hidden');
    // a friend's task seen by the owner (waiting on others): hidden
    expect(f(task({ do_on: '2026-12-09' }), OWNER)).toBe('hidden');
  });
  it('do_on_field_hides_while_the_draft_moves_or_reassigns', () => {
    const own = task({ assignee_id: 'owner', do_on: '2026-12-09' });
    const f = (t: Task, draft: Partial<Task>) =>
      doOnField({ isNew: false, access: taskAccess(t, OWNER, []), saved: t, draft: { project_id: t.project_id, assignee_id: t.assignee_id, ...draft }, viewer: OWNER });
    expect(f(own, { project_id: 'p2' })).toBe('moved'); // another project, still his
    expect(f(own, { project_id: null })).toBe('moved'); // to personal
    expect(f(task({ project_id: null, assignee_id: 'owner' }), { project_id: 'p1' })).toBe('moved'); // personal -> project
    expect(f(own, { assignee_id: 'friend' })).toBe('hidden'); // handed to someone else
    expect(f(own, { project_id: 'p2' })).not.toBe('edit');
    // back to the saved values: editable again
    expect(f(own, { project_id: 'p1', assignee_id: 'owner' })).toBe('edit');
  });
  it('do_on_field_for_a_new_task', () => {
    const access = taskAccess({ project_id: null, assignee_id: null }, OWNER, []);
    const saved = { project_id: null, assignee_id: null };
    expect(doOnField({ isNew: true, access, saved, draft: { project_id: null, assignee_id: 'owner' }, viewer: OWNER })).toBe('edit');
    expect(doOnField({ isNew: true, access, saved, draft: { project_id: 'p1', assignee_id: 'owner' }, viewer: OWNER })).toBe('edit');
    expect(doOnField({ isNew: true, access, saved, draft: { project_id: 'p1', assignee_id: 'friend' }, viewer: OWNER })).toBe('hidden');
    expect(doOnField({ isNew: true, access: taskAccess(task(), FRIEND, []), saved, draft: { project_id: 'p1', assignee_id: 'friend' }, viewer: FRIEND })).toBe('hidden');
  });
  it('friend_cannot_write_repeat_rule', () => {
    expect(restrictPatch({ repeat_rule: 'daily' }, taskAccess(task(), FRIEND, []))).toEqual({});
    expect(restrictPatch({ repeat_rule: 'daily' }, taskAccess(task(), OWNER, []))).toEqual({ repeat_rule: 'daily' });
  });
});

describe('taskChanges sends only what changed, normalised', () => {
  const base: TaskFormValues = {
    title: 'Call Sardor',
    notes: '',
    project_id: 'p1',
    assignee_id: null,
    visibility: 'task',
    due_date: '',
    due_time: '',
    remind_minutes: null,
    do_on: '',
    repeat_rule: '',
    area: 'other',
    status: 'todo',
    money_flag: false,
    waiting_flag: false,
  };
  it('nothing_changed_gives_empty_patch', () => {
    expect(taskChanges(base, { ...base, title: ' Call Sardor ' })).toEqual({});
  });
  it('blank_text_and_date_become_null', () => {
    const init = { ...base, notes: 'old', due_date: '2026-12-10' };
    expect(taskChanges(init, { ...init, notes: '  ', due_date: '' })).toEqual({ notes: null, due_date: null });
  });
  it('task_changes_includes_repeat', () => {
    expect(taskChanges(base, { ...base, repeat_rule: 'weekly:1,4' })).toEqual({ repeat_rule: 'weekly:1,4' });
    const init = { ...base, repeat_rule: 'weekly:1,4' };
    expect(taskChanges(init, { ...init, repeat_rule: '' })).toEqual({ repeat_rule: null });
  });
  it('do_on_change_and_clear', () => {
    expect(taskChanges(base, { ...base, do_on: '2026-12-10' })).toEqual({ do_on: '2026-12-10' });
    const init = { ...base, do_on: '2026-12-10' };
    expect(taskChanges(init, { ...init, do_on: '' })).toEqual({ do_on: null });
  });
  it('time_and_lead_change_and_clear', () => {
    expect(taskChanges(base, { ...base, due_time: '14:30' })).toEqual({ due_time: '14:30' });
    const init = { ...base, due_date: '2026-12-10', due_time: '14:30', remind_minutes: 15 };
    expect(taskChanges(init, { ...init, remind_minutes: 0 })).toEqual({ remind_minutes: 0 });
    expect(taskChanges(init, { ...init, due_time: '', remind_minutes: null })).toEqual({ due_time: null, remind_minutes: null });
    expect(taskChanges(init, { ...init, due_date: '', due_time: '', remind_minutes: null })).toEqual({ due_date: null, due_time: null, remind_minutes: null });
    expect(taskChanges(init, { ...init })).toEqual({});
  });
  it('a_date_only_task_reports_no_time_fields', () => {
    const init = { ...base, due_date: '2026-12-10' };
    expect(taskChanges(init, { ...init, title: 'Renamed' })).toEqual({ title: 'Renamed' });
    expect(Object.keys(taskChanges(init, { ...init, notes: 'x' }))).toEqual(['notes']);
  });
  it('each_field_reported_once', () => {
    const d = { ...base, title: 'New ', status: 'doing' as const, money_flag: true, project_id: 'p2', assignee_id: 'friend', area: 'sales' as const };
    expect(taskChanges(base, d)).toEqual({ title: 'New', status: 'doing', money_flag: true, project_id: 'p2', assignee_id: 'friend', area: 'sales' });
  });
});

describe('due time in the form and for friends', () => {
  it('form_shows_whole_minutes_and_empty_for_date_only', () => {
    expect(formOf(task({ due_date: '2026-12-10', due_time: '14:30:00', remind_minutes: 30 }))).toMatchObject({ due_time: '14:30', remind_minutes: 30 });
    expect(formOf(task({ due_date: '2026-12-10' }))).toMatchObject({ due_time: '', remind_minutes: null });
    expect(formatDueTime('09:05:00')).toBe('09:05');
    expect(formatDueTime(null)).toBe('');
    expect(formatDueTime(undefined)).toBe('');
  });
  it('lead_choices_are_none_then_ascending', () => {
    expect(REMIND_CHOICES).toEqual([null, 0, 10, 30, 60, 1440]);
  });
  it('only_owner_and_cofounder_may_write_time_fields', () => {
    const patch = { due_time: '10:00', remind_minutes: 5, notes: 'n' };
    expect(restrictPatch(patch, taskAccess(task({ project_id: 'p1', assignee_id: 'someone-else' }), FRIEND, []))).toEqual({});
    expect(restrictPatch(patch, taskAccess(task({ project_id: 'p1', assignee_id: 'friend' }), FRIEND, []))).toEqual({ notes: 'n' });
    expect(restrictPatch(patch, taskAccess(task(), OWNER, []))).toEqual(patch);
    expect([...FRIEND_FIELDS]).not.toContain('due_time');
  });
});

describe('status columns and positions', () => {
  it('groups_by_status_in_position_order', () => {
    const g = groupByStatus([
      task({ id: 'a', status: 'doing', position: 3 }),
      task({ id: 'b', status: 'todo', position: 2 }),
      task({ id: 'c', status: 'doing', position: 1 }),
    ]);
    expect(g.todo.map((t) => t.id)).toEqual(['b']);
    expect(g.doing.map((t) => t.id)).toEqual(['c', 'a']);
    expect(g.blocked).toEqual([]);
    expect(g.done).toEqual([]);
  });

  it('end_position_follows_the_last_task', () => {
    expect(endPosition([])).toBe(1000);
    expect(endPosition([{ position: 5 }, { position: 12 }])).toBe(1012);
  });

  it('place_between_neighbours', () => {
    const col = [
      { id: 'a', position: 1000 },
      { id: 'b', position: 2000 },
    ];
    expect(placeTask(col, 1, true)).toEqual({ position: 1500, renumber: [] });
  });

  it('ties_renumber_when_allowed', () => {
    const col = [
      { id: 'a', position: 0 },
      { id: 'b', position: 0 },
    ];
    const p = placeTask(col, 1, true);
    expect(p.renumber.length).toBeGreaterThan(0);
  });

  it('ties_never_renumber_others_for_a_friend', () => {
    const col = [
      { id: 'a', position: 0 },
      { id: 'b', position: 0 },
    ];
    const p = placeTask(col, 1, false);
    expect(p.renumber).toEqual([]);
    expect(p.position).toBe(0);
  });
});

describe('visibility toggle', () => {
  it('shown_for_a_friend_assignee', () => {
    expect(showVisibility('p1', 'friend', members, 'owner')).toBe(true);
  });
  it('hidden_for_owner_cofounder_no_assignee_or_personal', () => {
    expect(showVisibility('p1', 'owner', members, 'owner')).toBe(false);
    expect(showVisibility('p1', 'islom', members, 'owner')).toBe(false);
    expect(showVisibility('p1', null, members, 'owner')).toBe(false);
    expect(showVisibility(null, 'friend', members, 'owner')).toBe(false);
  });
  it('a_plain_member_is_a_friend_for_this_rule', () => {
    expect(showVisibility('p1', 'member1', members, 'owner')).toBe(true);
  });
});

describe('members', () => {
  it('owner_sets_cofounder_or_member', () => {
    expect(memberRoleChoices(OWNER, members)).toEqual(['cofounder', 'member']);
  });
  it('cofounder_sets_plain_members_only', () => {
    expect(memberRoleChoices(ISLOM, members)).toEqual(['member']);
  });
  it('others_set_nothing', () => {
    expect(memberRoleChoices(FRIEND, members)).toEqual([]);
    expect(memberRoleChoices({ id: 'member1', is_owner: false }, members)).toEqual([]);
  });
  it('remove_rights', () => {
    expect(canRemoveMember(OWNER, 'cofounder', members)).toBe(true);
    expect(canRemoveMember(ISLOM, 'member', members)).toBe(true);
    expect(canRemoveMember(ISLOM, 'cofounder', members)).toBe(false);
    expect(canRemoveMember(FRIEND, 'member', members)).toBe(false);
  });
});

describe('imported notes', () => {
  const notes = 'Waiting on: Clinic owner (Aziz)\n\n[v1] Since 2026-11-25 (id clinic-reply)';
  it('waiting_on_reads_the_name', () => {
    expect(waitingOn(notes)).toBe('Clinic owner (Aziz)');
    expect(waitingOn('Something else')).toBeNull();
    expect(waitingOn(null)).toBeNull();
    // a blank name must not swallow the next line
    expect(waitingOn('Waiting on:\n\n[v1] Since 2026-12-01 (id x)')).toBeNull();
    expect(waitingOn('Waiting on:   \nBaha')).toBeNull();
    expect(waitingOn('x\nWaiting on:\tBaha  \ny')).toBe('Baha');
  });
  it('preview_skips_waiting_and_v1_lines', () => {
    expect(notePreview(notes)).toBeNull();
    expect(notePreview('In staging since 1 Dec.\n\n[v1] Waiting on you since x')).toBe('In staging since 1 Dec.');
    expect(notePreview('  ')).toBeNull();
  });
});

describe('dueState in Asia/Tashkent', () => {
  const now = new Date('2026-12-06T20:00:00Z'); // 7 Dec 01:00 in Tashkent
  it('overdue_soon_later', () => {
    expect(dueState('2026-12-06', now)).toBe('overdue');
    expect(dueState('2026-12-07', now)).toBe('soon');
    expect(dueState('2026-12-10', now)).toBe('soon');
    expect(dueState('2026-12-11', now)).toBe('later');
    expect(dueState(null, now)).toBeNull();
  });
});
