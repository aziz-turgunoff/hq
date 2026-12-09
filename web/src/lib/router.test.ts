import { afterEach, describe, expect, it, vi } from 'vitest';
import { goBack, isUuid, navigate, parseHash, projectOrigin, tabOf } from './router';

/** A minimal window: hash, history entries with state, and the calls made on them. */
function fakeWindow(hash: string, state: unknown = null) {
  const w = {
    location: { hash },
    history: {
      state,
      back: vi.fn(),
      pushState: vi.fn((s: unknown, _t: string, h: string) => {
        w.history.state = s;
        w.location.hash = h;
      }),
      replaceState: vi.fn((s: unknown, _t: string, h: string) => {
        w.history.state = s;
        w.location.hash = h;
      }),
    },
    dispatchEvent: vi.fn(),
    scrollTo: vi.fn(),
  };
  vi.stubGlobal('window', w);
  vi.stubGlobal('HashChangeEvent', class extends Event {});
  return w;
}

afterEach(() => vi.unstubAllGlobals());

describe('router', () => {
  it('project_route_carries_the_id', () => {
    expect(parseHash('#/project/abc-123')).toEqual({ name: 'project', params: ['abc-123'] });
  });
  it('personal_bucket_is_a_project_route', () => {
    expect(parseHash('#/project/personal')).toEqual({ name: 'project', params: ['personal'] });
  });
  it('project_without_id_falls_back_to_board', () => {
    expect(parseHash('#/project')).toEqual({ name: 'board', params: [] });
  });
  it('inbox_is_a_tab_route', () => {
    expect(parseHash('#/inbox')).toEqual({ name: 'inbox', params: [] });
    expect(tabOf({ name: 'inbox', params: [] })).toBe('inbox');
  });
  it('project_pages_belong_to_the_board_tab', () => {
    expect(tabOf({ name: 'project', params: ['x'] })).toBe('board');
    expect(tabOf({ name: 'money', params: [] })).toBe('money');
  });
  it('unknown_goes_to_today', () => {
    expect(parseHash('#tgWebAppData=x')).toEqual({ name: 'today', params: [] });
  });
  it('uuid_check_accepts_ids_and_rejects_junk', () => {
    expect(isUuid('00000000-0000-4000-a000-000000000001')).toBe(true);
    expect(isUuid('9F1C2B3A-1111-4222-8333-444455556666')).toBe(true);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid('00000000-0000-4000-a000-00000000000')).toBe(false);
    expect(isUuid('')).toBe(false);
  });
  it('navigate_from_marks_the_new_entry_with_where_it_came_from', () => {
    const w = fakeWindow('#/board');
    navigate('project/x', false, 'board');
    expect(w.history.pushState).toHaveBeenCalledWith({ hqFrom: 'board' }, '', '#/project/x');
    expect(w.dispatchEvent).toHaveBeenCalled();
  });
  it('go_back_pops_when_the_previous_entry_is_the_target', () => {
    const w = fakeWindow('#/project/x', { hqFrom: 'board' });
    goBack('board');
    expect(w.history.back).toHaveBeenCalledTimes(1);
    expect(w.history.replaceState).not.toHaveBeenCalled();
  });
  it('go_back_replaces_after_a_deep_link_so_system_back_skips_the_page', () => {
    const w = fakeWindow('#/project/x', null);
    goBack('board');
    expect(w.history.back).not.toHaveBeenCalled();
    expect(w.history.replaceState).toHaveBeenCalledWith(null, '', '#/board');
  });
  it('go_back_replaces_when_the_entry_came_from_another_route', () => {
    const w = fakeWindow('#/project/x', { hqFrom: 'today' });
    goBack('board');
    expect(w.history.back).not.toHaveBeenCalled();
    expect(w.history.replaceState).toHaveBeenCalledWith(null, '', '#/board');
  });
});

describe('projectOrigin', () => {
  it('is_today_when_the_project_page_was_pushed_from_today', () => {
    fakeWindow('#/project/x', { hqFrom: 'today' });
    expect(projectOrigin()).toBe('today');
  });
  it('is_board_for_the_board_a_deep_link_or_anything_else', () => {
    fakeWindow('#/project/x', { hqFrom: 'board' });
    expect(projectOrigin()).toBe('board');
    fakeWindow('#/project/x', null);
    expect(projectOrigin()).toBe('board');
    fakeWindow('#/project/x', { hqFrom: 'money' });
    expect(projectOrigin()).toBe('board');
  });
  it('a_push_from_today_then_go_back_pops_to_today', () => {
    const w = fakeWindow('#/today');
    navigate('project/abc', false, 'today');
    expect(projectOrigin()).toBe('today');
    goBack(projectOrigin());
    expect(w.history.back).toHaveBeenCalledTimes(1);
  });
});
