// GET /functions/v1/usd-rate?date=YYYY-MM-DD  (verify_jwt = true)
// Returns the CBU (Central Bank of Uzbekistan) USD rate in effect on that date, from the
// usd_rates cache, fetching and caching it on a miss. 503 { error: 'rate_unavailable' } on failure.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders, json } from '../_shared/http.ts';

const CORS = corsHeaders('GET');
const CBU_URL = (date: string) => `https://cbu.uz/ru/arkhiv-kursov-valyut/json/USD/${date}/`;

// Today's date in Tashkent (UTC+5, no DST), as YYYY-MM-DD.
function tashkentToday(): string {
  return new Date(Date.now() + 5 * 3600_000).toISOString().slice(0, 10);
}

function validDate(s: string | null): s is string {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// The gateway has verified the JWT signature; this only reads its role claim.
function jwtRole(req: Request): string | null {
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '=');
    const role = JSON.parse(atob(b64)).role;
    return typeof role === 'string' ? role : null;
  } catch {
    return null;
  }
}

async function fetchCbuRate(date: string): Promise<number | null> {
  try {
    const res = await fetch(CBU_URL(date), { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const body = await res.json();
    const row = Array.isArray(body) ? body[0] : null;
    if (!row || row.Ccy !== 'USD') return null;
    const rate = Number(String(row.Rate).replace(',', '.'));
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, CORS);

  // The public anon key is also a valid JWT; only signed-in users (or the service role) may fill the cache.
  const role = jwtRole(req);
  if (role !== 'authenticated' && role !== 'service_role') return json({ error: 'unauthorized' }, 401, CORS);

  const date = new URL(req.url).searchParams.get('date');
  // Future dates are refused: CBU would answer with the latest rate, which must not be cached as that day's.
  if (!validDate(date) || date < '2000-01-01' || date > tashkentToday()) {
    return json({ error: 'bad_date' }, 400, CORS);
  }

  const url = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) return json({ error: 'rate_unavailable' }, 503, CORS);
  const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const { data: cached, error: readErr } = await admin
    .from('usd_rates')
    .select('rate_date, rate')
    .eq('rate_date', date)
    .maybeSingle();
  if (readErr) console.error(`usd-rate: cache read: ${readErr.code}`);
  if (cached) return json({ rate_date: cached.rate_date, rate: Number(cached.rate) }, 200, CORS);

  const rate = await fetchCbuRate(date);
  if (rate === null) return json({ error: 'rate_unavailable' }, 503, CORS);

  const { error: writeErr } = await admin
    .from('usd_rates')
    .upsert({ rate_date: date, rate, fetched_at: new Date().toISOString() }, { onConflict: 'rate_date' });
  if (writeErr) console.error(`usd-rate: cache write: ${writeErr.code}`);

  return json({ rate_date: date, rate }, 200, CORS);
});
