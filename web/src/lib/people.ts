// Pure rules for the People screen (owner only, spec §5.1): Telegram usernames are stored
// lowercase without "@" (the people table checks this too), names are trimmed, and an edit sends
// only what changed.
import type { Language, Person } from '../../../shared/types';

/** "@Aziz_T", " aziz_t ", "https://t.me/Aziz_T" → "aziz_t". */
export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?(t|telegram)\.me\//i, '')
    .replace(/\/+$/, '')
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
}

/** Telegram rules: a–z, 0–9 and _, starts with a letter, no trailing _, 4–32 long (4 = collectible names). */
const USERNAME_RE = /^[a-z][a-z0-9_]{2,30}[a-z0-9]$/;

export function usernameError(raw: string): 'required' | 'invalid' | null {
  const u = normalizeUsername(raw);
  if (!u) return 'required';
  return USERNAME_RE.test(u) ? null : 'invalid';
}

/** Columns the owner sets on a person. */
export type PersonFields = Pick<Person, 'name' | 'telegram_username' | 'language' | 'can_create_projects'>;
export type PersonPatch = Partial<PersonFields>;

export interface PersonFormValues {
  name: string;
  telegram_username: string;
  language: Language;
  can_create_projects: boolean;
}

export function readPersonForm(v: PersonFormValues): { fields?: PersonFields; errors: { name?: 'required'; username?: 'required' | 'invalid' } } {
  const errors: { name?: 'required'; username?: 'required' | 'invalid' } = {};
  const name = v.name.trim();
  if (!name) errors.name = 'required';
  const uerr = usernameError(v.telegram_username);
  if (uerr) errors.username = uerr;
  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    fields: { name, telegram_username: normalizeUsername(v.telegram_username), language: v.language, can_create_projects: v.can_create_projects },
  };
}

export function changedPersonFields(existing: PersonFields, f: PersonFields): PersonPatch {
  const out: PersonPatch = {};
  for (const k of ['name', 'telegram_username', 'language', 'can_create_projects'] as const) {
    if (existing[k] !== f[k]) (out as Record<string, unknown>)[k] = f[k];
  }
  return out;
}
