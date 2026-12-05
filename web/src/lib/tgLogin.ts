// Exchanges a Telegram identity proof for a Supabase session via the tg-login Edge Function.
// Body: the Login Widget user object (browser) or { init_data } (Mini App). Nothing is logged.
import { supabase, SUPABASE_URL } from './supabase';

export type TelegramLoginResult = 'ok' | 'notInvited' | 'failed';

export async function signInWithTelegram(body: Record<string, unknown>): Promise<TelegramLoginResult> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/tg-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 403) return 'notInvited';
    if (!res.ok) return 'failed';
    const { token_hash } = (await res.json()) as { token_hash?: string };
    if (!token_hash) return 'failed';
    const { error } = await supabase.auth.verifyOtp({ token_hash, type: 'magiclink' });
    // On success AuthProvider's onAuthStateChange swaps the login screen out.
    return error ? 'failed' : 'ok';
  } catch {
    return 'failed';
  }
}
