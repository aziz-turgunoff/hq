import { describe, expect, it } from 'vitest';
import type { BoardProject } from './data';
import { canEditProject, cardPeople, changedFields, groupByStage, matchesFilter, sharedCofounder, topCofounder, visibleStages } from './board';

const OWNER = 'owner';
const ISLOM = 'islom';
const FRIEND = 'friend';

function proj(id: string, extra: Partial<BoardProject> = {}): BoardProject {
  return {
    id,
    name: id,
    stage: 'review',
    description: null,
    next_step: null,
    position: 0,
    brain_entity_id: null,
    created_by: null,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    members: [],
    ...extra,
  };
}

const solo = proj('solo');
const shared = proj('shared', { members: [{ person_id: ISLOM, role: 'cofounder' }] });
const withFriend = proj('friend', { members: [{ person_id: FRIEND, role: 'member' }] });
const ownerAsCofounder = proj('self', { members: [{ person_id: OWNER, role: 'cofounder' }] });

describe('board filters', () => {
  it('shared_means_a_cofounder_who_is_not_the_owner', () => {
    expect(sharedCofounder(shared, OWNER)).toBe(ISLOM);
    expect(sharedCofounder(solo, OWNER)).toBeNull();
    expect(sharedCofounder(withFriend, OWNER)).toBeNull();
    expect(sharedCofounder(ownerAsCofounder, OWNER)).toBeNull();
  });

  it('filters_all_shared_mine', () => {
    const all = [solo, shared, withFriend, ownerAsCofounder];
    expect(all.filter((p) => matchesFilter(p, 'all', OWNER)).map((p) => p.id)).toEqual(['solo', 'shared', 'friend', 'self']);
    expect(all.filter((p) => matchesFilter(p, 'shared', OWNER)).map((p) => p.id)).toEqual(['shared']);
    expect(all.filter((p) => matchesFilter(p, 'mine', OWNER)).map((p) => p.id)).toEqual(['solo', 'friend', 'self']);
  });

  it('card_people_lists_every_non_owner_member_cofounders_first', () => {
    const mixed = proj('m', {
      members: [
        { person_id: FRIEND, role: 'member' },
        { person_id: OWNER, role: 'cofounder' },
        { person_id: ISLOM, role: 'cofounder' },
      ],
    });
    expect(cardPeople(mixed, OWNER)).toEqual([ISLOM, FRIEND]);
    expect(cardPeople(withFriend, OWNER)).toEqual([FRIEND]);
    expect(cardPeople(solo, OWNER)).toEqual([]);
    expect(cardPeople(ownerAsCofounder, OWNER)).toEqual([]);
  });

  it('top_cofounder_is_the_most_frequent', () => {
    const other = proj('o', { members: [{ person_id: 'x', role: 'cofounder' }] });
    expect(topCofounder([shared, shared, other], OWNER)).toBe(ISLOM);
    expect(topCofounder([solo], OWNER)).toBeNull();
  });
});

describe('board permissions', () => {
  it('owner_and_cofounder_edit_friend_does_not', () => {
    expect(canEditProject(solo, { id: OWNER, is_owner: true })).toBe(true);
    expect(canEditProject(shared, { id: ISLOM, is_owner: false })).toBe(true);
    expect(canEditProject(withFriend, { id: FRIEND, is_owner: false })).toBe(false);
    expect(canEditProject(solo, null)).toBe(false);
  });
});

describe('board grouping', () => {
  it('groups_by_stage_in_board_order', () => {
    const a = proj('a', { stage: 'idea', position: 2000 });
    const b = proj('b', { stage: 'idea', position: 1000 });
    const c = proj('c', { stage: 'pilot', position: 5 });
    const g = groupByStage([a, b, c]);
    expect(g.idea.map((p) => p.id)).toEqual(['b', 'a']);
    expect(g.pilot.map((p) => p.id)).toEqual(['c']);
    expect(g.review).toEqual([]);
  });

  it('review_column_hidden_when_empty', () => {
    const g = groupByStage([proj('a', { stage: 'idea' })]);
    expect(visibleStages(g)).toEqual(['idea', 'building', 'pilot', 'paying', 'scaling', 'paused', 'done']);
    const g2 = groupByStage([proj('a')]);
    expect(visibleStages(g2)[0]).toBe('review');
  });
});

describe('project edits', () => {
  const initial = { name: 'Alpha', stage: 'review' as const, description: '', next_step: 'Call them' };

  it('name_only_edit_sends_only_name', () => {
    expect(changedFields(initial, { ...initial, name: 'Alpha CRM ' })).toEqual({ name: 'Alpha CRM' });
  });

  it('unchanged_or_whitespace_only_sends_nothing', () => {
    expect(changedFields(initial, { ...initial, name: ' Alpha ', next_step: 'Call them  ' })).toEqual({});
  });

  it('cleared_text_becomes_null_and_stage_is_included_only_when_moved', () => {
    expect(changedFields(initial, { ...initial, next_step: '  ', stage: 'pilot' })).toEqual({ next_step: null, stage: 'pilot' });
    expect(changedFields(initial, { ...initial, description: 'New' })).toEqual({ description: 'New' });
  });
});
