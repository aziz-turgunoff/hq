// GET /functions/v1/health  (verify_jwt = false: an uptime monitor has no token)
// {"ok":true} when the database answers, {"ok":false} with 503 when it does not. Reveals no data:
// see _shared/health.ts. The database check reads one row id and throws it away.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { createHealthHandler } from '../_shared/health.ts';

const url = Deno.env.get('SUPABASE_URL');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const admin = url && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;

Deno.serve(
  createHealthHandler({
    probe: async () => {
      if (!admin) return false;
      const { error } = await admin.from('people').select('id').limit(1);
      return error === null;
    },
  }),
);
