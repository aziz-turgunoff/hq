import { describe, expect, it, vi } from 'vitest';
import { saveMyLanguage, type LangDb } from './langSync';

function fakeDb(rpc: { data?: unknown; error?: { code?: string; status?: number } | null }, direct?: { data: { id: string }[] | null; error: null | { code?: string } }) {
  const update = vi.fn(() => ({ eq: () => ({ select: async () => direct ?? { data: [], error: null } }) }));
  const db = {
    rpc: vi.fn(async () => ({ data: rpc.data ?? null, error: rpc.error ?? null })),
    from: vi.fn(() => ({ update })),
  };
  return { db: db as unknown as LangDb, rpc: db.rpc, update };
}

describe('saveMyLanguage', () => {
  it('rpc_ok_is_success_without_touching_the_table', async () => {
    const f = fakeDb({ data: 1 });
    expect(await saveMyLanguage(f.db, 'p1', 'en')).toBe(true);
    expect(f.rpc).toHaveBeenCalledWith('hq_set_my_language', { lang: 'en' });
    expect(f.update).not.toHaveBeenCalled();
  });

  it('rpc_zero_rows_is_a_failure', async () => {
    const f = fakeDb({ data: 0 });
    expect(await saveMyLanguage(f.db, 'p1', 'ru')).toBe(false);
    expect(f.update).not.toHaveBeenCalled();
  });

  it('rpc_error_other_than_missing_is_a_failure_with_no_fallback', async () => {
    const f = fakeDb({ error: { code: 'P0002' } });
    expect(await saveMyLanguage(f.db, 'p1', 'ru')).toBe(false);
    expect(f.update).not.toHaveBeenCalled();
  });

  it('rpc_missing_falls_back_to_the_direct_update', async () => {
    for (const error of [{ code: 'PGRST202' }, { status: 404 }]) {
      const f = fakeDb({ error }, { data: [{ id: 'p1' }], error: null });
      expect(await saveMyLanguage(f.db, 'p1', 'en')).toBe(true);
      expect(f.update).toHaveBeenCalledWith({ language: 'en' });
    }
  });

  it('fallback_with_zero_rows_is_a_failure', async () => {
    const f = fakeDb({ error: { code: 'PGRST202' } }, { data: [], error: null });
    expect(await saveMyLanguage(f.db, 'p1', 'en')).toBe(false);
    const g = fakeDb({ error: { code: 'PGRST202' } }, { data: null, error: { code: '500' } });
    expect(await saveMyLanguage(g.db, 'p1', 'en')).toBe(false);
  });
});
