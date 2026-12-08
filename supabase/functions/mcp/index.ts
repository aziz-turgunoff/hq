// /functions/v1/mcp  (verify_jwt = false): the HQ360 hosted MCP connector, the URL people paste
// into their AI app. The gateway must let tokenless requests through, so the protected-resource
// metadata and the 401 challenge reach this code; the handler verifies every token itself.
// Logic: mcp/src/hosted.ts, bundled to ./_gen/hosted.js (npm run build:hosted -w mcp).
// Only the public URL and the public key are used: every query runs as the caller under RLS.
import { createHostedHandler, publicKeyFrom } from './_gen/hosted.js';

// The public project URL: it goes into the OAuth metadata, so it must be what clients reach.
const PUBLIC_URL = 'https://svqldsxelocvsslgifpn.supabase.co';

// The public key: SUPABASE_PUBLISHABLE_KEY if set, else SUPABASE_ANON_KEY. Missing both stops the function at boot.
Deno.serve(createHostedHandler({ url: PUBLIC_URL, anonKey: publicKeyFrom((name) => Deno.env.get(name)) }));
