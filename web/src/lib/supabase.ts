import { createClient } from '@supabase/supabase-js';

export const SUPABASE_URL = 'https://svqldsxelocvsslgifpn.supabase.co';

// Publishable (anon) key: public by design, injected at build time from the Actions variable.
export const supabase = createClient(SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY ?? '', {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});
