import { createClient } from '@supabase/supabase-js';
import { cleanAnonKey } from './env';

export const SUPABASE_URL = 'https://svqldsxelocvsslgifpn.supabase.co';

// Publishable (anon) key: public by design, injected at build time from the Actions variable.
// Cleaned of a BOM/whitespace (a pasted BOM once broke every request).
export const ANON_KEY = cleanAnonKey(import.meta.env.VITE_SUPABASE_ANON_KEY);

/** Set when the build has no usable key; the app shows an error screen instead of a blank page. */
export const configError: 'missing_anon_key' | null = ANON_KEY ? null : 'missing_anon_key';

// createClient throws on an empty key, so a placeholder keeps the module loadable; no request is
// made while configError is set (AuthProvider and App check it first).
export const supabase = createClient(SUPABASE_URL, ANON_KEY || 'missing-anon-key', {
  auth: { persistSession: true, autoRefreshToken: !configError, detectSessionInUrl: false },
});
