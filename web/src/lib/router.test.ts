import { describe, expect, it } from 'vitest';
import { parseHash, tabOf } from './router';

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
  it('project_pages_belong_to_the_board_tab', () => {
    expect(tabOf({ name: 'project', params: ['x'] })).toBe('board');
    expect(tabOf({ name: 'money', params: [] })).toBe('money');
  });
  it('unknown_goes_to_today', () => {
    expect(parseHash('#tgWebAppData=x')).toEqual({ name: 'today', params: [] });
  });
});
