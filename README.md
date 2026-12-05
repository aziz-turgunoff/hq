# HQ360

Personal command centre: a PWA on GitHub Pages backed by Supabase (project `svqldsxelocvsslgifpn`, Frankfurt).

## Layout

- `web/` - the PWA (workspace, added in a later task)
- `mcp/` - MCP server (workspace, added in a later task)
- `shared/` - code shared by web and functions, tested with vitest
- `supabase/` - migrations and Edge Functions (`functions/_shared/` for shared helpers)
- `docs/` - design and implementation plan
- `tools/` - CLI helpers

## Tools

- `node tools/sql.mjs --file <path>` or `--query "<sql>"` runs SQL through the Supabase Management API and prints JSON rows. Needs `SUPABASE_ACCESS_TOKEN`.
- `tools/set-env-secret.ps1 -Name <VAR>` stores a secret as a User environment variable (prompts twice, prints only "Saved").
- `tools/set-function-secret.ps1 -Name <NAME>` sets an Edge Function secret (prompts securely, prints only the status).

## Tests

`npm install` then `npm test`.
