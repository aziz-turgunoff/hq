import type { Language } from '../../../shared/types';

interface DbError {
  code?: string;
  message?: string;
  status?: number;
}

/** The slice of the supabase client the language save needs (so tests can fake it). */
export interface LangDb {
  rpc(fn: 'hq_set_my_language', args: { lang: Language }): PromiseLike<{ data: unknown; error: DbError | null }>;
  from(table: 'people'): {
    update(values: { language: Language }): {
      eq(col: 'id', id: string): {
        select(cols: 'id'): PromiseLike<{ data: { id: string }[] | null; error: DbError | null }>;
      };
    };
  };
}

/** PostgREST answers PGRST202 (or 404) while the function is not deployed yet. */
function rpcMissing(e: DbError): boolean {
  return e.code === 'PGRST202' || e.status === 404;
}

/**
 * Saves the caller's language once. True only when exactly one row changed. Zero rows or an
 * error is a failure, so the caller keeps the pick "unsynced" and retries (an RLS-filtered
 * update reports no error but changes nothing). Uses hq_set_my_language, which works for
 * friends; while the migration is not applied it falls back to the owner-only direct update.
 */
export async function saveMyLanguage(db: LangDb, personId: string, lang: Language): Promise<boolean> {
  const { data, error } = await db.rpc('hq_set_my_language', { lang });
  if (!error) return Number(data) > 0;
  if (!rpcMissing(error)) return false;
  const res = await db.from('people').update({ language: lang }).eq('id', personId).select('id');
  return !res.error && (res.data?.length ?? 0) > 0;
}
