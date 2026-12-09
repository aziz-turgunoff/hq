import { describe, expect, it, vi } from 'vitest';
import type { IntakeProposal } from '../../../shared/intake';
import { DISMISS_REASONS } from '../../../shared/intake';
import { en } from '../i18n/en';
import { ru } from '../i18n/ru';

vi.mock('./supabase', () => ({ supabase: {} }));

const { acceptErrorKey, audienceText, kindKey, mergedCard, projectOverrides, projectPrefill, reasonKey, safeHref, taskOverrides, taskPrefill, whenOf } =
  await import('./inboxView');
const { audienceOf } = await import('./intake');

const OWNER = '00000000-0000-4000-a000-000000000001';
const ISLOM = '00000000-0000-4000-a000-000000000002';
const PROJECT = '00000000-0000-4000-a000-0000000000a1';
const ghost = '00000000-0000-4000-a000-0000000000ff';

const tr = (key: string, vars?: Record<string, string | number>) =>
  vars ? `${key}:${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(',')}` : key;

const card = (kind: IntakeProposal['kind'], payload: Record<string, unknown>): IntakeProposal =>
  ({ id: 'c1', kind, payload, evidence: [] }) as unknown as IntakeProposal;

describe('safeHref', () => {
  it('keeps http and https links', () => {
    expect(safeHref('https://t.me/c/1/100')).toBe('https://t.me/c/1/100');
    expect(safeHref('http://example.com/a?b=1')).toBe('http://example.com/a?b=1');
    expect(safeHref('HTTPS://Example.com/x')).toBe('https://example.com/x');
  });
  it('turns everything else into plain text', () => {
    for (const bad of ['javascript:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,<b>x</b>', 'vbscript:x', 'file:///etc/passwd', '/relative/path', '//evil.example/x', 'tg://resolve?domain=x', '', '   ']) {
      expect(safeHref(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(safeHref(undefined)).toBeNull();
    expect(safeHref(42)).toBeNull();
  });
});

describe('whenOf', () => {
  it('is empty for something that is not a date', () => {
    expect(whenOf('not a date')).toBe('');
    expect(whenOf(undefined)).toBe('');
    expect(whenOf('2026-12-08T16:40:00Z')).not.toBe('');
  });
});

describe('kindKey', () => {
  it('labels each kind, and a waiting new task on its own', () => {
    expect(kindKey(card('new_task', { title: 'x' }))).toBe('inbox.kind.newTask');
    expect(kindKey(card('new_task', { title: 'x', waiting_flag: true }))).toBe('inbox.kind.waiting');
    expect(kindKey(card('new_task', { title: 'x', waiting_flag: false }))).toBe('inbox.kind.newTask');
    expect(kindKey(card('mark_done', {}))).toBe('inbox.kind.looksDone');
    expect(kindKey(card('set_status', {}))).toBe('inbox.kind.statusChange');
    expect(kindKey(card('new_project', {}))).toBe('inbox.kind.newProject');
  });
});

describe('audienceText', () => {
  it('renders all three audiences, and unknown is never "Only you"', () => {
    expect(audienceText({ kind: 'only_you' }, 'new_task', tr)).toBe('inbox.audience.onlyYou');
    expect(audienceText({ kind: 'unknown' }, 'mark_done', tr)).toBe('inbox.audience.unknown');
    expect(audienceText({ kind: 'unknown' }, 'new_task', tr)).not.toBe('inbox.audience.onlyYou');
    expect(audienceText({ kind: 'people', names: ['Islombek', 'Sardor'] }, 'new_task', tr)).toBe('inbox.audience.visibleTo:names=Islombek, Sardor');
    expect(audienceText({ kind: 'people', names: ['Islombek'] }, 'mark_done', tr)).toBe('inbox.audience.willSee:names=Islombek');
    expect(audienceText({ kind: 'people', names: ['Islombek'] }, 'set_status', tr)).toBe('inbox.audience.willSee:names=Islombek');
  });
  it('masks a raw person id as "someone", once', () => {
    const text = audienceText({ kind: 'people', names: [ghost, 'Islombek', OWNER] }, 'new_task', tr);
    expect(text).toBe('inbox.audience.visibleTo:names=inbox.someone, Islombek');
    expect(text).not.toContain('0000');
    expect(audienceText({ kind: 'people', names: [ghost, OWNER] }, 'new_task', tr)).toBe('inbox.audience.visibleTo:names=inbox.someone');
  });
});

describe('taskPrefill', () => {
  it('starts the assignee at the owner when the payload has no assignee_id', () => {
    expect(taskPrefill({ title: 'A', project_id: PROJECT }, OWNER).assignee_id).toBe(OWNER);
  });
  it('keeps a waiting task unassigned when the payload has no assignee_id', () => {
    expect(taskPrefill({ title: 'A', waiting_flag: true }, OWNER)).toMatchObject({ assignee_id: null, waiting_flag: true });
  });
  it('takes an assignee_id key as given, even null', () => {
    expect(taskPrefill({ title: 'A', assignee_id: null }, OWNER).assignee_id).toBeNull();
    expect(taskPrefill({ title: 'A', assignee_id: ISLOM }, OWNER).assignee_id).toBe(ISLOM);
  });
  it('reads the other fields defensively', () => {
    expect(taskPrefill({ title: 'A', notes: 'n', due_date: '2026-12-31', area: 'tech' }, OWNER)).toMatchObject({ title: 'A', notes: 'n', due_date: '2026-12-31', project_id: null });
    expect(taskPrefill({ title: 7, area: 'nonsense', project_id: 5 }, OWNER)).toMatchObject({ title: '', area: 'other', project_id: null });
    expect(taskPrefill(undefined, OWNER).title).toBe('');
  });
});

describe('taskOverrides and the merged card', () => {
  const draft = { title: '  Fix limits ', notes: '  ', project_id: PROJECT, area: 'tech' as const, due_date: '', assignee_id: OWNER, waiting_flag: false };
  it('always sends the assignee_id key and only the whitelisted keys', () => {
    expect(taskOverrides(draft)).toEqual({ title: 'Fix limits', notes: null, project_id: PROJECT, area: 'tech', due_date: null, assignee_id: OWNER, waiting_flag: false });
  });
  it('sends null for the assignee of a waiting task', () => {
    expect(taskOverrides({ ...draft, assignee_id: ISLOM, waiting_flag: true })).toMatchObject({ assignee_id: null, waiting_flag: true });
  });
  it('recomputes the audience from the merged card, not the stored payload', () => {
    const c = card('new_task', { title: 'A' });
    const members = [{ project_id: PROJECT, person_id: ISLOM, role: 'cofounder' as const }];
    const people = [
      { id: OWNER, name: 'Aziz', is_owner: true },
      { id: ISLOM, name: 'Islombek' },
    ];
    expect(audienceOf(c, [], members, people)).toEqual({ kind: 'only_you' });
    const edited = mergedCard(c, taskOverrides({ ...draft, assignee_id: ISLOM }));
    expect(edited.payload).toMatchObject({ project_id: PROJECT, assignee_id: ISLOM });
    expect(audienceOf(edited, [], members, people)).toEqual({ kind: 'people', names: ['Islombek'] });
    expect(c.payload).toEqual({ title: 'A' }); // the stored card is not mutated
  });
});

describe('project edit', () => {
  it('prefills and sends name, description and next step only', () => {
    expect(projectPrefill({ name: 'Kadr', description: 'd' })).toEqual({ name: 'Kadr', description: 'd', next_step: '' });
    expect(projectOverrides({ name: ' Kadr ', description: ' ', next_step: ' ship ' })).toEqual({ name: 'Kadr', description: null, next_step: 'ship' });
  });
});

describe('copy', () => {
  it('maps every Accept error code to its own toast, with RU and EN text', () => {
    const codes = ['already_decided', 'not_found', 'already_done', 'bad_override', 'forbidden', 'failed'];
    const keys = codes.map(acceptErrorKey);
    expect(new Set(keys).size).toBe(codes.length);
    expect(acceptErrorKey('changed_since')).toBe('inbox.toast.failed'); // handled by a confirm, never a toast
    expect(acceptErrorKey(undefined)).toBe('inbox.toast.failed');
    for (const k of keys) {
      expect(en[k]).toBeTruthy();
      expect(ru[k]).toBeTruthy();
    }
  });
  it('has a RU and EN label for every kind, dismiss reason and evidence source', () => {
    const keys = [
      ...(['new_task', 'mark_done', 'set_status', 'new_project'] as const).map((k) => kindKey(card(k, {}))),
      kindKey(card('new_task', { waiting_flag: true })),
      ...DISMISS_REASONS.map(reasonKey),
    ];
    expect(DISMISS_REASONS).toHaveLength(5);
    for (const k of keys) {
      expect(en[k]).toBeTruthy();
      expect(ru[k]).toBeTruthy();
    }
    for (const s of ['telegram', 'session', 'mail', 'meeting', 'note', 'brain', 'github']) {
      expect(en[`inbox.source.${s}` as keyof typeof en]).toBeTruthy();
      expect(ru[`inbox.source.${s}` as keyof typeof ru]).toBeTruthy();
    }
  });
});
